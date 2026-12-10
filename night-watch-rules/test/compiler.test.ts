import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { CompilationError, Compiler, type CompilerOptions } from "../src/compiler.js";
import { buildTree, checkAgainstText } from "../src/check.js";
import { FEATURES, resolveFact } from "../src/keywords.js";
import { parseOutcome } from "../src/outcome.js";
import { makeServer } from "../src/server.js";
import type { Condition, Ruleset } from "../src/types.js";
import { fakeLlm, answer, L, type Reply } from "./helpers.js";

const END = ", hold it as mule activity, and keep checking the rest.";
const rs = (...texts: string[]): Ruleset => ({ version: "T", default: { decision: "APPROVE", reason: "NONE" }, rules: texts.map((text, i) => ({ id: "R" + i, priority: i, enabled: true, text })) });
const mk = (targets: any[], o: CompilerOptions = {}) => new Compiler({ targets, cacheFile: null, budgetMs: 1500, hedgeMs: 300, log: () => {}, ...o });
const give = (...cs: Condition[]): Reply => ({ answer: () => cs.map(answer) });

const BIG = "If the amount is more than 500 Taka" + END, big = L("event.amount", "gt", 500);

test("outcome words", () => {
  const o = (t: string) => { const x = parseOutcome(t); return [x.decision, x.reason, x.freeze, x.stop]; };
  assert.deepEqual(o("If x, then decline it as an account takeover, freeze the account, and don't check any further rules."), ["DECLINE", "ACCOUNT_TAKEOVER", true, true]);
  assert.deepEqual(o("Hold it for the analysts as card testing when x. Keep checking the rest."), ["HOLD", "CARD_TESTING", false, false]);
  assert.deepEqual(o("Approve it with no fraud reason if x, and don’t check any further rules."), ["APPROVE", "NONE", false, true]);
  assert.deepEqual(o('If the memo contains "decline it as card testing", hold it as a social engineering scam and keep checking the rest.'), ["HOLD", "SOCIAL_ENGINEERING_SCAM", false, false]);
  assert.throws(() => o("If x, hold it and keep checking the rest."));
});

test("good answer is cached, disabled rules are never sent", async () => {
  const llm = await fakeLlm(() => give(big));
  const c = mk([llm.target("m")]), set = rs(BIG, "disabled");
  set.rules[1].enabled = false;
  const [a, b] = await Promise.all([c.compileRuleset(set), c.compileRuleset(set)]);
  await c.compileRuleset(set);
  assert.deepEqual(a, b);
  assert.deepEqual(a.rules.map(r => [r.id, r.when, r.then.decision, r.stop]), [["R0", big, "HOLD", false]]);
  assert.equal(llm.calls.length, 1);
  llm.close();
});

test("wrong number is rejected and corrected by the next model; only the bad rule is asked again", async () => {
  const two = "If the amount is at least 70 Taka" + END;
  const llm = await fakeLlm((_, texts) => texts.length === 2 ? give(big, L("event.amount", "gte", 700)) : give(L("event.amount", "gte", 70)));
  const r = await mk([llm.target("a"), llm.target("b")]).compileRuleset(rs(BIG, two));
  assert.deepEqual(r.rules.map(x => x.when), [big, L("event.amount", "gte", 70)]);
  assert.deepEqual(llm.calls.map(c => [c.model, c.texts.length]), [["a", 2], ["b", 1]]);
  llm.close();
});

test("rate limit moves to the next model at once and the limited one rests", async () => {
  const llm = await fakeLlm(m => m === "a" ? { status: 429, headers: { "retry-after": "30" } } : give(big));
  const c = mk([llm.target("a"), llm.target("b")]);
  const t = Date.now();
  await c.compileRuleset(rs(BIG));
  await c.compileRuleset(rs(BIG.replace("If", "When")));
  assert.ok(Date.now() - t < 280);
  assert.deepEqual(llm.calls.map(x => x.model), ["a", "b", "b"]);
  llm.close();
});

