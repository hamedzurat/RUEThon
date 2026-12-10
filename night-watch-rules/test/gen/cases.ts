// Random Night Watch rulesets with expected answers, for test/gen/run.ts.
// Expected conditions come from the generator's own tree. Expected decisions come from
// refDecide() and refHolds() below, which are written separately from src/engine.ts.
import type { Condition, Decision, Json, Op } from "../../src/types.js";

export type Value = string | number | boolean | null;
type Obj = Record<string, any>;

export const OUT = ["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"];
const OUT_NOUN = "outgoing payments (transfers, MFS cash-outs, card payments or bill payments)";
const ORIGIN = Date.parse("2026-12-10T22:00:00+06:00") / 1000; // seconds
const TYPES = ["TRANSFER", "TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY", "LOGIN", "SIM_SWAP", "LOGIN"];
const SEGMENTS = ["STUDENT", "SALARIED", "BUSINESS", "ELDERLY", "EXPAT_FAMILY", "GENERAL"];
const AGE_BANDS = ["18-25", "26-35", "36-45", "46-59", "60+"];
const RAILS = ["NPSB", "BEFTN", "RTGS", "INTERNAL"];
const COUNTRIES = ["BD", "IN", "US", "AE"];
const BILLERS = ["ELECTRICITY", "GAS", "WATER", "INTERNET"];
const MODES = ["ONLINE", "POS"];
const WORDS = ["Prize", "loan", "gift", "লটারি"];
const MEMOS: (string | null | undefined)[] = ["Prize money", "loan repayment", "gift", "rent", "লটারির টাকা", "dinner", null, undefined];
const FAMILIES = ["ACCOUNT_TAKEOVER", "MULE_ACTIVITY", "SOCIAL_ENGINEERING_SCAM", "CARD_TESTING", "DORMANT_REACTIVATION"];

export function rng(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = <T>(a: readonly T[]): T => a[Math.floor(next() * a.length)];
  const chance = (p: number) => next() < p;
  const sample = <T>(arr: readonly T[], n: number): T[] => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) { const j = int(0, i); [a[i], a[j]] = [a[j], a[i]]; }
    return a.slice(0, n);
  };
  return { next, int, pick, chance, sample };
}
export type Rng = ReturnType<typeof rng>;

// ---- the generator's feature menu (Rule Language section 2) ----
export interface Feat {
  keyword: string;
  agg: "count" | "sum" | "max" | "distinct" | "since";
  types: string[];
  key: "account" | "customer" | "card" | "device" | "payee";
  window?: number;
  current?: boolean;
  failed?: boolean;
  say: string;
  range: [number, number];
}
const F = (keyword: string, agg: Feat["agg"], types: string[], key: Feat["key"], window: number | undefined, say: string, range: [number, number], extra: Partial<Feat> = {}): Feat =>
  ({ keyword, agg, types, key, window, say, range, ...extra });
