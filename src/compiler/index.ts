import type { RawRuleset } from "../domain/types";
import { dummyRuleCompiler } from "./dummy-compiler";
import type { CompileResult, RuleCompiler } from "./types";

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

export const COMPILE_TIMEOUT_MS = 5500;

/**
 * Active RuleCompiler swap seam.
 * Replace `dummyRuleCompiler` with an API-backed compiler (plus optional D1 `env.DB`
 * cache keyed by rule text) once text-to-ruleset generation is ready.
 */
export const activeRuleCompiler: RuleCompiler = dummyRuleCompiler;

/** Run a RuleCompiler under an abortable timeout, catching sync throws and rejections. */
export function compileWithTimeout(
  compiler: RuleCompiler,
  raw: RawRuleset,
  env: Env,
  timeoutMs = COMPILE_TIMEOUT_MS,
): Promise<CompileResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeout = new Promise<CompileResult>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ ok: false, error: "Compilation timed out" });
    }, timeoutMs);
  });

  const run = (async (): Promise<CompileResult> => {
    try {
      return await compiler.compileRuleset(raw, env, controller.signal);
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  })();

  return Promise.race([run, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}
