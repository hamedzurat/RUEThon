// Copy this file and types.ts into the main server. It has no dependencies.
import type { BankEvent, CompiledRuleset, EvaluateResult, Ruleset } from "./types.js";

export class RuleEngineClient {
  constructor(private url = "http://127.0.0.1:4000", private token = "") {}

  private post(path: string, body: unknown, timeoutMs: number) {
    return fetch(this.url + path, {
      method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
      headers: { "Content-Type": "application/json", ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) },
    });
  }

  /** null means it could not be compiled: answer 422 COMPILATION_FAILED. Never throws. */
  async compile(ruleset: Ruleset): Promise<CompiledRuleset | null> {
    try {
      const r = await this.post("/compile", { ruleset }, 6500);
      return r.ok ? ((await r.json()) as { compiled: CompiledRuleset }).compiled : null;
    } catch { return null; }
  }

  /** Only for TRANSFER, MFS_CASHOUT, CARD_TXN and BILL_PAY that passed the frozen and funds checks. */
  async evaluate(compiled: CompiledRuleset, event: BankEvent, history: BankEvent[], balance: number): Promise<EvaluateResult> {
    const r = await this.post("/evaluate", { compiled, event, history, context: { balance } }, 2000);
    if (!r.ok) throw new Error(`rule engine ${r.status}: ${await r.text()}`);
    return (await r.json()) as EvaluateResult;
  }
}