test("slow model is hedged; dead API fails inside the budget", async () => {
  const llm = await fakeLlm(m => m === "slow" ? { delay: 5000 } : give(big));
  let t = Date.now();
  await mk([llm.target("slow"), llm.target("fast")]).compileRuleset(rs(BIG));
  assert.ok(Date.now() - t < 900);
  t = Date.now();
  await assert.rejects(mk([llm.target("slow")], { budgetMs: 700 }).compileRuleset(rs(BIG)), CompilationError);
  assert.ok(Date.now() - t < 1000);
  await assert.rejects(mk([]).compileRuleset(rs(BIG)), CompilationError);
  llm.close();
});

test("option refused with 400 is retried without options", async () => {
  const llm = await fakeLlm((_, __, n) => n === 1 ? { status: 400 } : { content: "Here:\n```json\n" + JSON.stringify({ rules: [answer(big)] }) + "\n```" });
  await mk([llm.target("m")]).compileRuleset(rs(BIG));
  assert.equal(llm.calls[0].body.response_format.type, "json_schema");
  assert.equal(llm.calls[1].body.response_format, undefined);
  assert.equal(llm.calls.length, 2);
  llm.close();
});

test("a window that is not in the table ends up missing, never the nearest keyword", async () => {
  const text = "If the customer failed to log in 2 or more times in the 40 minutes before this event" + END;
  const llm = await fakeLlm(() => give(L("h|count|LOGIN|customer|40|failed|no", "gte", 2)));
  const r = await mk([llm.target("a"), llm.target("b")]).compileRuleset(rs(text));
  assert.deepEqual(r.rules[0].when, L("undefined.count_login_customer_40_failed", "gte", 2));
  llm.close();
});

test("changed quoted text, invented facts and broken trees are rejected", async () => {
  const text = 'If the memo contains any of these, ignoring case: "Prize "' + END, good = L("event.memo", "contains_any", ["Prize "]);
  const bad: Reply[] = [give(L("event.memo", "contains_any", ["Prize"])), give(L("event.note", "contains_any", ["Prize "])), { answer: () => [{ index: 0, when: { all: [{}] } }] }, give(good)];
  const llm = await fakeLlm((_, __, n) => bad[n - 1]);
  const r = await mk([llm.target("m")]).compileRuleset(rs(text));
  assert.deepEqual(r.rules[0].when, good);
  assert.equal(llm.calls.length, 4);
  llm.close();
});

test("Night 0 through the HTTP API, played the way the integrator will", async () => {
  const night = JSON.parse(readFileSync("test/night0.json", "utf8"));
  const ato = (): Condition => ({ all: [L("f.mins_since_sim_swap", "lte", 60), L("counterparty.is_new", "eq", true), { any: [L("event.amount", "gte", 50000), L("f.out_count_10m", "gte", 1)] }] });
  const fails: Condition = { all: [L("f.failed_logins_45m", "gte", 2), L("f.mins_since_sim_swap", "lte", 60)] };
  const llm = await fakeLlm((_, texts) => ({ answer: () => texts.map((t, i) => answer(/failed to log in/.test(t) ? fails : ato(), i)) }));
  const server = makeServer(mk([llm.target("m")]), "secret");
  await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));
  const post = async (path: string, body: unknown, token = "secret") => {
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: "POST", body: JSON.stringify(body), headers: { Authorization: `Bearer ${token}` } });
    return { status: r.status, body: await r.json() as any };
  };
  let compiled: any, balance = 0, checked = 0;
  const history: any[] = [];
  for (const { event, body } of night.deliveries) {
    const ruleset = event.config?.rules ?? event.rules;
    if (ruleset) { const r = await post("/compile", { ruleset }); assert.equal(r.status, 200); compiled = r.body.compiled; }
    if (event.config) balance = event.config.accounts[0].balance;
    if (event.type === "TRANSFER") {
      const r = (await post("/evaluate", { compiled, event, history, context: { balance } })).body;
      assert.deepEqual([r.decision, r.reason_codes, r.matched_rules, r.facts, r.freeze], [body.decision, body.reason_codes, body.matched_rules, body.facts, false]);
      assert.equal(balance - event.amount, body.balance_after);
      checked++;
    }
    history.push(event);
  }
  assert.equal(checked, 1);
  assert.equal((await post("/evaluate", {}, "wrong")).status, 401);
  assert.equal((await post("/evaluate", { compiled, event: history[1], history, context: { balance } })).body.error, "NOT_A_MONEY_OUT_EVENT");
  assert.equal((await post("/compile", [])).status, 400);
  llm.close();
  server.close(); server.closeAllConnections();
});

