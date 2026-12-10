import {
  DECISION_SET,
  FRAUD_REASON_SET,
  type FraudReason,
  type RawRule,
  type RawRuleset,
  type RuleDecision,
} from "../domain/types";
import { isPlainObject } from "../domain/validate";
import { parseLeafClause } from "./leaf-parser";
import { splitRuleText } from "./outcome-parser";
import { parseConditionTree } from "./tree-parser";
import {
  type CompiledRule,
  type CompileResult,
  type Condition,
  OPERATORS,
  type Operator,
  type RuleCompiler,
} from "./types";

const OPERATOR_SET: ReadonlySet<string> = new Set(OPERATORS);
const MAX_CONDITION_DEPTH = 5;
const MAX_CACHE_ENTRIES = 1000;

const compiledRuleCache = new Map<string, CompiledRule>();

function isValidCondition(node: unknown, depth = 0): node is Condition {
  if (depth > MAX_CONDITION_DEPTH || !isPlainObject(node)) return false;

  if (Object.hasOwn(node, "all")) {
    return (
      Array.isArray(node.all) &&
      node.all.every((c) => isValidCondition(c, depth + 1))
    );
  }
  if (Object.hasOwn(node, "any")) {
    return (
      Array.isArray(node.any) &&
      node.any.every((c) => isValidCondition(c, depth + 1))
    );
  }
  if (Object.hasOwn(node, "not")) {
    return isValidCondition(node.not, depth + 1);
  }
  return (
    typeof node.fact === "string" &&
    typeof node.op === "string" &&
    OPERATOR_SET.has(node.op)
  );
}

export function tryExtractPrecompiled(rule: RawRule): CompiledRule | null {
  if (!isValidCondition(rule.when)) return null;
  if (!isPlainObject(rule.outcome)) return null;
  const decision = rule.outcome.decision;
  const reason = rule.outcome.reason;
  if (
    typeof decision !== "string" ||
    !DECISION_SET.has(decision) ||
    typeof reason !== "string" ||
    !FRAUD_REASON_SET.has(reason)
  ) {
    return null;
  }
  if (typeof rule.stop !== "boolean") return null;

  const typedDecision = decision as RuleDecision;
  const freeze = typedDecision === "DECLINE" && rule.outcome.freeze === true;

  return {
    id: rule.id,
    priority: rule.priority,
    enabled: rule.enabled,
    when: rule.when,
    outcome: {
      decision: typedDecision,
      reason: reason as FraudReason,
      freeze,
    },
    stop: rule.stop,
  };
}

function buildDisabledPlaceholder(
  rule: RawRule,
  fallback: RawRuleset["default"],
): CompiledRule {
  return {
    id: rule.id,
    priority: rule.priority,
    enabled: false,
    when: {
      fact: "unknown.disabled",
      op: "eq" satisfies Operator,
      value: true,
    },
    outcome: {
      decision: fallback.decision,
      reason: fallback.reason,
      freeze: false,
    },
    stop: false,
  };
}

/** Compile one English rule text directly into a `CompiledRule` AST (no LLM). */
export function parseEnglishRule(
  rule: RawRule,
): { ok: true; compiled: CompiledRule } | { ok: false; error: string } {
  const cached = compiledRuleCache.get(rule.text);
  if (cached) {
    return {
      ok: true,
      compiled: {
        ...cached,
        id: rule.id,
        priority: rule.priority,
        enabled: rule.enabled,
      },
    };
  }

  const split = splitRuleText(rule.text);
  if (!split.ok) {
    return { ok: false, error: split.error };
  }

  const when = parseConditionTree(
    split.conditionText,
    split.quotes,
    parseLeafClause,
  );
  if (!when || !isValidCondition(when)) {
    return {
      ok: false,
      error: `Failed to parse condition AST for rule ${rule.id}`,
    };
  }

  const compiled: CompiledRule = {
    id: rule.id,
    priority: rule.priority,
    enabled: rule.enabled,
    when,
    outcome: split.outcome,
    stop: split.stop,
  };

  if (compiledRuleCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = compiledRuleCache.keys().next().value;
    if (oldest !== undefined) compiledRuleCache.delete(oldest);
  }
  compiledRuleCache.set(rule.text, compiled);

  return { ok: true, compiled };
}

/** Deterministic, zero-LLM in-Worker RuleCompiler grounded in Rule Language §1.7 & §2. */
export const parserRuleCompiler: RuleCompiler = {
  async compileRuleset(
    raw: RawRuleset,
    _env: Env,
    signal?: AbortSignal,
  ): Promise<CompileResult> {
    const compiledRules: CompiledRule[] = [];

    for (const rule of raw.rules) {
      if (signal?.aborted) {
        return { ok: false, error: "Compilation aborted" };
      }

      if (!rule.enabled) {
        compiledRules.push(buildDisabledPlaceholder(rule, raw.default));
        continue;
      }

      const precompiled = tryExtractPrecompiled(rule);
      if (precompiled) {
        compiledRules.push(precompiled);
        continue;
      }

      const parsed = parseEnglishRule(rule);
      if (!parsed.ok) {
        return { ok: false, error: `${rule.id}: ${parsed.error}` };
      }
      compiledRules.push(parsed.compiled);
    }

    return {
      ok: true,
      ruleset: {
        version: raw.version,
        default: { ...raw.default },
        rules: compiledRules,
      },
    };
  },
};
