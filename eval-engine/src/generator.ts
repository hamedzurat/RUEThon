import {
  createOracleSession,
  ORACLE_FEATURE_DEFS,
  type OracleCompiledRule,
  type OracleCompiledRuleset,
  stepOracle,
} from "./oracle";
import type {
  DeliverySpec,
  Dimension,
  NightScenario,
  ParallelNightBundle,
  SuiteFile,
} from "./types";

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: () => number, min: number, max: number): number {
  return Math.floor(rng() * (max - min + 1)) + min;
}

function shuffle<T>(rng: () => number, arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function dhakaTs(baseEpochSec: number, offsetSec: number): string {
  const ms = (baseEpochSec + offsetSec + 6 * 3600) * 1000;
  const iso = new Date(ms).toISOString().slice(0, 19);
  return `${iso}+06:00`;
}

function makeCustomer(id: string, homeGeo = "Dhaka", avgMonthlyOut = 20000) {
  return {
    id,
    segment: "SALARIED",
    age_band: "26-35",
    account_age_days: 730,
    last_active_days: 3,
    avg_monthly_out: avgMonthlyOut,
    home_geo: homeGeo,
  };
}

/**
 * Exact §1.7 natural-English phrases for every one of the 49 features in Rule Language §2.
 * Each clause triggers with `gte 1` (or `neq "NEVER"` / `is_missing`) so every feature
 * appears in `facts` and is verified at runtime.
 */
const FEATURE_CLAUSES_49: Array<{
  keyword: string;
  phrase: string;
  op: "gte" | "neq" | "is_missing";
  value: unknown;
}> = [
  { keyword: "f.agents_90m", phrase: "the number of different MFS agents across earlier MFS cash-outs of the same account in the 90 minutes before this event including this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.bills_20m", phrase: "the number of earlier bill payments of the same account in the 20 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.card_30m", phrase: "the number of earlier card payments of the same card in the 30 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.card_cnt_5m", phrase: "the number of earlier card payments of the same card in the 5 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.card_count_10m", phrase: "the number of earlier card payments of the same card in the 10 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.card_max_120m", phrase: "the largest amount among earlier card payments of the same card in the 120 minutes before this event including this event is 100 or more", op: "gte", value: 100 },
  { keyword: "f.card_max_30m", phrase: "the largest amount among earlier card payments of the same card in the 30 minutes before this event is 100 or more", op: "gte", value: 100 },
  { keyword: "f.card_txn_15m", phrase: "the number of earlier card payments of the same card in the 15 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.cash_count_60m", phrase: "the number of earlier MFS cash-outs of the same customer in the 60 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.cash_max_45m", phrase: "the largest amount among earlier MFS cash-outs of the same account in the 45 minutes before this event is 100 or more", op: "gte", value: 100 },
  { keyword: "f.cashouts_10m", phrase: "the number of earlier MFS cash-outs of the same account in the 10 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.cp_senders_30m", phrase: "the number of different sender accounts across earlier transfers to the same payee account in the 30 minutes before this event including this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.cust_amt_60m", phrase: "the sum of amounts over earlier transfers or logins of the same customer in the 60 minutes before this event is 100 or more", op: "gte", value: 100 },
  { keyword: "f.dev_big_60m", phrase: "the number of earlier transfers or MFS cash-outs of the same device whose amount is at least 10000 in the 60 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.dev_fail_30m", phrase: "the number of earlier failed logins of the same device in the 30 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.dev_people_60m", phrase: "the number of different customers across earlier logins or transfers of the same device in the 60 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.devices_60m", phrase: "the number of different devices across earlier logins of the same customer in the 60 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.failed_25m", phrase: "the number of earlier failed logins of the same customer in the 25 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.failed_logins_20m", phrase: "the number of earlier failed logins of the same customer in the 20 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.failed_logins_30m", phrase: "the number of earlier failed logins of the same customer in the 30 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.failed_logins_45m", phrase: "the number of earlier failed logins of the same customer in the 45 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.failed_logins_60m", phrase: "the number of earlier failed logins of the same customer in the 60 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.last_memo", phrase: "the memo of the latest earlier transfer of the same account is not equal to \"__NEVER__\"", op: "neq", value: "__NEVER__" },
  { keyword: "f.last_out_memo", phrase: "the memo of the latest earlier transfer or MFS cash-out of the same account is not equal to \"__NEVER__\"", op: "neq", value: "__NEVER__" },
  { keyword: "f.last_reset_method", phrase: "the reset method of the latest earlier password reset of the same customer is not equal to \"__NEVER__\"", op: "neq", value: "__NEVER__" },
  { keyword: "f.mins_since_device_change", phrase: "the whole minutes since the latest earlier device change of the same customer is 0 or more", op: "gte", value: 0 },
  { keyword: "f.mins_since_fail", phrase: "the whole minutes since the latest earlier failed login of the same customer is 0 or more", op: "gte", value: 0 },
  { keyword: "f.mins_since_login", phrase: "the whole minutes since the latest earlier successful login of the same customer is 0 or more", op: "gte", value: 0 },
  { keyword: "f.mins_since_out", phrase: "the whole minutes since the latest earlier outgoing payment (transfer, MFS cash-out, card payment or bill payment) of the same account is 0 or more", op: "gte", value: 0 },
  { keyword: "f.mins_since_reset", phrase: "the whole minutes since the latest earlier password reset of the same customer is 0 or more", op: "gte", value: 0 },
  { keyword: "f.mins_since_sim_swap", phrase: "the whole minutes since the latest earlier SIM swap of the same customer is 0 or more", op: "gte", value: 0 },
  { keyword: "f.new_device", phrase: "the new device of the latest earlier device change of the same customer is not equal to \"__NEVER__\"", op: "neq", value: "__NEVER__" },
  { keyword: "f.out_cnt_60m", phrase: "the number of earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 60 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.out_count_10m", phrase: "the number of earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 10 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.out_count_15m", phrase: "the number of earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 15 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.out_count_20m", phrase: "the number of earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 20 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.out_count_25m", phrase: "the number of earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 25 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.out_count_30m", phrase: "the number of earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 30 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.out_new_sum_90m", phrase: "the sum of amounts over earlier transfers to new payees of the same account in the 90 minutes before this event is 100 or more", op: "gte", value: 100 },
  { keyword: "f.out_sum_30m_inc", phrase: "the sum of amounts over outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 30 minutes before this event including this event is 100 or more", op: "gte", value: 100 },
  { keyword: "f.out_sum_15m", phrase: "the sum of amounts over earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 15 minutes before this event is 100 or more", op: "gte", value: 100 },
  { keyword: "f.out_sum_30m", phrase: "the sum of amounts over earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 30 minutes before this event is 100 or more", op: "gte", value: 100 },
  { keyword: "f.out_sum_60m", phrase: "the sum of amounts over earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 60 minutes before this event is 100 or more", op: "gte", value: 100 },
  { keyword: "f.out_sum_90m", phrase: "the sum of amounts over earlier outgoing payments (transfers, MFS cash-outs, card payments or bill payments) of the same account in the 90 minutes before this event is 100 or more", op: "gte", value: 100 },
  { keyword: "f.payers_60m", phrase: "the number of different sender accounts across earlier transfers to the same payee account in the 60 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.senders_15m", phrase: "the number of different sender accounts across earlier transfers to the same payee account in the 15 minutes before this event including this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.senders_to_cp_60m", phrase: "the number of different sender accounts across earlier transfers to the same payee account in the 60 minutes before this event including this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.small_card_10m", phrase: "the number of earlier card payments of the same card whose amount is at most 100 in the 10 minutes before this event is 1 or more", op: "gte", value: 1 },
  { keyword: "f.tr_max_60m", phrase: "the largest amount among earlier transfers of the same account in the 60 minutes before this event is 100 or more", op: "gte", value: 100 },
];

function generate49FeatureNight(seed: number): NightScenario {
  const sessionId = `S-DYN49-${seed}`;
  const baseEpoch = Math.floor(Date.parse("2026-12-10T22:00:00+06:00") / 1000);
  const accId = "A-D49";
  const custId = "C-D49";
  const cust = makeCustomer(custId, "Dhaka", 25000);

  // Build 7 rules grouping all 49 features (7 per rule) so every f.* keyword is active
  const compiledRules: OracleCompiledRule[] = [];
  for (let g = 0; g < FEATURE_CLAUSES_49.length; g += 7) {
    const slice = FEATURE_CLAUSES_49.slice(g, g + 7);
    const id = `R-F49-${g / 7 + 1}`;
    const text = `If all of these: ${slice.map((s) => s.phrase).join(", and ")}, then hold it for the analysts as account takeover, and keep checking the rest.`;
    compiledRules.push({
      id,
      priority: 10 + g,
      enabled: true,
      text,
      when: { all: slice.map((s) => ({ fact: s.keyword, op: s.op, value: s.value })) },
      then: { decision: "HOLD", reason: "ACCOUNT_TAKEOVER", freeze: false },
      stop: false,
    });
  }

  // Sanity check that every one of the 49 official features is included
  if (FEATURE_CLAUSES_49.length !== Object.keys(ORACLE_FEATURE_DEFS).length) {
    throw new Error("FEATURE_CLAUSES_49 mismatch with ORACLE_FEATURE_DEFS");
  }

  const ruleset: OracleCompiledRuleset = {
    version: `R-D49-${seed}`,
    default: { decision: "APPROVE", reason: "NONE" },
    rules: compiledRules,
  };

  const session = createOracleSession();
  const deliveries: DeliverySpec[] = [];
  let seq = 1;
  const pushEv = (
    offsetSec: number,
    evBody: Record<string, unknown>,
    label: string,
    dim: Dimension = "facts_features",
    rs?: OracleCompiledRuleset
  ) => {
    const ts = dhakaTs(baseEpoch, offsetSec);
    const fullEv = {
      session_id: sessionId,
      seq: seq++,
      ts,
      received_at: ts,
      ...evBody,
    };
    const res = stepOracle(session, fullEv, rs);
    deliveries.push({
      label,
      wave: "seq",
      dimension: dim,
      event: fullEv,
      status: res.status,
      body: res.body,
    });
  };

  pushEv(
    0,
    {
      type: "SESSION_START",
      config: {
        night_start: dhakaTs(baseEpoch, 0),
        night_end: dhakaTs(baseEpoch, 6 * 3600),
        hold_capacity_per_hour: 10,
        gap_timeout_ms: 1500,
        accounts: [{ account_id: accId, customer_id: custId, balance: 500000 }],
        rules: {
          version: ruleset.version,
          default: ruleset.default,
          rules: compiledRules.map((r) => ({
            id: r.id,
            priority: r.priority,
            enabled: r.enabled,
            text: r.text,
          })),
        },
      },
    },
    "SESSION_START (49 features active)",
    "facts_features",
    ruleset
  );

  // Seed diverse history so every single feature returns non-trivial values
  pushEv(60, { type: "LOGIN", customer: cust, device_id: "DEV-1", geo: "Dhaka", success: false }, "Failed login");
  pushEv(120, { type: "LOGIN", customer: cust, device_id: "DEV-2", geo: "Dhaka", success: true }, "Success login");
  pushEv(180, { type: "SIM_SWAP", customer: cust }, "SIM swap");
  pushEv(240, { type: "DEVICE_CHANGE", customer: cust, old_device_id: "DEV-1", new_device_id: "DEV-2" }, "Device change");
  pushEv(300, { type: "PASSWORD_RESET", customer: cust, device_id: "DEV-2", method: "SMS_OTP" }, "Password reset");
  pushEv(360, { type: "BENEFICIARY_ADD", customer: cust, beneficiary: { account_id: "X-D49", bank: "BRAC", name: "Payee" } }, "Beneficiary add");
  pushEv(420, { type: "CARD_TXN", customer: cust, account_id: accId, amount: 80, card_id: "CARD-1", merchant: { id: "M-1", category: "GROCERY", country: "BD" }, entry_mode: "POS" }, "Small card txn (80)");
  pushEv(480, { type: "CARD_TXN", customer: cust, account_id: accId, amount: 500, card_id: "CARD-1", merchant: { id: "M-2", category: "RETAIL", country: "BD" }, entry_mode: "ONLINE" }, "Card txn (500)");
  pushEv(540, { type: "BILL_PAY", customer: cust, account_id: accId, amount: 400, biller_category: "ELECTRICITY" }, "Bill pay (400)");
  pushEv(600, { type: "MFS_CASHOUT", customer: cust, account_id: accId, amount: 1200, agent_id: "AG-1", geo: "Dhaka", memo: "cash" }, "MFS cashout (1200)");
  pushEv(660, { type: "TRANSFER", customer: cust, account_id: accId, amount: 12000, rail: "NPSB", device_id: "DEV-2", geo: "Dhaka", counterparty: { account_id: "X-D49", bank: "BRAC", name: "Payee", first_seen: null }, memo: "wire" }, "Big transfer to new payee (12000)");

  // Final probe events across all 4 money-out types
  pushEv(720, { type: "CARD_TXN", customer: cust, account_id: accId, amount: 250, card_id: "CARD-1", merchant: { id: "M-3", category: "FOOD", country: "BD" }, entry_mode: "ONLINE" }, "Probe CARD_TXN (all 49 features)");
  pushEv(780, { type: "MFS_CASHOUT", customer: cust, account_id: accId, amount: 300, agent_id: "AG-2", geo: "Dhaka", memo: "cash2" }, "Probe MFS_CASHOUT (all 49 features)");
  pushEv(840, { type: "TRANSFER", customer: cust, account_id: accId, amount: 1500, rail: "RTGS", device_id: "DEV-2", geo: "Dhaka", counterparty: { account_id: "X-D49", bank: "BRAC", name: "Payee", first_seen: "2026-12-01" }, memo: "final" }, "Probe TRANSFER (all 49 features)");
  pushEv(900, { type: "SESSION_END" }, "SESSION_END");

  return {
    night: `DYN-49-${seed}`,
    description: `Dynamic 49-feature coverage night (seed ${seed})`,
    source: "dynamic",
    deliveries,
  };
}

function generateRushAndIsolationBundle(seed: number): ParallelNightBundle {
  const rng = mulberry32(seed ^ 0x9e3779b9);
  const baseEpoch = Math.floor(Date.parse("2026-12-10T22:00:00+06:00") / 1000);
  const canApproveCount = randInt(rng, 8, 14);
  const openingBal = canApproveCount * 1000;
  const rushSession = `S-DYNRUSH-${seed}`;
  const isoSession = `S-DYNISO-${seed}`;
  const cust = makeCustomer("C-DYN-SHARED", "Dhaka", 30000);

  const rushDeliveries: DeliverySpec[] = [
    {
      label: `SESSION_START rush (bal ${openingBal})`,
      wave: "seq",
      dimension: "concurrency",
      event: {
        session_id: rushSession,
        seq: 1,
        ts: dhakaTs(baseEpoch, 0),
        received_at: dhakaTs(baseEpoch, 0),
        type: "SESSION_START",
        config: {
          night_start: dhakaTs(baseEpoch, 0),
          night_end: dhakaTs(baseEpoch, 6 * 3600),
          hold_capacity_per_hour: 5,
          gap_timeout_ms: 1500,
          accounts: [{ account_id: "A-SHARED", customer_id: "C-DYN-SHARED", balance: openingBal }],
          rules: { version: "R-DYN-RUSH", default: { decision: "APPROVE", reason: "NONE" }, rules: [] },
        },
      },
      status: 200,
      body: { decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] },
    },
  ];

  // Full 30-request burst per §6.2
  for (let i = 0; i < 30; i++) {
    const seq = i + 2;
    const ok = i < canApproveCount;
    const balAfter = ok ? openingBal - (i + 1) * 1000 : 0;
    const ts = dhakaTs(baseEpoch, 60 + i);
    rushDeliveries.push({
      label: `Rush30 #${i + 1} seq=${seq}`,
      wave: "rush",
      block: 1,
      dimension: "concurrency",
      forbidFacts: !ok,
      event: {
        session_id: rushSession,
        seq,
        ts,
        received_at: ts,
        type: "BILL_PAY",
        customer: cust,
        account_id: "A-SHARED",
        amount: 1000,
        biller_category: "GAS",
      },
      status: 200,
      body: ok
        ? { decision: "APPROVE", reason_codes: ["NONE"], matched_rules: [], actions: [], balance_after: balAfter, facts: {} }
        : { decision: "DECLINE", reason_codes: ["INSUFFICIENT_FUNDS"], matched_rules: [], actions: [], balance_after: 0 },
    });
  }

  rushDeliveries.push({
    label: "SESSION_END rush",
    wave: "seq",
    dimension: "concurrency",
    event: {
      session_id: rushSession,
      seq: 32,
      ts: dhakaTs(baseEpoch, 300),
      received_at: dhakaTs(baseEpoch, 300),
      type: "SESSION_END",
    },
    status: 200,
    body: { decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] },
  });

  const isoPeer: NightScenario = {
    night: `DYN-ISO-${seed}`,
    description: `Parallel isolated night sharing A-SHARED (seed ${seed})`,
    source: "dynamic",
    deliveries: [
      {
        label: "SESSION_START iso peer",
        wave: "seq",
        dimension: "isolation",
        event: {
          session_id: isoSession,
          seq: 1,
          ts: dhakaTs(baseEpoch, 0),
          received_at: dhakaTs(baseEpoch, 0),
          type: "SESSION_START",
          config: {
            night_start: dhakaTs(baseEpoch, 0),
            night_end: dhakaTs(baseEpoch, 6 * 3600),
            hold_capacity_per_hour: 5,
            gap_timeout_ms: 1500,
            accounts: [{ account_id: "A-SHARED", customer_id: "C-DYN-SHARED", balance: 40000 }],
            rules: { version: "R-DYN-ISO", default: { decision: "APPROVE", reason: "NONE" }, rules: [] },
          },
        },
        status: 200,
        body: { decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] },
      },
      {
        label: "SALARY_CREDIT +10000 -> 50000",
        wave: "seq",
        dimension: "isolation",
        forbidFacts: true,
        event: {
          session_id: isoSession,
          seq: 2,
          ts: dhakaTs(baseEpoch, 60),
          received_at: dhakaTs(baseEpoch, 60),
          type: "SALARY_CREDIT",
          customer: cust,
          account_id: "A-SHARED",
          amount: 10000,
          source: "TechCorp",
        },
        status: 200,
        body: { decision: "APPROVE", reason_codes: ["NONE"], matched_rules: [], actions: [], balance_after: 50000 },
      },
      {
        label: "BILL_PAY 15000 -> 35000",
        wave: "seq",
        dimension: "isolation",
        event: {
          session_id: isoSession,
          seq: 3,
          ts: dhakaTs(baseEpoch, 120),
          received_at: dhakaTs(baseEpoch, 120),
          type: "BILL_PAY",
          customer: cust,
          account_id: "A-SHARED",
          amount: 15000,
          biller_category: "WATER",
        },
        status: 200,
        body: { decision: "APPROVE", reason_codes: ["NONE"], matched_rules: [], actions: [], balance_after: 35000, facts: {} },
      },
      {
        label: "SESSION_END iso peer",
        wave: "seq",
        dimension: "isolation",
        event: {
          session_id: isoSession,
          seq: 4,
          ts: dhakaTs(baseEpoch, 180),
          received_at: dhakaTs(baseEpoch, 180),
          type: "SESSION_END",
        },
        status: 200,
        body: { decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] },
      },
    ],
  };

  return {
    suiteName: `DYN-RUSH-ISO-${seed}`,
    description: `Dynamic 30-request rush burst + parallel isolation bundle (seed ${seed})`,
    source: "dynamic",
    parallelNights: [
      {
        night: `DYN-RUSH-${seed}`,
        description: `30 concurrent rush requests against ${openingBal} balance`,
        source: "dynamic",
        deliveries: rushDeliveries,
      },
      isoPeer,
    ],
  };
}

