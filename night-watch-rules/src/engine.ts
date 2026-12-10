import { BUILTINS, FEATURES } from "./keywords.js";
import { factValue, isMoneyOut, type Value } from "./facts.js";
import type { BankEvent, CompiledRule, CompiledRuleset, Condition, Decision, EvaluateContext, EvaluateResult, Json, Op } from "./types.js";

const norm = (s: string) => s.normalize("NFC").toLowerCase();

/** Rule Language 1.4. Missing or wrongly typed facts make every operator false except is_missing. */
export function compare(fact: Value | undefined, op: Op, value: Json): boolean {
  if (op === "is_missing") return fact === null || fact === undefined;
  if (fact === null || fact === undefined) return false;
  switch (op) {
    case "eq": return typeof fact === typeof value && fact === value;
    case "neq": return value !== null && typeof fact === typeof value && fact !== value;
    case "gt": case "gte": case "lt": case "lte":
      if (typeof fact !== "number" || typeof value !== "number") return false;
      return op === "gt" ? fact > value : op === "gte" ? fact >= value : op === "lt" ? fact < value : fact <= value;
    case "in": return Array.isArray(value) && value.some(v => v === fact);
    case "not_in": return Array.isArray(value) && !value.some(v => v === fact);
    case "contains_any":
      return typeof fact === "string" && Array.isArray(value) && value.some(v => typeof v === "string" && norm(fact).includes(norm(v)));
  }
}

export function test(c: Condition, fact: (name: string) => Value): boolean {
  if ("all" in c) return c.all.every(x => test(x, fact));
  if ("any" in c) return c.any.some(x => test(x, fact));
  if ("not" in c) return !test(c.not, fact);
  return compare(fact(c.fact), c.op, c.value);
}

export function factsOf(c: Condition, out = new Set<string>()): Set<string> {
  if ("all" in c) c.all.forEach(x => factsOf(x, out));
  else if ("any" in c) c.any.forEach(x => factsOf(x, out));
  else if ("not" in c) factsOf(c.not, out);
  else out.add(c.fact);
  return out;
}

/** Lower priority number first, ties by id in codepoint order. */
export function sortRules<T extends { id: string; priority: number }>(rules: T[]): T[] {
  return [...rules].sort((a, b) => a.priority - b.priority || Buffer.compare(Buffer.from(a.id), Buffer.from(b.id)));
}

/**
 * ASSUMPTION: the documents do not say how several matched rules combine.
 * Here the strictest decision wins, and reasons are those of all matched rules,
 * in evaluation order, without repeats and without NONE unless it is the only one.
 * If the organizers say otherwise, change only this function.
 */
export function combine(matched: CompiledRule[], dflt: CompiledRuleset["default"]): { decision: Decision; reason_codes: string[] } {
  if (!matched.length) return { decision: dflt.decision, reason_codes: [dflt.reason] };
  const has = (d: Decision) => matched.some(r => r.then.decision === d);
  const decision: Decision = has("DECLINE") ? "DECLINE" : has("HOLD") ? "HOLD" : "APPROVE";
  const reasons = [...new Set(matched.map(r => r.then.reason))].filter(r => r !== "NONE");
  return { decision, reason_codes: reasons.length ? reasons : ["NONE"] };
}

/** Pure and synchronous. `history` = earlier processed events of this night, whatever decision they got. */
export function evaluate(compiled: CompiledRuleset, event: BankEvent, history: BankEvent[], ctx: EvaluateContext): EvaluateResult {
  if (!isMoneyOut(event.type)) throw new Error(`evaluate() is only for money-out events, got ${event.type}`);
  const past = history.filter(e => e.seq < event.seq).sort((a, b) => a.seq - b.seq);
  const memo = new Map<string, Value>();
  const fact = (name: string): Value => {
    if (!memo.has(name)) memo.set(name, factValue(name, event, past, ctx));
    return memo.get(name)!;
  };

  const rules = sortRules(compiled.rules);
  const matched: CompiledRule[] = [];
  for (const r of rules) {
    if (!test(r.when, fact)) continue;
    matched.push(r);
    if (r.stop) break;
  }
  const { decision, reason_codes } = combine(matched, compiled.default);

  // Every feature and built-in that ANY enabled rule reads, even one after a stop.
  const facts: EvaluateResult["facts"] = {};
  for (const r of rules) for (const name of factsOf(r.when)) {
    if (Object.hasOwn(FEATURES, name) || Object.hasOwn(BUILTINS, name)) facts[name] = fact(name);
  }

  const by = matched.length ? `by ${matched.map(r => r.id).join(", ")}` : "by default, no rule matched";
  const shown = Object.entries(facts).map(([k, v]) => `${k}=${v}`).join(", ");
  return {
    decision, reason_codes, matched_rules: matched.map(r => r.id),
    freeze: decision === "DECLINE" && matched.some(r => r.then.decision === "DECLINE" && r.then.freeze),
    facts, explanation: `${decision} ${by} (${reason_codes.join(", ")})${shown ? `; facts: ${shown}` : ""}.`,
  };
}
