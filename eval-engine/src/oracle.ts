/**
 * Self-contained Night Watch Reference Oracle.
 *
 * Computes exact ground-truth HTTP responses for dynamically generated runtime
 * nights across all 15 event types, 8 built-in facts, 49 f.* features,
 * strict-typed AST evaluation, Dhaka-hour HOLD capacity, ANALYST_VERDICT,
 * and permanent FREEZE.
 */

export type OracleOperator =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "in"
  | "not_in"
  | "contains_any"
  | "is_missing";

export type OracleCondition =
  | { fact: string; op: OracleOperator; value?: unknown }
  | { all: OracleCondition[] }
  | { any: OracleCondition[] }
  | { not: OracleCondition };

export interface OracleCompiledRule {
  id: string;
  priority: number;
  enabled: boolean;
  text: string;
  when: OracleCondition;
  then: {
    decision: "APPROVE" | "HOLD" | "DECLINE";
    reason: string;
    freeze?: boolean;
  };
  stop: boolean;
}

export interface OracleCompiledRuleset {
  version: string;
  default: { decision: "APPROVE" | "HOLD" | "DECLINE"; reason: string };
  rules: OracleCompiledRule[];
}

const MONEY_IN = new Set(["SALARY_CREDIT", "REMITTANCE_IN"]);
const MONEY_OUT = new Set(["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"]);

const BUILTIN_FACTS = new Set([
  "account.balance",
  "txn.hour",
  "txn.geo_is_home",
  "txn.amount_pct_of_monthly_avg",
  "counterparty.is_new",
  "counterparty.first_seen_days",
  "counterparty.confirmed_fraud",
  "counterparty.mins_since_beneficiary_add",
]);

type GroupKey =
  | "account_id"
  | "customer.id"
  | "card_id"
  | "device_id"
  | "counterparty.account_id";

interface FeatureDef {
  kind: "count" | "sum" | "max" | "distinct" | "last_field" | "mins_since";
  types: ReadonlySet<string>;
  groupKey: GroupKey;
  windowMin?: number;
  inc: boolean;
  filter?: "failed" | "success" | "amt10k" | "amt100" | "new_cp";
  distinctField?: "agent_id" | "account_id" | "customer.id" | "device_id";
  lastField?: "memo" | "method" | "new_device_id";
}

const T_TR = new Set(["TRANSFER"]);
const T_MFS = new Set(["MFS_CASHOUT"]);
const T_CARD = new Set(["CARD_TXN"]);
const T_BILL = new Set(["BILL_PAY"]);
const T_LOGIN = new Set(["LOGIN"]);
const T_DEV = new Set(["DEVICE_CHANGE"]);
const T_PWD = new Set(["PASSWORD_RESET"]);
const T_SIM = new Set(["SIM_SWAP"]);
const T_TR_MFS = new Set(["TRANSFER", "MFS_CASHOUT"]);
const T_TR_LOGIN = new Set(["TRANSFER", "LOGIN"]);