function generateChaosNight(seed: number): NightScenario {
  const rng = mulberry32(seed ^ 0x517cc1b7);
  const baseEpoch = Math.floor(Date.parse("2026-12-10T22:00:00+06:00") / 1000);
  const sessionId = `S-DYNCHAOS-${seed}`;
  const accA = "A-CH1";
  const accB = "A-CH2";
  const custA = makeCustomer("C-CH1", "Chattogram", 15000);
  const custB = makeCustomer("C-CH2", "Dhaka", 20000);

  const rule1: OracleCompiledRule = {
    id: "R-CH-HOLD",
    priority: 10,
    enabled: true,
    text: "If the amount is 4000 Taka or more, hold it for the analysts as mule activity, and keep checking the rest.",
    when: { fact: "event.amount", op: "gte", value: 4000 },
    then: { decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false },
    stop: false,
  };
  const rule2: OracleCompiledRule = {
    id: "R-CH-CONF",
    priority: 5,
    enabled: true,
    text: "If the bank's analysts have confirmed this payee as a fraudster, then decline it as account takeover, freeze the account, and don't check any further rules.",
    when: { fact: "counterparty.confirmed_fraud", op: "eq", value: true },
    then: { decision: "DECLINE", reason: "ACCOUNT_TAKEOVER", freeze: true },
    stop: true,
  };

  const rs1: OracleCompiledRuleset = {
    version: `R-CH1-${seed}`,
    default: { decision: "APPROVE", reason: "NONE" },
    rules: [rule1],
  };
  const rs2: OracleCompiledRuleset = {
    version: `R-CH2-${seed}`,
    default: { decision: "APPROVE", reason: "NONE" },
    rules: [rule2, rule1],
  };

  const oracle = createOracleSession();
  const fraudAmt = randInt(rng, 5, 9) * 1000;
  const startBal = 40000;

  const ev1 = {
    session_id: sessionId,
    seq: 1,
    ts: dhakaTs(baseEpoch, 0),
    received_at: dhakaTs(baseEpoch, 0),
    type: "SESSION_START",
    config: {
      night_start: dhakaTs(baseEpoch, 0),
      night_end: dhakaTs(baseEpoch, 6 * 3600),
      hold_capacity_per_hour: 1,
      gap_timeout_ms: 1500,
      accounts: [
        { account_id: accA, customer_id: "C-CH1", balance: startBal },
        { account_id: accB, customer_id: "C-CH2", balance: 10000 },
      ],
      rules: {
        version: rs1.version,
        default: rs1.default,
        rules: rs1.rules.map((r) => ({ id: r.id, priority: r.priority, enabled: r.enabled, text: r.text })),
      },
    },
  };
  const r1 = stepOracle(oracle, ev1, rs1);

  const ev2 = {
    session_id: sessionId,
    seq: 2,
    ts: dhakaTs(baseEpoch, 60),
    received_at: dhakaTs(baseEpoch, 60),
    type: "TRANSFER",
    customer: custA,
    account_id: accA,
    amount: fraudAmt,
    rail: "INTERNAL",
    device_id: "D-CH1",
    geo: "Dhaka",
    counterparty: { account_id: accB, bank: "Byte City Bank", name: "Receiver", first_seen: null },
  };
  const r2 = stepOracle(oracle, ev2, undefined, "FRAUD");

  // OOO block [seq 3, 4, 5] shuffled by seed
  const ev3 = {
    session_id: sessionId,
    seq: 3,
    ts: dhakaTs(baseEpoch, 120),
    received_at: dhakaTs(baseEpoch, 200),
    type: "ANALYST_VERDICT",
    ref_seq: 2,
    verdict: "FRAUD",
  };
  const r3 = stepOracle(oracle, ev3);

  const ev4 = {
    session_id: sessionId,
    seq: 4,
    ts: dhakaTs(baseEpoch, 180),
    received_at: dhakaTs(baseEpoch, 190),
    type: "RULES_UPDATE",
    rules: {
      version: rs2.version,
      default: rs2.default,
      rules: rs2.rules.map((r) => ({ id: r.id, priority: r.priority, enabled: r.enabled, text: r.text })),
    },
  };
  const r4 = stepOracle(oracle, ev4, rs2);

  const ev5 = {
    session_id: sessionId,
    seq: 5,
    ts: dhakaTs(baseEpoch, 240),
    received_at: dhakaTs(baseEpoch, 241),
    type: "TRANSFER",
    customer: custA,
    account_id: accA,
    amount: 4500,
    rail: "INTERNAL",
    device_id: "D-CH1",
    geo: "Dhaka",
    counterparty: { account_id: accB, bank: "Byte City Bank", name: "Receiver", first_seen: "2026-12-01" },
  };
  const r5 = stepOracle(oracle, ev5, undefined, "FRAUD");

  // Drop seq 6, send seq 7 (blocked by frozen accA), then late seq 6
  const ev6Drop = {
    session_id: sessionId,
    seq: 6,
    ts: dhakaTs(baseEpoch, 300),
    received_at: dhakaTs(baseEpoch, 300),
    type: "LOGIN",
    customer: custB,
    device_id: "D-CH2",
    geo: "Dhaka",
    success: true,
  };
  // Note: dropped seq=6 is NOT applied to oracle because server never processes it!
  const ev7 = {
    session_id: sessionId,
    seq: 7,
    ts: dhakaTs(baseEpoch, 360),
    received_at: dhakaTs(baseEpoch, 360),
    type: "BILL_PAY",
    customer: custA,
    account_id: accA,
    amount: 500,
    biller_category: "GAS",
  };
  const r7 = stepOracle(oracle, ev7);

  const ev8 = {
    session_id: sessionId,
    seq: 8,
    ts: dhakaTs(baseEpoch, 420),
    received_at: dhakaTs(baseEpoch, 420),
    type: "SESSION_END",
  };
  const r8 = stepOracle(oracle, ev8);

  const oooOrder = shuffle(rng, [3, 4, 5]);
  // Ensure order is actually non-sequential when RNG happens to produce [3,4,5]
  if (oooOrder[0] === 3 && oooOrder[1] === 4) {
    [oooOrder[0], oooOrder[2]] = [oooOrder[2], oooOrder[0]];
  }

  return {
    night: `DYN-CHAOS-${seed}`,
    description: `Dynamic chaos night: OOO ${JSON.stringify(oooOrder)}, 400 non-consume, dup across RULES_UPDATE, drop+STALE_SEQ, freeze (seed ${seed})`,
    source: "dynamic",
    waves: [{ kind: "ooo", order: oooOrder }],
    saved_reference: oracle.savedReference,
    deliveries: [
      { label: "SESSION_START", wave: "seq", dimension: "rule_engine", event: ev1, status: r1.status, body: r1.body },
      { label: `Invalid seq=2 (400 INVALID_FIELD)`, wave: "seq", dimension: "validation", event: { ...ev2, amount: false }, status: 400, body: { error: "INVALID_FIELD" } },
      { label: `Valid seq=2 HOLD ${fraudAmt}`, wave: "seq", dimension: "consequences", taka: { kind: "FRAUD", amount: fraudAmt }, event: ev2, status: r2.status, body: r2.body },
      { label: "OOO seq=3 ANALYST_VERDICT FRAUD", wave: "ooo", block: 1, dimension: "out_of_order", event: ev3, status: r3.status, body: r3.body },
      { label: "OOO seq=4 RULES_UPDATE", wave: "ooo", block: 1, dimension: "out_of_order", event: ev4, status: r4.status, body: r4.body },
      { label: "OOO seq=5 confirmed_fraud -> DECLINE + FREEZE", wave: "ooo", block: 1, dimension: "out_of_order", taka: { kind: "FRAUD", amount: 4500 }, event: ev5, status: r5.status, body: r5.body },
      { label: "Duplicate seq=2 after RULES_UPDATE", wave: "dup", dimension: "idempotency", matchFirstResponse: true, event: ev2, status: r2.status, body: r2.body },
      { label: "Dropped seq=6", wave: "drop", dimension: "out_of_order", event: ev6Drop, status: 200, body: { decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] } },
      { label: "seq=7 frozen ACCOUNT_FROZEN after 1500ms gap", wave: "seq", dimension: "ledger", forbidFacts: true, event: ev7, status: r7.status, body: r7.body },
      { label: "Late seq=6 -> STALE_SEQ", wave: "late", delayBeforeMs: 4100, dimension: "out_of_order", event: ev6Drop, status: 409, body: { error: "STALE_SEQ" } },
      { label: "SESSION_END", wave: "seq", dimension: "ledger", event: ev8, status: r8.status, body: r8.body },
    ],
  };
}

