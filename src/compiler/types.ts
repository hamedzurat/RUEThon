import type { FraudReason, RawRuleset, RuleDecision } from "../domain/types";

export const OPERATORS = [
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "not_in",
  "contains_any",
  "is_missing",
] as const;

export type Operator = (typeof OPERATORS)[number];

export type LeafCondition = {
  fact: string;
  op: Operator;
  value?: unknown;
};

export type Condition =
  | LeafCondition
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition };

export interface CompiledOutcome {
  decision: RuleDecision;
  reason: FraudReason;
  freeze: boolean;
}

export interface CompiledRule {
  id: string;
  priority: number;
  enabled: boolean;
  when: Condition;
  outcome: CompiledOutcome;
  stop: boolean;
}

export interface CompiledRuleset {
  version: string;
  default: {
    decision: RuleDecision;
    reason: FraudReason;
  };
  rules: CompiledRule[];
}

export type CompileResult =
  | { ok: true; ruleset: CompiledRuleset }
  | { ok: false; error: string };

export interface RuleCompiler {
  compileRuleset(
    raw: RawRuleset,
    env: Env,
    signal?: AbortSignal,
  ): Promise<CompileResult>;
}
