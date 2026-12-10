import { describe, expect, it } from "vitest";
import { canonicalJson } from "../src/domain/canonical";
import {
  parseDhakaTimestamp,
  validateEnvelope,
  validateEventFields,
} from "../src/domain/validate";

function baseCustomer() {
  return {
    id: "C-113",
    segment: "SALARIED",
    age_band: "26-35",
    account_age_days: 1460,
    last_active_days: 1,
    avg_monthly_out: 30000,
    home_geo: "Rajshahi",
  };
}

function baseTransfer(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    session_id: "S-014",
    seq: 6,
    type: "TRANSFER",
    ts: "2026-12-10T23:20:00+06:00",
    received_at: "2026-12-10T23:20:03+06:00",
    customer: baseCustomer(),
    account_id: "A-113",
    amount: 15000,
    rail: "NPSB",
    device_id: "D-ff02",
    geo: "Dhaka",
    counterparty: {
      account_id: "X-771",
      bank: "Eastern Bank",
      name: "Rakib Traders",
      first_seen: null,
    },
    memo: "invest bonus",
    ...overrides,
  };
}

describe("canonicalJson", () => {
  it("produces identical strings regardless of nested object key order", () => {
    const a = {
      z: 1,
      a: { y: true, x: [1, { b: 2, a: 1 }] },
    };
    const b = {
      a: { x: [1, { a: 1, b: 2 }], y: true },
      z: 1,
    };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
  });
});

describe("parseDhakaTimestamp", () => {
  it("accepts valid +06:00 timestamps and extracts Dhaka clock parts", () => {
    const parsed = parseDhakaTimestamp("2026-12-10T23:59:59+06:00");
    expect(parsed).not.toBeNull();
    expect(parsed?.dhakaDate).toBe("2026-12-10");
    expect(parsed?.dhakaHour).toBe(23);
    expect(parsed?.dhakaDateHour).toBe("2026-12-10T23");
  });

  it("rejects Z, wrong offsets, milliseconds, and impossible calendar dates", () => {
    expect(parseDhakaTimestamp("2026-12-10T23:20:00Z")).toBeNull();
    expect(parseDhakaTimestamp("2026-12-10T23:20:00+00:00")).toBeNull();
    expect(parseDhakaTimestamp("2026-12-10T23:20:00.000+06:00")).toBeNull();
    expect(parseDhakaTimestamp("2026-02-30T10:00:00+06:00")).toBeNull();
    expect(parseDhakaTimestamp("2026-12-10T25:00:00+06:00")).toBeNull();
  });
});

describe("validateEnvelope & validateEventFields", () => {
  it("rejects non-object JSON payloads as MALFORMED_JSON", () => {
    for (const bad of [[], null, "text", 5, true]) {
      expect(validateEnvelope(bad)).toEqual({
        ok: false,
        error: "MALFORMED_JSON",
      });
    }
  });

  it("rejects unknown event type as UNKNOWN_TYPE", () => {
    const res = validateEnvelope(baseTransfer({ type: "WIRE_FRAUD" }));
    expect(res).toEqual({ ok: false, error: "UNKNOWN_TYPE" });
  });

  it("validates amount strictness (rejects 0, negative, float, string, boolean; allows >32-bit int)", () => {
    for (const badAmount of [0, -100, 10.5, "15000", true]) {
      const res = validateEventFields(baseTransfer({ amount: badAmount }));
      expect(res).toEqual({ ok: false, error: "INVALID_FIELD" });
    }
    const big = validateEventFields(baseTransfer({ amount: 5_000_000_000 }));
    expect(big.ok).toBe(true);
  });

  it("validates seq strictness (rejects 0, negative, float, string)", () => {
    for (const badSeq of [0, -1, 1.5, "6"]) {
      const res = validateEnvelope(baseTransfer({ seq: badSeq }));
      expect(res).toEqual({ ok: false, error: "INVALID_FIELD" });
    }
  });

  it("handles optional memo and required counterparty.first_seen key", () => {
    const withoutMemo = baseTransfer();
    delete withoutMemo.memo;
    expect(validateEventFields(withoutMemo).ok).toBe(true);
    expect(validateEventFields(baseTransfer({ memo: null })).ok).toBe(true);
    expect(validateEventFields(baseTransfer({ memo: "" })).ok).toBe(true);
    expect(validateEventFields(baseTransfer({ memo: 123 }))).toEqual({
      ok: false,
      error: "INVALID_FIELD",
    });

    const missingFirstSeen = baseTransfer({
      counterparty: {
        account_id: "X-771",
        bank: "Eastern Bank",
        name: "Rakib Traders",
      },
    });
    expect(validateEventFields(missingFirstSeen)).toEqual({
      ok: false,
      error: "MISSING_FIELD",
    });

    expect(
      validateEventFields(
        baseTransfer({
          counterparty: {
            account_id: "X-771",
            bank: "Eastern Bank",
            name: "Rakib Traders",
            first_seen: "2026-02-30",
          },
        }),
      ),
    ).toEqual({ ok: false, error: "INVALID_FIELD" });
  });

  it("validates enums and allows avg_monthly_out: 0 while ignoring extra fields", () => {
    expect(validateEventFields(baseTransfer({ rail: "SWIFT" }))).toEqual({
      ok: false,
      error: "INVALID_FIELD",
    });

    expect(
      validateEventFields(
        baseTransfer({
          customer: { ...baseCustomer(), avg_monthly_out: 0 },
          unlisted_debug_tag: "ignore-me",
        }),
      ).ok,
    ).toBe(true);
  });
});
