import { ENUMS, FEATURES, KNOWN_WINDOWS, resolveFact } from "./keywords.js";
import { factsOf } from "./engine.js";
import type { Condition, Json, Op } from "./types.js";

const OPS = new Set(["eq", "neq", "gt", "gte", "lt", "lte", "in", "not_in", "contains_any", "is_missing"]);

/** Checks the shape of the LLM's condition, finds the exact keywords, and removes needless groups. */
export function buildTree(d: any): Condition {
  if (!d || typeof d !== "object") throw new Error("the condition is empty");
  for (const kind of ["all", "any"] as const) if (Array.isArray(d[kind])) {
    // all inside all (or any inside any) and groups of one mean the same without the extra level
    const kids = (d[kind] as any[]).map(buildTree).flatMap(k => (kind in k ? (k as any)[kind] as Condition[] : [k]));
    return kids.length === 1 ? kids[0] : { [kind]: kids } as Condition;
  }
  if (d.not) return { not: buildTree(d.not) };
  if (typeof d.fact !== "string") throw new Error("every condition needs all, any, not or fact");
  if (!OPS.has(d.op)) throw new Error(`unknown op "${d.op}"`);
  const fact = resolveFact(d.fact);
  if (!fact) throw new Error(`"${d.fact}" is not a known fact`);
  const value: Json = d.op === "is_missing" ? null : d.value ?? null;
  if (["in", "not_in", "contains_any"].includes(d.op) !== Array.isArray(value)) throw new Error(`op ${d.op} has the wrong kind of value`);
  return { fact, op: d.op as Op, value };
}

function values(c: Condition, out: Json[] = []): Json[] {
  if ("all" in c) c.all.forEach(x => values(x, out));
  else if ("any" in c) c.any.forEach(x => values(x, out));
  else if ("not" in c) values(c.not, out);
  else if (c.op !== "is_missing") out.push(...(Array.isArray(c.value) ? c.value : [c.value]));
  return out;
}

const digits = (s: string) => new Set(s.match(/\d+/g) ?? []);

/** When the rule says the words, a fact about that subject must be there. */
const SUBJECTS: [RegExp, RegExp][] = [
  [/\bsim\b/i, /sim_swap/i], [/beneficiar/i, /beneficiary/i], [/fraudster/i, /confirmed_fraud/], [/\bmemo\b/i, /memo/],
  [/password/i, /reset|method/i], [/\bmerchant/i, /merchant/], [/average month/i, /monthly/], [/last active/i, /last_active/],
];

/** Catches wrong windows, dropped or invented numbers, and changed quoted text. */
export function checkAgainstText(c: Condition, text: string): void {
  const quoted = [...text.matchAll(/"([^"]*)"/g)].map(m => m[1]);
  const plain = text.replace(/"[^"]*"/g, " ");
  const inText = digits(text), facts = [...factsOf(c)], vals = values(c);
  const unknown = facts.some(f => f.startsWith("undefined."));

  // "the number 1" and "the string "7000"" name the type on purpose: it must not change.
  for (const m of plain.matchAll(/\bthe number (-?\d+)/gi)) if (!vals.includes(Number(m[1]))) throw new Error(`the rule says "the number ${m[1]}", so the value must be ${m[1]} and not true, false or text`);
  for (const m of text.matchAll(/\bthe string "([^"]*)"/gi)) if (!vals.includes(m[1])) throw new Error(`the rule says the string ${JSON.stringify(m[1])}, so the value must be text`);
  if (!unknown) for (const [word, fact] of SUBJECTS) if (word.test(plain) && !facts.some(f => fact.test(f)) && !vals.some(v => typeof v === "string" && fact.test(v)))
    throw new Error(`the rule mentions ${word.exec(plain)![0]}, but no fact in the condition is about it`);

  for (const f of facts) {
    const w = FEATURES[f]?.window;
    if (w !== undefined && !inText.has(String(w))) throw new Error(`${f} is a ${w} minute window, but the rule never says ${w}; if that window is not in the table use undefined.<name>`);
  }
  for (const v of vals) {
    if (typeof v === "number") {
      if (!Number.isInteger(v)) throw new Error(`${v} is not a whole number`);
      if (!inText.has(String(Math.abs(v)))) throw new Error(`the number ${v} is not in the rule`);
      if (v < 0 && !text.includes(String(v))) throw new Error(`the number ${v} is not in the rule`);
      if (v > 0 && new RegExp(`(^|\\s)-${v}\\b`).test(plain) && !new RegExp(`(^|[^-\\d])${v}\\b`).test(plain)) throw new Error(`the rule says -${v}, not ${v}`);
    }
    if (typeof v === "string" && !quoted.includes(v) && !ENUMS.has(v)) throw new Error(`the text ${JSON.stringify(v)} is not quoted in the rule exactly like that`);
  }
  const usedDigits = digits(JSON.stringify(vals) + " " + facts.map(f => `${f.replace(/\D+/g, " ")} ${FEATURES[f]?.where ?? ""}`).join(" "));
  if (unknown) {
    // A missing fact is suspicious when its window does exist in the table: ask for a second opinion.
    for (const f of facts) if (f.startsWith("undefined.")) for (const n of digits(f.replace(/\D+/g, " "))) if (KNOWN_WINDOWS.has(n))
      throw new Error(`no history fact matches ${f.slice(10)}; check the measure, event types, "same" and filter`);
    for (const n of digits(plain)) if (!usedDigits.has(n) && KNOWN_WINDOWS.has(n)) throw new Error(`the rule says ${n}, but the condition does not use it`);
    return;
  }
  for (const n of digits(plain)) if (!usedDigits.has(n)) throw new Error(`the rule says ${n}, but the condition does not use it`);
  for (const q of quoted) if (!vals.includes(q)) throw new Error(`the quoted text ${JSON.stringify(q)} is missing from the condition`);
}

/** A feature whose window the rule never mentions cannot be the right one: the table lacks it, so it is missing. */
export function dropWrongWindows(c: Condition, text: string): Condition {
  if ("all" in c) return { all: c.all.map(x => dropWrongWindows(x, text)) };
  if ("any" in c) return { any: c.any.map(x => dropWrongWindows(x, text)) };
  if ("not" in c) return { not: dropWrongWindows(c.not, text) };
  const w = FEATURES[c.fact]?.window;
  return w !== undefined && !digits(text).has(String(w)) ? { ...c, fact: "undefined." + c.fact.slice(2) } : c;
}
