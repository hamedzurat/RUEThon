import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import night0 from "../BYTECITY_AIHackathon_RUET_CSEFEST_2K27/problem_set/Night_Watch_Night_0.json";
import {
  parseEnglishRule,
  parserRuleCompiler,
} from "../src/compiler/parser-compiler";

function parseRule(text: string, id = "R-TEST") {
  return parseEnglishRule({ id, priority: 10, enabled: true, text });
}

describe("In-Worker deterministic English rule parser", () => {
  it("compiles Night 0 R-1 and R-2 rules to exact ASTs from RL §1.7 without hardcoded lookup", () => {
    const r1Rule = night0.deliveries[0].event.config?.rules.rules[0];
    const r2Rules = night0.deliveries[4].event.rules?.rules;
    expect(r1Rule).toBeDefined();
    expect(r2Rules).toBeDefined();
    if (!r1Rule || !r2Rules) return;

    const expectedAto02When = {
      all: [
        { fact: "f.mins_since_sim_swap", op: "lte", value: 60 },
        { fact: "counterparty.is_new", op: "eq", value: true },
        {
          any: [
            { fact: "event.amount", op: "gte", value: 50000 },
            { fact: "f.out_count_10m", op: "gte", value: 1 },
          ],
        },
      ],
    };

    const p1 = parseRule(r1Rule.text, r1Rule.id);
    expect(p1.ok).toBe(true);
    if (p1.ok) {
      expect(p1.compiled.when).toEqual(expectedAto02When);
      expect(p1.compiled.outcome).toEqual({
        decision: "DECLINE",
        reason: "ACCOUNT_TAKEOVER",
        freeze: true,
      });
      expect(p1.compiled.stop).toBe(true);
    }

    const p2a = parseRule(r2Rules[0].text, r2Rules[0].id);
    expect(p2a.ok).toBe(true);
    if (p2a.ok) {
      expect(p2a.compiled.when).toEqual(expectedAto02When);
      expect(p2a.compiled.outcome).toEqual({
        decision: "DECLINE",
        reason: "ACCOUNT_TAKEOVER",
        freeze: true,
      });
      expect(p2a.compiled.stop).toBe(true);
    }

    const p2b = parseRule(r2Rules[1].text, r2Rules[1].id);
    expect(p2b.ok).toBe(true);
    if (p2b.ok) {
      expect(p2b.compiled.when).toEqual({
        all: [
          { fact: "f.failed_logins_45m", op: "gte", value: 2 },
          { fact: "f.mins_since_sim_swap", op: "lte", value: 60 },
        ],
      });
      expect(p2b.compiled.outcome).toEqual({
        decision: "HOLD",
        reason: "ACCOUNT_TAKEOVER",
        freeze: false,
      });
      expect(p2b.compiled.stop).toBe(false);
    }
  });

  it("handles quoted strings containing boolean/outcome words, Bangla, and explicit types", () => {
    const res = parseRule(
      'If both the memo contains any of these, ignoring case: "decline and hold", "ক্যাশ", "" and the customer\'s payee is new equals the number 1, then approve it with no fraud reason, and keep checking the rest.',
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.compiled.when).toEqual({
        all: [
          {
            fact: "event.memo",
            op: "contains_any",
            value: ["decline and hold", "ক্যাশ", ""],
          },
          { fact: "counterparty.is_new", op: "eq", value: 1 },
        ],
      });
      expect(res.compiled.outcome).toEqual({
        decision: "APPROVE",
        reason: "NONE",
        freeze: false,
      });
      expect(res.compiled.stop).toBe(false);
    }

    const strType = parseRule(
      'If the amount equals the string "7000", then decline it as card testing, and don\'t check any further rules.',
    );
    expect(strType.ok).toBe(true);
    if (strType.ok) {
      expect(strType.compiled.when).toEqual({
        fact: "event.amount",
        op: "eq",
        value: "7000",
      });
    }
  });

  it("parses deep nested grouping (both/either/colon-lists/not) and empty lists", () => {
    const nested = parseRule(
      'Hold it for the analysts as mule activity when all of these: it is not the case that both the merchant\'s country is one of "BD", "SG" and the entry mode is POS, either the customer is elderly or the customer is aged 60 or more, and the amount is more than 10000. Keep checking the rest.',
    );
    expect(nested.ok).toBe(true);
    if (nested.ok) {
      expect(nested.compiled.when).toEqual({
        all: [
          {
            not: {
              all: [
                {
                  fact: "event.merchant.country",
                  op: "in",
                  value: ["BD", "SG"],
                },
                { fact: "event.entry_mode", op: "eq", value: "POS" },
              ],
            },
          },
          {
            any: [
              { fact: "event.customer.segment", op: "eq", value: "ELDERLY" },
              { fact: "event.customer.age_band", op: "eq", value: "60+" },
            ],
          },
          { fact: "event.amount", op: "gt", value: 10000 },
        ],
      });
      expect(nested.compiled.outcome).toEqual({
        decision: "HOLD",
        reason: "MULE_ACTIVITY",
        freeze: false,
      });
      expect(nested.compiled.stop).toBe(false);
    }

    const emptyRes = parseRule(
      "If any one of these: all of an empty list of conditions are met, which is always true, or the merchant's country is none of an empty list of values, which is never true, then approve it with no fraud reason, and keep checking the rest.",
    );
    expect(emptyRes.ok).toBe(true);
    if (emptyRes.ok) {
      expect(emptyRes.compiled.when).toEqual({
        any: [
          { all: [] },
          { fact: "event.merchant.country", op: "not_in", value: [] },
        ],
      });
    }
  });

  it("correctly scopes leading 'it is not the case that' over a single leaf before ', and'", () => {
    const res = parseRule(
      'If it is not the case that the customer\'s usual city or district equals "Dhaka", and the transfer rail is something other than INTERNAL, then hold it for the analysts as social engineering scam, and keep checking the rest.',
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.compiled.when).toEqual({
        all: [
          {
            not: {
              fact: "event.customer.home_geo",
              op: "eq",
              value: "Dhaka",
            },
          },
          { fact: "event.rail", op: "neq", value: "INTERNAL" },
        ],
      });
      expect(res.compiled.outcome.reason).toBe("SOCIAL_ENGINEERING_SCAM");
    }
  });

  it("disambiguates all look-alike features accurately across windows, keys, and inclusivity", () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      [
        "If the number of earlier MFS cash-outs of the same customer in the 60 minutes before this event is 3 or more, then hold it for the analysts as dormant reactivation, and keep checking the rest.",
        { fact: "f.cash_count_60m", op: "gte", value: 3 },
      ],
      [
        "If the number of earlier MFS cash-outs of the same account in the 10 minutes before this event is at least 2, then hold it for the analysts as dormant reactivation, and keep checking the rest.",
        { fact: "f.cashouts_10m", op: "gte", value: 2 },
      ],
      [
        "If the largest amount among earlier MFS cash-outs of the same account in the 45 minutes before this event is more than 20000, then hold it for the analysts as mule activity, and keep checking the rest.",
        { fact: "f.cash_max_45m", op: "gt", value: 20000 },
      ],
      [
        "If the number of different MFS agents among earlier MFS cash-outs of the same account in the 90 minutes before this event (the current event also counts) is 3 or more, then decline it as mule activity, and don't check any further rules.",
        { fact: "f.agents_90m", op: "gte", value: 3 },
      ],
      [
        "If the number of earlier failed logins of the same device in the 30 minutes before this event is 4 or more, then hold it for the analysts as account takeover, and keep checking the rest.",
        { fact: "f.dev_fail_30m", op: "gte", value: 4 },
      ],
      [
        "If the number of earlier failed logins of the same customer in the 25 minutes before this event is 3 or more, then hold it for the analysts as account takeover, and keep checking the rest.",
        { fact: "f.failed_25m", op: "gte", value: 3 },
      ],
      [
        "If the sum of amounts over earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 30 minutes before this event (including this one) is 40000 Taka or more, then hold it for the analysts as mule activity, and keep checking the rest.",
        { fact: "f.out_sum_30m_inc", op: "gte", value: 40000 },
      ],
      [
        "If the sum of amounts over earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 30 minutes before this event is 40000 Taka or more, then hold it for the analysts as mule activity, and keep checking the rest.",
        { fact: "f.out_sum_30m", op: "gte", value: 40000 },
      ],
      [
        "If the number of different sender accounts among earlier transfers to the same payee in the 60 minutes before this event is 3 or more, then hold it for the analysts as mule activity, and keep checking the rest.",
        { fact: "f.payers_60m", op: "gte", value: 3 },
      ],
      [
        "If the number of different sender accounts among earlier transfers to the same payee in the 60 minutes before this event, and the current event also counts, is 3 or more, then hold it for the analysts as mule activity, and keep checking the rest.",
        { fact: "f.senders_to_cp_60m", op: "gte", value: 3 },
      ],
      [
        "If the largest amount among earlier card payments of the same card in the 120 minutes before this event (including this one) is 25000 or more, then decline it as card testing, and don't check any further rules.",
        { fact: "f.card_max_120m", op: "gte", value: 25000 },
      ],
      [
        "If the number of earlier card payments of the same card whose amount is at most 100 in the 10 minutes before this event is 4 or more, then decline it as card testing, and don't check any further rules.",
        { fact: "f.small_card_10m", op: "gte", value: 4 },
      ],
      [
        "If the number of earlier transfers or MFS cash-outs of the same device whose amount is at least 10000 in the 60 minutes before this event is 2 or more, then hold it for the analysts as mule activity, and keep checking the rest.",
        { fact: "f.dev_big_60m", op: "gte", value: 2 },
      ],
      [
        "If the memo of the latest earlier transfer of the same account is missing or null, then approve it with no fraud reason, and keep checking the rest.",
        { fact: "f.last_memo", op: "is_missing" },
      ],
      [
        'If the memo of the latest earlier transfer or MFS cash-out of the same account contains any of these, ignoring case: "urgent", then hold it for the analysts as social engineering scam, and keep checking the rest.',
        { fact: "f.last_out_memo", op: "contains_any", value: ["urgent"] },
      ],
      [
        "If the new device from the customer's latest earlier device change is missing or null, then approve it with no fraud reason, and keep checking the rest.",
        { fact: "f.new_device", op: "is_missing" },
      ],
      [
        "If full minutes since the customer last added this payee as a beneficiary is 30 minutes or less, then hold it for the analysts as account takeover, and keep checking the rest.",
        {
          fact: "counterparty.mins_since_beneficiary_add",
          op: "lte",
          value: 30,
        },
      ],
      [
        "If the sum of amounts over earlier transfers of the same account whose first-seen date is missing or null in the 90 minutes before this event is 50000 or more, then decline it as mule activity, and don't check any further rules.",
        { fact: "f.out_new_sum_90m", op: "gte", value: 50000 },
      ],
    ];

    for (const [text, expectedWhen] of cases) {
      const parsed = parseRule(text);
      expect(parsed.ok, `Failed to parse: ${text}`).toBe(true);
      if (parsed.ok) {
        expect(parsed.compiled.when, `Mismatch on: ${text}`).toEqual(
          expectedWhen,
        );
      }
    }
  });

  it("maps undefined metrics and unlisted windows to unknown.* instead of guessing nearest keywords", () => {
    const unlistedWindow = parseRule(
      "If the number of earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 40 minutes before this event is 3 or more, then hold it for the analysts as mule activity, and keep checking the rest.",
    );
    expect(unlistedWindow.ok).toBe(true);
    if (unlistedWindow.ok) {
      const leaf = unlistedWindow.compiled.when as { fact: string };
      expect(leaf.fact.startsWith("unknown.")).toBe(true);
    }

    const unknownMetric = parseRule(
      "If the external risk score is 85 or more, then decline it as card testing, and don't check any further rules.",
    );
    expect(unknownMetric.ok).toBe(true);
    if (unknownMetric.ok) {
      expect(unknownMetric.compiled.when).toEqual({
        fact: "unknown.the_external_risk_score",
        op: "gte",
        value: 85,
      });
    }
  });

  it("fails cleanly (422 trigger) on unparseable ruleset text", async () => {
    const res = await parserRuleCompiler.compileRuleset(
      {
        version: "R-BAD",
        default: { decision: "APPROVE", reason: "NONE" },
        rules: [
          {
            id: "R-BROKEN",
            priority: 1,
            enabled: true,
            text: "__FAIL_COMPILE__",
          },
        ],
      },
      env,
    );
    expect(res.ok).toBe(false);
  });

  it("passes all 12 audit probe edge cases accurately", () => {
    // 1. Explicit `is false` booleans never collapse to implicit `eq true`
    const boolCases: Array<[string, Record<string, unknown>]> = [
      [
        "If whether the payee is new is false, then approve it with no fraud reason, and keep checking the rest.",
        { fact: "counterparty.is_new", op: "eq", value: false },
      ],
      [
        "If whether the login worked is false, then approve it with no fraud reason, and keep checking the rest.",
        { fact: "event.success", op: "eq", value: false },
      ],
      [
        "If whether geo is home is false, then approve it with no fraud reason, and keep checking the rest.",
        { fact: "txn.geo_is_home", op: "eq", value: false },
      ],
      [
        "If confirmed fraud is false, then approve it with no fraud reason, and keep checking the rest.",
        { fact: "counterparty.confirmed_fraud", op: "eq", value: false },
      ],
    ];
    for (const [text, expected] of boolCases) {
      const res = parseRule(text);
      expect(res.ok, text).toBe(true);
      if (res.ok) expect(res.compiled.when).toEqual(expected);
    }

    // 2. Non-table metrics & sub-attributes go to `unknown.*`; account age days still maps properly
    for (const text of [
      "If the merchant's risk score is 80 or more, then hold it for the analysts as card testing, and keep checking the rest.",
      "If the payee account's age is 10 or less, then hold it for the analysts as mule activity, and keep checking the rest.",
      "If the amount of the latest earlier transfer is 5000 or more, then hold it for the analysts as mule activity, and keep checking the rest.",
      "If 80 percent of the available balance is 5000 or more, then hold it for the analysts as mule activity, and keep checking the rest.",
      "If the event's amount is more than 80 percent of the available balance, then hold it for the analysts as mule activity, and keep checking the rest.",
    ]) {
      const res = parseRule(text);
      expect(res.ok, text).toBe(true);
      if (res.ok) {
        const leaf = res.compiled.when as { fact: string };
        expect(
          leaf.fact.startsWith("unknown."),
          `${text} -> ${leaf.fact}`,
        ).toBe(true);
      }
    }
    const accAge = parseRule(
      "If the account was opened 30 days ago or less, then hold it for the analysts as dormant reactivation, and keep checking the rest.",
    );
    expect(accAge.ok).toBe(true);
    if (accAge.ok) {
      expect(accAge.compiled.when).toEqual({
        fact: "event.customer.account_age_days",
        op: "lte",
        value: 30,
      });
    }

    // 3. Mismatched group keys ("by the same customer" on outgoing / card features) -> `unknown.*`
    for (const text of [
      "If the number of earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) by the same customer in the 30 minutes before this event is 3 or more, then hold it for the analysts as mule activity, and keep checking the rest.",
      "If the number of earlier card payments by the same customer in the 10 minutes before this event is 3 or more, then hold it for the analysts as card testing, and keep checking the rest.",
    ]) {
      const res = parseRule(text);
      expect(res.ok, text).toBe(true);
      if (res.ok) {
        const leaf = res.compiled.when as { fact: string };
        expect(leaf.fact.startsWith("unknown.")).toBe(true);
      }
    }

    // 4. `f.dev_big_60m` keeps outer count threshold (`3`) instead of inline `10000`
    const devBig = parseRule(
      "If the number of earlier transfers or MFS cash-outs of 10000 Taka or more from this device in the 60 minutes before this event is 3 or more, then hold it for the analysts as mule activity, and keep checking the rest.",
    );
    expect(devBig.ok).toBe(true);
    if (devBig.ok) {
      expect(devBig.compiled.when).toEqual({
        fact: "f.dev_big_60m",
        op: "gte",
        value: 3,
      });
    }

    // 5. Value lists with age bands (`60+`, `18-25`), multi-word event types & customer segments
    const listCases: Array<[string, Record<string, unknown>]> = [
      [
        "If the customer's age band is one of 18-25 or 26-35, then hold it for the analysts as social engineering scam, and keep checking the rest.",
        {
          fact: "event.customer.age_band",
          op: "in",
          value: ["18-25", "26-35"],
        },
      ],
      [
        "If the customer's age band is one of 46-59 or 60+, then hold it for the analysts as social engineering scam, and keep checking the rest.",
        { fact: "event.customer.age_band", op: "in", value: ["46-59", "60+"] },
      ],
      [
        "If the event type is one of SIM swap or password reset, then hold it for the analysts as account takeover, and keep checking the rest.",
        { fact: "event.type", op: "in", value: ["SIM_SWAP", "PASSWORD_RESET"] },
      ],
      [
        "If the customer's segment is one of elderly customers or students, then hold it for the analysts as social engineering scam, and keep checking the rest.",
        {
          fact: "event.customer.segment",
          op: "in",
          value: ["ELDERLY", "STUDENT"],
        },
      ],
    ];
    for (const [text, expected] of listCases) {
      const res = parseRule(text);
      expect(res.ok, text).toBe(true);
      if (res.ok) expect(res.compiled.when).toEqual(expected);
    }

    // 6. Rightmost `is` beats embedded relative clause `is`
    const refSeq = parseRule(
      "If the seq of the earlier event the verdict is about is 5, then approve it with no fraud reason, and keep checking the rest.",
    );
    expect(refSeq.ok).toBe(true);
    if (refSeq.ok) {
      expect(refSeq.compiled.when).toEqual({
        fact: "event.ref_seq",
        op: "eq",
        value: 5,
      });
    }

    // 7. Plain meanings (`salary was paid by`, `remittance came from`, `event was made in`, `the number -5`, undefined boolean)
    const plainCases: Array<[string, Record<string, unknown>]> = [
      [
        'If who the salary was paid by equals "Acme Ltd", then approve it with no fraud reason, and keep checking the rest.',
        { fact: "event.source", op: "eq", value: "Acme Ltd" },
      ],
      [
        'If the country the remittance came from equals "SG", then approve it with no fraud reason, and keep checking the rest.',
        { fact: "event.source_country", op: "eq", value: "SG" },
      ],
      [
        'If the city the event was made in is "Dhaka", then approve it with no fraud reason, and keep checking the rest.',
        { fact: "event.geo", op: "eq", value: "Dhaka" },
      ],
      [
        "If the event's amount is at least the number -5, then approve it with no fraud reason, and keep checking the rest.",
        { fact: "event.amount", op: "gte", value: -5 },
      ],
      [
        "If the payee is on the watchlist, then decline it as mule activity, and don't check any further rules.",
        {
          fact: "unknown.the_payee_is_on_the_watchlist",
          op: "eq",
          value: true,
        },
      ],
    ];
    for (const [text, expected] of plainCases) {
      const res = parseRule(text);
      expect(res.ok, text).toBe(true);
      if (res.ok) expect(res.compiled.when).toEqual(expected);
    }

    // 8 & 9 & 10 & 11. Descriptive conjunctions, empty list `one of`, inclusivity variants, missing feature phrases
    const advCases: Array<[string, Record<string, unknown>]> = [
      [
        "If the number of different customers who logged in or transferred from this device in the 60 minutes before this event is 3 or more, then hold it for the analysts as mule activity, and keep checking the rest.",
        { fact: "f.dev_people_60m", op: "gte", value: 3 },
      ],
      [
        "If the total amount across earlier transfers and logins by the same customer in the 60 minutes before this event is 50000 or more, then decline it as account takeover, and don't check any further rules.",
        { fact: "f.cust_amt_60m", op: "gte", value: 50000 },
      ],
      [
        "If the sum of amounts over earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 30 minutes before this event, with this one not counted, is 40000 or more, then hold it for the analysts as mule activity, and keep checking the rest.",
        { fact: "f.out_sum_30m", op: "gte", value: 40000 },
      ],
      [
        "If one of an empty list of conditions, then approve it with no fraud reason, and keep checking the rest.",
        { any: [] },
      ],
      [
        "If the sum of amounts over earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 30 minutes before this event, counting this one too, is 40000 or more, then hold it for the analysts as mule activity, and keep checking the rest.",
        { fact: "f.out_sum_30m_inc", op: "gte", value: 40000 },
      ],
      [
        "If the sum of amounts over earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 30 minutes before this event (this one included) is 40000 or more, then hold it for the analysts as mule activity, and keep checking the rest.",
        { fact: "f.out_sum_30m_inc", op: "gte", value: 40000 },
      ],
      [
        "If the number of different devices this customer logged in from in the 60 minutes before this event is 3 or more, then hold it for the analysts as account takeover, and keep checking the rest.",
        { fact: "f.devices_60m", op: "gte", value: 3 },
      ],
      [
        "If the number of different sender accounts among earlier transfers to this payee in the 30 minutes before this event (this one included) is 3 or more, then hold it for the analysts as mule activity, and keep checking the rest.",
        { fact: "f.cp_senders_30m", op: "gte", value: 3 },
      ],
      [
        "If full minutes since the customer last logged in successfully is 5 or less, then hold it for the analysts as account takeover, and keep checking the rest.",
        { fact: "f.mins_since_login", op: "lte", value: 5 },
      ],
    ];
    for (const [text, expected] of advCases) {
      const res = parseRule(text);
      expect(res.ok, text).toBe(true);
      if (res.ok) expect(res.compiled.when).toEqual(expected);
    }

    // 12. `. In that case ...` and reason-first outcomes (both outcome-last and outcome-first)
    for (const text of [
      "The customer's age band is 60+. In that case hold it for the analysts as social engineering scam, and keep checking the rest.",
      "If the customer's age band is 60+, then as social engineering scam, hold it for the analysts, and keep checking the rest.",
    ]) {
      const res = parseRule(text);
      expect(res.ok, text).toBe(true);
      if (res.ok) {
        expect(res.compiled.when).toEqual({
          fact: "event.customer.age_band",
          op: "eq",
          value: "60+",
        });
        expect(res.compiled.outcome).toEqual({
          decision: "HOLD",
          reason: "SOCIAL_ENGINEERING_SCAM",
          freeze: false,
        });
        expect(res.compiled.stop).toBe(false);
      }
    }
    const reasonFirstOutcomeFirst = parseRule(
      "As an account takeover, decline it when the login failed, and don't check any further rules.",
    );
    expect(reasonFirstOutcomeFirst.ok).toBe(true);
    if (reasonFirstOutcomeFirst.ok) {
      expect(reasonFirstOutcomeFirst.compiled.outcome).toEqual({
        decision: "DECLINE",
        reason: "ACCOUNT_TAKEOVER",
        freeze: false,
      });
      expect(reasonFirstOutcomeFirst.compiled.stop).toBe(true);
    }

    // 13. Direct verb-preposition eq/in, exact `ago` durations, and `first_seen_days`
    const verbAndAgoCases: Array<[string, Record<string, unknown>]> = [
      [
        'If the salary was paid by "Evil Corp", then hold it for the analysts as mule activity, and keep checking the rest.',
        { fact: "event.source", op: "eq", value: "Evil Corp" },
      ],
      [
        'If the remittance came from "SG", then hold it for the analysts as mule activity, and keep checking the rest.',
        { fact: "event.source_country", op: "eq", value: "SG" },
      ],
      [
        'If the event was made in "Dhaka", then approve it with no fraud reason, and keep checking the rest.',
        { fact: "event.geo", op: "eq", value: "Dhaka" },
      ],
      [
        'If the merchant sells "CRYPTO", then decline it as card testing, and don\'t check any further rules.',
        { fact: "event.merchant.category", op: "eq", value: "CRYPTO" },
      ],
      [
        'If the salary was paid by one of "Acme" or "Globex", then approve it with no fraud reason, and keep checking the rest.',
        { fact: "event.source", op: "in", value: ["Acme", "Globex"] },
      ],
      [
        'If the remittance came from one of "SG" or "AE", then approve it with no fraud reason, and keep checking the rest.',
        { fact: "event.source_country", op: "in", value: ["SG", "AE"] },
      ],
      [
        'If the event was made in one of "Dhaka" or "Chattogram", then approve it with no fraud reason, and keep checking the rest.',
        { fact: "event.geo", op: "in", value: ["Dhaka", "Chattogram"] },
      ],
      [
        "If the account was opened 30 days ago, then hold it for the analysts as dormant reactivation, and keep checking the rest.",
        { fact: "event.customer.account_age_days", op: "eq", value: 30 },
      ],
      [
        "If the customer's SIM was swapped 15 minutes ago, then hold it for the analysts as account takeover, and keep checking the rest.",
        { fact: "f.mins_since_sim_swap", op: "eq", value: 15 },
      ],
      [
        "If the customer first paid this payee 10 days ago or less, then hold it for the analysts as social engineering scam, and keep checking the rest.",
        { fact: "counterparty.first_seen_days", op: "lte", value: 10 },
      ],
    ];
    for (const [text, expected] of verbAndAgoCases) {
      const res = parseRule(text);
      expect(res.ok, text).toBe(true);
      if (res.ok) expect(res.compiled.when).toEqual(expected);
    }
  });

  it("passes all re-check v2 adversarial probes (findings 1-13)", () => {
    const checkWhen = (probe: string, expectedWhen: unknown) => {
      const ruleText = `If ${probe}, then hold it for the analysts as mule activity, and keep checking the rest.`;
      const res = parseRule(ruleText);
      expect(res.ok, `Failed: ${ruleText}`).toBe(true);
      if (res.ok) expect(res.compiled.when, probe).toEqual(expectedWhen);
    };

    const checkUnknown = (probe: string) => {
      const ruleText = `If ${probe}, then hold it for the analysts as mule activity, and keep checking the rest.`;
      const res = parseRule(ruleText);
      expect(res.ok, `Failed: ${ruleText}`).toBe(true);
      if (res.ok) {
        const leaf = res.compiled.when as { fact: string };
        expect(
          leaf.fact.startsWith("unknown."),
          `${probe} -> ${leaf.fact}`,
        ).toBe(true);
      }
    };

    // 1. Critical: `no more than N` compiles to lte (longest match beats inner `more than`)
    checkWhen("the amount is no more than 50000 Taka", {
      fact: "event.amount",
      op: "lte",
      value: 50000,
    });

    // 2. Critical: `not counting` / `without counting` never trigger inclusive features
    checkWhen(
      "the total amount of outgoing payments (transfers, MFS cash-outs, card payments, or bill payments) from this account in the 30 minutes before this one, not counting this one, is at least 5",
      { fact: "f.out_sum_30m", op: "gte", value: 5 },
    );
    checkWhen(
      "the total amount of outgoing payments (transfers, MFS cash-outs, card payments, or bill payments) from this account in the 30 minutes before this one, without counting this one, is at least 5",
      { fact: "f.out_sum_30m", op: "gte", value: 5 },
    );
    checkWhen(
      "the number of different accounts that sent a transfer to this payee in the 60 minutes before this one, not counting this one, is at least 5",
      { fact: "f.payers_60m", op: "gte", value: 5 },
    );

    // 3. Critical: device-change recency maps to `f.mins_since_device_change`
    checkWhen(
      "the customer's latest device change was 30 minutes ago or less",
      {
        fact: "f.mins_since_device_change",
        op: "lte",
        value: 30,
      },
    );
    checkWhen("the customer last changed devices 30 minutes ago or less", {
      fact: "f.mins_since_device_change",
      op: "lte",
      value: 30,
    });

    // 4. Critical: outcome-first with stop clause and no comma
    const noCommaHold = parseRule(
      "Hold it as mule activity when the amount is at least 5 and keep checking the rest.",
    );
    expect(noCommaHold.ok).toBe(true);
    if (noCommaHold.ok) {
      expect(noCommaHold.compiled.outcome).toEqual({
        decision: "HOLD",
        reason: "MULE_ACTIVITY",
        freeze: false,
      });
      expect(noCommaHold.compiled.stop).toBe(false);
    }
    const noCommaDecline = parseRule(
      "Decline it as card testing when the amount is at least 5 and don't check any further rules.",
    );
    expect(noCommaDecline.ok).toBe(true);
    if (noCommaDecline.ok) {
      expect(noCommaDecline.compiled.outcome).toEqual({
        decision: "DECLINE",
        reason: "CARD_TESTING",
        freeze: false,
      });
      expect(noCommaDecline.compiled.stop).toBe(true);
    }

    // 5. High: negated phrasing preserves negation
    checkWhen("the payee is not a new payee", {
      fact: "counterparty.is_new",
      op: "eq",
      value: false,
    });
    checkWhen("the payee has not been confirmed as a fraudster", {
      fact: "counterparty.confirmed_fraud",
      op: "eq",
      value: false,
    });
    checkWhen("the payee is not a confirmed fraudster", {
      fact: "counterparty.confirmed_fraud",
      op: "eq",
      value: false,
    });
    checkWhen("the customer is not aged 60 or more", {
      fact: "event.customer.age_band",
      op: "neq",
      value: "60+",
    });
    checkWhen("it is not sent by RTGS", {
      fact: "event.rail",
      op: "neq",
      value: "RTGS",
    });
    checkWhen("the event does not come from the customer's home city", {
      fact: "txn.geo_is_home",
      op: "eq",
      value: false,
    });

    // 6. High: `saved payee` resolves to `event.beneficiary.*` instead of `counterparty.*`
    checkWhen('the saved payee\'s bank is "X"', {
      fact: "event.beneficiary.bank",
      op: "eq",
      value: "X",
    });
    checkWhen('the saved payee\'s name is "Y"', {
      fact: "event.beneficiary.name",
      op: "eq",
      value: "Y",
    });
    checkWhen('the saved payee\'s account is "B-1"', {
      fact: "event.beneficiary.account_id",
      op: "eq",
      value: "B-1",
    });

    // 7. High: percent of monthly average resolves to `txn.amount_pct_of_monthly_avg`
    checkWhen(
      "the amount is 300 percent or more of the customer's average monthly outgoing amount",
      {
        fact: "txn.amount_pct_of_monthly_avg",
        op: "gte",
        value: 300,
      },
    );

    // 8. High: natural feature wordings resolve cleanly
    checkWhen(
      "the total amount of transfers from the same account to payees never paid before in the 90 minutes before this one is at least 1000",
      { fact: "f.out_new_sum_90m", op: "gte", value: 1000 },
    );
    checkWhen(
      "the number of different customers who logged in or sent a transfer from this device in the 60 minutes before this one is 3 or more",
      { fact: "f.dev_people_60m", op: "gte", value: 3 },
    );
    checkWhen(
      "the customer has made 3 or more outgoing payments (transfers, MFS cash-outs, card payments, or bill payments) from this account in the 10 minutes before this one",
      { fact: "f.out_count_10m", op: "gte", value: 3 },
    );
    checkWhen(
      "the number of transfers or MFS cash-outs of 10000 Taka or more made on this device in the 60 minutes before this one is 2 or more",
      { fact: "f.dev_big_60m", op: "gte", value: 2 },
    );
    checkWhen(
      "the number of logins from this device that failed in the 30 minutes before this one is 3 or more",
      { fact: "f.dev_fail_30m", op: "gte", value: 3 },
    );

    // 9. High: `during the N minutes` recognized as window
    checkWhen(
      "the number of outgoing payments (transfers, MFS cash-outs, card payments, or bill payments) from this account during the 10 minutes before this one is at least 3",
      { fact: "f.out_count_10m", op: "gte", value: 3 },
    );

    // 10. Medium: missing verb & login forms
    checkWhen('the salary comes from "ACME"', {
      fact: "event.source",
      op: "eq",
      value: "ACME",
    });
    checkWhen('the remittance comes from one of "UAE" or "KSA"', {
      fact: "event.source_country",
      op: "in",
      value: ["UAE", "KSA"],
    });
    checkWhen('the password was reset by "SMS_OTP"', {
      fact: "event.method",
      op: "eq",
      value: "SMS_OTP",
    });
    checkWhen("the login did not work", {
      fact: "event.success",
      op: "eq",
      value: false,
    });
    checkWhen("the login was unsuccessful", {
      fact: "event.success",
      op: "eq",
      value: false,
    });
    checkWhen("the payee is not new", {
      fact: "counterparty.is_new",
      op: "eq",
      value: false,
    });

    // 11. Medium: plain enum wording
    checkWhen("the customer is in the 46-59 age band", {
      fact: "event.customer.age_band",
      op: "eq",
      value: "46-59",
    });
    checkWhen("the customer is in the general segment", {
      fact: "event.customer.segment",
      op: "eq",
      value: "GENERAL",
    });
    checkWhen("it is a card payment made online", {
      fact: "event.entry_mode",
      op: "eq",
      value: "ONLINE",
    });

    // 12. Medium: non-table payee account attributes -> `unknown.*`
    checkUnknown("the balance of the payee's account is at least 3");
    checkUnknown(
      "the number of days since the payee's account was opened is at least 3",
    );

    // 13. Medium: curly apostrophe normalized outside quotes
    const curlyStop = parseRule(
      "If the customer’s amount is 50000 or more, then decline it as mule activity, and don’t check any further rules.",
    );
    expect(curlyStop.ok).toBe(true);
    if (curlyStop.ok) {
      expect(curlyStop.compiled.when).toEqual({
        fact: "event.amount",
        op: "gte",
        value: 50000,
      });
      expect(curlyStop.compiled.stop).toBe(true);
    }
  });

  it("passes all re-check v3 adversarial probes (C1-C4, H1-H5, Medium)", () => {
    const checkWhen = (probe: string, expectedWhen: unknown) => {
      const ruleText = `If ${probe}, hold it as mule activity and keep checking the rest.`;
      const res = parseRule(ruleText);
      expect(res.ok, `Failed: ${ruleText}`).toBe(true);
      if (res.ok) expect(res.compiled.when, probe).toEqual(expectedWhen);
    };

    // C1. `not including this one` / `without including this one` never trigger inclusive features
    checkWhen(
      "the total amount of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from this account in the 30 minutes before this one, not including this one, is at least 5",
      { fact: "f.out_sum_30m", op: "gte", value: 5 },
    );
    checkWhen(
      "the total amount of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from this account in the 30 minutes before this one, without including this one, is at least 5",
      { fact: "f.out_sum_30m", op: "gte", value: 5 },
    );
    checkWhen(
      "the number of different accounts that transferred to this payee in the 60 minutes before this one, not including this one, is at least 5",
      { fact: "f.payers_60m", op: "gte", value: 5 },
    );

    // C2. Boolean connectors, colons, `;`, multi-item `either`, and rejecting bare mixed `and`/`or`
    const twoExpected = {
      all: [
        { fact: "event.amount", op: "gte", value: 5 },
        { fact: "counterparty.is_new", op: "eq", value: true },
      ],
    };
    for (const probe of [
      "the amount is at least 5 and, on top of that, the payee is new",
      "the amount is at least 5 and, in addition, the payee is new",
      "the amount is at least 5; the payee is new",
      "all of the following are true: the amount is at least 5, the payee is new",
      "all of these conditions hold: the amount is at least 5, the payee is new",
      "both of these: the amount is at least 5, the payee is new",
    ]) {
      checkWhen(probe, twoExpected);
    }
    checkWhen(
      "either of the following: the amount is at least 5, the payee is new",
      {
        any: [
          { fact: "event.amount", op: "gte", value: 5 },
          { fact: "counterparty.is_new", op: "eq", value: true },
        ],
      },
    );
    checkWhen(
      "either the payee is new, the rail is RTGS, or the amount is at least 5",
      {
        any: [
          { fact: "counterparty.is_new", op: "eq", value: true },
          { fact: "event.rail", op: "eq", value: "RTGS" },
          { fact: "event.amount", op: "gte", value: 5 },
        ],
      },
    );
    const bareMixed = parseRule(
      "If the amount is at least 5 and the rail is RTGS or the payee is new, hold it as mule activity and keep checking the rest.",
    );
    expect(bareMixed.ok).toBe(false);

    // C3. Inline card<=100 and device>=10000 filters with `of at most`, `with this`, `each of`
    checkWhen(
      "the number of card payments of at most 100 Taka with this card in the 10 minutes before this one is at least 3",
      { fact: "f.small_card_10m", op: "gte", value: 3 },
    );
    checkWhen(
      "this card made at least 3 card payments of at most 100 Taka in the 10 minutes before this one",
      { fact: "f.small_card_10m", op: "gte", value: 3 },
    );
    checkWhen(
      "the number of transfers or MFS cash-outs of at least 10000 Taka with this device in the 60 minutes before this one is at least 2",
      { fact: "f.dev_big_60m", op: "gte", value: 2 },
    );
    checkWhen(
      "the number of transfers or MFS cash-outs, each of at least 10000 Taka, from this device in the 60 minutes before this one is at least 2",
      { fact: "f.dev_big_60m", op: "gte", value: 2 },
    );

    // C4. Natural paraphrases for is_new, confirmed_fraud, geo_is_home
    checkWhen("the customer has never paid this payee before", {
      fact: "counterparty.is_new",
      op: "eq",
      value: true,
    });
    checkWhen("the analysts have confirmed the payee as a fraudster", {
      fact: "counterparty.confirmed_fraud",
      op: "eq",
      value: true,
    });
    checkWhen("the event was made in the customer's usual city or district", {
      fact: "txn.geo_is_home",
      op: "eq",
      value: true,
    });
    checkWhen("the event was made in the customer's home district", {
      fact: "txn.geo_is_home",
      op: "eq",
      value: true,
    });

    // H1. Account balance
    checkWhen("the account balance is less than 1000", {
      fact: "account.balance",
      op: "lt",
      value: 1000,
    });

    // H2. Outcome and stop forms
    const outcomeCases: Array<
      [string, { decision: string; reason: string; freeze: boolean }, boolean]
    > = [
      [
        "Hold it as mule activity when the amount is at least 5, but keep checking the rest.",
        { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
        false,
      ],
      [
        "Hold it as mule activity when the amount is at least 5. If so, don't check any further rules.",
        { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
        true,
      ],
      [
        "If the amount is at least 5 then hold it as mule activity and keep checking the rest.",
        { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
        false,
      ],
      [
        "If the amount is at least 5, then hold this payment as mule activity and keep checking the rest.",
        { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
        false,
      ],
      [
        "When the amount is at least 5, freeze the account and decline it as mule activity, and don't check any further rules.",
        { decision: "DECLINE", reason: "MULE_ACTIVITY", freeze: true },
        true,
      ],
    ];
    for (const [text, expectedOutcome, expectedStop] of outcomeCases) {
      const res = parseRule(text);
      expect(res.ok, text).toBe(true);
      if (res.ok) {
        expect(res.compiled.outcome).toEqual(expectedOutcome);
        expect(res.compiled.stop).toBe(expectedStop);
      }
    }

    // H3. Window wordings
    for (const probe of [
      "the customer had at least 3 failed logins in 30 minutes",
      "the customer had at least 3 failed logins during 30 minutes",
      "the customer had at least 3 failed logins in the preceding 30 minutes",
      "the customer had at least 3 failed logins in the previous 30 minutes",
      "the customer had at least 3 failed logins in the 30-minute window before this one",
    ]) {
      checkWhen(probe, { fact: "f.failed_logins_30m", op: "gte", value: 3 });
    }

    // H4. Shorthand & negated event types, failed login, transfer+amount, new payee
    checkWhen("it is not a transfer", {
      fact: "event.type",
      op: "neq",
      value: "TRANSFER",
    });
    checkWhen("the event is not a card payment", {
      fact: "event.type",
      op: "neq",
      value: "CARD_TXN",
    });
    checkWhen("this is a failed login", {
      fact: "event.success",
      op: "eq",
      value: false,
    });
    checkWhen("it's a transfer of at least 5 Taka", {
      all: [
        { fact: "event.type", op: "eq", value: "TRANSFER" },
        { fact: "event.amount", op: "gte", value: 5 },
      ],
    });
    checkWhen("it is a transfer to a payee this customer has not paid before", {
      fact: "counterparty.is_new",
      op: "eq",
      value: true,
    });
    checkWhen(
      "the total amount of transfers from this account to payees the customer had never paid before in the 90 minutes before this one is at least 5000",
      { fact: "f.out_new_sum_90m", op: "gte", value: 5000 },
    );

    // H5. Explicit false home geo check
    checkWhen(
      "whether the event was made in the customer's usual city or district is false",
      {
        fact: "txn.geo_is_home",
        op: "eq",
        value: false,
      },
    );

    // Medium: chained boundaries, negated boundaries, 60+, `of the ...`, inactive, inclusion/exclusion, curly double quotes
    checkWhen("the amount is at least 5 and at most 10", {
      all: [
        { fact: "event.amount", op: "gte", value: 5 },
        { fact: "event.amount", op: "lte", value: 10 },
      ],
    });
    checkWhen("the amount is not more than 5", {
      fact: "event.amount",
      op: "lte",
      value: 5,
    });
    checkWhen("the amount is not at least 5", {
      fact: "event.amount",
      op: "lt",
      value: 5,
    });
    checkWhen("the customer is 60 or older", {
      fact: "event.customer.age_band",
      op: "eq",
      value: "60+",
    });
    checkWhen('the bank of the payee is "X"', {
      fact: "event.counterparty.bank",
      op: "eq",
      value: "X",
    });
    checkWhen('the country of the merchant is "BD"', {
      fact: "event.merchant.country",
      op: "eq",
      value: "BD",
    });
    checkWhen('the category of the merchant is "X"', {
      fact: "event.merchant.category",
      op: "eq",
      value: "X",
    });
    checkWhen("the age of the customer's account in days is less than 30", {
      fact: "event.customer.account_age_days",
      op: "lt",
      value: 30,
    });
    checkWhen("the customer has been inactive for at least 90 days", {
      fact: "event.customer.last_active_days",
      op: "gte",
      value: 90,
    });
    for (const incPhrase of [
      "with this one",
      "together with this one",
      "this one counting too",
    ]) {
      checkWhen(
        `the total amount of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from this account in the 30 minutes before this one, ${incPhrase}, is at least 5`,
        { fact: "f.out_sum_30m_inc", op: "gte", value: 5 },
      );
    }
    checkWhen(
      "the total amount of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from this account in the 30 minutes before this one, and this one does not count, is at least 5",
      { fact: "f.out_sum_30m", op: "gte", value: 5 },
    );
    checkWhen("the memo contains any of ignoring case: “otp”", {
      fact: "event.memo",
      op: "contains_any",
      value: ["otp"],
    });
  });
});
