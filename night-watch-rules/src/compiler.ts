import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { buildTree, checkAgainstText, dropWrongWindows } from "./check.js";
import { sortRules } from "./engine.js";
import { ask, RateLimited, SYSTEM, targetsFromEnv, type Target } from "./llm.js";
import { parseOutcome } from "./outcome.js";
import type { CompiledRuleset, Condition, Ruleset } from "./types.js";

export class CompilationError extends Error {
  constructor(public failed: { id: string; why: string }[]) { super("COMPILATION_FAILED"); }
}

export interface CompilerOptions { targets?: Target[]; budgetMs?: number; hedgeMs?: number; cacheFile?: string | null; log?: (m: string) => void }

const MAX_ATTEMPTS = 5;

export class Compiler {
  private cache = new Map<string, Condition>();
  private running = new Map<string, Promise<Condition | string>>();
  private targets: Target[];
  private budgetMs: number;
  private hedgeMs: number;
  private cacheFile: string | null;
  private log: (m: string) => void;
  private version = createHash("sha256").update(SYSTEM).digest("hex").slice(0, 12); // a new prompt starts a new cache

  constructor(o: CompilerOptions = {}) {
    this.targets = o.targets ?? targetsFromEnv();
    this.budgetMs = o.budgetMs ?? (Number(process.env.COMPILE_BUDGET_MS) || 5000);
    this.hedgeMs = o.hedgeMs ?? (Number(process.env.HEDGE_MS) || 2000);
    this.cacheFile = o.cacheFile === undefined ? ".cache/rules.json" : o.cacheFile;
    this.log = o.log ?? (m => console.log(m));
    if (this.cacheFile) try {
      const d = JSON.parse(readFileSync(this.cacheFile, "utf8"));
      if (d.version === this.version) this.cache = new Map(d.rules);
    } catch { /* no cache yet */ }
  }

  get targetNames() { return this.targets.map(t => t.name); }

  /** Turns a spoken ruleset into exact rules, or throws CompilationError (answer 422). */
  async compileRuleset(rs: Ruleset): Promise<CompiledRuleset> {
    const enabled = sortRules(rs.rules.filter(r => r.enabled)); // disabled rules are skipped completely
    const started = Date.now();
    const conditions = await this.conditions(enabled.map(r => r.text));
    const failed: { id: string; why: string }[] = [];
    const rules = enabled.flatMap(r => {
      const when = conditions.get(r.text)!;
      try {
        if (typeof when === "string") throw new Error(when);
        const o = parseOutcome(r.text);
        return [{ id: r.id, priority: r.priority, when, then: { decision: o.decision, reason: o.reason, freeze: o.decision === "DECLINE" && o.freeze }, stop: o.stop }];
      } catch (e) { failed.push({ id: r.id, why: (e as Error).message }); return []; }
    });
    this.log(`compile ${rs.version}: ${rules.length}/${enabled.length} rules in ${Date.now() - started} ms${failed.length ? " FAILED " + JSON.stringify(failed) : ""}`);
    if (failed.length) throw new CompilationError(failed);
    return { version: rs.version, default: rs.default, rules };
  }

  private async conditions(texts: string[]): Promise<Map<string, Condition | string>> {
    const fresh = [...new Set(texts)].filter(t => !this.cache.has(t) && !this.running.has(t));
    if (fresh.length) {
      const batch = this.translate(fresh);
      for (const t of fresh) this.running.set(t, batch.then(m => m.get(t)!).finally(() => this.running.delete(t)));
    }
    return new Map(await Promise.all([...new Set(texts)].map(async t => [t, this.cache.get(t) ?? await this.running.get(t)!] as const)));
  }

  /** Tries the models in order. A slow, limited or wrong answer moves on to the next model. */
  private translate(texts: string[]): Promise<Map<string, Condition | string>> {
    const deadline = Date.now() + this.budgetMs;
    const done = new Map<string, Condition>(), problems = new Map<string, string>();
    const doubtful = new Map<string, string>(); // well-formed, but the text check complained
    let last = this.targets.length ? "timed out" : "no API key configured";

    return new Promise(resolve => {
      let attempts = 0, active = 0, turn = 0, over = false;
      const finish = () => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        if (done.size) this.save();
        // A doubtful answer beats a 422, which would lose the whole ruleset. It is not cached.
        for (const [t, c] of doubtful) if (!done.has(t)) {
          this.log(`WARNING using a doubtful answer (${problems.get(t)}): ${t}`);
          done.set(t, dropWrongWindows(JSON.parse(c), t));
        }
        resolve(new Map(texts.map(t => [t, done.get(t) ?? problems.get(t) ?? last])));
      };
      const timer = setTimeout(finish, this.budgetMs);

      const next = (): Target | undefined => {
        for (let i = 0; i < this.targets.length; i++) {
          const t = this.targets[turn++ % this.targets.length];
          if (t.coolUntil <= Date.now()) return t;
        }
      };
      const launch = (): boolean => {
        const left = deadline - Date.now();
        if (over || attempts >= MAX_ATTEMPTS || left < 400) return false;
        const target = next();
        if (!target) return false;
        attempts++; active++;
        const todo = texts.filter(t => !done.has(t));
        const hedge = setTimeout(launch, this.hedgeMs);
        ask(target, todo.map(text => ({ text, problem: problems.get(text) })), left).then(answers => {
          todo.forEach((text, i) => {
            if (done.has(text)) return;
            try {
              const raw = answers.get(i);
              if (!raw) throw new Error("no answer for this rule");
              const c = buildTree(raw.when);
              try { checkAgainstText(c, text); } catch (e) {
                const same = doubtful.get(text) === JSON.stringify(c); // two answers agree: our check is probably too strict
                doubtful.set(text, JSON.stringify(c));
                if (!same) throw e;
              }
              const ok = dropWrongWindows(c, text);
              done.set(text, ok);
              this.cache.set(text, ok);
            } catch (e) {
              problems.set(text, (e as Error).message);
              this.log(`${target.name} rejected: ${(e as Error).message}`);
            }
          });
        }).catch(e => {
          last = (e as Error).message;
          if (e instanceof RateLimited) target.coolUntil = Date.now() + e.waitMs;
          if (!over) this.log(`${target.name} failed: ${last}`);
        }).finally(() => {
          clearTimeout(hedge);
          active--;
          if (done.size === texts.length) finish();
          else if (!launch() && active === 0) finish();
        });
        return true;
      };
      if (!launch()) finish();
    });
  }

  private save() {
    if (!this.cacheFile) return;
    try {
      mkdirSync(dirname(this.cacheFile), { recursive: true });
      writeFileSync(this.cacheFile + ".tmp", JSON.stringify({ version: this.version, rules: [...this.cache] }));
      renameSync(this.cacheFile + ".tmp", this.cacheFile);
    } catch (e) { this.log(`cache not saved: ${(e as Error).message}`); }
  }
}
