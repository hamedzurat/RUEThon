import type { CompiledRuleset, CompileResult } from "../compiler/types";
import {
  type DecideResponseBody,
  type DecideResult,
  isMoneyInEvent,
  isMoneyOutEvent,
  type RawRuleset,
  type ReasonCode,
  type SessionConfig,
  type TransferEvent,
  type ValidatedEvent,
} from "../domain/types";
import { evaluateRuleset, resolveEventField } from "./evaluate";
import type { HistoryEntry } from "./facts";
import { computeFactsForEvent } from "./features";

export interface AccountState {
  accountId: string;
  customerId: string;
  balance: number;
  frozen: boolean;
}

export interface HoldState {
  seq: number;
  accountId: string;
  amount: number;
  receiverAccountId: string | null;
  status: "OPEN" | "RELEASED" | "CAPTURED";
}

export interface SessionState {
  initialized: boolean;
  nextSeq: number;
  config: SessionConfig | null;
  activeRuleset: CompiledRuleset | null;
  accounts: Map<string, AccountState>;
  holds: Map<number, HoldState>;
  holdCapacityUsed: Map<string, number>;
  fraudPayees: Set<string>;
  history: HistoryEntry[];
  transferPayeeBySeq: Map<number, string>;
}

export interface ProcessCommitHint {
  touchedAccountIds: string[];
  touchedHoldSeq: number | null;
  touchedCapacityBucket: string | null;
  addedFraudPayee: string | null;
  addedHistoryEntry: HistoryEntry | null;
  resetAccounts: boolean;
}

export interface ProcessOutcome {
  result: DecideResult;
  commit: ProcessCommitHint;
}

export const PLAIN_ACK_BODY: DecideResponseBody = {
  decision: "ACK",
  reason_codes: ["NONE"],
  matched_rules: [],
  actions: [],
};

function ackOutcome(commit: ProcessCommitHint): ProcessOutcome {
  return {
    result: { status: 200, body: PLAIN_ACK_BODY },
    commit,
  };
}

function emptyRuleset(rawRules: RawRuleset): CompiledRuleset {
  return {
    version: rawRules.version,
    default: { ...rawRules.default },
    rules: [],
  };
}

function isInternalTransfer(event: ValidatedEvent): event is TransferEvent {
  return event.type === "TRANSFER" && event.rail === "INTERNAL";
}

export function createInitialSessionState(): SessionState {
  return {
    initialized: false,
    nextSeq: 1,
    config: null,
    activeRuleset: null,
    accounts: new Map(),
    holds: new Map(),
    holdCapacityUsed: new Map(),
    fraudPayees: new Set(),
    history: [],
    transferPayeeBySeq: new Map(),
  };
}

function formatFactsSummary(facts: Record<string, unknown>): string {
  const entries = Object.entries(facts);
  if (entries.length === 0) return "none";
  return entries.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ");
}

function buildMoneyExplanation(
  decision: string,
  matchedRules: string[],
  reasonCodes: string[],
  facts: Record<string, unknown>,
): string {
  const source = matchedRules.length > 0 ? matchedRules.join(", ") : "default";
  return `${decision} by ${source} (${reasonCodes.join(", ")}); facts: ${formatFactsSummary(facts)}.`;
}

function appendHistory(
  state: SessionState,
  event: ValidatedEvent,
): HistoryEntry {
  const entry: HistoryEntry = {
    seq: event.seq,
    tsEpochSec: event.tsMeta.epochSec,
    event,
  };
  state.history.push(entry);
  if (event.type === "TRANSFER") {
    state.transferPayeeBySeq.set(event.seq, event.counterparty.account_id);
  }
  return entry;
}

function requireAccount(state: SessionState, accountId: string): AccountState {
  const acc = state.accounts.get(accountId);
  if (!acc) {
    throw new Error(`Invariant violation: missing account ${accountId}`);
  }
  return acc;
}