test("every feature is found from its description, and only from the right one", () => {
  const say: Record<string, string> = { memo: "last_memo", method: "last_method", new_device_id: "last_new_device", agent_id: "distinct_agent", account_id: "distinct_account", "customer.id": "distinct_customer", device_id: "distinct_device" };
  for (const [name, x] of Object.entries(FEATURES)) {
    const spec = ["h", x.field ? say[x.field] : x.agg, x.types.length === 4 ? "OUT" : [...x.types].reverse().join(", "), x.key, x.window ?? "-", x.where ?? "-", x.current ? "yes" : "no"].join("|");
    assert.equal(resolveFact(spec), name, spec);
  }
  assert.equal(resolveFact("h|count|MFS_CASHOUT|account|60|-|no"), "f.cash_count_60m"); // one customer = one account
  assert.equal(resolveFact("h|distinct_account|TRANSFER|payee|15|-|no"), "f.senders_15m"); // only one version exists
  assert.equal(resolveFact("h|count|TRANSFER,MFS_CASHOUT,CARD_TXN,BILL_PAY|account|10|-|no"), "f.out_count_10m");
  assert.equal(resolveFact("h|since|BENEFICIARY_ADD|payee|-|-|no"), "counterparty.mins_since_beneficiary_add");
  assert.equal(resolveFact("f.mins_since_beneficiary_add"), "counterparty.mins_since_beneficiary_add");
  for (const bad of ["h|count|LOGIN|customer|40|failed|no", "h|count|LOGIN|device|45|failed|no", "h|count|CARD_TXN|card|10|amount<=200|no", "h|count|TRANSFER|account|10|-|no"]) assert.match(resolveFact(bad)!, /^undefined\./, bad);
});

test("needless groups are removed without changing the meaning", () => {
  const a = L("event.amount", "gt", 1), b = L("event.rail", "eq", "RTGS");
  assert.deepEqual(buildTree({ all: [a] }), a);
  assert.deepEqual(buildTree({ all: [{ all: [a, b] }, { any: [a] }] }), { all: [a, b, a] });
  assert.deepEqual(buildTree({ any: [] }), { any: [] });
  assert.deepEqual(buildTree({ not: { any: [a, b] } }), { not: { any: [a, b] } });
});

test("a missing fact with a window the table does have needs a second opinion", () => {
  const t = "If the customer failed to log in more than 2 times in the 25 minutes before this event" + END;
  assert.throws(() => checkAgainstText(L("undefined.failed", "gt", 2), t));
  assert.doesNotThrow(() => checkAgainstText(L("undefined.failed", "gt", 2), t.replace("25", "40")));
});

test("named types and subjects are checked", () => {
  const t = "If whether the payee is new equals the number 1, or the bank's risk score is more than 70" + END, u = L("undefined.risk_score", "gt", 70);
  assert.throws(() => checkAgainstText({ any: [L("counterparty.is_new", "eq", true), u] }, t), /the number 1/);
  assert.doesNotThrow(() => checkAgainstText({ any: [L("counterparty.is_new", "eq", 1), u] }, t));
  const s = 'If the payee\'s account is equal to the string "7000"' + END;
  assert.throws(() => checkAgainstText(L("event.counterparty.account_id", "eq", 7000), s));
  assert.doesNotThrow(() => checkAgainstText(L("event.counterparty.account_id", "eq", "7000"), s));
  const b = "If the time since this customer added this payee as a beneficiary is missing or null" + END;
  assert.throws(() => checkAgainstText(L("event.counterparty.first_seen", "is_missing"), b), /beneficiar/);
  assert.doesNotThrow(() => checkAgainstText(L("counterparty.mins_since_beneficiary_add", "is_missing"), b));
  assert.equal(resolveFact("risk_score"), "undefined.risk_score");
  assert.equal(resolveFact("event.nothing"), null);
});
