import type { CompiledRuleset } from "../compiler/types";
import {
  BUILTIN_FACT_KEYWORD_SET,
  type BuiltInFactKeyword,
  FEATURE_KEYWORD_SET,
  type FeatureKeyword,
} from "../domain/keywords";
import {
  type EventType,
  MONEY_OUT_TYPES,
  type ValidatedEvent,
} from "../domain/types";
import { collectReferencedFacts, readEventPath } from "./evaluate";
import {
  computeBuiltInFact,
  type FactContext,
  type HistoryEntry,
} from "./facts";

type GroupKey =
  | "account_id"
  | "customer.id"
  | "card_id"
  | "device_id"
  | "counterparty.account_id";

type FeatureFilter =
  | "failed_login"
  | "success_login"
  | "amount_gte_10000"
  | "amount_lte_100"
  | "cp_first_seen_null";

interface FeatureSpec {
  kind: "count" | "sum" | "max" | "distinct" | "last_field" | "mins_since";
  eventTypes: ReadonlySet<EventType>;
  groupKey: GroupKey;
  windowMinutes?: number;
  includeCurrent: boolean;
  filter?: FeatureFilter;
  distinctField?: "agent_id" | "account_id" | "customer.id" | "device_id";
  lastField?: "memo" | "method" | "new_device_id";
}

const TRANSFER_ONLY: ReadonlySet<EventType> = new Set(["TRANSFER"]);
const MFS_ONLY: ReadonlySet<EventType> = new Set(["MFS_CASHOUT"]);
const CARD_ONLY: ReadonlySet<EventType> = new Set(["CARD_TXN"]);
const BILL_ONLY: ReadonlySet<EventType> = new Set(["BILL_PAY"]);
const LOGIN_ONLY: ReadonlySet<EventType> = new Set(["LOGIN"]);
const DEVICE_CHANGE_ONLY: ReadonlySet<EventType> = new Set(["DEVICE_CHANGE"]);
const PASSWORD_RESET_ONLY: ReadonlySet<EventType> = new Set(["PASSWORD_RESET"]);
const SIM_SWAP_ONLY: ReadonlySet<EventType> = new Set(["SIM_SWAP"]);
const TRANSFER_OR_MFS: ReadonlySet<EventType> = new Set([
  "TRANSFER",
  "MFS_CASHOUT",
]);
const TRANSFER_OR_LOGIN: ReadonlySet<EventType> = new Set([
  "TRANSFER",
  "LOGIN",
]);

function countSpec(
  eventTypes: ReadonlySet<EventType>,
  groupKey: GroupKey,
  windowMinutes: number,
  filter?: FeatureFilter,
): FeatureSpec {
  return {
    kind: "count",
    eventTypes,
    groupKey,
    windowMinutes,
    includeCurrent: false,
    filter,
  };
}

function sumSpec(
  eventTypes: ReadonlySet<EventType>,
  groupKey: GroupKey,
  windowMinutes: number,
  includeCurrent = false,
  filter?: FeatureFilter,
): FeatureSpec {
  return {
    kind: "sum",
    eventTypes,
    groupKey,
    windowMinutes,
    includeCurrent,
    filter,
  };
}

function maxSpec(
  eventTypes: ReadonlySet<EventType>,
  groupKey: GroupKey,
  windowMinutes: number,
  includeCurrent = false,
): FeatureSpec {
  return {
    kind: "max",
    eventTypes,
    groupKey,
    windowMinutes,
    includeCurrent,
  };
}

function distinctSpec(
  eventTypes: ReadonlySet<EventType>,
  groupKey: GroupKey,
  windowMinutes: number,
  distinctField: NonNullable<FeatureSpec["distinctField"]>,
  includeCurrent = false,
): FeatureSpec {
  return {
    kind: "distinct",
    eventTypes,
    groupKey,
    windowMinutes,
    distinctField,
    includeCurrent,
  };
}

function lastFieldSpec(
  eventTypes: ReadonlySet<EventType>,
  groupKey: GroupKey,
  lastField: NonNullable<FeatureSpec["lastField"]>,
): FeatureSpec {
  return {
    kind: "last_field",
    eventTypes,
    groupKey,
    lastField,
    includeCurrent: false,
  };
}

function minsSinceSpec(
  eventTypes: ReadonlySet<EventType>,
  groupKey: GroupKey,
  filter?: FeatureFilter,
): FeatureSpec {
  return {
    kind: "mins_since",
    eventTypes,
    groupKey,
    filter,
    includeCurrent: false,
  };
}

