import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Condition, CompiledRule, Json, Op } from "../src/types.js";

export const L = (fact: string, op: Op, value: Json = null): Condition => ({ fact, op, value });
export const rule = (id: string, when: Condition, then: Partial<CompiledRule["then"]> = {}, stop = false, priority = 10): CompiledRule =>
  ({ id, priority, when, then: { decision: "HOLD", reason: "ACCOUNT_TAKEOVER", freeze: false, ...then }, stop });

/** 22:00 + minutes (+ seconds) on 10 December, rolling past midnight. */
export const at = (min: number, sec = 0) =>
  new Date(Date.parse("2026-12-10T22:00:00+06:00") + (min * 60 + sec + 6 * 3600) * 1000).toISOString().slice(0, 19) + "+06:00";
export const customer = (id = "C-1", extra = {}) => ({ id, segment: "SALARIED", age_band: "26-35", avg_monthly_out: 30000, home_geo: "Dhaka", account_age_days: 100, last_active_days: 1, ...extra });

let seq = 1;
export const ev = (type: string, min: number, extra: Record<string, unknown> = {}, sec = 0) => {
  const base: Record<string, unknown> = { session_id: "S", seq: seq++, type, ts: at(min, sec), customer: customer() };
  if (["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"].includes(type)) Object.assign(base, { account_id: "A-1", amount: 1000 });
  if (type === "TRANSFER") Object.assign(base, { rail: "NPSB", device_id: "D-1", geo: "Dhaka", counterparty: { account_id: "X-1", bank: "B", name: "N", first_seen: null } });
  if (type === "MFS_CASHOUT") Object.assign(base, { agent_id: "G-1", geo: "Dhaka" });
  if (type === "CARD_TXN") Object.assign(base, { card_id: "K-1", entry_mode: "POS", merchant: { id: "M", category: "GROCERY", country: "BD" } });
  if (type === "LOGIN") Object.assign(base, { device_id: "D-1", geo: "Dhaka", success: true });
  return { ...base, ...extra } as any;
};

/** The form the LLM answers with. */
export const answer = (when: Condition, index = 0) => ({ index, when });

export type Reply = { status?: number; headers?: Record<string, string>; delay?: number; answer?: (texts: string[]) => any[]; content?: string };
/** A stand-in for the LLM API. `reply` decides what each call gets. */
export async function fakeLlm(reply: (model: string, texts: string[], call: number) => Reply) {
  const calls: { model: string; texts: string[]; body: any }[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const p of req) raw += p;
    const body = JSON.parse(raw);
    const texts = body.messages[1].content.split(/^RULE \d+: /m).slice(1).map((t: string) => t.split("\n(An earlier answer")[0].trim());
    calls.push({ model: body.model, texts, body });
    const r = reply(body.model, texts, calls.length);
    await new Promise(ok => setTimeout(ok, r.delay ?? 0));
    res.writeHead(r.status ?? 200, { "Content-Type": "application/json", ...r.headers });
    res.end(JSON.stringify({ choices: [{ message: { content: r.content ?? JSON.stringify({ rules: r.answer?.(texts) ?? [] }) } }] }));
  });
  await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    calls, target: (model: string) => ({ name: model, baseUrl, key: "k", model, coolUntil: 0 }),
    close: () => { server.closeAllConnections(); server.close(); },
  };
}
