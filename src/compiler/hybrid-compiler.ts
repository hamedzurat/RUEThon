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
import { maskQuotedStrings, splitRuleText } from "./outcome-parser";
import { parserRuleCompiler, tryExtractPrecompiled } from "./parser-compiler";
import type { CompiledRule, Condition, RuleCompiler } from "./types";

/** Groq, as on the dev branch (any OpenAI-compatible URL works). Without `GROQ_API_KEY` only the parser runs. */
type LlmEnv = Env & {
  GROQ_API_KEY?: string;
  GROQ_BASE_URL?: string;
  GROQ_MODEL?: string;
};

const DEFAULT_BASE_URL = "https://api.groq.com/openai/v1";
const DEFAULT_MODEL = "openai/gpt-oss-120b";
// Below COMPILE_TIMEOUT_MS, so a slow LLM still leaves time to fall back to the parser.
const LLM_TIMEOUT_MS = 5000;

const EVENT_FIELDS: Readonly<Record<string, string>> = {
  "event.type": EVENT_TYPES.join(", "),
  "event.amount": "Taka",
  "event.account_id": "customer's own account",
  "event.customer.id": "customer",
  "event.customer.segment": SEGMENTS.join(", "),
  "event.customer.age_band": AGE_BANDS.join(", "),
  "event.customer.account_age_days": "days since the account was opened",
  "event.customer.last_active_days": "days since last active before tonight",
  "event.customer.avg_monthly_out": "average monthly outgoing Taka",
  "event.customer.home_geo": "usual city/district",
  "event.geo": "where this event was made",
  "event.device_id": "device used",
  "event.rail": RAILS.join(", "),
  "event.memo": "memo of this event",
  "event.counterparty.account_id": "payee's account",
  "event.counterparty.bank": "payee's bank",
  "event.counterparty.name": "payee's name",
  "event.counterparty.first_seen": "date first paid, null if never",
  "event.agent_id": "MFS agent",
  "event.card_id": "card used",
  "event.merchant.id": "merchant",
  "event.merchant.category": "what the merchant sells",
  "event.merchant.country": "merchant's country",
  "event.entry_mode": ENTRY_MODES.join(", "),
  "event.biller_category": "kind of bill",
  "event.source": "who paid the salary",
  "event.source_country": "where the remittance came from",
  "event.success": "boolean: whether this login worked",
  "event.old_device_id": "device before the change",
  "event.new_device_id": "device after the change",
  "event.method": "how the password was reset",
  "event.beneficiary.account_id": "account saved as payee",
  "event.beneficiary.bank": "saved payee's bank",
  "event.beneficiary.name": "saved payee's name",
  "event.ref_seq": "seq the verdict is about",
  "event.verdict": VERDICTS.join(", "),
};

const BUILTIN_FACTS = `account.balance: available balance before this event
txn.hour: Dhaka clock hour, 0-23
txn.geo_is_home: boolean, event made in the customer's home city/district
txn.amount_pct_of_monthly_avg: amount as a whole percent of average monthly outgoing
counterparty.is_new: boolean, transfer to a payee this customer never paid before
counterparty.first_seen_days: days since the customer first paid this payee
counterparty.confirmed_fraud: boolean, analysts confirmed this payee as a fraudster
counterparty.mins_since_beneficiary_add: minutes since this customer saved this payee as a beneficiary`;

const FEATURE_FACTS = Object.entries(FEATURE_SPECS)
  .map(([name, s]) =>
    [
      `${name}: ${s.kind} of earlier ${[...s.eventTypes].join("/")} sharing ${s.groupKey}`,
      s.windowMinutes && `within ${s.windowMinutes} minutes`,
      s.filter && `only ${s.filter}`,
      s.distinctField && `distinct ${s.distinctField}`,
      s.lastField && `field ${s.lastField}`,
      s.includeCurrent && "this event also counts",
    ]
      .filter(Boolean)
      .join(", "),
  )
  .join("\n");

const SYSTEM_PROMPT = `Translate each bank fraud rule into JSON. Translate exactly; never fix, simplify or improve a rule.

Output: {"rules":[{"index":0,"when":CONDITION,"decision":"APPROVE|HOLD|DECLINE","reason":"ACCOUNT_TAKEOVER|MULE_ACTIVITY|SOCIAL_ENGINEERING_SCAM|CARD_TESTING|DORMANT_REACTIVATION|NONE","freeze":false,"stop":false}]}
CONDITION: {"all":[CONDITION]} | {"any":[CONDITION]} | {"not":CONDITION} | {"fact":FACT,"op":OP,"value":VALUE}
OP: eq, neq, gt, gte (X or more), lt, lte (X or less), in, not_in, contains_any (these three take a list), is_missing (no value).
VALUE: copy numbers and quoted text exactly, keeping their type.
stop is true only when the rule says not to check further rules. freeze is true only when it says to freeze the account.

FACT must be a name below, with the same event types, key, window and filter as the rule. Each customer owns one account.
If no name matches exactly, use "unknown.<short_name>".

${Object.entries(EVENT_FIELDS)
  .map(([k, v]) => `${k}: ${v}`)
  .join("\n")}
${BUILTIN_FACTS}
${FEATURE_FACTS}`;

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
    if (compiled && isGrounded(compiled.when, rule.text)) {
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
    for (const [i, rule] of raw.rules.entries()) {
      const cached = hard.includes(rule) ? llmCache.get(rule.text) : undefined;
      const result = local[i];
      if (cached) {
        const { id, priority, enabled } = rule;
        rules.push({ ...cached, id, priority, enabled });
      } else if (result.ok) {
        rules.push(result.ruleset.rules[0]);
      } else {
        return result;
      }
    }

    return {
      ok: true,
      ruleset: { version: raw.version, default: { ...raw.default }, rules },
    };
  },
};