export const FEATURES: Feat[] = [
  ...[10, 15, 20, 25, 30].map(w => F(`f.out_count_${w}m`, "count", OUT, "account", w, `the number of ${OUT_NOUN} from the same account in the ${w} minutes before this one`, [0, 4])),
  ...[15, 30, 60, 90].map(w => F(`f.out_sum_${w}m`, "sum", OUT, "account", w, `the total amount of ${OUT_NOUN} from the same account in the ${w} minutes before this one`, [0, 150000])),
  F("f.out_sum_30m_inc", "sum", OUT, "account", 30, `the total amount of ${OUT_NOUN} from the same account in the 30 minutes before this one, counting this one too`, [0, 150000], { current: true }),
  ...[20, 30, 45, 60].map(w => F(`f.failed_logins_${w}m`, "count", ["LOGIN"], "customer", w, `the number of failed logins by the same customer in the ${w} minutes before this one`, [0, 4], { failed: true })),
  F("f.dev_fail_30m", "count", ["LOGIN"], "device", 30, "the number of failed logins from the same device in the 30 minutes before this one", [0, 4], { failed: true }),
  F("f.card_count_10m", "count", ["CARD_TXN"], "card", 10, "the number of card payments with the same card in the 10 minutes before this one", [0, 4]),
  F("f.card_max_30m", "max", ["CARD_TXN"], "card", 30, "the largest amount of a card payment with the same card in the 30 minutes before this one", [100, 60000]),
  F("f.card_max_120m", "max", ["CARD_TXN"], "card", 120, "the largest amount of a card payment with the same card in the 120 minutes before this one, counting this one too", [100, 60000], { current: true }),
  F("f.cash_count_60m", "count", ["MFS_CASHOUT"], "customer", 60, "the number of MFS cash-outs by the same customer in the 60 minutes before this one", [0, 3]),
  F("f.senders_15m", "distinct", ["TRANSFER"], "payee", 15, "the number of different accounts that sent transfers to this payee in the 15 minutes before this one, counting this one too", [0, 3], { current: true }),
  F("f.mins_since_sim_swap", "since", ["SIM_SWAP"], "customer", undefined, "the number of whole minutes since the customer's latest SIM swap", [0, 180]),
];
const FEAT_BY_KW = new Map(FEATURES.map(f => [f.keyword, f]));

// ---- leaves: each has the condition and the English that says it ----
export interface Leaf { c: Condition; t: string }
const q = (v: string) => `"${v}"`;
const list = (xs: string[]) => xs.map(q).join(", ");

function numeric(r: Rng, fact: string, subject: string, lo: number, hi: number, unit = ""): Leaf {
  const op = r.pick(["gte", "gt", "lte", "lt", "eq", "neq"] as Op[]);
  const v = r.int(lo, hi), u = unit ? " " + unit : "";
  const say: Record<Op, string> = {
    gte: r.chance(0.5) ? `at least ${v}${u}` : `${v}${u} or more`,
    gt: `more than ${v}${u}`,
    lte: r.chance(0.5) ? `${v}${u} or less` : `no more than ${v}${u}`,
    lt: `less than ${v}${u}`,
    eq: `equal to ${v}${u}`,
    neq: `not equal to ${v}${u}`,
  } as Record<Op, string>;
  return { c: { fact, op, value: v }, t: `${subject} is ${say[op]}` };
}

function enumLeaf(r: Rng, fact: string, subject: string, values: string[]): Leaf {
  const op = r.pick(["eq", "neq", "in", "not_in"] as Op[]);
  if (op === "eq") { const v = r.pick(values); return { c: { fact, op, value: v }, t: `${subject} is ${q(v)}` }; }
  if (op === "neq") { const v = r.pick(values); return { c: { fact, op, value: v }, t: `${subject} is not equal to ${q(v)}` }; }
  const vs = r.sample(values, r.int(1, Math.min(3, values.length)));
  return { c: { fact, op, value: vs }, t: op === "in" ? `${subject} is one of these: ${list(vs)}` : `${subject} is none of these: ${list(vs)}` };
}

function boolLeaf(r: Rng, fact: string, whenTrue: string, whenFalse: string): Leaf {
  const v = r.chance(0.5);
  return { c: { fact, op: "eq", value: v }, t: v ? whenTrue : whenFalse };
}

function ageLeaf(r: Rng): Leaf {
  const fact = "event.customer.age_band", v = r.pick(AGE_BANDS);
  if (v === "60+" && r.chance(0.5)) return { c: { fact, op: "eq", value: v }, t: "the customer is aged 60 or more" };
  const op = r.pick(["eq", "neq"] as Op[]);
  return { c: { fact, op, value: v }, t: `the customer's age band ${op === "eq" ? "is" : "is not equal to"} ${q(v)}` };
}

