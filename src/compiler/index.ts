import { dummyRuleCompiler } from "./dummy-compiler";
import type { RuleCompiler } from "./types";

export type {
  CompiledOutcome,
  CompiledRule,
  CompiledRuleset,
  CompileResult,
  Condition,
  LeafCondition,
  Operator,
  RuleCompiler,
} from "./types";

/**
 * Active RuleCompiler swap seam.
 * Replace `dummyRuleCompiler` with an API-backed compiler (plus optional D1 `env.DB`
 * cache keyed by rule text) once text-to-ruleset generation is ready.
 */
export let activeRuleCompiler: RuleCompiler = dummyRuleCompiler;

export function setRuleCompiler(compiler: RuleCompiler): void {
  activeRuleCompiler = compiler;
}
