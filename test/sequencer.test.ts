import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

async function postRaw(rawBody: string): Promise<{
  status: number;
  body: Record<string, unknown>;
}> {
  const res = await SELF.fetch("http://example.com/decide", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: rawBody,
  });
  const body = await res.json<Record<string, unknown>>();
  return { status: res.status, body };
}

async function postJson(payload: unknown) {
  return postRaw(JSON.stringify(payload));
}

function makeCustomer(id = "C-1") {
  return {
    id,
    segment: "SALARIED",
    age_band: "26-35",
    account_age_days: 365,
    last_active_days: 1,
    avg_monthly_out: 20000,
    home_geo: "Dhaka",
  };
}

function makeSessionStart(
  sessionId: string,
  overrides: {
    balance?: number;
    holdCap?: number;
    gapTimeoutMs?: number;
    rules?: unknown;
    extraAccounts?: Array<{
      account_id: string;
      customer_id: string;
      balance: number;
    }>;
  } = {},
) {
  const accounts = [
    {
      account_id: "A-1",
      customer_id: "C-1",
      balance: overrides.balance ?? 50000,
    },
    ...(overrides.extraAccounts ?? []),
  ];

  return {
    session_id: sessionId,
    seq: 1,
    type: "SESSION_START",
    ts: "2026-12-10T22:00:00+06:00",
    received_at: "2026-12-10T22:00:00+06:00",
    config: {
      night_start: "2026-12-10T22:00:00+06:00",
      night_end: "2026-12-11T04:00:00+06:00",
      hold_capacity_per_hour: overrides.holdCap ?? 5,
      gap_timeout_ms: overrides.gapTimeoutMs ?? 120,
      accounts,
      rules: overrides.rules ?? {
        version: "R-TEST",
        default: { decision: "APPROVE", reason: "NONE" },
        rules: [],
      },
    },
  };
}

function makeTransfer(
  sessionId: string,
  seq: number,
  ts: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    session_id: sessionId,
    seq,
    type: "TRANSFER",
    ts,
    received_at: ts,
    customer: makeCustomer(),
    account_id: "A-1",
    amount: 1000,
    rail: "NPSB",
    device_id: "D-1",
    geo: "Dhaka",
    counterparty: {
      account_id: "X-1",
      bank: "BRAC",
      name: "Payee",
      first_seen: null,
    },
    ...overrides,
  };
}