function leaf(r: Rng, used: string[]): Leaf {
  switch (r.pick(["feat", "feat", "feat", "enum", "num", "num", "bool", "memo", "undef", "miss"])) {
    case "feat": {
      const f = r.pick(FEATURES);
      used.push(f.keyword);
      return numeric(r, f.keyword, f.say, f.range[0], f.range[1], f.agg === "sum" || f.agg === "max" ? "Taka" : "");
    }
    case "enum": return r.pick<() => Leaf>([
      () => enumLeaf(r, "event.rail", "the transfer rail", RAILS),
      () => enumLeaf(r, "event.customer.segment", "the customer's segment", SEGMENTS),
      () => enumLeaf(r, "event.merchant.country", "the merchant's country", COUNTRIES),
      () => enumLeaf(r, "event.entry_mode", "the entry mode of the card payment", MODES),
      () => enumLeaf(r, "event.biller_category", "the biller category", BILLERS),
      () => ageLeaf(r),
    ])();
    case "num": return r.pick<() => Leaf>([
      () => numeric(r, "event.amount", "the amount of this payment", 100, 120000, "Taka"),
      () => numeric(r, "account.balance", "the balance the customer could still spend just before this payment", 0, 100000, "Taka"),
      () => numeric(r, "txn.hour", "the hour on a clock in Dhaka when this payment was made", 0, 23),
      () => numeric(r, "txn.amount_pct_of_monthly_avg", "the amount as a whole percent of the customer's average monthly outgoing amount", 0, 300),
    ])();
    case "bool": return r.pick<() => Leaf>([
      () => boolLeaf(r, "counterparty.is_new", "it is a transfer to a payee they have never paid before", "it is a transfer to a payee they have paid before"),
      () => boolLeaf(r, "txn.geo_is_home", "the payment was made in the customer's home city", "the payment was made outside the customer's home city"),
      () => boolLeaf(r, "event.success", "the login worked", "the login did not work"),
    ])();
    case "memo": {
      if (r.chance(0.6)) {
        const vals = r.sample(WORDS, r.int(1, 2));
        return { c: { fact: "event.memo", op: "contains_any", value: vals }, t: `the memo contains any of these, ignoring case: ${list(vals)}` };
      }
      return { c: { fact: "event.memo", op: "is_missing", value: null }, t: "the memo is missing or null" };
    }
    case "undef": {
      if (r.chance(0.5)) return numeric(r, "undefined.risk_score", "the bank's risk score for this customer", 0, 100);
      const w = r.pick([5, 12, 40, 50, 75]);
      return numeric(r, `undefined.out_count_${w}m`, `the number of ${OUT_NOUN} from the same account in the ${w} minutes before this one`, 0, 4);
    }
    default: {
      const subject = r.pick(["the device used", "the memo"]);
      const fact = subject === "the device used" ? "event.device_id" : "event.memo";
      return { c: { fact, op: "is_missing", value: null }, t: `${subject} is missing or null` };
    }
  }
}

// ---- conditions: all / any / not, rendered in the desk's grouping words ----
function condition(r: Rng, depth: number, parent: "all" | "any" | undefined, used: string[]): Leaf {
  const x = r.next();
  if (depth >= 2 || x < 0.4) return leaf(r, used);
  const kind = x < 0.6 ? "all" : x < 0.8 ? "any" : "not";
  if (kind === "not") { const k = condition(r, depth + 1, undefined, used); return { c: { not: k.c }, t: `it is not the case that ${k.t}` }; }
  if (kind === parent) return leaf(r, used);
  const n = r.int(2, 3);
  const kids = Array.from({ length: n }, () => condition(r, depth + 1, kind, used));
  const cs = kids.map(k => k.c), ts = kids.map(k => k.t);
  if (kind === "all") return { c: { all: cs }, t: n === 2 ? `both ${ts[0]} and ${ts[1]}` : `all of these: ${ts.join("; ")}` };
  return { c: { any: cs }, t: n === 2 ? `either ${ts[0]} or ${ts[1]}` : `any one of these: ${ts.join("; ")}` };
}

