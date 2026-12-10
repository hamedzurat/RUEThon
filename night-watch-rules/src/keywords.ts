// Rule Language section 2, as data. The same data drives the calculation AND the LLM prompt.
export const OUT = ["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"];

export type Key = "account" | "customer" | "card" | "device" | "payee";
export const KEY_PATH: Record<Key, string> = {
  account: "account_id", customer: "customer.id", card: "card_id",
  device: "device_id", payee: "counterparty.account_id",
};

export interface Feature {
  agg: "count" | "sum" | "max" | "distinct" | "last" | "since";
  types: string[];
  key: Key;
  field?: string;          // what is measured (distinct, last)
  window?: number;         // minutes
  current?: boolean;       // the current event also counts
  where?: "failed" | "succeeded" | "new_payee" | "amount>=10000" | "amount<=100";
}

const T = ["TRANSFER"], M = ["MFS_CASHOUT"], C = ["CARD_TXN"], B = ["BILL_PAY"], L = ["LOGIN"];
const f: Record<string, Feature> = {
  agents_90m: { agg: "distinct", field: "agent_id", types: M, key: "account", window: 90, current: true },
  bills_20m: { agg: "count", types: B, key: "account", window: 20 },
  card_cnt_5m: { agg: "count", types: C, key: "card", window: 5 },
  card_count_10m: { agg: "count", types: C, key: "card", window: 10 },
  card_txn_15m: { agg: "count", types: C, key: "card", window: 15 },
  card_30m: { agg: "count", types: C, key: "card", window: 30 },
  card_max_30m: { agg: "max", types: C, key: "card", window: 30 },
  card_max_120m: { agg: "max", types: C, key: "card", window: 120, current: true },
  small_card_10m: { agg: "count", types: C, key: "card", window: 10, where: "amount<=100" },
  cashouts_10m: { agg: "count", types: M, key: "account", window: 10 },
  cash_count_60m: { agg: "count", types: M, key: "customer", window: 60 },
  cash_max_45m: { agg: "max", types: M, key: "account", window: 45 },
  senders_15m: { agg: "distinct", field: "account_id", types: T, key: "payee", window: 15, current: true },
  cp_senders_30m: { agg: "distinct", field: "account_id", types: T, key: "payee", window: 30, current: true },
  senders_to_cp_60m: { agg: "distinct", field: "account_id", types: T, key: "payee", window: 60, current: true },
  payers_60m: { agg: "distinct", field: "account_id", types: T, key: "payee", window: 60 },
  cust_amt_60m: { agg: "sum", types: ["TRANSFER", "LOGIN"], key: "customer", window: 60 },
  dev_big_60m: { agg: "count", types: ["TRANSFER", "MFS_CASHOUT"], key: "device", window: 60, where: "amount>=10000" },
  dev_fail_30m: { agg: "count", types: L, key: "device", window: 30, where: "failed" },
  dev_people_60m: { agg: "distinct", field: "customer.id", types: ["LOGIN", "TRANSFER"], key: "device", window: 60 },
  devices_60m: { agg: "distinct", field: "device_id", types: L, key: "customer", window: 60 },
  failed_25m: { agg: "count", types: L, key: "customer", window: 25, where: "failed" },
  last_memo: { agg: "last", field: "memo", types: T, key: "account" },
  last_out_memo: { agg: "last", field: "memo", types: ["TRANSFER", "MFS_CASHOUT"], key: "account" },
  last_reset_method: { agg: "last", field: "method", types: ["PASSWORD_RESET"], key: "customer" },
  new_device: { agg: "last", field: "new_device_id", types: ["DEVICE_CHANGE"], key: "customer" },
  mins_since_device_change: { agg: "since", types: ["DEVICE_CHANGE"], key: "customer" },
  mins_since_fail: { agg: "since", types: L, key: "customer", where: "failed" },
  mins_since_login: { agg: "since", types: L, key: "customer", where: "succeeded" },
  mins_since_out: { agg: "since", types: OUT, key: "account" },
  mins_since_reset: { agg: "since", types: ["PASSWORD_RESET"], key: "customer" },
  mins_since_sim_swap: { agg: "since", types: ["SIM_SWAP"], key: "customer" },
  out_cnt_60m: { agg: "count", types: OUT, key: "account", window: 60 },
  out_new_sum_90m: { agg: "sum", types: T, key: "account", window: 90, where: "new_payee" },
  out_sum_30m_inc: { agg: "sum", types: OUT, key: "account", window: 30, current: true },
  tr_max_60m: { agg: "max", types: T, key: "account", window: 60 },
};
for (const n of [20, 30, 45, 60]) f[`failed_logins_${n}m`] = { agg: "count", types: L, key: "customer", window: n, where: "failed" };
for (const n of [10, 15, 20, 25, 30]) f[`out_count_${n}m`] = { agg: "count", types: OUT, key: "account", window: n };
for (const n of [15, 30, 60, 90]) f[`out_sum_${n}m`] = { agg: "sum", types: OUT, key: "account", window: n };

