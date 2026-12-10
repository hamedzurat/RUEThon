// Real API check: reworded rules with known answers. Run: npm run test:live
import { Compiler } from "../src/compiler.js";
import { loadEnv } from "../src/env.js";
import type { Condition } from "../src/types.js";
import { L } from "./helpers.js";

loadEnv();
const H = ", hold it for the analysts as mule activity, and keep checking the rest.";
const A = (...all: Condition[]): Condition => ({ all }), O = (...any: Condition[]): Condition => ({ any });
const CASES: [string, Condition][] = [
  ["If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one" + H,
    A(L("f.mins_since_sim_swap", "lte", 60), L("counterparty.is_new", "eq", true), O(L("event.amount", "gte", 50000), L("f.out_count_10m", "gte", 1)))],
  ["If the customer has failed to log in 3 or more times in the 40 minutes before this event" + H, L("undefined", "gte", 3)],
  ["If the customer has failed to log in more than 2 times in the 25 minutes before this event" + H, L("f.failed_25m", "gt", 2)],
  ["If there were at least 4 failed logins on the same device in the 30 minutes before this event" + H, L("f.dev_fail_30m", "gte", 4)],
  ["If at least 3 different accounts sent transfers to this payee in the 60 minutes before this event, counting this transfer too" + H, L("f.senders_to_cp_60m", "gte", 3)],
  ["If at least 3 different accounts sent transfers to this payee in the 60 minutes before this event, not counting this transfer" + H, L("f.payers_60m", "gte", 3)],
  ["If this account's outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 30 minutes before this event, with this one included, add up to more than 80000 Taka" + H, L("f.out_sum_30m_inc", "gt", 80000)],
  ["If the same customer made no more than 2 MFS cash-outs in the 60 minutes before this event" + H, L("f.cash_count_60m", "lte", 2)],
  ['If both the merchant\'s country is none of these: "BD" and the same card was already charged at least 3 times for at most 100 Taka each in the 10 minutes before this event' + H,
    A(L("event.merchant.country", "not_in", ["BD"]), L("f.small_card_10m", "gte", 3))],
  ["If it is not the case that either the transfer was sent by RTGS or the customer is elderly" + H, { not: O(L("event.rail", "eq", "RTGS"), L("event.customer.segment", "eq", "ELDERLY")) }],
  ['If the memo of the latest earlier transfer from this account contains any of these, ignoring case: "লটারি", "Prize "' + H, L("f.last_memo", "contains_any", ["লটারি", "Prize "])],
  ["If whether the payee is new equals the number 1, or the bank's risk score for this customer is more than 70" + H, O(L("counterparty.is_new", "eq", 1), L("undefined", "gt", 70))],
  ["If all of these hold true: the customer is aged 60 or more, the customer was last active 180 days ago or more before tonight, and the amount is at least 90 percent of what the customer sends out in an average month" + H,
    A(L("event.customer.age_band", "eq", "60+"), L("event.customer.last_active_days", "gte", 180), L("txn.amount_pct_of_monthly_avg", "gte", 90))],
  ["If the time since this customer added this payee as a beneficiary is missing or null and the bank's analysts have confirmed the payee as a fraudster" + H,
    A(L("counterparty.mins_since_beneficiary_add", "is_missing"), L("counterparty.confirmed_fraud", "eq", true))],
  // New wordings and other facts
  ["Decline it as card testing and freeze the account when the largest payment on the same card in the 120 minutes before this event, counting this one as well, is less than 200 Taka. After that, don't check any further rules.", L("f.card_max_120m", "lt", 200)],
  ['Approve it with no fraud reason if any one of these is true: the bill is for something that is one of "ELECTRICITY", "GAS"; the customer is a student; or the payment happened in the customer\'s home city. Keep checking the rest.',
    O(L("event.biller_category", "in", ["ELECTRICITY", "GAS"]), L("event.customer.segment", "eq", "STUDENT"), L("txn.geo_is_home", "eq", true))],
  ['Hold it as an account takeover when the method of the customer\'s latest password reset is something other than "SMS_OTP" and that reset was less than 45 minutes ago, and keep checking the rest.',
    A(L("f.last_reset_method", "neq", "SMS_OTP"), L("f.mins_since_reset", "lt", 45))],
  ["If the account's balance just before this payment is no more than 500 Taka and the clock in Dhaka showed an hour of 23 or more" + H, A(L("account.balance", "lte", 500), L("txn.hour", "gte", 23))],
  ["Decline it as mule activity if the same account has used more than 2 different MFS agents in the 90 minutes before this event, this event included, and don't check any further rules.", L("f.agents_90m", "gt", 2)],
  ["If the total this account sent by transfer to payees it had never paid before, in the 90 minutes before this event, is at least 40000 Taka" + H, L("f.out_new_sum_90m", "gte", 40000)],
  ["If 2 or more different customers logged in or sent transfers from the same device in the 60 minutes before this event" + H, L("f.dev_people_60m", "gte", 2)],
  ["If the customer's latest device change was 30 minutes ago or less and it is not the case that the device used for this payment is missing or null" + H, A(L("f.mins_since_device_change", "lte", 30), { not: L("event.device_id", "is_missing") })],
  ["If the customer first paid this payee no more than 7 days ago, and the same account made at least 2 bill payments in the 20 minutes before this event" + H, A(L("counterparty.first_seen_days", "lte", 7), L("f.bills_20m", "gte", 2))],
  ["If the rail is one of an empty list of values, which is never true, or the account's outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 45 minutes before this event number 5 or more" + H, O(L("event.rail", "in", []), L("undefined", "gte", 5))],
];
const show = (c: Condition) => JSON.stringify(c).replace(/"undefined\.[^"]*"/g, '"undefined"');

let good = 0;
const times: number[] = [];
const size = Number(process.env.LIVE_BATCH) || 3; // about what one ruleset holds
for (let i = 0; i < CASES.length; i += size) {
  const part = CASES.slice(i, i + size), t = Date.now();
  const compiler = new Compiler({ cacheFile: null });
  try {
    const r = await compiler.compileRuleset({ version: `batch ${i / size + 1}`, default: { decision: "APPROVE", reason: "NONE" }, rules: part.map(([text], k) => ({ id: "R" + k, priority: k, enabled: true, text })) });
    part.forEach(([text, want], k) => {
      const got = show(r.rules[k].when), ok = got === show(want);
      good += +ok;
      console.log(ok ? "PASS" : `FAIL ${text}\n  want ${show(want)}\n  got  ${got}`);
    });
  } catch (e) { console.log("FAIL whole batch:", (e as any).failed ?? e); }
  times.push(Date.now() - t);
  if (i + size < CASES.length) await new Promise(ok => setTimeout(ok, Number(process.env.LIVE_PAUSE_MS) || 15000)); // respects the per-minute limit
}
console.log(`\n${good}/${CASES.length} correct, slowest ruleset ${Math.max(...times)} ms`);
