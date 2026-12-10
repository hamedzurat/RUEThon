import type {
  CompiledRule,
  CompiledRuleset,
  Condition,
  LeafCondition,
} from "../compiler/types";
import { compareCodePoints } from "../domain/canonical";
import { GRADED_FACT_KEYWORD_SET } from "../domain/keywords";
import type {
  FraudReason,
  ReasonCode,
  RuleDecision,
  ValidatedEvent,
} from "../domain/types";
import { isPlainObject } from "../domain/validate";

export interface RulesetEvalResult {
  decision: RuleDecision;
  reason_codes: ReasonCode[];
  matched_rules: string[];
  freeze: boolean;
}

const DECISION_RANK: Readonly<Record<RuleDecision, number>> = {
  APPROVE: 0,
  HOLD: 1,
  DECLINE: 2,
};

const INTERNAL_EVENT_FIELDS: ReadonlySet<string> = new Set([
  "tsMeta",
  "receivedAtMeta",
]);

function collectFromCondition(cond: Condition, out: Set<string>): void {
  if ("all" in cond) {
    for (const child of cond.all) collectFromCondition(child, out);
    return;
  }
  if ("any" in cond) {
    for (const child of cond.any) collectFromCondition(child, out);
    return;
  }
  if ("not" in cond) {
    collectFromCondition(cond.not, out);
    return;
  }
  if (GRADED_FACT_KEYWORD_SET.has(cond.fact)) {
    out.add(cond.fact);
  }
}

/** Collect every built-in fact and feature keyword read by enabled rules in evaluation order. */
export function collectReferencedFacts(ruleset: CompiledRuleset): Set<string> {
  const out = new Set<string>();
  for (const rule of sortEnabledRules(ruleset.rules)) {
    collectFromCondition(rule.when, out);
  }
  return out;
}

/** Read a dotted path from a validated event, ignoring internal metadata and prototype properties. */
export function readEventPath(
  event: ValidatedEvent,
  dottedPath: string,
): unknown {
  const segments = dottedPath.split(".");
  if (segments.length === 0 || INTERNAL_EVENT_FIELDS.has(segments[0])) {
    return undefined;
  }

  let current: unknown = event;
  for (const seg of segments) {
    if (!isPlainObject(current) || !Object.hasOwn(current, seg)) {
      return undefined;
    }
    current = current[seg];
    if (current === null || current === undefined) {
      return undefined;
    }
  }
  return current;
}

/** Resolve an `event.<dotted.path>` keyword against a validated event. */
export function resolveEventField(
  event: ValidatedEvent,
  keyword: string,
): unknown {
  if (!keyword.startsWith("event.")) return undefined;
  return readEventPath(event, keyword.slice(6));
}

function evaluateLeaf(
  leaf: LeafCondition,
  getFact: (name: string) => unknown,
): boolean {
  const val = getFact(leaf.fact);
  const missing = val === undefined || val === null;

  if (leaf.op === "is_missing") {
    return missing;
  }
  if (missing) {
    return false;
  }

  switch (leaf.op) {
    case "eq":
      return typeof val === typeof leaf.value && val === leaf.value;
    case "neq":
      return typeof val === typeof leaf.value && val !== leaf.value;
    case "gt":
      return (
        typeof val === "number" &&
        typeof leaf.value === "number" &&
        val > leaf.value
      );
    case "gte":
      return (
        typeof val === "number" &&
        typeof leaf.value === "number" &&
        val >= leaf.value
      );
    case "lt":
      return (
        typeof val === "number" &&
        typeof leaf.value === "number" &&
        val < leaf.value
      );
    case "lte":
      return (
        typeof val === "number" &&
        typeof leaf.value === "number" &&
        val <= leaf.value
      );
    case "in":
      return (
        Array.isArray(leaf.value) &&
        leaf.value.some((el) => typeof el === typeof val && el === val)
      );
    case "not_in":
      return (
        Array.isArray(leaf.value) &&
        !leaf.value.some((el) => typeof el === typeof val && el === val)
      );
    case "contains_any": {
      if (typeof val !== "string" || !Array.isArray(leaf.value)) return false;
      const haystack = val.normalize("NFC").toLowerCase();
      return leaf.value.some(
        (el) =>
          typeof el === "string" &&
          haystack.includes(el.normalize("NFC").toLowerCase()),
      );
    }
  }
}

/** Evaluate a compiled condition tree with strict JSON types and two-valued boolean logic. */
export function evaluateCondition(
  cond: Condition,
  getFact: (name: string) => unknown,
): boolean {
  if ("all" in cond) {
    return cond.all.every((child) => evaluateCondition(child, getFact));
  }
  if ("any" in cond) {
    return cond.any.some((child) => evaluateCondition(child, getFact));
  }
  if ("not" in cond) {
    return !evaluateCondition(cond.not, getFact);
  }
  return evaluateLeaf(cond, getFact);
}

/** Filter enabled rules and sort by ascending priority, then ascending Unicode code-point `id`. */
export function sortEnabledRules(rules: CompiledRule[]): CompiledRule[] {
  return rules
    .filter((r) => r.enabled)
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return compareCodePoints(a.id, b.id);
    });
}

/** Combine outcomes of matched rules into one decision, deduplicated reasons, and freeze flag. */
export function aggregateMatchedRules(
  matched: CompiledRule[],
  fallback: CompiledRuleset["default"],
): RulesetEvalResult {
  if (matched.length === 0) {
    return {
      decision: fallback.decision,
      reason_codes: [fallback.reason],
      matched_rules: [],
      freeze: false,
    };
  }

  let decision: RuleDecision = matched[0].outcome.decision;
  const matchedRules: string[] = [];
  const uniqueReasons: FraudReason[] = [];
  const seenReasons = new Set<FraudReason>();

  for (const rule of matched) {
    matchedRules.push(rule.id);
    if (DECISION_RANK[rule.outcome.decision] > DECISION_RANK[decision]) {
      decision = rule.outcome.decision;
    }
    if (!seenReasons.has(rule.outcome.reason)) {
      seenReasons.add(rule.outcome.reason);
      uniqueReasons.push(rule.outcome.reason);
    }
  }

  const nonNoneReasons = uniqueReasons.filter((r) => r !== "NONE");
  const reasonCodes: ReasonCode[] =
    nonNoneReasons.length > 0 ? nonNoneReasons : ["NONE"];
  const freeze =
    decision === "DECLINE" &&
    matched.some((r) => r.outcome.decision === "DECLINE" && r.outcome.freeze);

  return {
    decision,
    reason_codes: reasonCodes,
    matched_rules: matchedRules,
    freeze,
  };
}

/** Evaluate all enabled rules in priority order, stopping after any matching rule with `stop: true`. */
export function evaluateRuleset(
  ruleset: CompiledRuleset,
  getFact: (name: string) => unknown,
): RulesetEvalResult {
  const ordered = sortEnabledRules(ruleset.rules);
  const matched: CompiledRule[] = [];

  for (const rule of ordered) {
    if (evaluateCondition(rule.when, getFact)) {
      matched.push(rule);
      if (rule.stop) break;
    }
  }

  return aggregateMatchedRules(matched, ruleset.default);
}