const DEC_WORD: Record<Decision, string> = { APPROVE: "approve it", HOLD: "hold it for the analysts", DECLINE: "decline it" };
const REASON_WORD: Record<string, string> = {
  NONE: "with no fraud reason", ACCOUNT_TAKEOVER: "as an account takeover", MULE_ACTIVITY: "as mule activity",
  SOCIAL_ENGINEERING_SCAM: "as a social engineering scam", CARD_TESTING: "as card testing", DORMANT_REACTIVATION: "as a dormant reactivation",
};

/** Three wordings of the same rule: condition first, outcome first, two sentences. */
function render(r: Rng, t: string, d: Decision, reason: string, freeze: boolean, stop: boolean): string {
  const act = `${DEC_WORD[d]} ${REASON_WORD[reason]}`;
  const frz = freeze ? "freeze the account" : "";
  const stp = stop ? "don't check any further rules" : "keep checking the rest";
  switch (r.int(0, 2)) {
    case 0: return `If ${t}, ${act}${freeze ? ", " + frz : ""}, and ${stp}.`;
    case 1: return `${act[0].toUpperCase()}${act.slice(1)}${freeze ? " and " + frz : ""} when ${t}, and ${stp}.`;
    default: return `When ${t}, ${act}${freeze ? " and " + frz : ""}. Then ${stp}.`;
  }
}

export interface RuleCase {
  id: string; priority: number; enabled: boolean; text: string;
  when: Condition; then: { decision: Decision; reason: string; freeze: boolean }; stop: boolean;
  features: string[];
}

function genRule(r: Rng, id: string, enabled: boolean): RuleCase {
  const used: string[] = [];
  const cond = condition(r, 0, undefined, used);
  const decision = r.pick<Decision>(["APPROVE", "APPROVE", "HOLD", "HOLD", "DECLINE", "DECLINE"]);
  const reason = decision === "APPROVE" ? "NONE" : r.pick(FAMILIES);
  const freeze = decision === "DECLINE" && r.chance(0.4);
  const stop = r.chance(0.3);
  return {
    id, priority: r.int(1, 3), enabled, text: render(r, cond.t, decision, reason, freeze, stop),
    when: cond.c, then: { decision, reason, freeze }, stop, features: used,
  };
}

// ---- nights: random events for one ruleset, with edge events on the window ends ----
export interface Profile { id: number; segment: string; age_band: string; avg: number; home: string }
export interface Expect { seq: number; decision: Decision; reason_codes: string[]; matched_rules: string[]; freeze: boolean }
export interface RulesetCase {
  version: string; default: { decision: Decision; reason: string };
  rules: RuleCase[]; timeline: { event: Obj; balance: number }[]; expect: Expect[];
}
export interface Suite { seed: number; rulesets: RulesetCase[] }

const iso = (sec: number) => new Date(sec * 1000 + 6 * 3600 * 1000).toISOString().slice(0, 19) + "+06:00";
const pad = (n: number) => String(n).padStart(2, "0");