export const ORACLE_FEATURE_DEFS: Record<string, FeatureDef> = {
  "f.agents_90m": { kind: "distinct", types: T_MFS, groupKey: "account_id", windowMin: 90, inc: true, distinctField: "agent_id" },
  "f.bills_20m": { kind: "count", types: T_BILL, groupKey: "account_id", windowMin: 20, inc: false },
  "f.card_30m": { kind: "count", types: T_CARD, groupKey: "card_id", windowMin: 30, inc: false },
  "f.card_cnt_5m": { kind: "count", types: T_CARD, groupKey: "card_id", windowMin: 5, inc: false },
  "f.card_count_10m": { kind: "count", types: T_CARD, groupKey: "card_id", windowMin: 10, inc: false },
  "f.card_max_120m": { kind: "max", types: T_CARD, groupKey: "card_id", windowMin: 120, inc: true },
  "f.card_max_30m": { kind: "max", types: T_CARD, groupKey: "card_id", windowMin: 30, inc: false },
  "f.card_txn_15m": { kind: "count", types: T_CARD, groupKey: "card_id", windowMin: 15, inc: false },
  "f.cash_count_60m": { kind: "count", types: T_MFS, groupKey: "customer.id", windowMin: 60, inc: false },
  "f.cash_max_45m": { kind: "max", types: T_MFS, groupKey: "account_id", windowMin: 45, inc: false },
  "f.cashouts_10m": { kind: "count", types: T_MFS, groupKey: "account_id", windowMin: 10, inc: false },
  "f.cp_senders_30m": { kind: "distinct", types: T_TR, groupKey: "counterparty.account_id", windowMin: 30, inc: true, distinctField: "account_id" },
  "f.cust_amt_60m": { kind: "sum", types: T_TR_LOGIN, groupKey: "customer.id", windowMin: 60, inc: false },
  "f.dev_big_60m": { kind: "count", types: T_TR_MFS, groupKey: "device_id", windowMin: 60, inc: false, filter: "amt10k" },
  "f.dev_fail_30m": { kind: "count", types: T_LOGIN, groupKey: "device_id", windowMin: 30, inc: false, filter: "failed" },
  "f.dev_people_60m": { kind: "distinct", types: T_TR_LOGIN, groupKey: "device_id", windowMin: 60, inc: false, distinctField: "customer.id" },
  "f.devices_60m": { kind: "distinct", types: T_LOGIN, groupKey: "customer.id", windowMin: 60, inc: false, distinctField: "device_id" },
  "f.failed_25m": { kind: "count", types: T_LOGIN, groupKey: "customer.id", windowMin: 25, inc: false, filter: "failed" },
  "f.failed_logins_20m": { kind: "count", types: T_LOGIN, groupKey: "customer.id", windowMin: 20, inc: false, filter: "failed" },
  "f.failed_logins_30m": { kind: "count", types: T_LOGIN, groupKey: "customer.id", windowMin: 30, inc: false, filter: "failed" },
  "f.failed_logins_45m": { kind: "count", types: T_LOGIN, groupKey: "customer.id", windowMin: 45, inc: false, filter: "failed" },
  "f.failed_logins_60m": { kind: "count", types: T_LOGIN, groupKey: "customer.id", windowMin: 60, inc: false, filter: "failed" },
  "f.last_memo": { kind: "last_field", types: T_TR, groupKey: "account_id", inc: false, lastField: "memo" },
  "f.last_out_memo": { kind: "last_field", types: T_TR_MFS, groupKey: "account_id", inc: false, lastField: "memo" },
  "f.last_reset_method": { kind: "last_field", types: T_PWD, groupKey: "customer.id", inc: false, lastField: "method" },
  "f.mins_since_device_change": { kind: "mins_since", types: T_DEV, groupKey: "customer.id", inc: false },
  "f.mins_since_fail": { kind: "mins_since", types: T_LOGIN, groupKey: "customer.id", inc: false, filter: "failed" },
  "f.mins_since_login": { kind: "mins_since", types: T_LOGIN, groupKey: "customer.id", inc: false, filter: "success" },
  "f.mins_since_out": { kind: "mins_since", types: MONEY_OUT, groupKey: "account_id", inc: false },
  "f.mins_since_reset": { kind: "mins_since", types: T_PWD, groupKey: "customer.id", inc: false },
  "f.mins_since_sim_swap": { kind: "mins_since", types: T_SIM, groupKey: "customer.id", inc: false },
  "f.new_device": { kind: "last_field", types: T_DEV, groupKey: "customer.id", inc: false, lastField: "new_device_id" },
  "f.out_cnt_60m": { kind: "count", types: MONEY_OUT, groupKey: "account_id", windowMin: 60, inc: false },
  "f.out_count_10m": { kind: "count", types: MONEY_OUT, groupKey: "account_id", windowMin: 10, inc: false },
  "f.out_count_15m": { kind: "count", types: MONEY_OUT, groupKey: "account_id", windowMin: 15, inc: false },
  "f.out_count_20m": { kind: "count", types: MONEY_OUT, groupKey: "account_id", windowMin: 20, inc: false },
  "f.out_count_25m": { kind: "count", types: MONEY_OUT, groupKey: "account_id", windowMin: 25, inc: false },
  "f.out_count_30m": { kind: "count", types: MONEY_OUT, groupKey: "account_id", windowMin: 30, inc: false },
  "f.out_new_sum_90m": { kind: "sum", types: T_TR, groupKey: "account_id", windowMin: 90, inc: false, filter: "new_cp" },
  "f.out_sum_30m_inc": { kind: "sum", types: MONEY_OUT, groupKey: "account_id", windowMin: 30, inc: true },
  "f.out_sum_15m": { kind: "sum", types: MONEY_OUT, groupKey: "account_id", windowMin: 15, inc: false },
  "f.out_sum_30m": { kind: "sum", types: MONEY_OUT, groupKey: "account_id", windowMin: 30, inc: false },
  "f.out_sum_60m": { kind: "sum", types: MONEY_OUT, groupKey: "account_id", windowMin: 60, inc: false },
  "f.out_sum_90m": { kind: "sum", types: MONEY_OUT, groupKey: "account_id", windowMin: 90, inc: false },
  "f.payers_60m": { kind: "distinct", types: T_TR, groupKey: "counterparty.account_id", windowMin: 60, inc: false, distinctField: "account_id" },
  "f.senders_15m": { kind: "distinct", types: T_TR, groupKey: "counterparty.account_id", windowMin: 15, inc: true, distinctField: "account_id" },
  "f.senders_to_cp_60m": { kind: "distinct", types: T_TR, groupKey: "counterparty.account_id", windowMin: 60, inc: true, distinctField: "account_id" },
  "f.small_card_10m": { kind: "count", types: T_CARD, groupKey: "card_id", windowMin: 10, inc: false, filter: "amt100" },
  "f.tr_max_60m": { kind: "max", types: T_TR, groupKey: "account_id", windowMin: 60, inc: false },
};