/** Exact specification for every one of the 49 features in Rule Language §2. */
export const FEATURE_SPECS: Readonly<Record<FeatureKeyword, FeatureSpec>> = {
  "f.agents_90m": distinctSpec(MFS_ONLY, "account_id", 90, "agent_id", true),
  "f.bills_20m": countSpec(BILL_ONLY, "account_id", 20),
  "f.card_30m": countSpec(CARD_ONLY, "card_id", 30),
  "f.card_cnt_5m": countSpec(CARD_ONLY, "card_id", 5),
  "f.card_count_10m": countSpec(CARD_ONLY, "card_id", 10),
  "f.card_max_120m": maxSpec(CARD_ONLY, "card_id", 120, true),
  "f.card_max_30m": maxSpec(CARD_ONLY, "card_id", 30, false),
  "f.card_txn_15m": countSpec(CARD_ONLY, "card_id", 15),
  "f.cash_count_60m": countSpec(MFS_ONLY, "customer.id", 60),
  "f.cash_max_45m": maxSpec(MFS_ONLY, "account_id", 45, false),
  "f.cashouts_10m": countSpec(MFS_ONLY, "account_id", 10),
  "f.cp_senders_30m": distinctSpec(
    TRANSFER_ONLY,
    "counterparty.account_id",
    30,
    "account_id",
    true,
  ),
  "f.cust_amt_60m": sumSpec(TRANSFER_OR_LOGIN, "customer.id", 60, false),
  "f.dev_big_60m": countSpec(
    TRANSFER_OR_MFS,
    "device_id",
    60,
    "amount_gte_10000",
  ),
  "f.dev_fail_30m": countSpec(LOGIN_ONLY, "device_id", 30, "failed_login"),
  "f.dev_people_60m": distinctSpec(
    TRANSFER_OR_LOGIN,
    "device_id",
    60,
    "customer.id",
    false,
  ),
  "f.devices_60m": distinctSpec(
    LOGIN_ONLY,
    "customer.id",
    60,
    "device_id",
    false,
  ),
  "f.failed_25m": countSpec(LOGIN_ONLY, "customer.id", 25, "failed_login"),
  "f.failed_logins_20m": countSpec(
    LOGIN_ONLY,
    "customer.id",
    20,
    "failed_login",
  ),
  "f.failed_logins_30m": countSpec(
    LOGIN_ONLY,
    "customer.id",
    30,
    "failed_login",
  ),
  "f.failed_logins_45m": countSpec(
    LOGIN_ONLY,
    "customer.id",
    45,
    "failed_login",
  ),
  "f.failed_logins_60m": countSpec(
    LOGIN_ONLY,
    "customer.id",
    60,
    "failed_login",
  ),
  "f.last_memo": lastFieldSpec(TRANSFER_ONLY, "account_id", "memo"),
  "f.last_out_memo": lastFieldSpec(TRANSFER_OR_MFS, "account_id", "memo"),
  "f.last_reset_method": lastFieldSpec(
    PASSWORD_RESET_ONLY,
    "customer.id",
    "method",
  ),
  "f.mins_since_device_change": minsSinceSpec(
    DEVICE_CHANGE_ONLY,
    "customer.id",
  ),
  "f.mins_since_fail": minsSinceSpec(LOGIN_ONLY, "customer.id", "failed_login"),
  "f.mins_since_login": minsSinceSpec(
    LOGIN_ONLY,
    "customer.id",
    "success_login",
  ),
  "f.mins_since_out": minsSinceSpec(MONEY_OUT_TYPES, "account_id"),
  "f.mins_since_reset": minsSinceSpec(PASSWORD_RESET_ONLY, "customer.id"),
  "f.mins_since_sim_swap": minsSinceSpec(SIM_SWAP_ONLY, "customer.id"),
  "f.new_device": lastFieldSpec(
    DEVICE_CHANGE_ONLY,
    "customer.id",
    "new_device_id",
  ),
  "f.out_cnt_60m": countSpec(MONEY_OUT_TYPES, "account_id", 60),
  "f.out_count_10m": countSpec(MONEY_OUT_TYPES, "account_id", 10),
  "f.out_count_15m": countSpec(MONEY_OUT_TYPES, "account_id", 15),
  "f.out_count_20m": countSpec(MONEY_OUT_TYPES, "account_id", 20),
  "f.out_count_25m": countSpec(MONEY_OUT_TYPES, "account_id", 25),
  "f.out_count_30m": countSpec(MONEY_OUT_TYPES, "account_id", 30),
  "f.out_new_sum_90m": sumSpec(
    TRANSFER_ONLY,
    "account_id",
    90,
    false,
    "cp_first_seen_null",
  ),
  "f.out_sum_30m_inc": sumSpec(MONEY_OUT_TYPES, "account_id", 30, true),
  "f.out_sum_15m": sumSpec(MONEY_OUT_TYPES, "account_id", 15, false),
  "f.out_sum_30m": sumSpec(MONEY_OUT_TYPES, "account_id", 30, false),
  "f.out_sum_60m": sumSpec(MONEY_OUT_TYPES, "account_id", 60, false),
  "f.out_sum_90m": sumSpec(MONEY_OUT_TYPES, "account_id", 90, false),
  "f.payers_60m": distinctSpec(
    TRANSFER_ONLY,
    "counterparty.account_id",
    60,
    "account_id",
    false,
  ),
  "f.senders_15m": distinctSpec(
    TRANSFER_ONLY,
    "counterparty.account_id",
    15,
    "account_id",
    true,
  ),
  "f.senders_to_cp_60m": distinctSpec(
    TRANSFER_ONLY,
    "counterparty.account_id",
    60,
    "account_id",
    true,
  ),
  "f.small_card_10m": countSpec(CARD_ONLY, "card_id", 10, "amount_lte_100"),
  "f.tr_max_60m": maxSpec(TRANSFER_ONLY, "account_id", 60, false),
};