describe("Sequencer, concurrency, ledger, and HTTP errors", () => {
  it("handles HTTP malformed JSON, unknown session, and unknown account", async () => {
    const malformed = await postRaw("{not-json");
    expect(malformed).toEqual({
      status: 400,
      body: { error: "MALFORMED_JSON" },
    });

    const unknownSession = await postJson(
      makeTransfer("S-MISSING", 2, "2026-12-10T22:01:00+06:00"),
    );
    expect(unknownSession).toEqual({
      status: 400,
      body: { error: "UNKNOWN_SESSION" },
    });

    await postJson(makeSessionStart("S-ACC-ERR"));
    const unknownSender = await postJson(
      makeTransfer("S-ACC-ERR", 2, "2026-12-10T22:01:00+06:00", {
        account_id: "A-999",
      }),
    );
    expect(unknownSender).toEqual({
      status: 400,
      body: { error: "UNKNOWN_ACCOUNT" },
    });

    const unknownInternalPayee = await postJson(
      makeTransfer("S-ACC-ERR", 2, "2026-12-10T22:01:00+06:00", {
        rail: "INTERNAL",
        counterparty: {
          account_id: "A-999",
          bank: "Byte City Bank",
          name: "Missing Internal",
          first_seen: null,
        },
      }),
    );
    expect(unknownInternalPayee).toEqual({
      status: 400,
      body: { error: "UNKNOWN_ACCOUNT" },
    });

    // After 400s, seq 2 is still free and usable!
    const validSeq2 = await postJson(
      makeTransfer("S-ACC-ERR", 2, "2026-12-10T22:01:00+06:00"),
    );
    expect(validSeq2.status).toBe(200);
    expect(validSeq2.body.decision).toBe("APPROVE");
    expect(validSeq2.body.balance_after).toBe(49000);
  });

  it("drops two consecutive missing seqs together in ~1 gap timeout and returns 409 STALE_SEQ later", async () => {
    await postJson(makeSessionStart("S-GAP", { gapTimeoutMs: 120 }));

    // seq 2 and seq 3 are dropped; send seq 4 and seq 5
    const t0 = Date.now();
    const p4 = postJson(makeTransfer("S-GAP", 4, "2026-12-10T22:04:00+06:00"));
    const p5 = postJson(makeTransfer("S-GAP", 5, "2026-12-10T22:05:00+06:00"));
    const [r4, r5] = await Promise.all([p4, p5]);
    const elapsed = Date.now() - t0;

    expect(r4.status).toBe(200);
    expect(r4.body.balance_after).toBe(49000);
    expect(r5.status).toBe(200);
    expect(r5.body.balance_after).toBe(48000);
    // Both missing seqs expired together (should be well below 2 * 120ms + slack)
    expect(elapsed).toBeLessThan(230);

    // Late arrival of dropped seq 2 -> 409 STALE_SEQ, no balance change
    const late = await postJson(
      makeTransfer("S-GAP", 2, "2026-12-10T22:02:00+06:00"),
    );
    expect(late).toEqual({ status: 409, body: { error: "STALE_SEQ" } });

    const r6 = await postJson(
      makeTransfer("S-GAP", 6, "2026-12-10T22:06:00+06:00"),
    );
    expect(r6.body.balance_after).toBe(47000);
  });

  it("enforces idempotency, key-reordered JSON equivalence, inflight duplicates, and 409 PAYLOAD_MISMATCH", async () => {
    await postJson(
      makeSessionStart("S-IDEM", {
        gapTimeoutMs: 250,
        rules: {
          version: "R1",
          default: { decision: "APPROVE", reason: "NONE" },
          rules: [
            {
              id: "R-HOLD",
              priority: 1,
              enabled: true,
              text: "hold rule",
              when: { fact: "event.amount", op: "gte", value: 1000 },
              outcome: { decision: "HOLD", reason: "MULE_ACTIVITY" },
              stop: true,
            },
          ],
        },
      }),
    );

    const ev2 = makeTransfer("S-IDEM", 2, "2026-12-10T22:01:00+06:00", {
      amount: 2000,
    });
    const first = await postJson(ev2);
    expect(first.status).toBe(200);
    expect(first.body.decision).toBe("HOLD");
    expect(first.body.balance_after).toBe(48000);

    // Change rules to APPROVE, then replay seq 2 with keys reversed -> must return original HOLD answer
    await postJson({
      session_id: "S-IDEM",
      seq: 3,
      type: "RULES_UPDATE",
      ts: "2026-12-10T22:02:00+06:00",
      received_at: "2026-12-10T22:02:00+06:00",
      rules: {
        version: "R2",
        default: { decision: "APPROVE", reason: "NONE" },
        rules: [],
      },
    });

    const reorderedEv2 = {
      memo: undefined,
      amount: 2000,
      rail: "NPSB",
      type: "TRANSFER",
      seq: 2,
      session_id: "S-IDEM",
      ts: "2026-12-10T22:01:00+06:00",
      received_at: "2026-12-10T22:01:00+06:00",
      device_id: "D-1",
      geo: "Dhaka",
      account_id: "A-1",
      customer: makeCustomer(),
      counterparty: {
        first_seen: null,
        name: "Payee",
        bank: "BRAC",
        account_id: "X-1",
      },
    };
    const dupAfterUpdate = await postJson(reorderedEv2);
    expect(dupAfterUpdate).toEqual(first);

    // Duplicate delivery with a different network `received_at` must still replay the original response
    const dupWithLaterReceivedAt = await postJson({
      ...ev2,
      received_at: "2026-12-10T22:09:59+06:00",
    });
    expect(dupWithLaterReceivedAt).toEqual(first);

    // Different payload on seq 2 -> 409 PAYLOAD_MISMATCH
    const mismatch = await postJson({ ...ev2, amount: 9999 });
    expect(mismatch).toEqual({
      status: 409,
      body: { error: "PAYLOAD_MISMATCH" },
    });

    // In-flight duplicate while waiting behind missing seq 4
    const ev5 = makeTransfer("S-IDEM", 5, "2026-12-10T22:05:00+06:00", {
      amount: 500,
    });
    const p5a = postJson(ev5);
    const p5b = postJson(ev5);
    const p5Mismatch = postJson({ ...ev5, amount: 777 });

    const mismatchInflight = await p5Mismatch;
    expect(mismatchInflight).toEqual({
      status: 409,
      body: { error: "PAYLOAD_MISMATCH" },
    });

    // Send seq 4 to unblock seq 5
    await postJson(makeTransfer("S-IDEM", 4, "2026-12-10T22:04:00+06:00"));
    const [r5a, r5b] = await Promise.all([p5a, p5b]);
    expect(r5a).toEqual(r5b);
    expect(r5a.body.balance_after).toBe(46500);
  });

  it("handles 30 concurrent rush-hour withdrawals without double-spend", async () => {
    await postJson(
      makeSessionStart("S-RUSH", { balance: 10000, gapTimeoutMs: 500 }),
    );

    // 30 concurrent requests of 1000 each -> exactly 10 APPROVE, 20 INSUFFICIENT_FUNDS
    const calls = Array.from({ length: 30 }, (_, idx) =>
      postJson(
        makeTransfer(
          "S-RUSH",
          idx + 2,
          `2026-12-10T22:01:${String(idx).padStart(2, "0")}+06:00`,
          { amount: 1000 },
        ),
      ),
    );
    const results = await Promise.all(calls);

    const approved = results.filter((r) => r.body.decision === "APPROVE");
    const declined = results.filter(
      (r) =>
        r.body.decision === "DECLINE" &&
        (r.body.reason_codes as string[])[0] === "INSUFFICIENT_FUNDS",
    );
    expect(approved).toHaveLength(10);
    expect(declined).toHaveLength(20);
    expect(results[9].body.balance_after).toBe(0);
    expect(results[29].body.balance_after).toBe(0);
  });

  it("isolates concurrent nights even with identical account and customer IDs", async () => {
    const startA = makeSessionStart("S-ISO-A", { balance: 10000 });
    const startB = makeSessionStart("S-ISO-B", { balance: 20000 });
    await Promise.all([postJson(startA), postJson(startB)]);

    const [resA, resB] = await Promise.all([
      postJson(
        makeTransfer("S-ISO-A", 2, "2026-12-10T22:05:00+06:00", {
          amount: 4000,
        }),
      ),
      postJson(
        makeTransfer("S-ISO-B", 2, "2026-12-10T22:05:00+06:00", {
          amount: 15000,
        }),
      ),
    ]);

    expect(resA.body.balance_after).toBe(6000);
    expect(resB.body.balance_after).toBe(5000);
  });

  it("handles holds, capacity resets across midnight, INTERNAL transfers, verdicts, freezes, and 422", async () => {
    const ruleset = {
      version: "R-LEDGER",
      default: { decision: "APPROVE", reason: "NONE" },
      rules: [
        {
          id: "R-HOLD-LARGE",
          priority: 10,
          enabled: true,
          text: "hold >= 1000",
          when: { fact: "event.amount", op: "gte", value: 1000 },
          outcome: { decision: "HOLD", reason: "MULE_ACTIVITY" },
          stop: true,
        },
        {
          id: "R-FREEZE-EVIL",
          priority: 5,
          enabled: true,
          text: "decline confirmed fraud",
          when: { fact: "counterparty.confirmed_fraud", op: "eq", value: true },
          outcome: {
            decision: "DECLINE",
            reason: "MULE_ACTIVITY",
            freeze: true,
          },
          stop: true,
        },
      ],
    };

    await postJson(
      makeSessionStart("S-LEDGER", {
        balance: 10000,
        holdCap: 1,
        rules: ruleset,
        extraAccounts: [
          { account_id: "A-2", customer_id: "C-2", balance: 1000 },
        ],
      }),
    );

    // seq 2: HOLD on INTERNAL transfer (capacity 1 used for 23:xx; receiver A-2 not credited yet!)
    const s2 = await postJson(
      makeTransfer("S-LEDGER", 2, "2026-12-10T23:50:00+06:00", {
        amount: 3000,
        rail: "INTERNAL",
        counterparty: {
          account_id: "A-2",
          bank: "Byte City Bank",
          name: "Receiver",
          first_seen: null,
        },
      }),
    );
    expect(s2.body.decision).toBe("HOLD");
    expect(s2.body.balance_after).toBe(7000);

    // seq 3: capacity exceeded in 23:xx -> APPROVE with HOLD_CAPACITY_EXCEEDED, matched_rules preserved!
    const s3 = await postJson(
      makeTransfer("S-LEDGER", 3, "2026-12-10T23:59:59+06:00", {
        amount: 1000,
        counterparty: {
          account_id: "X-BAD",
          bank: "Other",
          name: "Fraudster",
          first_seen: null,
        },
      }),
    );
    expect(s3.body.decision).toBe("APPROVE");
    expect(s3.body.reason_codes).toEqual(["HOLD_CAPACITY_EXCEEDED"]);
    expect(s3.body.matched_rules).toEqual(["R-HOLD-LARGE"]);
    expect(s3.body.balance_after).toBe(6000);

    // seq 4: ANALYST_VERDICT LEGIT on seq 2 -> no double debit on A-1, credits A-2 (+3000 -> 4000)!
    await postJson({
      session_id: "S-LEDGER",
      seq: 4,
      type: "ANALYST_VERDICT",
      ts: "2026-12-10T23:59:59+06:00",
      received_at: "2026-12-10T23:59:59+06:00",
      ref_seq: 2,
      verdict: "LEGIT",
    });

    // seq 5: ANALYST_VERDICT FRAUD on seq 3 (which was APPROVED, not HELD) -> no money refunded, but X-BAD marked confirmed_fraud!
    await postJson({
      session_id: "S-LEDGER",
      seq: 5,
      type: "ANALYST_VERDICT",
      ts: "2026-12-11T00:00:00+06:00",
      received_at: "2026-12-11T00:00:00+06:00",
      ref_seq: 3,
      verdict: "FRAUD",
    });

    // seq 6: New Dhaka hour (00:xx) has fresh hold capacity -> A-2 checks balance (4000) via HOLD of 2000 -> 2000
    const s6 = await postJson(
      makeTransfer("S-LEDGER", 6, "2026-12-11T00:01:00+06:00", {
        account_id: "A-2",
        customer: makeCustomer("C-2"),
        amount: 2000,
      }),
    );
    expect(s6.body.decision).toBe("HOLD");
    expect(s6.body.balance_after).toBe(2000);

    // seq 7: A-1 pays X-BAD -> confirmed_fraud is true -> DECLINE + FREEZE!
    const s7 = await postJson(
      makeTransfer("S-LEDGER", 7, "2026-12-11T00:02:00+06:00", {
        amount: 500,
        counterparty: {
          account_id: "X-BAD",
          bank: "Other",
          name: "Fraudster",
          first_seen: null,
        },
      }),
    );
    expect(s7.body.decision).toBe("DECLINE");
    expect(s7.body.actions).toEqual([{ type: "FREEZE", account_id: "A-1" }]);
    expect(s7.body.balance_after).toBe(6000);

    // seq 8: Incoming SALARY_CREDIT into frozen A-1 still credits (+500 -> 6500)!
    const s8 = await postJson({
      session_id: "S-LEDGER",
      seq: 8,
      type: "SALARY_CREDIT",
      ts: "2026-12-11T00:03:00+06:00",
      received_at: "2026-12-11T00:03:00+06:00",
      customer: makeCustomer("C-1"),
      account_id: "A-1",
      amount: 500,
      source: "Employer",
    });
    expect(s8.body.decision).toBe("APPROVE");
    expect(s8.body.balance_after).toBe(6500);

    // seq 9: Money-out on frozen A-1 -> DECLINE ACCOUNT_FROZEN at step 2
    const s9 = await postJson(
      makeTransfer("S-LEDGER", 9, "2026-12-11T00:04:00+06:00", { amount: 100 }),
    );
    expect(s9.body.decision).toBe("DECLINE");
    expect(s9.body.reason_codes).toEqual(["ACCOUNT_FROZEN"]);
    expect(s9.body.balance_after).toBe(6500);

    // seq 10: RULES_UPDATE failure (422) retains old ruleset and consumes seq 10
    const badRules = {
      session_id: "S-LEDGER",
      seq: 10,
      type: "RULES_UPDATE",
      ts: "2026-12-11T00:05:00+06:00",
      received_at: "2026-12-11T00:05:00+06:00",
      rules: {
        version: "R-BROKEN",
        default: { decision: "APPROVE", reason: "NONE" },
        rules: [
          {
            id: "R-FAIL",
            priority: 1,
            enabled: true,
            text: "__FAIL_COMPILE__",
          },
        ],
      },
    };
    const r10a = await postJson(badRules);
    const r10b = await postJson(badRules);
    expect(r10a).toEqual({
      status: 422,
      body: { error: "COMPILATION_FAILED" },
    });
    expect(r10b).toEqual({
      status: 422,
      body: { error: "COMPILATION_FAILED" },
    });

    // seq 11 still processes right after 422 on A-2 (capacity already used in 00:xx -> HOLD_CAPACITY_EXCEEDED)
    const s11 = await postJson(
      makeTransfer("S-LEDGER", 11, "2026-12-11T00:06:00+06:00", {
        account_id: "A-2",
        customer: makeCustomer("C-2"),
        amount: 1000,
      }),
    );
    expect(s11.body.decision).toBe("APPROVE");
    expect(s11.body.reason_codes).toEqual(["HOLD_CAPACITY_EXCEEDED"]);
    expect(s11.body.balance_after).toBe(1000);
  });

  it("initializes session with default rules after 422 on SESSION_START", async () => {
    const badStart = makeSessionStart("S-BAD-START", {
      balance: 5000,
      rules: {
        version: "R-FAIL",
        default: { decision: "HOLD", reason: "CARD_TESTING" },
        rules: [
          {
            id: "R-1",
            priority: 1,
            enabled: true,
            text: "__FAIL_COMPILE__",
          },
        ],
      },
    });
    expect(await postJson(badStart)).toEqual({
      status: 422,
      body: { error: "COMPILATION_FAILED" },
    });
    // Duplicate of 422 SESSION_START returns 422
    expect(await postJson(badStart)).toEqual({
      status: 422,
      body: { error: "COMPILATION_FAILED" },
    });

    // Next event reaches default ruleset (HOLD / CARD_TESTING)
    const ev2 = await postJson(
      makeTransfer("S-BAD-START", 2, "2026-12-10T22:01:00+06:00", {
        amount: 1000,
      }),
    );
    expect(ev2.status).toBe(200);
    expect(ev2.body.decision).toBe("HOLD");
    expect(ev2.body.reason_codes).toEqual(["CARD_TESTING"]);
    expect(ev2.body.balance_after).toBe(4000);
  });
});