function parseDhakaTs(ts: string): { epochSec: number; dateStr: string; hour: number; bucket: string } {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/.exec(ts);
  if (!m) throw new Error(`Invalid Dhaka ts in oracle: ${ts}`);
  const epochSec = Math.floor(Date.parse(ts) / 1000);
  return {
    epochSec,
    dateStr: m[1],
    hour: Number(m[2]),
    bucket: `${m[1]}T${m[2]}`,
  };
}

function readPath(obj: Record<string, unknown>, path: string): unknown {
  let cur: unknown = obj;
  for (const seg of path.split(".")) {
    if (typeof cur !== "object" || cur === null || Array.isArray(cur)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
    if (cur === null || cur === undefined) return undefined;
  }
  return cur;
}

function compareCodePoint(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function collectConditionFacts(cond: OracleCondition, out: Set<string>): void {
  if ("all" in cond) {
    for (const c of cond.all) collectConditionFacts(c, out);
  } else if ("any" in cond) {
    for (const c of cond.any) collectConditionFacts(c, out);
  } else if ("not" in cond) {
    collectConditionFacts(cond.not, out);
  } else {
    if (BUILTIN_FACTS.has(cond.fact) || Object.prototype.hasOwnProperty.call(ORACLE_FEATURE_DEFS, cond.fact)) {
      out.add(cond.fact);
    }
  }
}

function matchesFeatureFilter(ev: Record<string, unknown>, filter?: FeatureDef["filter"]): boolean {
  if (!filter) return true;
  switch (filter) {
    case "failed":
      return ev.type === "LOGIN" && ev.success === false;
    case "success":
      return ev.type === "LOGIN" && ev.success === true;
    case "amt10k":
      return typeof ev.amount === "number" && ev.amount >= 10000;
    case "amt100":
      return typeof ev.amount === "number" && ev.amount <= 100;
    case "new_cp":
      return (
        ev.type === "TRANSFER" &&
        readPath(ev, "counterparty.first_seen") === undefined
      );
  }
}

function evaluateCondition(cond: OracleCondition, getFact: (name: string) => unknown): boolean {
  if ("all" in cond) return cond.all.every((c) => evaluateCondition(c, getFact));
  if ("any" in cond) return cond.any.some((c) => evaluateCondition(c, getFact));
  if ("not" in cond) return !evaluateCondition(cond.not, getFact);

  const val = getFact(cond.fact);
  const missing = val === undefined || val === null;
  if (cond.op === "is_missing") return missing;
  if (missing) return false;

  switch (cond.op) {
    case "eq":
      return typeof val === typeof cond.value && val === cond.value;
    case "neq":
      return typeof val === typeof cond.value && val !== cond.value;
    case "gt":
      return typeof val === "number" && typeof cond.value === "number" && val > cond.value;
    case "gte":
      return typeof val === "number" && typeof cond.value === "number" && val >= cond.value;
    case "lt":
      return typeof val === "number" && typeof cond.value === "number" && val < cond.value;
    case "lte":
      return typeof val === "number" && typeof cond.value === "number" && val <= cond.value;
    case "in":
      return (
        Array.isArray(cond.value) &&
        cond.value.some((el) => typeof el === typeof val && el === val)
      );
    case "not_in":
      return (
        Array.isArray(cond.value) &&
        !cond.value.some((el) => typeof el === typeof val && el === val)
      );
    case "contains_any": {
      if (typeof val !== "string" || !Array.isArray(cond.value)) return false;
      const hay = val.normalize("NFC").toLowerCase();
      return cond.value.some(
        (el) => typeof el === "string" && hay.includes(el.normalize("NFC").toLowerCase())
      );
    }
  }
}

interface OracleAccount {
  balance: number;
  frozen: boolean;
}

interface OracleHold {
  accountId: string;
  amount: number;
  receiverId: string | null;
  status: "OPEN" | "RELEASED" | "CAPTURED";
}

interface OracleHistoryItem {
  seq: number;
  epochSec: number;
  event: Record<string, unknown>;
}

export interface OracleSession {
  accounts: Map<string, OracleAccount>;
  holds: Map<number, OracleHold>;
  holdCapPerHour: number;
  holdsUsed: Map<string, number>;
  fraudPayees: Set<string>;
  transferPayeeBySeq: Map<number, string>;
  history: OracleHistoryItem[];
  ruleset: OracleCompiledRuleset;
  savedReference: number;
}

export function createOracleSession(): OracleSession {
  return {
    accounts: new Map(),
    holds: new Map(),
    holdCapPerHour: 5,
    holdsUsed: new Map(),
    fraudPayees: new Set(),
    transferPayeeBySeq: new Map(),
    history: [],
    ruleset: {
      version: "empty",
      default: { decision: "APPROVE", reason: "NONE" },
      rules: [],
    },
    savedReference: 0,
  };
}

function computeBuiltIn(
  key: string,
  ev: Record<string, unknown>,
  tsInfo: ReturnType<typeof parseDhakaTs>,
  availBefore: number,
  session: OracleSession
): unknown {
  const evType = String(ev.type);
  const isOut = MONEY_OUT.has(evType);
  switch (key) {
    case "account.balance":
      return isOut ? availBefore : null;
    case "txn.hour":
      return isOut ? tsInfo.hour : null;
    case "txn.geo_is_home":
      return evType === "TRANSFER" || evType === "MFS_CASHOUT"
        ? ev.geo === readPath(ev, "customer.home_geo")
        : null;
    case "txn.amount_pct_of_monthly_avg": {
      if (!isOut) return null;
      const avg = Math.max(1, Number(readPath(ev, "customer.avg_monthly_out") ?? 0));
      return Math.floor((Number(ev.amount) * 100) / avg);
    }
    case "counterparty.is_new":
      return evType === "TRANSFER"
        ? readPath(ev, "counterparty.first_seen") === undefined
        : null;
    case "counterparty.first_seen_days": {
      if (evType !== "TRANSFER") return null;
      const fs = readPath(ev, "counterparty.first_seen");
      if (typeof fs !== "string") return null;
      const d1 = Date.parse(`${tsInfo.dateStr}T00:00:00Z`);
      const d2 = Date.parse(`${fs}T00:00:00Z`);
      return Math.round((d1 - d2) / 86_400_000);
    }
    case "counterparty.confirmed_fraud":
      return evType === "TRANSFER"
        ? session.fraudPayees.has(String(readPath(ev, "counterparty.account_id")))
        : null;
    case "counterparty.mins_since_beneficiary_add": {
      if (evType !== "TRANSFER") return null;
      const cid = readPath(ev, "customer.id");
      const pid = readPath(ev, "counterparty.account_id");
      for (let i = session.history.length - 1; i >= 0; i--) {
        const h = session.history[i];
        if (
          h.event.type === "BENEFICIARY_ADD" &&
          readPath(h.event, "customer.id") === cid &&
          readPath(h.event, "beneficiary.account_id") === pid
        ) {
          return Math.floor((tsInfo.epochSec - h.epochSec) / 60);
        }
      }
      return null;
    }
    default:
      return null;
  }
}

function computeFeature(
  key: string,
  ev: Record<string, unknown>,
  epochSec: number,
  history: OracleHistoryItem[]
): unknown {
  const def = ORACLE_FEATURE_DEFS[key];
  const curKey = readPath(ev, def.groupKey);
  if (curKey === undefined) return null;

  if (def.kind === "last_field" || def.kind === "mins_since") {
    let found: OracleHistoryItem | null = null;
    for (let i = history.length - 1; i >= 0; i--) {
      const h = history[i];
      if (!def.types.has(String(h.event.type))) continue;
      if (!matchesFeatureFilter(h.event, def.filter)) continue;
      const pk = readPath(h.event, def.groupKey);
      if (pk !== undefined && typeof pk === typeof curKey && pk === curKey) {
        found = h;
        break;
      }
    }
    if (!found) return null;
    if (def.kind === "mins_since") {
      return Math.floor((epochSec - found.epochSec) / 60);
    }
    return readPath(found.event, def.lastField!) ?? null;
  }

  const winStart = epochSec - (def.windowMin ?? 0) * 60;
  let count = 0;
  let sum = 0;
  let maxVal: number | null = null;
  const distinct = new Set<string>();

  const visit = (itemEv: Record<string, unknown>, itemEpoch: number) => {
    if (!def.types.has(String(itemEv.type))) return;
    if (itemEpoch < winStart || itemEpoch > epochSec) return;
    if (!matchesFeatureFilter(itemEv, def.filter)) return;
    const pk = readPath(itemEv, def.groupKey);
    if (pk === undefined || typeof pk !== typeof curKey || pk !== curKey) return;

    if (def.kind === "count") {
      count++;
    } else if (def.kind === "sum") {
      if (typeof itemEv.amount === "number") sum += itemEv.amount;
    } else if (def.kind === "max") {
      if (typeof itemEv.amount === "number") {
        if (maxVal === null || itemEv.amount > maxVal) maxVal = itemEv.amount;
      }
    } else if (def.kind === "distinct") {
      const v = readPath(itemEv, def.distinctField!);
      if (v !== undefined) distinct.add(`${typeof v}:${String(v)}`);
    }
  };

  for (const h of history) visit(h.event, h.epochSec);
  if (def.inc) visit(ev, epochSec);

  if (def.kind === "count") return count;
  if (def.kind === "sum") return sum;
  if (def.kind === "max") return maxVal;
  return distinct.size;
}

export function stepOracle(
  session: OracleSession,
  event: Record<string, unknown>,
  compiledRuleset?: OracleCompiledRuleset,
  takaKind?: "FRAUD" | "LEGIT"
): { status: number; body: Record<string, unknown> } {
  const type = String(event.type);
  const tsInfo = parseDhakaTs(String(event.ts));
  const seq = Number(event.seq);

  if (type === "SESSION_START") {
    const cfg = event.config as Record<string, unknown>;
    session.holdCapPerHour = Number(cfg.hold_capacity_per_hour);
    session.accounts.clear();
    for (const acc of cfg.accounts as Array<{ account_id: string; balance: number }>) {
      session.accounts.set(acc.account_id, { balance: acc.balance, frozen: false });
    }
    if (compiledRuleset) session.ruleset = compiledRuleset;
    return {
      status: 200,
      body: { decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] },
    };
  }

  if (type === "RULES_UPDATE") {
    if (compiledRuleset) session.ruleset = compiledRuleset;
    return {
      status: 200,
      body: { decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] },
    };
  }

  if (type === "SESSION_END") {
    return {
      status: 200,
      body: { decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] },
    };
  }

  if (type === "ANALYST_VERDICT") {
    const refSeq = Number(event.ref_seq);
    const verdict = String(event.verdict);
    const hold = session.holds.get(refSeq);
    if (hold && hold.status === "OPEN") {
      if (verdict === "FRAUD") {
        const sender = session.accounts.get(hold.accountId)!;
        sender.balance += hold.amount;
        hold.status = "RELEASED";
      } else {
        hold.status = "CAPTURED";
        if (hold.receiverId) {
          const recv = session.accounts.get(hold.receiverId)!;
          recv.balance += hold.amount;
        }
      }
    }
    if (verdict === "FRAUD") {
      const payee = session.transferPayeeBySeq.get(refSeq);
      if (payee) session.fraudPayees.add(payee);
    }
    session.history.push({ seq, epochSec: tsInfo.epochSec, event });
    return {
      status: 200,
      body: { decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] },
    };
  }

  if (MONEY_IN.has(type)) {
    const acc = session.accounts.get(String(event.account_id))!;
    acc.balance += Number(event.amount);
    session.history.push({ seq, epochSec: tsInfo.epochSec, event });
    return {
      status: 200,
      body: {
        decision: "APPROVE",
        reason_codes: ["NONE"],
        matched_rules: [],
        actions: [],
        balance_after: acc.balance,
      },
    };
  }

  if (!MONEY_OUT.has(type)) {
    session.history.push({ seq, epochSec: tsInfo.epochSec, event });
    return {
      status: 200,
      body: { decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] },
    };
  }

  const accId = String(event.account_id);
  const acc = session.accounts.get(accId)!;
  const amount = Number(event.amount);

  if (acc.frozen) {
    session.history.push({ seq, epochSec: tsInfo.epochSec, event });
    return {
      status: 200,
      body: {
        decision: "DECLINE",
        reason_codes: ["ACCOUNT_FROZEN"],
        matched_rules: [],
        actions: [],
        balance_after: acc.balance,
      },
    };
  }

  if (acc.balance < amount) {
    session.history.push({ seq, epochSec: tsInfo.epochSec, event });
    return {
      status: 200,
      body: {
        decision: "DECLINE",
        reason_codes: ["INSUFFICIENT_FUNDS"],
        matched_rules: [],
        actions: [],
        balance_after: acc.balance,
      },
    };
  }

  // Step 4: facts + rules
  const enabledRules = session.ruleset.rules
    .filter((r) => r.enabled)
    .sort((a, b) =>
      a.priority !== b.priority ? a.priority - b.priority : compareCodePoint(a.id, b.id)
    );

  const refFacts = new Set<string>();
  for (const r of enabledRules) collectConditionFacts(r.when, refFacts);

  const facts: Record<string, unknown> = {};
  for (const k of refFacts) {
    facts[k] = BUILTIN_FACTS.has(k)
      ? computeBuiltIn(k, event, tsInfo, acc.balance, session)
      : computeFeature(k, event, tsInfo.epochSec, session.history);
  }

  const getFact = (name: string): unknown => {
    if (name.startsWith("event.")) return readPath(event, name.slice(6));
    return Object.prototype.hasOwnProperty.call(facts, name) ? facts[name] : undefined;
  };

  const rank: Record<string, number> = { APPROVE: 0, HOLD: 1, DECLINE: 2 };
  const matchedRules: string[] = [];
  const reasons: string[] = [];
  let decision: "APPROVE" | "HOLD" | "DECLINE" | null = null;
  let freeze = false;

  for (const r of enabledRules) {
    if (!evaluateCondition(r.when, getFact)) continue;
    matchedRules.push(r.id);
    if (decision === null || rank[r.then.decision] > rank[decision]) {
      decision = r.then.decision;
    }
    if (r.then.decision === "DECLINE" && r.then.freeze) {
      freeze = true;
    }
    if (r.then.reason !== "NONE" && !reasons.includes(r.then.reason)) {
      reasons.push(r.then.reason);
    }
    if (r.stop) break;
  }

  let finalDecision: "APPROVE" | "HOLD" | "DECLINE";
  let reasonCodes: string[];
  if (matchedRules.length === 0) {
    finalDecision = session.ruleset.default.decision;
    reasonCodes = [session.ruleset.default.reason];
  } else {
    finalDecision = decision!;
    reasonCodes = reasons.length > 0 ? reasons : ["NONE"];
  }

  // Step 5: Hold capacity
  if (finalDecision === "HOLD") {
    const used = session.holdsUsed.get(tsInfo.bucket) ?? 0;
    if (used >= session.holdCapPerHour) {
      finalDecision = "APPROVE";
      reasonCodes = ["HOLD_CAPACITY_EXCEEDED"];
    } else {
      session.holdsUsed.set(tsInfo.bucket, used + 1);
    }
  }

  // Step 6: Freeze
  const actions: Array<{ type: "FREEZE"; account_id: string }> = [];
  if (finalDecision === "DECLINE" && freeze) {
    acc.frozen = true;
    actions.push({ type: "FREEZE", account_id: accId });
  }

  // Step 7: Ledger
  const isInternal = type === "TRANSFER" && event.rail === "INTERNAL";
  if (finalDecision === "APPROVE") {
    acc.balance -= amount;
    if (isInternal) {
      const recv = session.accounts.get(String(readPath(event, "counterparty.account_id")))!;
      recv.balance += amount;
    }
  } else if (finalDecision === "HOLD") {
    acc.balance -= amount;
    session.holds.set(seq, {
      accountId: accId,
      amount,
      receiverId: isInternal ? String(readPath(event, "counterparty.account_id")) : null,
      status: "OPEN",
    });
  }

  if (type === "TRANSFER") {
    session.transferPayeeBySeq.set(seq, String(readPath(event, "counterparty.account_id")));
  }
  session.history.push({ seq, epochSec: tsInfo.epochSec, event });

  if (takaKind && (finalDecision === "HOLD" || finalDecision === "DECLINE")) {
    session.savedReference += takaKind === "FRAUD" ? amount : -1.5 * amount;
  }

  return {
    status: 200,
    body: {
      decision: finalDecision,
      reason_codes: reasonCodes,
      matched_rules: matchedRules,
      actions,
      balance_after: acc.balance,
      facts,
    },
  };
}