/** Run the deterministic bank decision pipeline for one ordered, validated event. */
export function processEvent(
  state: SessionState,
  event: ValidatedEvent,
  compileResult?: CompileResult,
): ProcessOutcome {
  const commit: ProcessCommitHint = {
    touchedAccountIds: [],
    touchedHoldSeq: null,
    touchedCapacityBucket: null,
    addedFraudPayee: null,
    addedHistoryEntry: null,
    resetAccounts: false,
  };

  if (event.type === "SESSION_START") {
    state.initialized = true;
    state.config = event.config;
    state.accounts.clear();
    for (const acc of event.config.accounts) {
      state.accounts.set(acc.account_id, {
        accountId: acc.account_id,
        customerId: acc.customer_id,
        balance: acc.balance,
        frozen: false,
      });
    }
    commit.resetAccounts = true;

    if (compileResult && !compileResult.ok) {
      state.activeRuleset = emptyRuleset(event.config.rules);
      return {
        result: { status: 422, body: { error: "COMPILATION_FAILED" } },
        commit,
      };
    }

    state.activeRuleset = compileResult?.ok
      ? compileResult.ruleset
      : emptyRuleset(event.config.rules);
    return ackOutcome(commit);
  }

  if (event.type === "RULES_UPDATE") {
    if (compileResult && !compileResult.ok) {
      return {
        result: { status: 422, body: { error: "COMPILATION_FAILED" } },
        commit,
      };
    }
    if (compileResult?.ok) {
      state.activeRuleset = compileResult.ruleset;
    }
    return ackOutcome(commit);
  }

  if (event.type === "SESSION_END") {
    return ackOutcome(commit);
  }

  if (event.type === "ANALYST_VERDICT") {
    const hold = state.holds.get(event.ref_seq);
    if (hold && hold.status === "OPEN") {
      if (event.verdict === "FRAUD") {
        const sender = state.accounts.get(hold.accountId);
        if (sender) {
          sender.balance += hold.amount;
          commit.touchedAccountIds.push(sender.accountId);
        }
        hold.status = "RELEASED";
        commit.touchedHoldSeq = hold.seq;
      } else {
        hold.status = "CAPTURED";
        commit.touchedHoldSeq = hold.seq;
        if (hold.receiverAccountId) {
          const receiver = state.accounts.get(hold.receiverAccountId);
          if (receiver) {
            receiver.balance += hold.amount;
            commit.touchedAccountIds.push(receiver.accountId);
          }
        }
      }
    }

    if (event.verdict === "FRAUD") {
      const payeeId = state.transferPayeeBySeq.get(event.ref_seq);
      if (payeeId !== undefined && !state.fraudPayees.has(payeeId)) {
        state.fraudPayees.add(payeeId);
        commit.addedFraudPayee = payeeId;
      }
    }

    commit.addedHistoryEntry = appendHistory(state, event);
    return ackOutcome(commit);
  }

  if (isMoneyInEvent(event)) {
    // Step 1: Money coming in (credited even into a frozen account, skips rules)
    const account = requireAccount(state, event.account_id);
    account.balance += event.amount;
    commit.touchedAccountIds.push(account.accountId);
    commit.addedHistoryEntry = appendHistory(state, event);
    return {
      result: {
        status: 200,
        body: {
          decision: "APPROVE",
          reason_codes: ["NONE"],
          matched_rules: [],
          actions: [],
          balance_after: account.balance,
          explanation: `APPROVE incoming ${event.type} of ${event.amount} Taka to ${event.account_id}.`,
        },
      },
      commit,
    };
  }

  if (!isMoneyOutEvent(event)) {
    commit.addedHistoryEntry = appendHistory(state, event);
    return ackOutcome(commit);
  }

  const account = requireAccount(state, event.account_id);

  // Step 2: Frozen account
  if (account.frozen) {
    commit.addedHistoryEntry = appendHistory(state, event);
    return {
      result: {
        status: 200,
        body: {
          decision: "DECLINE",
          reason_codes: ["ACCOUNT_FROZEN"],
          matched_rules: [],
          actions: [],
          balance_after: account.balance,
          explanation: `DECLINE because account ${event.account_id} is frozen (ACCOUNT_FROZEN).`,
        },
      },
      commit,
    };
  }

  // Step 3: Insufficient funds
  if (account.balance < event.amount) {
    commit.addedHistoryEntry = appendHistory(state, event);
    return {
      result: {
        status: 200,
        body: {
          decision: "DECLINE",
          reason_codes: ["INSUFFICIENT_FUNDS"],
          matched_rules: [],
          actions: [],
          balance_after: account.balance,
          explanation: `DECLINE because available balance ${account.balance} is below ${event.amount} (INSUFFICIENT_FUNDS).`,
        },
      },
      commit,
    };
  }

  // Step 4: Rule engine
  const ruleset = state.activeRuleset;
  const config = state.config;
  if (!ruleset || !config) {
    throw new Error(
      "Invariant violation: session missing activeRuleset or config",
    );
  }
  const facts = computeFactsForEvent(ruleset, {
    event,
    availableBalanceBefore: account.balance,
    fraudPayees: state.fraudPayees,
    history: state.history,
  });

  const evalResult = evaluateRuleset(ruleset, (name) => {
    if (name.startsWith("event.")) {
      return resolveEventField(event, name);
    }
    return Object.hasOwn(facts, name) ? facts[name] : undefined;
  });

  let decision = evalResult.decision;
  let reasonCodes: ReasonCode[] = evalResult.reason_codes;
  const matchedRules = evalResult.matched_rules;

  // Step 5: Hold capacity per Dhaka hour
  if (decision === "HOLD") {
    const bucket = event.tsMeta.dhakaDateHour;
    const used = state.holdCapacityUsed.get(bucket) ?? 0;
    if (used >= config.hold_capacity_per_hour) {
      decision = "APPROVE";
      reasonCodes = ["HOLD_CAPACITY_EXCEEDED"];
    } else {
      state.holdCapacityUsed.set(bucket, used + 1);
      commit.touchedCapacityBucket = bucket;
    }
  }

  // Step 6: Freeze
  const actions: DecideResponseBody["actions"] = [];
  if (decision === "DECLINE" && evalResult.freeze) {
    account.frozen = true;
    commit.touchedAccountIds.push(account.accountId);
    actions.push({ type: "FREEZE", account_id: event.account_id });
  }

  // Step 7: Apply money effect and store
  if (decision === "APPROVE") {
    account.balance -= event.amount;
    commit.touchedAccountIds.push(account.accountId);
    if (isInternalTransfer(event)) {
      const receiver = requireAccount(state, event.counterparty.account_id);
      receiver.balance += event.amount;
      if (receiver.accountId !== account.accountId) {
        commit.touchedAccountIds.push(receiver.accountId);
      }
    }
  } else if (decision === "HOLD") {
    account.balance -= event.amount;
    commit.touchedAccountIds.push(account.accountId);
    const receiverAccountId = isInternalTransfer(event)
      ? event.counterparty.account_id
      : null;
    state.holds.set(event.seq, {
      seq: event.seq,
      accountId: event.account_id,
      amount: event.amount,
      receiverAccountId,
      status: "OPEN",
    });
    commit.touchedHoldSeq = event.seq;
  }

  const balanceAfter = account.balance;
  commit.addedHistoryEntry = appendHistory(state, event);

  return {
    result: {
      status: 200,
      body: {
        decision,
        reason_codes: reasonCodes,
        matched_rules: matchedRules,
        actions,
        balance_after: balanceAfter,
        facts,
        explanation: buildMoneyExplanation(
          decision,
          matchedRules,
          reasonCodes,
          facts,
        ),
      },
    },
    commit,
  };
}
