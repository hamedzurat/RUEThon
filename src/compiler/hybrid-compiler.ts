import { GRADED_FACT_KEYWORD_SET } from "../domain/keywords";
import {
  AGE_BANDS,
  ENTRY_MODES,
  EVENT_TYPES,
  RAILS,
  type RawRule,
  type RawRuleset,
  SEGMENTS,
  VERDICTS,
} from "../domain/types";
import { FEATURE_SPECS } from "../engine/features";
import { EVENT_FIELDS, SYSTEM_PROMPT } from "./llm-prompt";
import { maskQuotedStrings, splitRuleText } from "./outcome-parser";
import { parserRuleCompiler, tryExtractPrecompiled } from "./parser-compiler";
import type {
  CompiledRule,
  CompileResult,
  Condition,
  RuleCompiler,
} from "./types";

/** Groq, as on the dev branch (any OpenAI-compatible URL works). Without `GROQ_API_KEY` only the parser runs. */
type LlmEnv = Env & {
  GROQ_API_KEY?: string;
  GROQ_BASE_URL?: string;
  GROQ_MODEL?: string;
};

const DEFAULT_BASE_URL = "https://api.groq.com/openai/v1";
const DEFAULT_MODEL = "qwen/qwen3.8-27b";
// Below COMPILE_TIMEOUT_MS, so a slow LLM still leaves time to fall back to the parser.
const LLM_TIMEOUT_MS = 5000;

const ENUM_VALUES: ReadonlySet<unknown> = new Set([
  ...EVENT_TYPES,
  ...SEGMENTS,
  ...AGE_BANDS,
  ...RAILS,
  ...ENTRY_MODES,
  ...VERDICTS,
]);

const NUMBER_WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
];

const llmCache = new Map<string, CompiledRule>();
const MAX_CACHE_ENTRIES = 1000;

/** Rejects invented facts, wrong windows, and values that the rule text never states. */
function isGrounded(cond: Condition, text: string): boolean {
  if ("all" in cond) return cond.all.every((c) => isGrounded(c, text));
  if ("any" in cond) return cond.any.every((c) => isGrounded(c, text));
  if ("not" in cond) return isGrounded(cond.not, text);

  const { fact, op, value } = cond;
  if (
    !GRADED_FACT_KEYWORD_SET.has(fact) &&
    !Object.hasOwn(EVENT_FIELDS, fact) &&
    !fact.startsWith("unknown.")
  ) {
    return false;
  }

  const numbers = new Set(text.match(/\d+/g)?.map(Number));
  const window = Object.entries(FEATURE_SPECS).find(([k]) => k === fact)?.[1]
    .windowMinutes;
  if (window !== undefined && !numbers.has(window)) return false;
  if (op === "is_missing") return true;

  const isList = op === "in" || op === "not_in" || op === "contains_any";
  if (isList !== Array.isArray(value)) return false;

  const { quotes } = maskQuotedStrings(text);
  return [value].flat().every((v) => {
    if (typeof v === "boolean") return true;
    if (typeof v === "number") {
      const word = NUMBER_WORDS[v];
      return (
        numbers.has(Math.abs(v)) ||
        (word !== undefined && new RegExp(`\\b${word}\\b`, "i").test(text))
      );
    }
    return typeof v === "string" && (quotes.includes(v) || ENUM_VALUES.has(v));
  });
}

const DECISION_WORDS = {
  APPROVE: /\bapprov/i,
  HOLD: /\b(?:hold|held)/i,
  DECLINE: /\bdeclin/i,
};

/** The outcome word, empty groups and "not"s must all come from the rule text. */
function matchesText(rule: CompiledRule, text: string): boolean {
  const { masked } = maskQuotedStrings(text);
  const tree = JSON.stringify(rule.when);
  const nots = tree.match(/"not":/g)?.length ?? 0;
  const saidNots = masked.match(/it is not the case that/gi)?.length ?? 0;
  return (
    DECISION_WORDS[rule.outcome.decision].test(masked) &&
    // An empty `all` matches every event, so it must be asked for.
    (!/"(?:all|any)":\[\]/.test(tree) || /\bempty list\b/i.test(masked)) &&
    nots >= saidNots &&
    isGrounded(rule.when, text)
  );
}

/**
 * `GROQ_API_KEY` holds one key or several, comma separated. Returns them in the
 * order to try: from a random one, then the rest as fallbacks.
 */