export function getPrecompiled49Rules(): Record<
  string,
  {
    when: import("./oracle").OracleCondition;
    outcome: { decision: "APPROVE" | "HOLD" | "DECLINE"; reason: string; freeze: boolean };
    stop: boolean;
  }
> {
  const out: Record<
    string,
    {
      when: import("./oracle").OracleCondition;
      outcome: { decision: "APPROVE" | "HOLD" | "DECLINE"; reason: string; freeze: boolean };
      stop: boolean;
    }
  > = {};
  for (let g = 0; g < FEATURE_CLAUSES_49.length; g += 7) {
    const slice = FEATURE_CLAUSES_49.slice(g, g + 7);
    const text = `If all of these: ${slice.map((s) => s.phrase).join(", and ")}, then hold it for the analysts as account takeover, and keep checking the rest.`;
    out[text] = {
      when: { all: slice.map((s) => ({ fact: s.keyword, op: s.op, value: s.value })) },
      outcome: { decision: "HOLD", reason: "ACCOUNT_TAKEOVER", freeze: false },
      stop: false,
    };
  }
  return out;
}

export function generateDynamicSuites(seed: number, count = 3): SuiteFile[] {
  const builders: Array<() => SuiteFile> = [
    () => generate49FeatureNight(seed),
    () => generateRushAndIsolationBundle(seed),
    () => generateChaosNight(seed),
  ];
  const out: SuiteFile[] = [];
  for (let i = 0; i < count; i++) {
    const builder = builders[i % builders.length];
    // For additional nights beyond 3, vary seed deterministically
    out.push(i < builders.length ? builder() : generateChaosNight(seed + i));
  }
  return out;
}
