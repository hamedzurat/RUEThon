// Runs the generated cases through the real compiler and engine.
//   npm run test:gen         offline: a fake LLM returns the expected conditions
//   npm run test:gen:live    live: the real models from .env, cache off
// Env: SEED (default 20261210), LIVE_PAUSE_MS between rulesets in live mode (default 15000).
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { CompilationError, Compiler } from "../../src/compiler.js";
import { evaluate } from "../../src/engine.js";
import { loadEnv } from "../../src/env.js";
import type { BankEvent, CompiledRuleset, Condition, Ruleset } from "../../src/types.js";
import { fakeLlm } from "../helpers.js";
import { canon, generate, type RulesetCase } from "./cases.js";

const sleep = (ms: number) => new Promise(ok => setTimeout(ok, ms));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  loadEnv();
  const live = process.argv.includes("--live");
  const seed = Number(process.env.SEED) || 20261210;
  const suite = generate(seed, 100);
  writeFileSync(resolve("test/gen/cases.json"), JSON.stringify(suite, null, 1));

  const total = suite.rulesets.reduce((n, rs) => n + rs.rules.length, 0);
  const enabledTotal = suite.rulesets.reduce((n, rs) => n + rs.rules.filter(r => r.enabled).length, 0);
  const decisionTotal = suite.rulesets.reduce((n, rs) => n + rs.expect.length, 0);
  console.log(`seed ${seed}, mode ${live ? "live" : "offline"}: ${total} rules (${enabledTotal} enabled) in ${suite.rulesets.length} rulesets, ${decisionTotal} money-out events`);

  let compiler: Compiler;
  let llm: Awaited<ReturnType<typeof fakeLlm>> | undefined;
  if (live) {
    compiler = new Compiler({ cacheFile: null, log: m => console.log("    " + m) });
    if (!compiler.targetNames.length) { console.error("live mode needs GROQ_API_KEY in .env"); process.exitCode = 2; return; }
  } else {
    const expected = new Map<string, Condition>();
    for (const rs of suite.rulesets) for (const r of rs.rules) if (r.enabled) expected.set(r.text, r.when);
    llm = await fakeLlm(() => ({ answer: texts => texts.map((t, i) => ({ index: i, when: expected.get(t) })) }));
    compiler = new Compiler({ targets: [llm.target("offline")], cacheFile: null, budgetMs: 20000, hedgeMs: 10000, log: () => {} });
  }

  let rulesOk = 0, rulesetsOk = 0, decisionsOk = 0;
  for (const [i, rs] of suite.rulesets.entries()) {
    if (live && i > 0) await sleep(Number(process.env.LIVE_PAUSE_MS) || 15000);
    const ok = await checkRuleset(compiler, rs, i + 1, suite.rulesets.length);
    rulesOk += ok.rules; decisionsOk += ok.decisions; rulesetsOk += ok.allGood ? 1 : 0;
  }
  llm?.close();

  const enabled = enabledTotal;
  console.log(`\nrules compiled as expected: ${rulesOk}/${enabled}`);
  console.log(`money-out decisions as expected: ${decisionsOk}/${decisionTotal}`);
  console.log(`rulesets fully correct: ${rulesetsOk}/${suite.rulesets.length}`);
  process.exitCode = rulesOk === enabled && decisionsOk === decisionTotal ? 0 : 1;
}

async function checkRuleset(compiler: Compiler, rs: RulesetCase, n: number, of: number) {
  const enabled = rs.rules.filter(r => r.enabled);
  console.log(`\n[${n}/${of}] ${rs.version}: ${rs.rules.length} rules (${enabled.length} enabled), default ${rs.default.decision}/${rs.default.reason}`);
  const ruleset: Ruleset = { version: rs.version, default: rs.default, rules: rs.rules.map(({ id, priority, enabled, text }) => ({ id, priority, enabled, text })) };

  let compiled: CompiledRuleset;
  try { compiled = await compiler.compileRuleset(ruleset); }
  catch (e) {
    console.log(`  COMPILE FAIL: ${e instanceof CompilationError ? JSON.stringify(e.failed) : (e as Error).message}`);
    return { rules: 0, decisions: 0, allGood: false };
  }

  // 1. Each rule: condition, outcome and stop, compared after canonical normalization.
  const got = new Map(compiled.rules.map(r => [r.id, r]));
  let rules = 0;
  for (const want of enabled) {
    const g = got.get(want.id);
    const good = !!g && same(canon(g.when), canon(want.when)) && same(g.then, want.then) && g.stop === want.stop && g.priority === want.priority;
    if (good) { rules++; continue; }
    console.log(`  RULE ${want.id} FAIL: ${want.text}`);
    console.log(`    want ${JSON.stringify(canon(want.when))} ${JSON.stringify(want.then)} stop=${want.stop}`);
    console.log(`    got  ${g ? JSON.stringify(canon(g.when)) + " " + JSON.stringify(g.then) + " stop=" + g.stop : "(missing)"}`);
  }
  if (compiled.rules.length !== enabled.length) console.log(`  compiled ${compiled.rules.length} rules, expected ${enabled.length}`);

  // 2. Each money-out event: decision, reason codes, matched rules, freeze.
  let decisions = 0;
  for (const x of rs.expect) {
    const ev = rs.timeline.find(t => t.event.seq === x.seq)!;
    const past = rs.timeline.filter(t => t.event.seq < x.seq).map(t => t.event as BankEvent);
    const r = evaluate(compiled, ev.event as BankEvent, past, { balance: ev.balance });
    const gotNorm = { decision: r.decision, reason_codes: r.reason_codes, matched_rules: r.matched_rules, freeze: r.freeze };
    const wantNorm = { decision: x.decision, reason_codes: x.reason_codes, matched_rules: x.matched_rules, freeze: x.freeze };
    if (same(gotNorm, wantNorm)) { decisions++; continue; }
    console.log(`  EVENT seq ${x.seq} (${ev.event.type}) FAIL`);
    console.log(`    want ${JSON.stringify(wantNorm)}`);
    console.log(`    got  ${JSON.stringify(gotNorm)}`);
  }
  const allGood = rules === enabled.length && decisions === rs.expect.length;
  console.log(allGood ? `  ok: ${rules}/${enabled.length} rules, ${decisions}/${rs.expect.length} events` : `  ${rules}/${enabled.length} rules, ${decisions}/${rs.expect.length} events`);
  return { rules, decisions, allGood };
}

main().catch(e => { console.error(e); process.exitCode = 1; });
