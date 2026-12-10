import assert from "node:assert/strict";
import { test } from "node:test";
import { compare, evaluate } from "../src/engine.js";
import { factValue } from "../src/facts.js";
import type { CompiledRule, CompiledRuleset } from "../src/types.js";
import { at, customer, ev, L, rule } from "./helpers.js";

const set = (...rules: CompiledRule[]): CompiledRuleset => ({ version: "T", default: { decision: "APPROVE", reason: "NONE" }, rules });
const run = (s: CompiledRuleset, e = ev("TRANSFER", 60), h: any[] = []) => evaluate(s, e, h, { balance: 5000 });
const val = (name: string, e: any, h: any[] = []) => factValue(name, e, h, { balance: 5000 });

test("operators: missing, types, lists, text", () => {
  for (const op of ["eq", "neq", "gt", "gte", "lt", "lte", "in", "not_in", "contains_any"] as const)
    assert.equal(compare(null, op, op.includes("in") ? [] : 1), false, op);
  assert.equal(compare(null, "is_missing", null), true);
  assert.equal(compare("", "is_missing", null), false);
  assert.equal(compare(true, "eq", 1), false);
  assert.equal(compare(true, "neq", 1), false);
  assert.equal(compare(7000, "eq", "7000"), false);
  assert.equal(compare(true, "gte", 1), false);
  assert.equal(compare(1, "in", [true, "1"]), false);
  assert.equal(compare(1, "not_in", [true, "1"]), true);
  assert.equal(compare("a", "in", []), false);
  assert.equal(compare("a", "not_in", []), true);
  assert.equal(compare("a", "contains_any", []), false);
  assert.equal(compare("", "contains_any", [""]), true);
  assert.equal(compare(5, "contains_any", ["5"]), false);
  assert.equal(compare("PRIZE money", "contains_any", ["prize"]), true);
  assert.equal(compare("Cash", "eq", "cash"), false);
  assert.equal(compare("য়", "contains_any", ["য়"]), true); // the same Bangla letter in two encodings
  assert.equal(compare(5_000_000_000, "gt", 4_999_999_999), true);
});

test("groups and not", () => {
  const ids = (when: any) => run(set(rule("R", when))).matched_rules.length;
  assert.equal(ids({ all: [] }), 1);
  assert.equal(ids({ any: [] }), 0);
  assert.equal(ids({ not: L("event.merchant.country", "eq", "BD") }), 1); // missing on a transfer
  assert.equal(ids(L("event.merchant.country", "neq", "BD")), 0);
  assert.equal(ids(L("undefined.risk", "gte", 1)), 0);
  assert.equal(ids(L("undefined.risk", "is_missing")), 1);
});

test("order, ties, stop, facts after a stop, freeze, default", () => {
  const yes = { all: [] }, r = run(set(
    rule("b", yes, { decision: "HOLD", reason: "MULE_ACTIVITY" }, false, 5),
    rule("a", yes, { decision: "APPROVE", reason: "NONE" }, false, 5),
    rule("B", yes, { decision: "DECLINE", freeze: true }, true, 5 + 1),
    rule("z", L("f.out_count_10m", "gte", 1), {}, false, 99),
    rule("y", L("event.amount", "gte", 1), {}, false, 98),
  ));
  assert.deepEqual(r.matched_rules, ["a", "b", "B"]);
  assert.deepEqual([r.decision, r.reason_codes, r.freeze], ["DECLINE", ["MULE_ACTIVITY", "ACCOUNT_TAKEOVER"], true]);
  assert.deepEqual(r.facts, { "f.out_count_10m": 0 });
  const d = evaluate({ version: "", default: { decision: "DECLINE", reason: "NONE" }, rules: [] }, ev("BILL_PAY", 1), [], { balance: 1 });
  assert.deepEqual([d.decision, d.reason_codes, d.matched_rules, d.freeze, d.facts], ["DECLINE", ["NONE"], [], false, {}]);
  assert.throws(() => run(set(), ev("LOGIN", 1)));
});

test("windows: both ends count, one second outside does not", () => {
  const h = [ev("BILL_PAY", 49, {}, 59), ev("CARD_TXN", 50), ev("MFS_CASHOUT", 59), ev("TRANSFER", 55, { account_id: "A-2" })];
  const e = ev("TRANSFER", 60);
  assert.equal(val("f.out_count_10m", e, h), 2);
  assert.equal(val("f.out_count_15m", e, h), 3);
  assert.equal(val("f.out_sum_30m", e, h), 3000);
  assert.equal(val("f.out_sum_30m_inc", e, h), 4000);
});

