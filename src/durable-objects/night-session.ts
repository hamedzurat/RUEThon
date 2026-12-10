import { DurableObject } from "cloudflare:workers";
import { activeRuleCompiler, type CompileResult } from "../compiler";
import { createDoDb, type DoDatabase } from "../db";
import {
  type DecideResult,
  isMoneyEvent,
  type RpcDecideResult,
  type ValidatedEvent,
} from "../domain/types";
import { validateEventFields } from "../domain/validate";
import { processEvent, type SessionState } from "../engine/pipeline";
import {
  ensureSchema,
  hydrateSession,
  persistEventCommit,
  persistNextSeq,
  type StoredResponseRecord,
} from "./storage";

interface PendingRecord {
  seq: number;
  event: ValidatedEvent;
  fingerprint: string;
  arrivedAt: number;
  promise: Promise<DecideResult>;
  resolve: (result: DecideResult) => void;
  compilePromise?: Promise<CompileResult>;
}

const DEFAULT_GAP_TIMEOUT_MS = 1500;
const COMPILE_TIMEOUT_MS = 5500;

/** Single-threaded per-session_id coordinator with embedded SQLite storage. */
export class NightSession extends DurableObject<Env> {
  protected readonly db: DoDatabase;
  private state!: SessionState;
  private responses!: Map<number, StoredResponseRecord>;
  private pending = new Map<number, PendingRecord>();
  private draining = false;
  private gapTimer: ReturnType<typeof setTimeout> | null = null;
  private gapTimerDeadline: number | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = createDoDb(ctx.storage);
    void ctx.blockConcurrencyWhile(async () => {
      ensureSchema(this.ctx.storage.sql);
      this.reloadFromStorage();
    });
  }

  /** Health/sanity RPC proving embedded SQLite storage is active. */
  ping(): { ok: number } {
    const row = this.ctx.storage.sql
      .exec<{ ok: number }>("SELECT 1 AS ok")
      .one();
    return { ok: row.ok };
  }

  private reloadFromStorage(): void {
    const hydrated = hydrateSession(this.ctx.storage.sql);
    this.state = hydrated.state;
    this.responses = hydrated.responses;
  }

  private clearGapTimer(): void {
    if (this.gapTimer !== null) {
      clearTimeout(this.gapTimer);
      this.gapTimer = null;
      this.gapTimerDeadline = null;
    }
  }

  private hasKnownAccount(accountId: string): boolean {
    if (this.state.accounts.has(accountId)) return true;
    const pendingStart = this.pending.get(1);
    if (pendingStart && pendingStart.event.type === "SESSION_START") {
      return pendingStart.event.config.accounts.some(
        (acc) => acc.account_id === accountId,
      );
    }
    return false;
  }

  private earliestArrivalAbove(targetSeq: number): number | null {
    let earliest: number | null = null;
    for (const rec of this.pending.values()) {
      if (rec.seq > targetSeq) {
        if (earliest === null || rec.arrivedAt < earliest) {
          earliest = rec.arrivedAt;
        }
      }
    }
    return earliest;
  }

  private compileSafe(
    event: ValidatedEvent,
  ): Promise<CompileResult> | undefined {
    const rawRules =
      event.type === "SESSION_START"
        ? event.config.rules
        : event.type === "RULES_UPDATE"
          ? event.rules
          : undefined;
    if (!rawRules) return undefined;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<CompileResult>((resolve) => {
      timer = setTimeout(
        () => resolve({ ok: false, error: "Compilation timed out" }),
        COMPILE_TIMEOUT_MS,
      );
    });

    return Promise.race([
      activeRuleCompiler
        .compileRuleset(rawRules, this.env)
        .catch((err) => ({ ok: false as const, error: String(err) })),
      timeout,
    ]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  }

  private toRpcResult(result: DecideResult): RpcDecideResult {
    return {
      status: result.status,
      bodyJson: JSON.stringify(result.body),
    };
  }

  /** Validate, sequence, deduplicate, and process one event for this session. */
  async decide(rawText: string, fingerprint: string): Promise<RpcDecideResult> {
    const rawEvent = JSON.parse(rawText) as Record<string, unknown>;
    const sessionActive = this.state.initialized || this.pending.has(1);
    if (rawEvent.type !== "SESSION_START" && !sessionActive) {
      return this.toRpcResult({
        status: 400,
        body: { error: "UNKNOWN_SESSION" },
      });
    }

    const validated = validateEventFields(rawEvent);
    if (!validated.ok) {
      return this.toRpcResult({
        status: 400,
        body: { error: validated.error },
      });
    }
    const event = validated.value;

    if (isMoneyEvent(event)) {
      if (!this.hasKnownAccount(event.account_id)) {
        return this.toRpcResult({
          status: 400,
          body: { error: "UNKNOWN_ACCOUNT" },
        });
      }
      if (
        event.type === "TRANSFER" &&
        event.rail === "INTERNAL" &&
        !this.hasKnownAccount(event.counterparty.account_id)
      ) {
        return this.toRpcResult({
          status: 400,
          body: { error: "UNKNOWN_ACCOUNT" },
        });
      }
    }

    const stored = this.responses.get(event.seq);
    if (stored) {
      return stored.fingerprint === fingerprint
        ? this.toRpcResult(stored.result)
        : this.toRpcResult({
            status: 409,
            body: { error: "PAYLOAD_MISMATCH" },
          });
    }

    const inflight = this.pending.get(event.seq);
    if (inflight) {
      if (inflight.fingerprint !== fingerprint) {
        return this.toRpcResult({
          status: 409,
          body: { error: "PAYLOAD_MISMATCH" },
        });
      }
      return this.toRpcResult(await inflight.promise);
    }

    if (event.seq < this.state.nextSeq) {
      return this.toRpcResult({ status: 409, body: { error: "STALE_SEQ" } });
    }

    let resolveFn!: (result: DecideResult) => void;
    const promise = new Promise<DecideResult>((resolve) => {
      resolveFn = resolve;
    });

    const rec: PendingRecord = {
      seq: event.seq,
      event,
      fingerprint,
      arrivedAt: Date.now(),
      promise,
      resolve: resolveFn,
      compilePromise: this.compileSafe(event),
    };

    this.pending.set(event.seq, rec);
    void this.drain();
    return this.toRpcResult(await promise);
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;

    try {
      while (true) {
        const rec = this.pending.get(this.state.nextSeq);
        if (rec) {
          this.clearGapTimer();

          const compiled = rec.compilePromise
            ? await rec.compilePromise
            : undefined;

          let result: DecideResult;
          try {
            const outcome = processEvent(this.state, rec.event, compiled);
            result = outcome.result;
            this.pending.delete(rec.seq);
            this.state.nextSeq += 1;
            this.responses.set(rec.seq, {
              fingerprint: rec.fingerprint,
              result,
            });
            persistEventCommit(
              this.ctx.storage,
              this.state,
              rec.seq,
              rec.fingerprint,
              result,
              outcome.commit,
            );
          } catch (err) {
            console.error("NightSession processEvent error", err);
            this.reloadFromStorage();
            this.pending.delete(rec.seq);
            this.state.nextSeq += 1;
            if (this.state.initialized) {
              persistNextSeq(this.ctx.storage, this.state.nextSeq);
            }
            result = { status: 500, body: { error: "INTERNAL" } };
          }

          rec.resolve(result);
          continue;
        }

        const earliest = this.earliestArrivalAbove(this.state.nextSeq);
        if (earliest === null) {
          this.clearGapTimer();
          break;
        }

        const gapMs =
          this.state.config?.gap_timeout_ms ?? DEFAULT_GAP_TIMEOUT_MS;
        const deadline = earliest + gapMs;
        const waitMs = deadline - Date.now();

        if (waitMs <= 0) {
          this.state.nextSeq += 1;
          if (this.state.initialized) {
            persistNextSeq(this.ctx.storage, this.state.nextSeq);
          }
          continue;
        }

        if (this.gapTimer === null || this.gapTimerDeadline !== deadline) {
          this.clearGapTimer();
          this.gapTimerDeadline = deadline;
          this.gapTimer = setTimeout(() => {
            this.gapTimer = null;
            this.gapTimerDeadline = null;
            void this.drain();
          }, waitMs);
        }
        break;
      }
    } finally {
      this.draining = false;
    }
  }
}
