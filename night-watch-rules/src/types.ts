export type Decision = "APPROVE" | "HOLD" | "DECLINE";
export type Json = string | number | boolean | null | Json[] | { [k: string]: Json };
export type Op = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in" | "not_in" | "contains_any" | "is_missing";

export type Condition =
  | { fact: string; op: Op; value: Json }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition };

export interface Outcome { decision: Decision; reason: string; freeze: boolean; stop: boolean }

export interface Ruleset {
  version: string;
  default: { decision: Decision; reason: string };
  rules: { id: string; priority: number; enabled: boolean; text: string }[];
}

export interface CompiledRule {
  id: string;
  priority: number;
  when: Condition;
  then: { decision: Decision; reason: string; freeze: boolean };
  stop: boolean;
}

/** Plain JSON. Disabled rules are already removed. */
export interface CompiledRuleset {
  version: string;
  default: { decision: Decision; reason: string };
  rules: CompiledRule[];
}

/** An event exactly as the grader sent it. */
export type BankEvent = { seq: number; type: string; ts: string; [k: string]: any };

export interface EvaluateContext { balance: number }

export interface EvaluateResult {
  decision: Decision;
  reason_codes: string[];
  matched_rules: string[];
  freeze: boolean;
  facts: Record<string, string | number | boolean | null>;
  explanation: string;
}