function keysToTry(value = ""): string[] {
  const keys = value
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);
  const start = Math.floor(Math.random() * keys.length);
  return [...keys.slice(start), ...keys.slice(0, start)];
}

/** One request for all hard rules. Returns the valid compiled rules by rule text. */
async function askLlm(
  rules: RawRule[],
  env: LlmEnv,
  apiKey: string,
  signal: AbortSignal,
): Promise<Map<string, CompiledRule>> {
  const model = env.GROQ_MODEL || DEFAULT_MODEL;
  const res = await fetch(
    `${env.GROQ_BASE_URL || DEFAULT_BASE_URL}/chat/completions`,
    {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        response_format: { type: "json_object" },
        ...(model.includes("gpt-oss") && { reasoning_effort: "low" }),
        // qwen thinks out loud by default, which blows the time budget.
        ...(model.includes("qwen") && { reasoning_effort: "none" }),
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: rules.map((r, i) => `RULE ${i}: ${r.text}`).join("\n"),
          },
        ],
      }),
    },
  );
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);

  const body = await res.json<{
    choices: { message: { content: string } }[];
  }>();
  const answers = JSON.parse(body.choices[0].message.content) as {
    rules: Record<string, unknown>[];
  };

  const out = new Map<string, CompiledRule>();
  for (const answer of answers.rules) {
    const rule = rules[answer.index as number];
    if (!rule) continue;

    // The parser's outcome wins whenever it can read one; the LLM only fills the gap.
    const split = splitRuleText(rule.text);
    const compiled = tryExtractPrecompiled({
      ...rule,
      when: answer.when,
      outcome: split.ok ? split.outcome : answer,
      stop: split.ok ? split.stop : answer.stop,
    });
    if (compiled && matchesText(compiled, rule.text)) {
      out.set(rule.text, compiled);
    } else {
      console.warn(`LLM answer rejected for rule ${rule.id}`);
    }
  }
  return out;
}

/**
 * Parser first. A rule is "hard" when the parser cannot compile it, or can only
 * guess a fact (`unknown.*`); hard rules go to the LLM.
 */
export const hybridRuleCompiler: RuleCompiler = {
  async compileRuleset(raw: RawRuleset, env: Env, signal?: AbortSignal) {
    const llmEnv = env as LlmEnv;
    const local = await Promise.all(
      raw.rules.map((rule) =>
        parserRuleCompiler.compileRuleset(
          { ...raw, rules: [rule] },
          env,
          signal,
        ),
      ),
    );

    const hard = raw.rules.filter((rule, i) => {
      const result = local[i];
      return (
        rule.enabled &&
        !rule.when &&
        (!result.ok ||
          JSON.stringify(result.ruleset.rules[0].when).includes(
            '"fact":"unknown.',
          ))
      );
    });

    const uncached = hard.filter((rule) => !llmCache.has(rule.text));
    if (uncached.length > 0) {
      // One time budget for all keys together.
      const timeout = AbortSignal.timeout(LLM_TIMEOUT_MS);
      const budget = signal ? AbortSignal.any([signal, timeout]) : timeout;
      for (const apiKey of keysToTry(llmEnv.GROQ_API_KEY)) {
        try {
          const answers = await askLlm(uncached, llmEnv, apiKey, budget);
          if (llmCache.size >= MAX_CACHE_ENTRIES) llmCache.clear();
          for (const [text, compiled] of answers) llmCache.set(text, compiled);
          break;
        } catch (err) {
          console.warn(`LLM compile failed: ${String(err)}`);
          if (budget.aborted) break;
        }
      }
    }

    const rules: CompiledRule[] = [];
    const failed: CompileResult[] = [];
    for (const [i, rule] of raw.rules.entries()) {
      const cached = hard.includes(rule) ? llmCache.get(rule.text) : undefined;
      const result = local[i];
      if (cached) {
        const { id, priority, enabled } = rule;
        rules.push({ ...cached, id, priority, enabled });
      } else if (result.ok) {
        rules.push(result.ruleset.rules[0]);
      } else {
        // One unreadable rule must not cost the others: skip just that one.
        console.warn(`Skipping rule ${rule.id}: ${result.error}`);
        failed.push(result);
      }
    }
    // 422 only when not a single enabled rule could be compiled.
    if (failed.length > 0 && !rules.some((r) => r.enabled)) return failed[0];

    return {
      ok: true,
      ruleset: { version: raw.version, default: { ...raw.default }, rules },
    };
  },
};
