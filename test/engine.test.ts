import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { compileWithTimeout, type RuleCompiler } from "../src/compiler";
import type { CompiledRuleset } from "../src/compiler/types";
import { FEATURE_KEYWORDS } from "../src/domain/keywords";
import type { ValidatedEvent } from "../src/domain/types";
import { validateEventFields } from "../src/domain/validate";
import {
  evaluateCondition,
  evaluateRuleset,
  resolveEventField,
} from "../src/engine/evaluate";
import { computeBuiltInFact, type HistoryEntry } from "../src/engine/facts";
import {
  computeFactsForEvent,
  computeFeature,
  FEATURE_SPECS,
} from "../src/engine/features";
import {
  createInitialSessionState,
  processEvent,
} from "../src/engine/pipeline";

function mustValidate(raw: Record<string, unknown>): HistoryEntry {
  const res = validateEventFields(raw);
  if (!res.ok) {
    throw new Error(`Unexpected validation failure: ${res.error}`);
  }
  return {
    seq: res.value.seq,
    tsEpochSec: res.value.tsMeta.epochSec,
    event: res.value as ValidatedEvent,
  };
}

function customer(overrides: Record<string, unknown> = {}) {
  return {
    id: "C-1",
    segment: "SALARIED",
    age_band: "26-35",
    account_age_days: 500,
    last_active_days: 2,
    avg_monthly_out: 20000,
    home_geo: "Dhaka",
    ...overrides,
  };
}

function makeTransfer(
  seq: number,
  ts: string,
  overrides: Record<string, unknown> = {},
): HistoryEntry {
  return mustValidate({
    session_id: "S-T",
    seq,
    type: "TRANSFER",
    ts,
    received_at: ts,
    customer: customer(),
    account_id: "A-1",
    amount: 5000,
    rail: "NPSB",
    device_id: "D-1",
    geo: "Dhaka",
    counterparty: {
      account_id: "X-9",
      bank: "BRAC",
      name: "Payee",
      first_seen: null,
    },
    ...overrides,
  });
}

