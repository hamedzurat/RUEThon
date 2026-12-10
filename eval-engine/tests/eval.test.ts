import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { runNightScenario, waitForHealth } from "../src/dispatcher";
import { formatTerminalReport, scoreEvaluation } from "../src/scorer";
import type { DeliverySpec, NightScenario } from "../src/types";
import { strictJsonEqual, validateDeliveryResponse } from "../src/validator";

describe("strictJsonEqual", () => {
  test("distinguishes booleans from numbers and null from undefined", () => {
    expect(strictJsonEqual(true, 1)).toBe(false);
    expect(strictJsonEqual(false, 0)).toBe(false);
    expect(strictJsonEqual(null, undefined)).toBe(false);
    expect(strictJsonEqual({ a: true, b: [1, "x"] }, { b: [1, "x"], a: true })).toBe(true);
    expect(strictJsonEqual({ a: 1 }, { a: true })).toBe(false);
  });
});

describe("validateDeliveryResponse", () => {
  const baseTransferSpec: DeliverySpec = {
    wave: "seq",
    event: { session_id: "S-1", seq: 2, type: "TRANSFER" },
    status: 200,
    body: {
      decision: "HOLD",
      reason_codes: ["ACCOUNT_TAKEOVER"],
      matched_rules: ["R-1"],
      actions: [],
      balance_after: 5000,
      facts: { "counterparty.is_new": true, "f.out_count_10m": 0 },
    },
  };

  test("passes exact matching response with explanation and facts", () => {
    const checks = validateDeliveryResponse(
      "TEST",
      0,
      baseTransferSpec,
      200,
      "{}",
      {
        decision: "HOLD",
        reason_codes: ["ACCOUNT_TAKEOVER"],
        matched_rules: ["R-1"],
        actions: [],
        balance_after: 5000,
        facts: { "counterparty.is_new": true, "f.out_count_10m": 0 },
        explanation: "Held by R-1.",
      }
    );
    expect(checks.every((c) => c.passed)).toBe(true);
  });

  test("rejects bool-vs-int mismatch and leaked event.* facts", () => {
    const checks = validateDeliveryResponse(
      "TEST",
      0,
      baseTransferSpec,
      200,
      "{}",
      {
        decision: "HOLD",
        reason_codes: ["ACCOUNT_TAKEOVER"],
        matched_rules: ["R-1"],
        actions: [],
        balance_after: 5000,
        facts: {
          "counterparty.is_new": 1,
          "f.out_count_10m": 0,
          "event.amount": 1000,
        },
        explanation: "Held by R-1.",
      }
    );
    const failed = checks.filter((c) => !c.passed).map((c) => c.field);
    expect(failed).toContain("facts.counterparty.is_new");
    expect(failed).toContain("facts._unexpected_keys");
  });

  test("allows unknown.* null facts per §8.2", () => {
    const checks = validateDeliveryResponse(
      "TEST",
      0,
      baseTransferSpec,
      200,
      "{}",
      {
        decision: "HOLD",
        reason_codes: ["ACCOUNT_TAKEOVER"],
        matched_rules: ["R-1"],
        actions: [],
        balance_after: 5000,
        facts: {
          "counterparty.is_new": true,
          "f.out_count_10m": 0,
          "unknown.risk_score": null,
        },
        explanation: "Held by R-1.",
      }
    );
    expect(checks.every((c) => c.passed)).toBe(true);
  });

  test("enforces forbidFacts on short-circuited events", () => {
    const spec: DeliverySpec = {
      wave: "seq",
      forbidFacts: true,
      event: { session_id: "S-1", seq: 3, type: "BILL_PAY" },
      status: 200,
      body: {
        decision: "DECLINE",
        reason_codes: ["INSUFFICIENT_FUNDS"],
        matched_rules: [],
        actions: [],
        balance_after: 100,
      },
    };
    const checks = validateDeliveryResponse("TEST", 1, spec, 200, "{}", {
      decision: "DECLINE",
      reason_codes: ["INSUFFICIENT_FUNDS"],
      matched_rules: [],
      actions: [],
      balance_after: 100,
      facts: { "account.balance": 100 },
      explanation: "Insufficient funds.",
    });
    expect(checks.find((c) => c.field === "facts")?.passed).toBe(false);
  });
});

describe("dispatcher + scorer end-to-end on Night 0", () => {
  test("replays Night 0 OOO wave [4, 3] and scores 100% against compliant mock server", async () => {
    const night0 = (await Bun.file(
      resolve(import.meta.dir, "..", "suites", "night0.json")
    ).json()) as NightScenario;

    const seenArrivalSeqs: number[] = [];
    let nextSeq = 1;
    const pending = new Map<
      number,
      { event: any; resolve: (res: Response) => void }
    >();

    const respondFor = (ev: any): Response => {
      const match = night0.deliveries.find((d) => d.event.seq === ev.seq);
      return Response.json(match!.body, { status: match!.status });
    };

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (req.method === "GET" && url.pathname === "/health") {
          return Response.json({ status: "ok" });
        }
        if (req.method === "POST" && url.pathname === "/decide") {
          const ev = (await req.json()) as { seq: number };
          seenArrivalSeqs.push(ev.seq);

          if (ev.seq === nextSeq) {
            const res = respondFor(ev);
            nextSeq++;
            while (pending.has(nextSeq)) {
              const buffered = pending.get(nextSeq)!;
              pending.delete(nextSeq);
              buffered.resolve(respondFor(buffered.event));
              nextSeq++;
            }
            return res;
          }

          return new Promise<Response>((resolvePromise) => {
            pending.set(ev.seq, { event: ev, resolve: resolvePromise });
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const h = await waitForHealth(baseUrl, 5000);
      expect(h.healthy).toBe(true);

      const report = await runNightScenario(baseUrl, night0, { oooStaggerMs: 25 });
      // Confirm OOO wave actually arrived as [4, 3]
      expect(seenArrivalSeqs).toEqual([1, 2, 4, 3, 5, 6, 7]);

      const summary = scoreEvaluation(baseUrl, h.healthy, h.latencyMs, report.durationMs, [
        report,
      ]);
      expect(summary.totalChecksPassed).toBe(summary.totalChecks);
      expect(summary.totalChecks).toBeGreaterThan(20);
      const rendered = formatTerminalReport(summary);
      expect(rendered).toContain("[PASS][STATIC] Night P-03");
    } finally {
      server.stop(true);
    }
  });
});