function matchesFilter(ev: ValidatedEvent, filter?: FeatureFilter): boolean {
  if (!filter) return true;
  switch (filter) {
    case "failed_login":
      return ev.type === "LOGIN" && ev.success === false;
    case "success_login":
      return ev.type === "LOGIN" && ev.success === true;
    case "amount_gte_10000":
      return "amount" in ev && ev.amount >= 10000;
    case "amount_lte_100":
      return "amount" in ev && ev.amount <= 100;
    case "cp_first_seen_null":
      return ev.type === "TRANSFER" && ev.counterparty.first_seen === null;
  }
}

function findLatestMatch(
  history: readonly HistoryEntry[],
  spec: FeatureSpec,
  currentKey: unknown,
): HistoryEntry | null {
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i];
    if (!spec.eventTypes.has(h.event.type)) continue;
    if (!matchesFilter(h.event, spec.filter)) continue;
    const pastKey = readEventPath(h.event, spec.groupKey);
    if (
      pastKey !== undefined &&
      typeof pastKey === typeof currentKey &&
      pastKey === currentKey
    ) {
      return h;
    }
  }
  return null;
}

/** Compute one of the 49 features over the current event and history. */
export function computeFeature(
  keyword: FeatureKeyword,
  ctx: FactContext,
): unknown {
  const spec = FEATURE_SPECS[keyword];
  const currentKey = readEventPath(ctx.event, spec.groupKey);
  if (currentKey === undefined) {
    return null;
  }

  const currentEpoch = ctx.event.tsMeta.epochSec;

  if (spec.kind === "last_field") {
    if (!spec.lastField) return null;
    const match = findLatestMatch(ctx.history, spec, currentKey);
    if (!match) return null;
    return readEventPath(match.event, spec.lastField) ?? null;
  }

  if (spec.kind === "mins_since") {
    const match = findLatestMatch(ctx.history, spec, currentKey);
    return match ? Math.floor((currentEpoch - match.tsEpochSec) / 60) : null;
  }

  const windowStart = currentEpoch - (spec.windowMinutes ?? 0) * 60;

  let count = 0;
  let sum = 0;
  let maxVal: number | null = null;
  const distinctValues = new Set<string>();

  const visit = (ev: ValidatedEvent, tsEpoch: number) => {
    if (!spec.eventTypes.has(ev.type)) return;
    if (tsEpoch < windowStart || tsEpoch > currentEpoch) return;
    if (!matchesFilter(ev, spec.filter)) return;
    const keyVal = readEventPath(ev, spec.groupKey);
    if (
      keyVal === undefined ||
      typeof keyVal !== typeof currentKey ||
      keyVal !== currentKey
    ) {
      return;
    }

    switch (spec.kind) {
      case "count":
        count++;
        break;
      case "sum":
        if ("amount" in ev) {
          sum += ev.amount;
        }
        break;
      case "max":
        if ("amount" in ev) {
          if (maxVal === null || ev.amount > maxVal) {
            maxVal = ev.amount;
          }
        }
        break;
      case "distinct": {
        if (!spec.distinctField) break;
        const val = readEventPath(ev, spec.distinctField);
        if (val !== undefined) {
          distinctValues.add(`${typeof val}:${String(val)}`);
        }
        break;
      }
    }
  };

  for (const h of ctx.history) {
    visit(h.event, h.tsEpochSec);
  }
  if (spec.includeCurrent) {
    visit(ctx.event, currentEpoch);
  }

  switch (spec.kind) {
    case "count":
      return count;
    case "sum":
      return sum;
    case "max":
      return maxVal;
    case "distinct":
      return distinctValues.size;
  }
}

/** Compute every built-in fact and feature read by enabled rules in the live ruleset. */
export function computeFactsForEvent(
  ruleset: CompiledRuleset,
  ctx: FactContext,
): Record<string, unknown> {
  const referenced = collectReferencedFacts(ruleset);
  const out: Record<string, unknown> = {};

  for (const key of referenced) {
    if (BUILTIN_FACT_KEYWORD_SET.has(key)) {
      out[key] = computeBuiltInFact(key as BuiltInFactKeyword, ctx);
    } else if (FEATURE_KEYWORD_SET.has(key)) {
      out[key] = computeFeature(key as FeatureKeyword, ctx);
    }
  }

  return out;
}
