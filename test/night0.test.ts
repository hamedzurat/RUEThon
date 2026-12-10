import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import night0 from "../BYTECITY_AIHackathon_RUET_CSEFEST_2K27/problem_set/Night_Watch_Night_0.json";

interface Delivery {
  wave: string;
  event: Record<string, unknown>;
  status: number;
  body: Record<string, unknown>;
}

async function postDecide(payload: unknown): Promise<{
  status: number;
  body: Record<string, unknown>;
}> {
  const res = await SELF.fetch("http://example.com/decide", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json<Record<string, unknown>>();
  return { status: res.status, body };
}

function assertMatchesExpected(
  actual: { status: number; body: Record<string, unknown> },
  expected: Delivery,
): void {
  expect(actual.status).toBe(expected.status);
  expect(actual.body.decision).toBe(expected.body.decision);
  expect(actual.body.reason_codes).toEqual(expected.body.reason_codes);
  expect(actual.body.matched_rules).toEqual(expected.body.matched_rules);
  expect(actual.body.actions).toEqual(expected.body.actions);

  if (expected.body.balance_after !== undefined) {
    expect(actual.body.balance_after).toBe(expected.body.balance_after);
    expect(typeof actual.body.explanation).toBe("string");
    expect((actual.body.explanation as string).length).toBeGreaterThan(0);
  } else {
    expect(actual.body.balance_after).toBeUndefined();
  }

  if (expected.body.facts !== undefined) {
    expect(actual.body.facts).toEqual(expected.body.facts);
  }
}

describe("Night 0 (P-03) replay", () => {
  it("matches every delivery in listed order field-for-field", async () => {
    const deliveries = night0.deliveries as Delivery[];

    for (const d of deliveries) {
      const actual = await postDecide(d.event);
      assertMatchesExpected(actual, d);
    }
  });

  it("matches every delivery when seq 4 arrives before seq 3 (ooo wave [4, 3])", async () => {
    const deliveries = (night0.deliveries as Delivery[]).map((d) => ({
      ...d,
      event: { ...d.event, session_id: "S-014-OOO" },
    }));

    // seq 1, seq 2 sequentially
    assertMatchesExpected(await postDecide(deliveries[0].event), deliveries[0]);
    assertMatchesExpected(await postDecide(deliveries[1].event), deliveries[1]);

    // Send seq 4 (index 3) slightly before seq 3 (index 2) concurrently
    const p4 = postDecide(deliveries[3].event);
    await new Promise((r) => setTimeout(r, 25));
    const p3 = postDecide(deliveries[2].event);

    const [res4, res3] = await Promise.all([p4, p3]);
    assertMatchesExpected(res3, deliveries[2]);
    assertMatchesExpected(res4, deliveries[3]);

    // Remaining events seq 5, 6, 7 sequentially
    for (let i = 4; i < deliveries.length; i++) {
      const actual = await postDecide(deliveries[i].event);
      assertMatchesExpected(actual, deliveries[i]);
    }
  });
});