function mk(r: Rng, type: string, at: number, p: Profile): Obj {
  const e: Obj = {
    session_id: "G", seq: 0, type, ts: iso(at),
    customer: { id: `C-${p.id}`, segment: p.segment, age_band: p.age_band, avg_monthly_out: p.avg, home_geo: p.home, account_age_days: 200 + p.id, last_active_days: r.int(0, 400) },
    account_id: `A-${p.id}`, card_id: r.pick(["K-1", "K-2", "K-3"]),
    device_id: r.chance(0.07) ? null : r.pick(["D-1", "D-2", "D-3"]),
    geo: r.chance(0.7) ? p.home : r.pick(["Chattogram", "Sylhet", "Khulna"]),
  };
  if (OUT.includes(type)) e.amount = r.int(100, 120000);
  if (type === "TRANSFER") {
    e.rail = r.pick(RAILS);
    e.counterparty = { account_id: `X-${r.int(1, 3)}`, bank: "BANK", name: "PAYEE", first_seen: r.chance(0.5) ? null : `2026-0${r.int(1, 9)}-${pad(r.int(10, 28))}` };
  }
  if (type === "TRANSFER" || type === "MFS_CASHOUT") { const m = r.pick(MEMOS); if (m !== undefined) e.memo = m; }
  if (type === "CARD_TXN") { e.merchant = { id: `M-${r.int(1, 3)}`, category: r.pick(["GROCERY", "FUEL", "TRAVEL"]), country: r.pick(COUNTRIES) }; e.entry_mode = r.pick(MODES); }
  if (type === "BILL_PAY") e.biller_category = r.pick(BILLERS);
  if (type === "LOGIN") e.success = r.chance(0.6);
  if (type === "MFS_CASHOUT") e.agent_id = `G-${r.int(1, 3)}`;
  return e;
}

function makeNight(r: Rng, k: number, rules: RuleCase[], dflt: { decision: Decision; reason: string }): RulesetCase {
  const profiles: Profile[] = [1, 2, 3].map(id => ({
    id, segment: r.pick(SEGMENTS), age_band: r.pick(AGE_BANDS), avg: r.int(5000, 120000), home: r.pick(["Dhaka", "Chattogram"]),
  }));
  const raw: { event: Obj; balance: number }[] = [];
  const add = (type: string, at: number, p: Profile) => raw.push({ event: mk(r, type, at, p), balance: r.int(0, 100000) });
  const n = r.int(18, 30);
  for (let i = 0; i < n; i++) add(r.pick(TYPES), ORIGIN + r.int(0, 200 * 60), r.pick(profiles));
  while (raw.filter(x => OUT.includes(x.event.type)).length < 4) add(r.pick(OUT), ORIGIN + r.int(0, 200 * 60), r.pick(profiles));

  // Edge events: one just inside and one just outside each window, measured back from the last money-out event.
  const lastOut = () => raw.filter(x => OUT.includes(x.event.type)).sort((a, b) => a.event.ts.localeCompare(b.event.ts)).pop()!.event;
  const target = lastOut();
  const targetProfile = profiles.find(p => `A-${p.id}` === target.account_id)!;
  for (const kw of new Set(rules.flatMap(x => x.features))) {
    const f = FEAT_BY_KW.get(kw)!;
    if (f.window === undefined || !r.chance(0.85)) continue;
    const other = f.agg === "distinct" ? r.pick(profiles.filter(p => p.id !== targetProfile.id)) : targetProfile;
    const tsSec = Date.parse(target.ts) / 1000;
    for (const back of [f.window * 60, f.window * 60 + 1]) {
      add(r.pick(f.types), tsSec - back, other);
      const e = raw[raw.length - 1].event;
      e.card_id = target.card_id; e.device_id = target.device_id;
      if (e.counterparty) e.counterparty.account_id = target.counterparty?.account_id ?? "X-1";
      if (f.failed && e.type === "LOGIN") e.success = false;
      if (f.agg === "max" || f.agg === "sum") e.amount = r.int(f.range[0], f.range[1]);
    }
  }

  raw.sort((a, b) => Date.parse(a.event.ts) - Date.parse(b.event.ts));
  raw.forEach((x, i) => { x.event.seq = i + 1; });
  const timeline = raw;
  const expect: Expect[] = timeline.filter(x => OUT.includes(x.event.type)).map(x => {
    const past = timeline.filter(y => y.event.seq < x.event.seq).map(y => y.event);
    return { seq: x.event.seq, ...refDecide(rules, dflt, x.event, past, x.balance) };
  });
  return { version: `G-${k}`, default: dflt, rules, timeline, expect };
}