test("current event included only where the table says so", () => {
  const h = [ev("TRANSFER", 50, { account_id: "A-2" }), ev("TRANSFER", 55, { account_id: "A-2" })], e = ev("TRANSFER", 60);
  assert.equal(val("f.payers_60m", e, h), 1);
  for (const f of ["f.senders_15m", "f.cp_senders_30m", "f.senders_to_cp_60m"]) assert.equal(val(f, e, h), 2, f);
  const c = ev("CARD_TXN", 60, { amount: 900 });
  assert.equal(val("f.card_max_30m", c), null);
  assert.equal(val("f.card_max_120m", c), 900);
  assert.equal(val("f.agents_90m", ev("MFS_CASHOUT", 60)), 1);
  assert.equal(val("f.agents_90m", e), 0);
});

test("missing keys give null, not 0", () => {
  const bill = ev("BILL_PAY", 60), cash = ev("MFS_CASHOUT", 60);
  for (const f of ["f.card_30m", "f.dev_fail_30m", "f.senders_15m", "txn.geo_is_home", "counterparty.is_new", "counterparty.confirmed_fraud"]) assert.equal(val(f, bill), null, f);
  assert.equal(val("f.dev_big_60m", cash), null);
  assert.equal(val("f.bills_20m", cash), 0);
});

test("filters, customers, devices, sums over logins", () => {
  const h = [
    ev("LOGIN", 30, { success: false }), ev("LOGIN", 40, { success: false, customer: customer("C-2") }), ev("LOGIN", 45, { device_id: "D-2" }),
    ev("TRANSFER", 50, { amount: 10000 }), ev("TRANSFER", 51, { amount: 9999, counterparty: { account_id: "X-2", bank: "b", name: "n", first_seen: "2026-01-01" } }),
    ev("CARD_TXN", 52, { amount: 100 }), ev("CARD_TXN", 53, { amount: 101 }),
  ];
  const e = ev("TRANSFER", 60, {}, 59);
  const want: Record<string, unknown> = {
    "f.failed_logins_30m": 0, "f.failed_logins_45m": 1, "f.dev_fail_30m": 1, "f.dev_people_60m": 2, "f.devices_60m": 2, "f.mins_since_fail": 30,
    "f.mins_since_login": 15, "f.dev_big_60m": 1, "f.cust_amt_60m": 19999, "f.out_new_sum_90m": 10000, "f.tr_max_60m": 10000, "f.mins_since_out": 7, "f.mins_since_sim_swap": null,
  };
  for (const [k, v] of Object.entries(want)) assert.equal(val(k, e, h), v, k);
  assert.equal(val("f.small_card_10m", ev("CARD_TXN", 60), h), 1);
});

test("last memo does not look further back", () => {
  const h = [ev("TRANSFER", 1, { memo: "one" }), ev("TRANSFER", 2, { memo: null }), ev("MFS_CASHOUT", 3, { memo: "" })];
  assert.equal(val("f.last_memo", ev("TRANSFER", 9), h), null);
  assert.equal(val("f.last_out_memo", ev("TRANSFER", 9), h), "");
});

test("built-ins: balance, percent, hour and days after midnight", () => {
  const e = ev("TRANSFER", 125, { amount: 999, customer: customer("C-1", { avg_monthly_out: 0 }), counterparty: { account_id: "X-1", first_seen: "2026-12-10" } });
  assert.equal(at(125), "2026-12-11T00:05:00+06:00");
  assert.deepEqual(["account.balance", "txn.hour", "txn.amount_pct_of_monthly_avg", "counterparty.first_seen_days", "counterparty.is_new"].map(f => val(f, e)), [5000, 0, 99900, 1, false]);
  assert.equal(val("txn.amount_pct_of_monthly_avg", ev("TRANSFER", 1, { amount: 599 })), 1);
});

test("confirmed fraud and beneficiary age", () => {
  const bad = ev("TRANSFER", 1), e0 = ev("TRANSFER", 2);
  const add = ev("BENEFICIARY_ADD", 3, { beneficiary: { account_id: "X-1" } }), other = ev("BENEFICIARY_ADD", 4, { customer: customer("C-9"), beneficiary: { account_id: "X-1" } });
  const early = { ...ev("ANALYST_VERDICT", 5), ref_seq: 1e6, verdict: "FRAUD" }, verdict = { ...ev("ANALYST_VERDICT", 6), ref_seq: bad.seq, verdict: "FRAUD" };
  const e = ev("TRANSFER", 10, { account_id: "A-5" }, 30);
  assert.equal(val("counterparty.confirmed_fraud", e0, [bad]), false);
  assert.equal(val("counterparty.confirmed_fraud", e, [bad, early]), false);
  assert.equal(val("counterparty.confirmed_fraud", e, [bad, early, verdict]), true);
  assert.equal(val("counterparty.mins_since_beneficiary_add", e, [add, other]), 7);
});
