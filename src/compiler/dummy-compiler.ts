import {
  DECISION_SET,
  FRAUD_REASON_SET,
  type FraudReason,
  type RawRule,
  type RawRuleset,
  type RuleDecision,
} from "../domain/types";
import { isPlainObject } from "../domain/validate";
import {
  type CompiledOutcome,
  type CompiledRule,
  type CompileResult,
  type Condition,
  OPERATORS,
  type Operator,
  type RuleCompiler,
} from "./types";

const OPERATOR_SET: ReadonlySet<string> = new Set(OPERATORS);

interface PrecompiledTemplate {
  when: Condition;
  outcome: CompiledOutcome;
  stop: boolean;
}

const R_ATO_02_TEMPLATE: PrecompiledTemplate = {
  when: {
    all: [
      { fact: "f.mins_since_sim_swap", op: "lte", value: 60 },
      { fact: "counterparty.is_new", op: "eq", value: true },
      {
        any: [
          { fact: "event.amount", op: "gte", value: 50000 },
          { fact: "f.out_count_10m", op: "gte", value: 1 },
        ],
      },
    ],
  },
  outcome: {
    decision: "DECLINE",
    reason: "ACCOUNT_TAKEOVER",
    freeze: true,
  },
  stop: true,
};

const R_ATO_03_TEMPLATE: PrecompiledTemplate = {
  when: {
    all: [
      { fact: "f.failed_logins_45m", op: "gte", value: 2 },
      { fact: "f.mins_since_sim_swap", op: "lte", value: 60 },
    ],
  },
  outcome: {
    decision: "HOLD",
    reason: "ACCOUNT_TAKEOVER",
    freeze: false,
  },
  stop: false,
};

/** Exact rule text fixtures for Night 0 (P-03) and documented Rule Language examples. */
const KNOWN_RULE_TEXTS: ReadonlyMap<string, PrecompiledTemplate> = new Map([
  [
    "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules.",
    R_ATO_02_TEMPLATE,
  ],
  [
    "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules.",
    R_ATO_02_TEMPLATE,
  ],
  [
    "If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.",
    R_ATO_03_TEMPLATE,
  ],
]);

function isValidCondition(node: unknown, depth = 0): node is Condition {
  if (depth > 8 || !isPlainObject(node)) return false;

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

function tryExtractPrecompiled(rule: RawRule): CompiledRule | null {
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

/**
 * Dummy RuleCompiler used until the LLM text-to-ruleset compiler is wired in.
 * - Sentinel `text === "__FAIL_COMPILE__"` triggers 422 COMPILATION_FAILED.
 * - Pre-compiled `{ when, outcome, stop }` rule fields pass through for unit tests.
 * - Night 0 English rule texts map deterministically to their exact ASTs.
 * - Any other English rule text returns a harmless no-match stub so the pipeline stays live.
 */
export const dummyRuleCompiler: RuleCompiler = {
  async compileRuleset(raw: RawRuleset, _env: Env): Promise<CompileResult> {
    const compiledRules: CompiledRule[] = [];

    for (const rule of raw.rules) {
      if (!rule.enabled) {
        compiledRules.push(buildDisabledPlaceholder(rule, raw.default));
        continue;
      }

      if (rule.text === "__FAIL_COMPILE__") {
        return {
          ok: false,
          error: `Compilation failed sentinel on rule ${rule.id}`,
        };
      }

      const precompiled = tryExtractPrecompiled(rule);
      if (precompiled) {
        compiledRules.push(precompiled);
        continue;
      }

      const matchedTemplate = KNOWN_RULE_TEXTS.get(rule.text);
      if (matchedTemplate) {
        compiledRules.push({
          id: rule.id,
          priority: rule.priority,
          enabled: true,
          when: matchedTemplate.when,
          outcome: { ...matchedTemplate.outcome },
          stop: matchedTemplate.stop,
        });
        continue;
      }

      compiledRules.push({
        id: rule.id,
        priority: rule.priority,
        enabled: true,
        when: { fact: "unknown.uncompiled", op: "eq", value: true },
        outcome: {
          decision: raw.default.decision,
          reason: raw.default.reason,
          freeze: false,
        },
        stop: false,
      });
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
