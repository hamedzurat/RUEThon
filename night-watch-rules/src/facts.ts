import { BUILTINS, EVENT_FIELDS, FEATURES, KEY_PATH, OUT, type Feature } from "./keywords.js";
import type { BankEvent, EvaluateContext } from "./types.js";

export type Value = string | number | boolean | null;

export function get(obj: any, path: string): any {
  let cur = obj;
  for (const p of path.split(".")) {
    if (cur === null || typeof cur !== "object" || Array.isArray(cur) || !Object.hasOwn(cur, p)) return null;
    cur = cur[p];
  }
  return cur ?? null;
}

const secs = (ts: string) => Math.floor(Date.parse(ts) / 1000);
const DAY = 86400;
const dhaka = (ts: string) => secs(ts) + 6 * 3600;

function passes(e: BankEvent, where: Feature["where"]): boolean {
  switch (where) {
    case undefined: return true;
    case "failed": return e.success === false;
    case "succeeded": return e.success === true;
    case "new_payee": return get(e, "counterparty.first_seen") === null;
    case "amount>=10000": return typeof e.amount === "number" && e.amount >= 10000;
    case "amount<=100": return typeof e.amount === "number" && e.amount <= 100;
  }
}

function feature(x: Feature, event: BankEvent, history: BankEvent[]): Value {
  const key = get(event, KEY_PATH[x.key]);
  if (key === null) return null;
  const now = secs(event.ts);
  const pool = x.current ? [...history, event] : history;
  const hits = pool.filter(e => x.types.includes(e.type) && get(e, KEY_PATH[x.key]) === key && passes(e, x.where)
    && (x.window === undefined || (secs(e.ts) >= now - x.window * 60 && secs(e.ts) <= now)));
  const last = hits[hits.length - 1];
  const amounts = () => hits.map(e => e.amount).filter((a): a is number => typeof a === "number");
  switch (x.agg) {
    case "count": return hits.length;
    case "sum": return amounts().reduce((a, b) => a + b, 0);
    case "max": { const a = amounts(); return a.length ? a.reduce((m, v) => (v > m ? v : m)) : null; }
    case "distinct": return new Set(hits.map(e => get(e, x.field!)).filter(v => v !== null)).size;
    case "last": return last ? get(last, x.field!) : null;
    case "since": return last ? Math.floor((now - secs(last.ts)) / 60) : null;
  }
}

function builtin(name: string, e: BankEvent, history: BankEvent[], ctx: EvaluateContext): Value {
  const transfer = e.type === "TRANSFER";
  switch (name) {
    case "account.balance": return ctx.balance;
    case "txn.hour": return Math.floor((dhaka(e.ts) % DAY) / 3600);
    case "txn.geo_is_home": return get(e, "geo") === null ? null : e.geo === get(e, "customer.home_geo");
    case "txn.amount_pct_of_monthly_avg":
      return Number((BigInt(e.amount) * 100n) / BigInt(Math.max(1, e.customer.avg_monthly_out)));
  }
  if (!transfer) return null;
  const payee = get(e, "counterparty.account_id"), seen = get(e, "counterparty.first_seen");
  switch (name) {
    case "counterparty.is_new": return seen === null;
    case "counterparty.first_seen_days":
      return seen === null ? null : Math.floor(dhaka(e.ts) / DAY) - Math.floor(Date.parse(seen + "T00:00:00Z") / 1000 / DAY);
    case "counterparty.confirmed_fraud":
      return history.some(v => v.type === "ANALYST_VERDICT" && v.verdict === "FRAUD"
        && history.some(t => t.seq === v.ref_seq && t.seq < v.seq && t.type === "TRANSFER" && get(t, "counterparty.account_id") === payee));
    case "counterparty.mins_since_beneficiary_add": {
      const adds = history.filter(b => b.type === "BENEFICIARY_ADD" && get(b, "customer.id") === get(e, "customer.id")
        && get(b, "beneficiary.account_id") === payee);
      return adds.length ? Math.floor((secs(e.ts) - secs(adds[adds.length - 1].ts)) / 60) : null;
    }
  }
  return null;
}

/** Value of any keyword. Anything the table does not define is missing (null). */
export function factValue(name: string, event: BankEvent, history: BankEvent[], ctx: EvaluateContext): Value {
  if (Object.hasOwn(FEATURES, name)) return feature(FEATURES[name], event, history);
  if (Object.hasOwn(BUILTINS, name)) return builtin(name, event, history, ctx);
  if (Object.hasOwn(EVENT_FIELDS, name)) return get(event, name.slice("event.".length));
  return null;
}

export const isMoneyOut = (type: string) => OUT.includes(type);
