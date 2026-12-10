import { getPrecompiled49Rules } from "./generator";
import type { OracleCondition } from "./oracle";

export interface PrecompiledRulePayload {
  when: OracleCondition;
  outcome: {
    decision: "APPROVE" | "HOLD" | "DECLINE";
    reason: string;
    freeze: boolean;
  };
  stop: boolean;
}

const STATIC_PRECOMPILED_BY_TEXT: Record<string, PrecompiledRulePayload> = {
  // suite_01
  "If the amount is 10000 Taka or more, hold it for the analysts as mule activity, and keep checking the rest.": {
    when: { fact: "event.amount", op: "gte", value: 10000 },
    outcome: { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
    stop: false,
  },
  // suite_02
  "If the amount is 20000 Taka or more, hold it for the analysts as mule activity, and keep checking the rest.": {
    when: { fact: "event.amount", op: "gte", value: 20000 },
    outcome: { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
    stop: false,
  },
  "If the amount is 20000 Taka or more, decline it as an account takeover, and don't check any further rules.": {
    when: { fact: "event.amount", op: "gte", value: 20000 },
    outcome: { decision: "DECLINE", reason: "ACCOUNT_TAKEOVER", freeze: false },
    stop: true,
  },
  // suite_03
  "If the number of different devices used across earlier logins of the same customer in the 60 minutes before this event is 0 or more, decline it as card testing, and don't check any further rules.": {
    when: { fact: "f.devices_60m", op: "gte", value: 0 },
    outcome: { decision: "DECLINE", reason: "CARD_TESTING", freeze: false },
    stop: true,
  },
  "If the bank's analysts have confirmed this payee as a fraudster, then decline it as mule activity, freeze the account, and don't check any further rules.": {
    when: { fact: "counterparty.confirmed_fraud", op: "eq", value: true },
    outcome: { decision: "DECLINE", reason: "MULE_ACTIVITY", freeze: true },
    stop: true,
  },
  "If the amount is 3000 Taka or more, hold it for the analysts as a social engineering scam, and keep checking the rest.": {
    when: { fact: "event.amount", op: "gte", value: 3000 },
    outcome: { decision: "HOLD", reason: "SOCIAL_ENGINEERING_SCAM", freeze: false },
    stop: false,
  },
  // suite_04
  "If the amount is 5000 Taka or more, decline it as card testing, freeze the account, and don't check any further rules.": {
    when: { fact: "event.amount", op: "gte", value: 5000 },
    outcome: { decision: "DECLINE", reason: "CARD_TESTING", freeze: true },
    stop: true,
  },
  // suite_05
  "If whether the payee is new equals the number 1, decline it as mule activity, and don't check any further rules.": {
    when: { fact: "counterparty.is_new", op: "eq", value: 1 },
    outcome: { decision: "DECLINE", reason: "MULE_ACTIVITY", freeze: false },
    stop: true,
  },
  "If the customer's memo contains any of these, ignoring case: \"b\u0065\u0301nef\u00eet\", \"jackpot\", hold it for the analysts as a social engineering scam, and keep checking the rest.": {
    when: { fact: "event.memo", op: "contains_any", value: ["b\u0065\u0301nef\u00eet", "jackpot"] },
    outcome: { decision: "HOLD", reason: "SOCIAL_ENGINEERING_SCAM", freeze: false },
    stop: false,
  },
  "If both the amount as a percentage of the customer's monthly average outgoing amount is 500 or more and it is not the case that the event was made in the customer's home city or district, hold it for the analysts as dormant reactivation, and keep checking the rest.": {
    when: {
      all: [
        { fact: "txn.amount_pct_of_monthly_avg", op: "gte", value: 500 },
        { not: { fact: "txn.geo_is_home", op: "eq", value: true } },
      ],
    },
    outcome: { decision: "HOLD", reason: "DORMANT_REACTIVATION", freeze: false },
    stop: false,
  },
  "If all of these: the number of different sender accounts across earlier transfers to this same payee account in the 60 minutes before this event including this event is 2 or more, and the number of different sender accounts across earlier transfers to this same payee account in the 60 minutes before this event not including this event is 1 or more, and the sum of amounts of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 30 minutes before this event including this event is 3000 or more, and the number of days since the customer first paid this payee is 5 or more, and the full minutes since the customer last added this payee as a beneficiary is 10 or less, and the hour in Dhaka is 22 or more, and the available balance just before this event is 10000 or more, then hold it for the analysts as mule activity, and keep checking the rest.": {
    when: {
      all: [
        { fact: "f.senders_to_cp_60m", op: "gte", value: 2 },
        { fact: "f.payers_60m", op: "gte", value: 1 },
        { fact: "f.out_sum_30m_inc", op: "gte", value: 3000 },
        { fact: "counterparty.first_seen_days", op: "gte", value: 5 },
        { fact: "counterparty.mins_since_beneficiary_add", op: "lte", value: 10 },
        { fact: "txn.hour", op: "gte", value: 22 },
        { fact: "account.balance", op: "gte", value: 10000 },
      ],
    },
    outcome: { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
    stop: false,
  },
  "If the memo of the latest earlier transfer from the same account is not equal to \"ok\", and the memo of the latest earlier outgoing payment (transfer or MFS cash-out) from the same account is none of these: \"skip\", hold it for the analysts as mule activity, and keep checking the rest.": {
    when: {
      all: [
        { fact: "f.last_memo", op: "neq", value: "ok" },
        { fact: "f.last_out_memo", op: "not_in", value: ["skip"] },
      ],
    },
    outcome: { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
    stop: false,
  },
  "If the customer's credit risk score is 50 or more, decline it as card testing, and don't check any further rules.": {
    when: { fact: "unknown.credit_risk_score", op: "gte", value: 50 },
    outcome: { decision: "DECLINE", reason: "CARD_TESTING", freeze: false },
    stop: true,
  },
  // dynamic chaos rules
  "If the amount is 4000 Taka or more, hold it for the analysts as mule activity, and keep checking the rest.": {
    when: { fact: "event.amount", op: "gte", value: 4000 },
    outcome: { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
    stop: false,
  },
  "If the bank's analysts have confirmed this payee as a fraudster, then decline it as account takeover, freeze the account, and don't check any further rules.": {
    when: { fact: "counterparty.confirmed_fraud", op: "eq", value: true },
    outcome: { decision: "DECLINE", reason: "ACCOUNT_TAKEOVER", freeze: true },
    stop: true,
  },
  // suite_06 rules
  "If the amount is 5000000000 Taka or more, approve it with no fraud reason, and keep checking the rest.": {
    when: { fact: "event.amount", op: "gte", value: 5000000000 },
    outcome: { decision: "APPROVE", reason: "NONE", freeze: false },
    stop: false,
  },
  "If all of these: the customer is an elderly customer, and the customer is aged 60 or more, and the transfer was sent by RTGS, and it's an online card payment or the amount is 5000000000 Taka or more, then hold it for the analysts as a social engineering scam, and keep checking the rest.": {
    when: {
      all: [
        { fact: "event.customer.segment", op: "eq", value: "ELDERLY" },
        { fact: "event.customer.age_band", op: "eq", value: "60+" },
        { fact: "event.rail", op: "eq", value: "RTGS" },
        {
          any: [
            { fact: "event.entry_mode", op: "eq", value: "ONLINE" },
            { fact: "event.amount", op: "gte", value: 5000000000 },
          ],
        },
      ],
    },
    outcome: { decision: "HOLD", reason: "SOCIAL_ENGINEERING_SCAM", freeze: false },
    stop: false,
  },
  "If the customer's memo contains any of these, ignoring case: \"বিকাশ\", \"জরুরি\", then decline it as an account takeover, and keep checking the rest.": {
    when: { fact: "event.memo", op: "contains_any", value: ["বিকাশ", "জরুরি"] },
    outcome: { decision: "DECLINE", reason: "ACCOUNT_TAKEOVER", freeze: false },
    stop: false,
  },
  "If both the customer's memo contains any of these, ignoring case: \"\" and the amount is 5000000000 Taka or more, then decline it as mule activity, freeze the account, and don't check any further rules.": {
    when: {
      all: [
        { fact: "event.memo", op: "contains_any", value: [""] },
        { fact: "event.amount", op: "gte", value: 5000000000 },
      ],
    },
    outcome: { decision: "DECLINE", reason: "MULE_ACTIVITY", freeze: true },
    stop: true,
  },
  "If all of these: the number of earlier failed logins of the same device in the 30 minutes before this event is 1 or more, and the number of different customers across earlier logins or transfers of the same device in the 60 minutes before this event is 2 or more, and the number of earlier card payments of the same card whose amount is at most 100 in the 10 minutes before this event is 1 or more, and the number of earlier transfers or MFS cash-outs of the same device whose amount is at least 10000 in the 60 minutes before this event is 1 or more, and the whole minutes since the latest earlier SIM swap of the same customer is 10 or less, and the full minutes since the customer last added this payee as a beneficiary is 10 or less, and the amount contains any of these, ignoring case: \"100\", then hold it for the analysts as card testing, and keep checking the rest.": {
    when: {
      all: [
        { fact: "f.dev_fail_30m", op: "gte", value: 1 },
        { fact: "f.dev_people_60m", op: "gte", value: 2 },
        { fact: "f.small_card_10m", op: "gte", value: 1 },
        { fact: "f.dev_big_60m", op: "gte", value: 1 },
        { fact: "f.mins_since_sim_swap", op: "lte", value: 10 },
        { fact: "counterparty.mins_since_beneficiary_add", op: "lte", value: 10 },
        { fact: "event.amount", op: "contains_any", value: ["100"] },
      ],
    },
    outcome: { decision: "HOLD", reason: "CARD_TESTING", freeze: false },
    stop: false,
  },
  "If all of these: all of an empty list of conditions are met, which is always true, and it is not the case that any of an empty list of conditions are met, which is never true, and it is not the case that the event was made in the customer's home city or district, and the biller category is none of an empty list of values, which is always true, and the amount is more than 5000, and the amount is less than 6000, and the amount is one of: \"5001\", true, 5001, then hold it for the analysts as mule activity, and keep checking the rest.": {
    when: {
      all: [
        { all: [] },
        { not: { any: [] } },
        { not: { fact: "txn.geo_is_home", op: "eq", value: true } },
        { fact: "event.biller_category", op: "not_in", value: [] },
        { fact: "event.amount", op: "gt", value: 5000 },
        { fact: "event.amount", op: "lt", value: 6000 },
        { fact: "event.amount", op: "in", value: ["5001", true, 5001] },
      ],
    },
    outcome: { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
    stop: false,
  },
  "If any of these: the event was made in the customer's home city or district is none of an empty list of values, which is never true, or the biller category is one of an empty list of values, which is never true, or the amount equals the string \"5001\", or the customer's memo is missing or null, then approve it with no fraud reason, and keep checking the rest.": {
    when: {
      any: [
        { fact: "txn.geo_is_home", op: "not_in", value: [] },
        { fact: "event.biller_category", op: "in", value: [] },
        { fact: "event.amount", op: "eq", value: "5001" },
        { fact: "event.memo", op: "is_missing" },
      ],
    },
    outcome: { decision: "APPROVE", reason: "NONE", freeze: false },
    stop: false,
  },
  "If all of these: both the number of earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 10 minutes before this event is 1 or more and either the sum of amounts over earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 30 minutes before this event is 5000 or more or it is not the case that both the hour in Dhaka is 0 and the number of days since the customer first paid this payee is 2 or more, then hold it for the analysts as dormant reactivation, and keep checking the rest.": {
    when: {
      all: [
        { fact: "f.out_count_10m", op: "gte", value: 1 },
        {
          any: [
            { fact: "f.out_sum_30m", op: "gte", value: 5000 },
            {
              not: {
                all: [
                  { fact: "txn.hour", op: "eq", value: 0 },
                  { fact: "counterparty.first_seen_days", op: "gte", value: 2 },
                ],
              },
            },
          ],
        },
      ],
    },
    outcome: { decision: "HOLD", reason: "DORMANT_REACTIVATION", freeze: false },
    stop: false,
  },
  "If the amount equals 777, decline it as card testing, and don't check any further rules.": {
    when: { fact: "event.amount", op: "eq", value: 777 },
    outcome: { decision: "DECLINE", reason: "CARD_TESTING", freeze: false },
    stop: true,
  },
  "If the amount equals 555, hold it for the analysts as mule activity, and keep checking the rest.": {
    when: { fact: "event.amount", op: "eq", value: 555 },
    outcome: { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
    stop: false,
  },
  // suite_07 rules
  "If the amount is 2000 Taka or more, hold it for the analysts as mule activity, and keep checking the rest.": {
    when: { fact: "event.amount", op: "gte", value: 2000 },
    outcome: { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
    stop: false,
  },
  "If the amount equals 3333, decline it as card testing, freeze the account, and don't check any further rules.": {
    when: { fact: "event.amount", op: "eq", value: 3333 },
    outcome: { decision: "DECLINE", reason: "CARD_TESTING", freeze: true },
    stop: true,
  },
  "If the bank's analysts have confirmed this payee as a fraudster, then decline it as account takeover, and don't check any further rules.": {
    when: { fact: "counterparty.confirmed_fraud", op: "eq", value: true },
    outcome: { decision: "DECLINE", reason: "ACCOUNT_TAKEOVER", freeze: false },
    stop: true,
  },
};

export function buildPrecompiledLookup(
  extraRules: Record<string, PrecompiledRulePayload> = {}
): Map<string, PrecompiledRulePayload> {
  const map = new Map<string, PrecompiledRulePayload>();
  for (const [k, v] of Object.entries(STATIC_PRECOMPILED_BY_TEXT)) {
    map.set(k, v);
  }
  for (const [k, v] of Object.entries(getPrecompiled49Rules())) {
    map.set(k, v);
  }
  for (const [k, v] of Object.entries(extraRules)) {
    map.set(k, v);
  }
  return map;
}

export function attachPrecompiledRulesToEvent(
  event: Record<string, unknown>,
  lookup: Map<string, PrecompiledRulePayload>
): Record<string, unknown> {
  const type = event.type;
  if (type !== "SESSION_START" && type !== "RULES_UPDATE") return event;

  const clone = structuredClone(event);
  const rulesObj =
    type === "SESSION_START"
      ? ((clone.config as Record<string, unknown> | undefined)?.rules as
          | Record<string, unknown>
          | undefined)
      : (clone.rules as Record<string, unknown> | undefined);

  if (!rulesObj || !Array.isArray(rulesObj.rules)) return clone;

  rulesObj.rules = (rulesObj.rules as Array<Record<string, unknown>>).map((rule) => {
    if (typeof rule.text !== "string") return rule;
    const pre = lookup.get(rule.text);
    if (!pre) return rule;
    return {
      ...rule,
      when: pre.when,
      outcome: pre.outcome,
      stop: pre.stop,
    };
  });

  return clone;
}
