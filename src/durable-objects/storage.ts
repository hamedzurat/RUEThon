import type { CompiledRuleset } from "../compiler/types";
import type { DecideResult, SessionConfig } from "../domain/types";
import { validateEventFields } from "../domain/validate";
import {
  type AccountState,
  createInitialSessionState,
  type HoldState,
  type ProcessCommitHint,
  type SessionState,
} from "../engine/pipeline";

export interface StoredResponseRecord {
  fingerprint: string;
  result: DecideResult;
}

export interface HydratedSession {
  state: SessionState;
  responses: Map<number, StoredResponseRecord>;
}

/** Ensure embedded Durable Object SQLite tables exist. */
export function ensureSchema(sql: SqlStorage): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS session_meta (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      initialized INTEGER NOT NULL,
      next_seq INTEGER NOT NULL,
      config_json TEXT,
      active_ruleset_json TEXT
    );
    CREATE TABLE IF NOT EXISTS accounts (
      account_id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL,
      balance INTEGER NOT NULL,
      frozen INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS holds (
      seq INTEGER PRIMARY KEY,
      account_id TEXT NOT NULL,
      amount INTEGER NOT NULL,
      receiver_account_id TEXT,
      status TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS hold_capacity (
      bucket TEXT PRIMARY KEY,
      used INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS fraud_payees (
      payee_account_id TEXT PRIMARY KEY
    );
    CREATE TABLE IF NOT EXISTS history (
      seq INTEGER PRIMARY KEY,
      ts_epoch INTEGER NOT NULL,
      event_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS responses (
      seq INTEGER PRIMARY KEY,
      fingerprint TEXT NOT NULL,
      status INTEGER NOT NULL,
      body_json TEXT NOT NULL
    );
  `);
}

/** Load full session state and stored responses from DO SQLite on cold start or error recovery. */
export function hydrateSession(sql: SqlStorage): HydratedSession {
  const state = createInitialSessionState();
  const responses = new Map<number, StoredResponseRecord>();

  const metaRows = sql
    .exec<{
      initialized: number;
      next_seq: number;
      config_json: string | null;
      active_ruleset_json: string | null;
    }>(
      "SELECT initialized, next_seq, config_json, active_ruleset_json FROM session_meta WHERE id = 1",
    )
    .toArray();

  if (metaRows.length > 0) {
    const meta = metaRows[0];
    state.initialized = meta.initialized === 1;
    state.nextSeq = meta.next_seq;
    state.config = meta.config_json
      ? (JSON.parse(meta.config_json) as SessionConfig)
      : null;
    state.activeRuleset = meta.active_ruleset_json
      ? (JSON.parse(meta.active_ruleset_json) as CompiledRuleset)
      : null;
  }

  for (const row of sql
    .exec<{
      account_id: string;
      customer_id: string;
      balance: number;
      frozen: number;
    }>("SELECT account_id, customer_id, balance, frozen FROM accounts")
    .toArray()) {
    state.accounts.set(row.account_id, {
      accountId: row.account_id,
      customerId: row.customer_id,
      balance: row.balance,
      frozen: row.frozen === 1,
    });
  }

  for (const row of sql
    .exec<{
      seq: number;
      account_id: string;
      amount: number;
      receiver_account_id: string | null;
      status: HoldState["status"];
    }>("SELECT seq, account_id, amount, receiver_account_id, status FROM holds")
    .toArray()) {
    state.holds.set(row.seq, {
      seq: row.seq,
      accountId: row.account_id,
      amount: row.amount,
      receiverAccountId: row.receiver_account_id,
      status: row.status,
    });
  }

  for (const row of sql
    .exec<{ bucket: string; used: number }>(
      "SELECT bucket, used FROM hold_capacity",
    )
    .toArray()) {
    state.holdCapacityUsed.set(row.bucket, row.used);
  }

  for (const row of sql
    .exec<{ payee_account_id: string }>(
      "SELECT payee_account_id FROM fraud_payees",
    )
    .toArray()) {
    state.fraudPayees.add(row.payee_account_id);
  }

  for (const row of sql
    .exec<{ seq: number; ts_epoch: number; event_json: string }>(
      "SELECT seq, ts_epoch, event_json FROM history ORDER BY seq ASC",
    )
    .toArray()) {
    const rawEvent = JSON.parse(row.event_json) as Record<string, unknown>;
    const validated = validateEventFields(rawEvent);
    if (!validated.ok) continue;
    state.history.push({
      seq: row.seq,
      tsEpochSec: row.ts_epoch,
      event: validated.value,
    });
    if (validated.value.type === "TRANSFER") {
      state.transferPayeeBySeq.set(
        row.seq,
        validated.value.counterparty.account_id,
      );
    }
  }

  for (const row of sql
    .exec<{
      seq: number;
      fingerprint: string;
      status: DecideResult["status"];
      body_json: string;
    }>("SELECT seq, fingerprint, status, body_json FROM responses")
    .toArray()) {
    responses.set(row.seq, {
      fingerprint: row.fingerprint,
      result: {
        status: row.status,
        body: JSON.parse(row.body_json) as DecideResult["body"],
      },
    });
  }

  return { state, responses };
}

function upsertAccount(sql: SqlStorage, acc: AccountState): void {
  sql.exec(
    `INSERT INTO accounts (account_id, customer_id, balance, frozen)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(account_id) DO UPDATE SET
       customer_id = excluded.customer_id,
       balance = excluded.balance,
       frozen = excluded.frozen`,
    acc.accountId,
    acc.customerId,
    acc.balance,
    acc.frozen ? 1 : 0,
  );
}

/** Atomically persist all state mutations and the stored response for a processed seq. */
export function persistEventCommit(
  storage: DurableObjectStorage,
  state: SessionState,
  seq: number,
  fingerprint: string,
  result: DecideResult,
  commit: ProcessCommitHint,
): void {
  const sql = storage.sql;
  storage.transactionSync(() => {
    sql.exec(
      `INSERT INTO session_meta (id, initialized, next_seq, config_json, active_ruleset_json)
       VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         initialized = excluded.initialized,
         next_seq = excluded.next_seq,
         config_json = excluded.config_json,
         active_ruleset_json = excluded.active_ruleset_json`,
      state.initialized ? 1 : 0,
      state.nextSeq,
      state.config ? JSON.stringify(state.config) : null,
      state.activeRuleset ? JSON.stringify(state.activeRuleset) : null,
    );

    if (commit.resetAccounts) {
      sql.exec("DELETE FROM accounts");
      for (const acc of state.accounts.values()) {
        upsertAccount(sql, acc);
      }
    } else if (commit.touchedAccountIds.length > 0) {
      for (const accountId of new Set(commit.touchedAccountIds)) {
        const acc = state.accounts.get(accountId);
        if (acc) upsertAccount(sql, acc);
      }
    }

    if (commit.touchedHoldSeq !== null) {
      const hold = state.holds.get(commit.touchedHoldSeq);
      if (hold) {
        sql.exec(
          `INSERT INTO holds (seq, account_id, amount, receiver_account_id, status)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(seq) DO UPDATE SET status = excluded.status`,
          hold.seq,
          hold.accountId,
          hold.amount,
          hold.receiverAccountId,
          hold.status,
        );
      }
    }

    if (commit.touchedCapacityBucket !== null) {
      const used =
        state.holdCapacityUsed.get(commit.touchedCapacityBucket) ?? 0;
      sql.exec(
        `INSERT INTO hold_capacity (bucket, used)
         VALUES (?, ?)
         ON CONFLICT(bucket) DO UPDATE SET used = excluded.used`,
        commit.touchedCapacityBucket,
        used,
      );
    }

    if (commit.addedFraudPayee !== null) {
      sql.exec(
        "INSERT OR IGNORE INTO fraud_payees (payee_account_id) VALUES (?)",
        commit.addedFraudPayee,
      );
    }

    if (commit.addedHistoryEntry !== null) {
      const h = commit.addedHistoryEntry;
      sql.exec(
        "INSERT OR REPLACE INTO history (seq, ts_epoch, event_json) VALUES (?, ?, ?)",
        h.seq,
        h.tsEpochSec,
        JSON.stringify({
          ...h.event,
          tsMeta: undefined,
          receivedAtMeta: undefined,
        }),
      );
    }

    sql.exec(
      `INSERT INTO responses (seq, fingerprint, status, body_json)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(seq) DO UPDATE SET
         fingerprint = excluded.fingerprint,
         status = excluded.status,
         body_json = excluded.body_json`,
      seq,
      fingerprint,
      result.status,
      JSON.stringify(result.body),
    );
  });
}

/** Atomically advance `next_seq` when a gap timeout gives up on a missing event. */
export function persistNextSeq(
  storage: DurableObjectStorage,
  nextSeq: number,
): void {
  storage.transactionSync(() => {
    storage.sql.exec(
      "UPDATE session_meta SET next_seq = ? WHERE id = 1",
      nextSeq,
    );
  });
}