describe("AST condition evaluator", () => {
  it("enforces strict JSON types and missing-fact false semantics (including neq/not_in)", () => {
    const facts: Record<string, unknown> = {
      "counterparty.is_new": true,
      "event.memo": "",
      "event.amount": 7000,
      "f.last_memo": null,
      "f.missing_undef": undefined,
    };
    const get = (k: string) => facts[k];

    // Booleans are not numbers
    expect(
      evaluateCondition(
        { fact: "counterparty.is_new", op: "eq", value: 1 },
        get,
      ),
    ).toBe(false);
    expect(
      evaluateCondition(
        { fact: "counterparty.is_new", op: "neq", value: 1 },
        get,
      ),
    ).toBe(false);

    // String vs number strictness
    expect(
      evaluateCondition({ fact: "event.amount", op: "eq", value: "7000" }, get),
    ).toBe(false);

    // Empty string is present, not missing
    expect(
      evaluateCondition({ fact: "event.memo", op: "is_missing" }, get),
    ).toBe(false);
    expect(
      evaluateCondition(
        { fact: "event.memo", op: "contains_any", value: [""] },
        get,
      ),
    ).toBe(true);

    // Missing fact makes every operator false except is_missing; surrounding not flips to true
    expect(
      evaluateCondition({ fact: "f.last_memo", op: "is_missing" }, get),
    ).toBe(true);
    expect(
      evaluateCondition({ fact: "f.last_memo", op: "neq", value: "x" }, get),
    ).toBe(false);
    expect(
      evaluateCondition(
        { fact: "f.last_memo", op: "not_in", value: ["x"] },
        get,
      ),
    ).toBe(false);
    expect(
      evaluateCondition(
        { not: { fact: "f.last_memo", op: "neq", value: "x" } },
        get,
      ),
    ).toBe(true);

    // Empty all / any / in / not_in
    expect(evaluateCondition({ all: [] }, get)).toBe(true);
    expect(evaluateCondition({ any: [] }, get)).toBe(false);
    expect(
      evaluateCondition({ fact: "event.amount", op: "in", value: [] }, get),
    ).toBe(false);
    expect(
      evaluateCondition({ fact: "event.amount", op: "not_in", value: [] }, get),
    ).toBe(true);
    expect(
      evaluateCondition({ fact: "f.last_memo", op: "not_in", value: [] }, get),
    ).toBe(false);
  });

  it("normalizes Unicode NFC and lowercases for contains_any (Bangla + Latin)", () => {
    // NFD decomposed form vs NFC composed form for "é" and Bangla combined forms
    const nfdText = "Urgent \u0995\u09c7\u09b6 Cafe\u0301";
    const facts: Record<string, unknown> = { "event.memo": nfdText };
    const get = (k: string) => facts[k];

    expect(
      evaluateCondition(
        {
          fact: "event.memo",
          op: "contains_any",
          value: ["caf\u00e9"],
        },
        get,
      ),
    ).toBe(true);
    expect(
      evaluateCondition(
        {
          fact: "event.memo",
          op: "contains_any",
          value: ["\u0995\u09c7\u09b6"],
        },
        get,
      ),
    ).toBe(true);

    // eq remains exact case-sensitive without trimming
    expect(
      evaluateCondition({ fact: "event.memo", op: "eq", value: nfdText }, get),
    ).toBe(true);
    expect(
      evaluateCondition(
        { fact: "event.memo", op: "eq", value: ` ${nfdText} ` },
        get,
      ),
    ).toBe(false);
  });

  it("sorts rules by priority then code-point id, obeys stop, and collects enabled facts only", () => {
    const ruleset: CompiledRuleset = {
      version: "V1",
      default: { decision: "APPROVE", reason: "NONE" },
      rules: [
        {
          id: "a-second-by-codepoint",
          priority: 10,
          enabled: true,
          when: { fact: "f.out_count_10m", op: "gte", value: 0 },
          outcome: { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
          stop: false,
        },
        {
          id: "B-first-by-codepoint",
          priority: 10,
          enabled: true,
          when: { fact: "event.amount", op: "gte", value: 100 },
          outcome: {
            decision: "DECLINE",
            reason: "ACCOUNT_TAKEOVER",
            freeze: true,
          },
          stop: true,
        },
        {
          id: "disabled-rule",
          priority: 1,
          enabled: false,
          when: { fact: "f.card_30m", op: "gte", value: 0 },
          outcome: {
            decision: "DECLINE",
            reason: "CARD_TESTING",
            freeze: false,
          },
          stop: true,
        },
      ],
    };

    const current = makeTransfer(1, "2026-12-10T22:00:00+06:00");
    const facts = computeFactsForEvent(ruleset, {
      event: current.event,
      availableBalanceBefore: 10000,
      fraudPayees: new Set(),
      history: [],
    });

    // f.out_count_10m from enabled non-stopped rule is STILL present; f.card_30m (disabled) and event.amount are excluded
    expect(facts).toEqual({ "f.out_count_10m": 0 });

    const res = evaluateRuleset(ruleset, (name) =>
      name.startsWith("event.")
        ? resolveEventField(current.event, name)
        : Object.hasOwn(facts, name)
          ? facts[name]
          : undefined,
    );
    expect(res).toEqual({
      decision: "DECLINE",
      reason_codes: ["ACCOUNT_TAKEOVER"],
      matched_rules: ["B-first-by-codepoint"],
      freeze: true,
    });
  });
});

describe("built-in facts and 49 keyword features", () => {
  it("defines specs for all 49 feature keywords", () => {
    expect(Object.keys(FEATURE_SPECS).sort()).toEqual(
      [...FEATURE_KEYWORDS].sort(),
    );
  });

  it("computes all 8 built-in facts accurately including >32-bit BigInt math and Dhaka dates", () => {
    const benAdd = mustValidate({
      session_id: "S-T",
      seq: 1,
      type: "BENEFICIARY_ADD",
      ts: "2026-12-10T22:00:00+06:00",
      received_at: "2026-12-10T22:00:00+06:00",
      customer: customer(),
      beneficiary: { account_id: "X-9", bank: "BRAC", name: "Payee" },
    });

    const current = makeTransfer(2, "2026-12-11T00:15:59+06:00", {
      amount: 5_000_000_000,
      geo: "Chattogram",
      customer: customer({ avg_monthly_out: 0 }),
      counterparty: {
        account_id: "X-9",
        bank: "BRAC",
        name: "Payee",
        first_seen: "2026-12-09",
      },
    });

    const ctx = {
      event: current.event,
      availableBalanceBefore: 999,
      fraudPayees: new Set(["X-9"]),
      history: [benAdd],
    };

    expect(computeBuiltInFact("account.balance", ctx)).toBe(999);
    expect(computeBuiltInFact("txn.hour", ctx)).toBe(0);
    expect(computeBuiltInFact("txn.geo_is_home", ctx)).toBe(false);
    expect(computeBuiltInFact("txn.amount_pct_of_monthly_avg", ctx)).toBe(
      500_000_000_000,
    );
    expect(computeBuiltInFact("counterparty.is_new", ctx)).toBe(false);
    expect(computeBuiltInFact("counterparty.first_seen_days", ctx)).toBe(2);
    expect(computeBuiltInFact("counterparty.confirmed_fraud", ctx)).toBe(true);
    expect(
      computeBuiltInFact("counterparty.mins_since_beneficiary_add", ctx),
    ).toBe(135);
  });

  it("handles inclusive window boundaries, the 6 inclusive features, and last_memo non-fallback", () => {
    const tAtBoundary = makeTransfer(1, "2026-12-10T22:00:00+06:00", {
      account_id: "A-1",
      memo: "old memo",
      amount: 1000,
    });
    const tTooOld = makeTransfer(2, "2026-12-10T21:59:59+06:00", {
      account_id: "A-2",
      amount: 2000,
    });
    const tLatestNoMemo = makeTransfer(3, "2026-12-10T22:05:00+06:00", {
      account_id: "A-1",
      amount: 3000,
      memo: null,
    });
    const cash1 = mustValidate({
      session_id: "S-T",
      seq: 4,
      type: "MFS_CASHOUT",
      ts: "2026-12-10T22:07:00+06:00",
      received_at: "2026-12-10T22:07:00+06:00",
      customer: customer(),
      account_id: "A-1",
      amount: 12000,
      agent_id: "AG-1",
      geo: "Dhaka",
    });

    const cur = makeTransfer(5, "2026-12-10T22:10:00+06:00", {
      account_id: "A-1",
      amount: 4000,
    });

    const ctx = {
      event: cur.event,
      availableBalanceBefore: 50000,
      fraudPayees: new Set<string>(),
      history: [tTooOld, tAtBoundary, tLatestNoMemo, cash1],
    };

    // Boundary: tAtBoundary is at 22:00:00 (exact 10m before 22:10:00) -> counts!
    expect(computeFeature("f.out_count_10m", ctx)).toBe(3); // tAtBoundary + tLatestNoMemo + cash1
    expect(computeFeature("f.out_sum_30m", ctx)).toBe(16000); // excludes cur (4000)
    expect(computeFeature("f.out_sum_30m_inc", ctx)).toBe(20000); // includes cur (4000)
    expect(computeFeature("f.senders_to_cp_60m", ctx)).toBe(2); // A-2 (at 21:59:59 inside 60m) + A-1
    expect(computeFeature("f.payers_60m", ctx)).toBe(2);
    expect(computeFeature("f.last_memo", ctx)).toBeNull(); // latest transfer had memo: null -> does not fall back to tAtBoundary
    expect(computeFeature("f.agents_90m", ctx)).toBe(1); // TRANSFER counts earlier MFS_CASHOUT, not itself

    // Current MFS_CASHOUT lacks device_id -> f.dev_big_60m is null (not 0)
    const curCash = mustValidate({
      session_id: "S-T",
      seq: 6,
      type: "MFS_CASHOUT",
      ts: "2026-12-10T22:11:00+06:00",
      received_at: "2026-12-10T22:11:00+06:00",
      customer: customer(),
      account_id: "A-1",
      amount: 500,
      agent_id: "AG-2",
      geo: "Dhaka",
    });
    const cashCtx = {
      ...ctx,
      event: curCash.event,
    };
    expect(computeFeature("f.dev_big_60m", cashCtx)).toBeNull();
    expect(computeFeature("f.agents_90m", cashCtx)).toBe(2); // AG-1 + current AG-2
  });

  it("sorts astral-plane rule IDs by true Unicode code-point order rather than UTF-16 units", () => {
    const ruleset: CompiledRuleset = {
      version: "V-CP",
      default: { decision: "APPROVE", reason: "NONE" },
      rules: [
        {
          id: "\u{10000}",
          priority: 1,
          enabled: true,
          when: { fact: "event.amount", op: "gte", value: 1 },
          outcome: { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
          stop: true,
        },
        {
          id: "\uE000",
          priority: 1,
          enabled: true,
          when: { fact: "event.amount", op: "gte", value: 1 },
          outcome: {
            decision: "DECLINE",
            reason: "ACCOUNT_TAKEOVER",
            freeze: false,
          },
          stop: true,
        },
      ],
    };

    const res = evaluateRuleset(ruleset, (name) =>
      name === "event.amount" ? 100 : undefined,
    );
    // U+E000 < U+10000 in Unicode code points (unlike UTF-16 surrogate 0xD800 < 0xE000)
    expect(res.matched_rules).toEqual(["\uE000"]);
    expect(res.decision).toBe("DECLINE");
  });

  it("treats prototype property names as missing facts and ignores unlisted JSON fields in features", () => {
    const state = createInitialSessionState();
    const start = mustValidate({
      session_id: "S-PROTO",
      seq: 1,
      type: "SESSION_START",
      ts: "2026-12-10T22:00:00+06:00",
      received_at: "2026-12-10T22:00:00+06:00",
      config: {
        night_start: "2026-12-10T22:00:00+06:00",
        night_end: "2026-12-11T04:00:00+06:00",
        hold_capacity_per_hour: 5,
        gap_timeout_ms: 1500,
        accounts: [{ account_id: "A-1", customer_id: "C-1", balance: 50000 }],
        rules: {
          version: "R-PROTO",
          default: { decision: "APPROVE", reason: "NONE" },
          rules: [],
        },
      },
    });
    processEvent(state, start.event, {
      ok: true,
      ruleset: {
        version: "R-PROTO",
        default: { decision: "APPROVE", reason: "NONE" },
        rules: [
          {
            id: "R-PROTO-MISSING",
            priority: 1,
            enabled: true,
            when: {
              all: [
                { fact: "toString", op: "is_missing" },
                { fact: "event.tsMeta", op: "is_missing" },
                { fact: "event.device_id", op: "is_missing" },
              ],
            },
            outcome: {
              decision: "HOLD",
              reason: "ACCOUNT_TAKEOVER",
              freeze: false,
            },
            stop: false,
          },
          {
            id: "R-PROTO-NEQ",
            priority: 2,
            enabled: true,
            when: { fact: "constructor", op: "neq", value: "anything" },
            outcome: {
              decision: "DECLINE",
              reason: "MULE_ACTIVITY",
              freeze: false,
            },
            stop: false,
          },
        ],
      },
    });

    // Unlisted device_id on MFS_CASHOUT must NOT leak into event.device_id or f.dev_big_60m
    const cashWithExtra = mustValidate({
      session_id: "S-PROTO",
      seq: 2,
      type: "MFS_CASHOUT",
      ts: "2026-12-10T22:05:00+06:00",
      received_at: "2026-12-10T22:05:00+06:00",
      customer: customer(),
      account_id: "A-1",
      amount: 15000,
      agent_id: "AG-1",
      geo: "Dhaka",
      device_id: "D-UNLISTED",
    });

    const out = processEvent(state, cashWithExtra.event);
    expect(out.result.status).toBe(200);
    if ("decision" in out.result.body) {
      expect(out.result.body.decision).toBe("HOLD");
      expect(out.result.body.matched_rules).toEqual(["R-PROTO-MISSING"]);
    }

    const tr = makeTransfer(3, "2026-12-10T22:10:00+06:00", {
      session_id: "S-PROTO",
      device_id: "D-UNLISTED",
    });
    expect(
      computeFeature("f.dev_big_60m", {
        event: tr.event,
        availableBalanceBefore: 35000,
        fraudPayees: new Set(),
        history: state.history,
      }),
    ).toBe(0);
  });

  it("aborts timed-out compilations and catches synchronous compiler throws", async () => {
    const rawRules = {
      version: "R-TIMEOUT",
      default: { decision: "APPROVE" as const, reason: "NONE" as const },
      rules: [],
    };

    let observedSignal: AbortSignal | undefined;
    const hangingCompiler: RuleCompiler = {
      compileRuleset(_raw, _env, signal) {
        observedSignal = signal;
        return new Promise(() => {
          // Intentionally never resolves
        });
      },
    };

    const timedOut = await compileWithTimeout(
      hangingCompiler,
      rawRules,
      env,
      25,
    );
    expect(timedOut).toEqual({ ok: false, error: "Compilation timed out" });
    expect(observedSignal?.aborted).toBe(true);

    const syncThrowingCompiler: RuleCompiler = {
      compileRuleset() {
        throw new Error("boom sync");
      },
    };

    const syncFailed = await compileWithTimeout(
      syncThrowingCompiler,
      rawRules,
      env,
      100,
    );
    expect(syncFailed.ok).toBe(false);
    if (!syncFailed.ok) {
      expect(syncFailed.error).toContain("boom sync");
    }
  });
});