export const FEATURES: Record<string, Feature> = Object.fromEntries(Object.entries(f).map(([k, v]) => ["f." + k, v]));

export const BUILTINS: Record<string, string> = {
  "account.balance": "what the customer could still spend just before this event",
  "txn.hour": "Dhaka clock hour of the event, 0-23",
  "txn.geo_is_home": "boolean: the event was made in the customer's home city/district",
  "txn.amount_pct_of_monthly_avg": "amount as a whole percent of the customer's average monthly outgoing amount",
  "counterparty.is_new": "boolean: this is a transfer to a payee this customer has never paid before",
  "counterparty.first_seen_days": "calendar days since the customer first paid this payee",
  "counterparty.confirmed_fraud": "boolean: the bank's analysts confirmed this payee as a fraudster",
  "counterparty.mins_since_beneficiary_add": "minutes since this customer last ADDED (saved) this payee as a beneficiary; missing if never added",
};

export const EVENT_FIELDS: Record<string, string> = {
  "event.type": "event type: LOGIN, DEVICE_CHANGE, SIM_SWAP, PASSWORD_RESET, BENEFICIARY_ADD, TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY, SALARY_CREDIT, REMITTANCE_IN, ANALYST_VERDICT",
  "event.amount": "amount of this event in Taka",
  "event.account_id": "customer's own account",
  "event.customer.id": "customer",
  "event.customer.segment": "STUDENT, SALARIED, BUSINESS, ELDERLY, EXPAT_FAMILY, GENERAL",
  "event.customer.age_band": "18-25, 26-35, 36-45, 46-59, 60+",
  "event.customer.account_age_days": "days since the account was opened",
  "event.customer.last_active_days": "days since last active before tonight",
  "event.customer.avg_monthly_out": "average monthly outgoing Taka",
  "event.customer.home_geo": "usual city/district",
  "event.geo": "where this event was made",
  "event.device_id": "device used",
  "event.rail": "transfer rail: NPSB, BEFTN, RTGS, INTERNAL",
  "event.memo": "memo of this event",
  "event.counterparty.account_id": "payee's account",
  "event.counterparty.bank": "payee's bank",
  "event.counterparty.name": "payee's name",
  "event.counterparty.first_seen": "date this customer first PAID this payee, null if never",
  "event.agent_id": "MFS agent",
  "event.card_id": "card used",
  "event.merchant.id": "merchant",
  "event.merchant.category": "what the merchant sells",
  "event.merchant.country": "merchant's country",
  "event.entry_mode": "how the card was used: ONLINE, POS",
  "event.biller_category": "kind of bill",
  "event.source": "who paid the salary",
  "event.source_country": "where the remittance came from",
  "event.success": "boolean: whether this login worked",
  "event.old_device_id": "device before the change",
  "event.new_device_id": "device after the change",
  "event.method": "how the password was reset (this event)",
  "event.beneficiary.account_id": "account saved as payee",
  "event.beneficiary.bank": "saved payee's bank",
  "event.beneficiary.name": "saved payee's name",
  "event.ref_seq": "seq the verdict is about",
  "event.verdict": "FRAUD, LEGIT",
};

