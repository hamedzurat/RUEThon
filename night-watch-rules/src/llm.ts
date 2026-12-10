import { FIELD_TABLE } from "./keywords.js";

// The fixed part comes first so that the provider can cache it.
export const SYSTEM = `Translate the CONDITION of each bank fraud rule into JSON. Translate exactly; never fix, simplify or improve a rule, even if it looks wrong.

Output: {"rules":[{"index":0,"when":CONDITION}]}
CONDITION is one of: {"all":[CONDITION,...]} {"any":[CONDITION,...]} {"not":CONDITION} {"fact":FACT,"op":OP,"value":VALUE}

OP
gte: X or more, at least X. gt: more than X. lte: X or less, no more than X. lt: less than X.
eq: is. neq: is not equal to, is something other than. in: is one of. not_in: is none of, even for a list of one. contains_any: contains any of these. is_missing: is missing or null (value null).
"it is not the case that ..." is {"not":...} around the whole group it covers, never neq.

FACT is one of three kinds.
1) A name from this list:
${FIELD_TABLE}
2) Anything counted, added up or looked up among EARLIER events. Describe it, always with 7 parts:
h|measure|event types|same|minutes|only|this
measure: count, sum (total amount), max (largest amount), since (minutes since the latest one), last_memo, last_method, last_new_device, distinct_agent, distinct_account, distinct_customer, distinct_device (number of different ones)
event types: LOGIN, SIM_SWAP, DEVICE_CHANGE, PASSWORD_RESET, TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY, joined by commas. Outgoing payments of all four kinds: OUT
same: account, customer, card, device or payee: what those events share with this one
minutes: the length of the window, exactly as said; - for since and last_*
only: failed, succeeded, new_payee, amount>=N, amount<=N, or - when every such event counts
this: yes if the rule says this event itself counts too, else no
3) undefined.short_name for anything else, such as a risk score.

VALUE
Copy numbers and quoted text exactly, with case, spaces and Bangla. Keep the stated type: the number 1 is 1, the string "7000" is "7000". Yes/no facts are true or false, unless the rule names another type: "whether the payee is new equals the number 1" is counterparty.is_new eq 1, not true.
Plain words become the exact value: elderly "ELDERLY", aged 60 or more "60+", sent by RTGS "RTGS", online "ONLINE".

Add nothing. A transfer to a payee never paid before is only counterparty.is_new eq true. Use event.type only when nothing else says it. Leave out the outcome (approve, hold, decline, reason, freeze, further rules).

EXAMPLE
RULE 0: Decline it as an account takeover when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Don't check any further rules.
RULE 1: If it is not the case that the merchant's country is none of these: "BD", "IN", hold it as card testing, and keep checking the rest.
RULE 2: If the same device had 3 or more failed logins in the 35 minutes before this event, hold it as an account takeover, and keep checking the rest.
{"rules":[{"index":0,"when":{"all":[{"fact":"h|since|SIM_SWAP|customer|-|-|no","op":"lte","value":60},{"fact":"counterparty.is_new","op":"eq","value":true},{"any":[{"fact":"event.amount","op":"gte","value":50000},{"fact":"h|count|OUT|account|10|-|no","op":"gte","value":1}]}]}},{"index":1,"when":{"not":{"fact":"event.merchant.country","op":"not_in","value":["BD","IN"]}}},{"index":2,"when":{"fact":"h|count|LOGIN|device|35|failed|no","op":"gte","value":3}}]}`;

const obj = (properties: Record<string, unknown>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const COND = { $ref: "#/$defs/condition" }, SCALARS = [{ type: "string" }, { type: "integer" }, { type: "boolean" }];
const SCHEMA = {
  ...obj({ rules: { type: "array", items: obj({ index: { type: "integer" }, when: COND }) } }),
  $defs: { condition: { anyOf: [
    obj({ all: { type: "array", items: COND } }), obj({ any: { type: "array", items: COND } }), obj({ not: COND }),
    obj({ fact: { type: "string" }, op: { type: "string", enum: ["eq", "neq", "gt", "gte", "lt", "lte", "in", "not_in", "contains_any", "is_missing"] },
      value: { anyOf: [...SCALARS, { type: "null" }, { type: "array", items: { anyOf: SCALARS } }] } }),
  ] } },
};

export interface Target { name: string; baseUrl: string; key: string; model: string; coolUntil: number; /** 0: schema, 1: no schema, 2: no options at all */ level?: number }

export class RateLimited extends Error { constructor(public waitMs: number, m: string) { super(m); } }

export function targetsFromEnv(env = process.env): Target[] {
  const make = (name: string, key?: string, baseUrl?: string, models?: string): Target[] =>
    key && baseUrl && models ? models.split(",").map(m => m.trim()).filter(Boolean)
      .map(model => ({ name: `${name}:${model}`, key, baseUrl: baseUrl.replace(/\/+$/, ""), model, coolUntil: 0 })) : [];
  return [
    ...make("groq", env.GROQ_API_KEY, env.GROQ_BASE_URL || "https://api.groq.com/openai/v1",
      env.GROQ_MODELS || "openai/gpt-oss-120b,openai/gpt-oss-20b,qwen/qwen3.8-27b"),
    ...make("backup", env.BACKUP_API_KEY, env.BACKUP_BASE_URL, env.BACKUP_MODELS),
  ];
}

/** One call for several rules. Returns the raw JSON of each rule by its index. */
export async function ask(t: Target, rules: { text: string; problem?: string }[], timeoutMs: number): Promise<Map<number, any>> {
  const user = rules.map((r, i) => `RULE ${i}: ${r.text}${r.problem ? `\n(An earlier answer for this rule was rejected: ${r.problem})` : ""}`).join("\n");
  const signal = AbortSignal.timeout(Math.max(1, timeoutMs));
  const send = () => {
    const level = t.level ?? 0, body: Record<string, unknown> = { model: t.model, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: user }] };
    if (level < 1) body.response_format = { type: "json_schema", json_schema: { name: "rules", strict: true, schema: SCHEMA } };
    if (level < 2) {
      if (/gpt-oss/.test(t.model)) Object.assign(body, { reasoning_effort: "low", temperature: 0, max_completion_tokens: 2500 });
      else if (/qwen/.test(t.model)) Object.assign(body, { reasoning_effort: "none", temperature: 0, max_completion_tokens: 900 });
    }
    return fetch(t.baseUrl + "/chat/completions", {
      method: "POST", signal, body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${t.key}` },
    });
  };
  let res = await send();
  while (res.status === 400 && (t.level ?? 0) < 2) {
    const why = await res.text();
    if (/json_validate_failed|Generated JSON|Failed to (generate|validate)/i.test(why)) throw new Error(`HTTP 400 ${why.slice(0, 200)}`);
    t.level = (t.level ?? 0) + 1; // the model refuses an option: remember to leave it out
    console.warn(`${t.name} refused an option, using level ${t.level}: ${why.slice(0, 200)}`);
    res = await send();
  }
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300), message = `HTTP ${res.status} ${detail}`;
    if (res.status === 429) throw new RateLimited(Math.max(1, Number(res.headers.get("retry-after")) || 5) * 1000, message);
    if ([401, 403, 404, 413].includes(res.status)) throw new RateLimited(60_000, message);
    throw new Error(message);
  }
  const content: string = ((await res.json()) as any)?.choices?.[0]?.message?.content ?? "";
  const json = JSON.parse(content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1));
  return new Map((json.rules ?? []).map((r: any) => [r.index, r]));
}
