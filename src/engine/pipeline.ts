import type { CompiledRuleset, CompileResult } from "../compiler/types";
import {
  type DecideResponseBody,
  type DecideResult,
  MONEY_IN_TYPES,
  type MoneyOutEvent,
  type SessionConfig,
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
  rawEvent: Record<string, unknown>,
): HistoryEntry {
  const entry: HistoryEntry = {
    seq: event.seq,
    tsEpochSec: event.tsMeta.epochSec,
    event,
    rawEvent,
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
  rawEvent: Record<string, unknown>,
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
      state.activeRuleset = {
        version: event.config.rules.version,
        default: { ...event.config.rules.default },
        rules: [],
      };
      return {
        result: { status: 422, body: { error: "COMPILATION_FAILED" } },
        commit,
      };
    }

    state.activeRuleset = compileResult?.ok
      ? compileResult.ruleset
      : {
          version: event.config.rules.version,
          default: { ...event.config.rules.default },
          rules: [],
        };
    return {
      result: { status: 200, body: PLAIN_ACK_BODY },
      commit,
    };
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
    return {
      result: { status: 200, body: PLAIN_ACK_BODY },
      commit,
    };
  }

  if (event.type === "SESSION_END") {
    return {
      result: { status: 200, body: PLAIN_ACK_BODY },
      commit,
    };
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

    commit.addedHistoryEntry = appendHistory(state, event, rawEvent);
    return {
      result: { status: 200, body: PLAIN_ACK_BODY },
      commit,
    };
  }

  if (
    event.type === "LOGIN" ||
    event.type === "DEVICE_CHANGE" ||
    event.type === "SIM_SWAP" ||
    event.type === "PASSWORD_RESET" ||
    event.type === "BENEFICIARY_ADD"
  ) {
    commit.addedHistoryEntry = appendHistory(state, event, rawEvent);
    return {
      result: { status: 200, body: PLAIN_ACK_BODY },
      commit,
    };
  }

  // Step 1: Money coming in (credited even into a frozen account, skips rules)
  if (MONEY_IN_TYPES.has(event.type)) {
    const account = requireAccount(state, event.account_id);
    account.balance += event.amount;
    commit.touchedAccountIds.push(account.accountId);
    commit.addedHistoryEntry = appendHistory(state, event, rawEvent);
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

  const moneyOut = event as MoneyOutEvent;
  const account = requireAccount(state, moneyOut.account_id);

  // Step 2: Frozen account
  if (account.frozen) {
    commit.addedHistoryEntry = appendHistory(state, moneyOut, rawEvent);
    return {
      result: {
        status: 200,
        body: {
          decision: "DECLINE",
          reason_codes: ["ACCOUNT_FROZEN"],
          matched_rules: [],
          actions: [],
          balance_after: account.balance,
          explanation: `DECLINE because account ${moneyOut.account_id} is frozen (ACCOUNT_FROZEN).`,
        },
      },
      commit,
    };
  }

  // Step 3: Insufficient funds
  if (account.balance < moneyOut.amount) {
    commit.addedHistoryEntry = appendHistory(state, moneyOut, rawEvent);
    return {
      result: {
        status: 200,
        body: {
          decision: "DECLINE",
          reason_codes: ["INSUFFICIENT_FUNDS"],
          matched_rules: [],
          actions: [],
          balance_after: account.balance,
          explanation: `DECLINE because available balance ${account.balance} is below ${moneyOut.amount} (INSUFFICIENT_FUNDS).`,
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
    event: moneyOut,
    rawEvent,
    availableBalanceBefore: account.balance,
    fraudPayees: state.fraudPayees,
    history: state.history,
  });

  const evalResult = evaluateRuleset(ruleset, (name) =>
    name.startsWith("event.") ? resolveEventField(rawEvent, name) : facts[name],
  );

  let decision = evalResult.decision;
  let reasonCodes = evalResult.reason_codes;
  const matchedRules = evalResult.matched_rules;

  // Step 5: Hold capacity per Dhaka hour
  if (decision === "HOLD") {
    const bucket = moneyOut.tsMeta.dhakaDateHour;
    const used = state.holdCapacityUsed.get(bucket) ?? 0;
    const cap = config.hold_capacity_per_hour;
    if (used >= cap) {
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
    actions.push({ type: "FREEZE", account_id: moneyOut.account_id });
  }

  // Step 7: Apply money effect and store
  if (decision === "APPROVE") {
    account.balance -= moneyOut.amount;
    commit.touchedAccountIds.push(account.accountId);
    if (moneyOut.type === "TRANSFER" && moneyOut.rail === "INTERNAL") {
      const receiver = requireAccount(state, moneyOut.counterparty.account_id);
      receiver.balance += moneyOut.amount;
      if (receiver.accountId !== account.accountId) {
        commit.touchedAccountIds.push(receiver.accountId);
      }
    }
  } else if (decision === "HOLD") {
    account.balance -= moneyOut.amount;
    commit.touchedAccountIds.push(account.accountId);
    const receiverAccountId =
      moneyOut.type === "TRANSFER" && moneyOut.rail === "INTERNAL"
        ? moneyOut.counterparty.account_id
        : null;
    state.holds.set(moneyOut.seq, {
      seq: moneyOut.seq,
      accountId: moneyOut.account_id,
      amount: moneyOut.amount,
      receiverAccountId,
      status: "OPEN",
    });
    commit.touchedHoldSeq = moneyOut.seq;
  }

  const balanceAfter = account.balance;
  commit.addedHistoryEntry = appendHistory(state, moneyOut, rawEvent);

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