/** Builds `total` rules in rulesets of 1 to 5 rules, each with its own random night. */
export function generate(seed: number, total = 100): Suite {
  const r = rng(seed);
  const texts = new Set<string>();
  const rulesets: RulesetCase[] = [];
  let left = total, k = 0;
  while (left > 0) {
    k++;
    const size = Math.min(left, r.int(1, 5));
    left -= size;
    const rules: RuleCase[] = [];
    for (let i = 0; i < size; i++) {
      let rc: RuleCase;
      do rc = genRule(r, `RS${k}-${"ABCDE"[i]}${r.int(0, 9)}`, !r.chance(0.05)); while (texts.has(rc.text));
      texts.add(rc.text);
      rules.push(rc);
    }
    rulesets.push(makeNight(r, k, rules, pickDefault(r)));
  }
  return { seed, rulesets };
}

function pickDefault(r: Rng): { decision: Decision; reason: string } {
  return r.pick<{ decision: Decision; reason: string }>([
    { decision: "APPROVE", reason: "NONE" }, { decision: "APPROVE", reason: "NONE" }, { decision: "APPROVE", reason: "NONE" },
    { decision: "HOLD", reason: "ACCOUNT_TAKEOVER" }, { decision: "DECLINE", reason: "MULE_ACTIVITY" },
  ]);
}

// ---- reference evaluator: written from the Rule Language, not from src/engine.ts ----
const sec = (ts: string) => Date.parse(ts) / 1000;
function getp(o: Obj, path: string): any {
  let c: any = o;
  for (const p of path.split(".")) { if (c === null || typeof c !== "object" || !(p in c)) return null; c = c[p]; }
  return c ?? null;
}

function refFeature(f: Feat, e: Obj, past: Obj[]): Value {
  const keyPath = { account: "account_id", customer: "customer.id", card: "card_id", device: "device_id", payee: "counterparty.account_id" }[f.key];
  const key = getp(e, keyPath);
  if (key === null) return null;
  const now = sec(e.ts);
  const pool = f.current ? [...past, e] : past;
  const hits = pool.filter(x => f.types.includes(x.type) && getp(x, keyPath) === key
    && (f.window === undefined || (sec(x.ts) >= now - f.window * 60 && sec(x.ts) <= now))
    && (!f.failed || x.success === false));
  switch (f.agg) {
    case "count": return hits.length;
    case "sum": return hits.reduce((s, x) => s + (typeof x.amount === "number" ? x.amount : 0), 0);
    case "max": { const a = hits.map(x => x.amount).filter(n => typeof n === "number"); return a.length ? Math.max(...a) : null; }
    case "distinct": return new Set(hits.map(x => x.account_id)).size;
    case "since": {
      if (!hits.length) return null;
      const last = hits.reduce((p, x) => (x.seq > p.seq ? x : p));
      return Math.floor((now - sec(last.ts)) / 60);
    }
  }
}

function refFact(name: string, e: Obj, past: Obj[], balance: number): Value {
  if (name.startsWith("undefined.")) return null;
  if (name.startsWith("event.")) return getp(e, name.slice("event.".length));
  if (name === "account.balance") return balance;
  if (name === "txn.hour") return Math.floor(((sec(e.ts) + 6 * 3600) % 86400) / 3600);
  if (name === "txn.amount_pct_of_monthly_avg") return typeof e.amount === "number" ? Math.floor((e.amount * 100) / Math.max(1, e.customer.avg_monthly_out)) : null;
  if (name === "txn.geo_is_home") return e.geo == null ? null : e.geo === e.customer.home_geo;
  if (name === "counterparty.is_new") return e.type === "TRANSFER" ? e.counterparty.first_seen === null : null;
  const f = FEAT_BY_KW.get(name);
  return f ? refFeature(f, e, past) : null;
}