/** Values the desk may say in plain words, without quotes. */
export const ENUMS = new Set([
  "LOGIN", "DEVICE_CHANGE", "SIM_SWAP", "PASSWORD_RESET", "BENEFICIARY_ADD", "TRANSFER", "MFS_CASHOUT", "CARD_TXN",
  "BILL_PAY", "SALARY_CREDIT", "REMITTANCE_IN", "ANALYST_VERDICT", "STUDENT", "SALARIED", "BUSINESS", "ELDERLY",
  "EXPAT_FAMILY", "GENERAL", "18-25", "26-35", "36-45", "46-59", "60+", "NPSB", "BEFTN", "RTGS", "INTERNAL",
  "ONLINE", "POS", "FRAUD", "LEGIT",
]);

export const isKnown = (fact: string) => fact in FEATURES || fact in BUILTINS || fact in EVENT_FIELDS;

export const FIELD_TABLE = Object.entries({ ...EVENT_FIELDS, ...BUILTINS }).map(([k, v]) => `${k}: ${v}`).join("\n");

export const KNOWN_WINDOWS = new Set(Object.values(FEATURES).flatMap(x => (x.window ? [String(x.window)] : [])));

const MEASURE: Record<string, Pick<Feature, "agg" | "field">> = {
  count: { agg: "count" }, sum: { agg: "sum" }, max: { agg: "max" }, since: { agg: "since" },
  last_memo: { agg: "last", field: "memo" }, last_method: { agg: "last", field: "method" }, last_new_device: { agg: "last", field: "new_device_id" },
  distinct_agent: { agg: "distinct", field: "agent_id" }, distinct_account: { agg: "distinct", field: "account_id" },
  distinct_customer: { agg: "distinct", field: "customer.id" }, distinct_device: { agg: "distinct", field: "device_id" },
};

/**
 * Finds the exact keyword for what the LLM described: h|measure|types|same|minutes|filter|this event counts.
 * No match means the table does not define it, so it becomes a missing fact.
 */
export function resolveHistory(spec: string): string {
  const [, measure = "", types = "", same = "", minutes = "", filter = "", current = ""] = spec.split("|").map(x => x.trim());
  const none = "undefined." + [measure, types, same, minutes, filter].join("_").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toLowerCase();
  const m = MEASURE[measure.toLowerCase()];
  if (!m) return none;
  const list = [...new Set(types.toUpperCase().split(/[,+\s]+/).filter(Boolean).flatMap(t => (t === "OUT" ? OUT : [t])))].sort().join();
  if (m.agg === "since" && list === "BENEFICIARY_ADD") return "counterparty.mins_since_beneficiary_add";
  const where = filter.replace(/\s/g, "").toLowerCase(), window = /^\d+$/.test(minutes) ? Number(minutes) : undefined;
  const key = same.toLowerCase();
  // Each customer owns exactly one account, so "same customer" and "same account" are the same thing.
  const sameKey = (k: string) => k === key || (["account", "customer"].includes(k) && ["account", "customer"].includes(key));
  const hits = Object.entries(FEATURES).filter(([, x]) => x.agg === m.agg && x.field === m.field && x.window === window
    && [...x.types].sort().join() === list && (x.where ?? "-") === (where || "-") && sameKey(x.key));
  const pick = hits.length > 1 ? hits.filter(([, x]) => !!x.current === /^(yes|true)$/i.test(current)) : hits;
  return pick.length === 1 ? pick[0][0] : none;
}

/** Accepts a keyword, an h|... description, or a keyword with the wrong prefix. */
export function resolveFact(name: string): string | null {
  const n = name.trim();
  if (/^h\|/i.test(n)) return resolveHistory(n);
  if (isKnown(n) || /^undefined\../.test(n)) return n;
  const tail = n.split(".").pop()!;
  const same = [...Object.keys(FEATURES), ...Object.keys(BUILTINS), ...Object.keys(EVENT_FIELDS)].filter(k => k.split(".").pop() === tail);
  if (same.length === 1) return same[0];
  return !same.length && /^[a-z0-9_]+$/i.test(n) ? "undefined." + n : null; // a plain name such as risk_score
}
