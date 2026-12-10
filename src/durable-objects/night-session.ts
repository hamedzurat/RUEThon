import { DurableObject } from "cloudflare:workers";
import { createDoDb, type DoDatabase } from "../db";

/** Single-threaded per-session_id coordinator with embedded SQLite storage. */
export class NightSession extends DurableObject<Env> {
  protected readonly db: DoDatabase;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = createDoDb(ctx.storage);
  }

  /** Health/sanity RPC proving embedded SQLite storage is active. */
  ping(): { ok: number } {
    const row = this.ctx.storage.sql
      .exec<{ ok: number }>("SELECT 1 AS ok")
      .one();
    return { ok: row.ok };
  }
}