/** Rule Language 1.4. Missing facts and wrong types make the leaf false, except is_missing. */
function refCompare(fact: Value, op: Op, value: Json): boolean {
  if (op === "is_missing") return fact === null;
  if (fact === null) return false;
  const same = (a: unknown, b: unknown) => typeof a === typeof b && a === b;
  const nums = typeof fact === "number" && typeof value === "number";
  switch (op) {
    case "eq": return same(fact, value);
    case "neq": return value !== null && typeof fact === typeof value && fact !== value;
    case "gt": return nums && fact > (value as number);
    case "gte": return nums && fact >= (value as number);
    case "lt": return nums && fact < (value as number);
    case "lte": return nums && fact <= (value as number);
    case "in": return Array.isArray(value) && value.some(v => same(v, fact));
    case "not_in": return Array.isArray(value) && !value.some(v => same(v, fact));
    case "contains_any": {
      const hay = String(fact).normalize("NFC").toLowerCase();
      return typeof fact === "string" && Array.isArray(value) && value.some(v => typeof v === "string" && hay.includes(v.normalize("NFC").toLowerCase()));
    }
  }
}

export function refHolds(c: Condition, e: Obj, past: Obj[], balance: number): boolean {
  if ("all" in c) return c.all.every(x => refHolds(x, e, past, balance));
  if ("any" in c) return c.any.some(x => refHolds(x, e, past, balance));
  if ("not" in c) return !refHolds(c.not, e, past, balance);
  return refCompare(refFact(c.fact, e, past, balance), c.op, c.value);
}

/** Documented assumption (README): DECLINE > HOLD > APPROVE; reasons in order, without repeats or NONE. */
export function refDecide(rules: RuleCase[], dflt: { decision: Decision; reason: string }, e: Obj, past: Obj[], balance: number): Omit<Expect, "seq"> {
  const order = rules.filter(r => r.enabled).sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const matched: RuleCase[] = [];
  for (const rule of order) {
    if (!rule.enabled || !refHolds(rule.when, e, past, balance)) continue;
    matched.push(rule);
    if (rule.stop) break;
  }
  if (!matched.length) return { decision: dflt.decision, reason_codes: [dflt.reason], matched_rules: [], freeze: false };
  const decision: Decision = matched.some(m => m.then.decision === "DECLINE") ? "DECLINE"
    : matched.some(m => m.then.decision === "HOLD") ? "HOLD" : "APPROVE";
  const reasons = [...new Set(matched.map(m => m.then.reason))].filter(x => x !== "NONE");
  return {
    decision, reason_codes: reasons.length ? reasons : ["NONE"], matched_rules: matched.map(m => m.id),
    freeze: decision === "DECLINE" && matched.some(m => m.then.decision === "DECLINE" && m.then.freeze),
  };
}

/** Sorts keys and sibling order, flattens same-kind groups, and maps every undefined.* to one name. */
export function canon(c: unknown): Json {
  const x = c as any;
  if (Array.isArray(x.all) || Array.isArray(x.any)) {
    const kind = Array.isArray(x.all) ? "all" : "any";
    const kids: Json[] = [];
    for (const k of x[kind]) {
      const n: any = canon(k);
      if (n && typeof n === "object" && !Array.isArray(n) && Array.isArray(n[kind])) kids.push(...n[kind]);
      else kids.push(n);
    }
    kids.sort(byJson);
    return kids.length === 1 ? kids[0] : { [kind]: kids };
  }
  if (x.not !== undefined) return { not: canon(x.not) };
  let value: Json = x.value === undefined ? null : x.value;
  if (Array.isArray(value)) value = [...value].sort(byJson);
  const fact = String(x.fact).startsWith("undefined.") ? "undefined.*" : x.fact;
  return { fact, op: x.op, value };
}
const byJson = (a: unknown, b: unknown) => { const x = JSON.stringify(a), y = JSON.stringify(b); return x < y ? -1 : x > y ? 1 : 0; };
