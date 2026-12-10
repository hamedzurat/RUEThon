import type { BuiltInFactKeyword } from "../domain/keywords";
import { MONEY_OUT_TYPES, type ValidatedEvent } from "../domain/types";

export interface HistoryEntry {
  seq: number;
  tsEpochSec: number;
  event: ValidatedEvent;
  rawEvent: Record<string, unknown>;
}

export interface FactContext {
  event: ValidatedEvent;
  rawEvent: Record<string, unknown>;
  availableBalanceBefore: number | null;
  fraudPayees: ReadonlySet<string>;
  history: readonly HistoryEntry[];
}

function parseDateToUtcDays(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
}

/** Compute one of the 8 built-in facts from the current event, balance, fraud set, and history. */
export function computeBuiltInFact(
  keyword: BuiltInFactKeyword,
  ctx: FactContext,
): unknown {
  const ev = ctx.event;
  const isMoneyOut = MONEY_OUT_TYPES.has(ev.type);

  switch (keyword) {
    case "account.balance":
      return isMoneyOut ? ctx.availableBalanceBefore : null;

    case "txn.hour":
      return isMoneyOut ? ev.tsMeta.dhakaHour : null;

    case "txn.geo_is_home": {
      if (ev.type === "TRANSFER" || ev.type === "MFS_CASHOUT") {
        return ev.geo === ev.customer.home_geo;
      }
      return null;
    }

    case "txn.amount_pct_of_monthly_avg": {
      if (
        ev.type === "TRANSFER" ||
        ev.type === "MFS_CASHOUT" ||
        ev.type === "CARD_TXN" ||
        ev.type === "BILL_PAY"
      ) {
        const denom = BigInt(Math.max(1, ev.customer.avg_monthly_out));
        return Number((BigInt(ev.amount) * 100n) / denom);
      }
      return null;
    }

    case "counterparty.is_new":
      return ev.type === "TRANSFER"
        ? ev.counterparty.first_seen === null
        : null;

    case "counterparty.first_seen_days": {
      if (ev.type !== "TRANSFER" || ev.counterparty.first_seen === null) {
        return null;
      }
      return (
        parseDateToUtcDays(ev.tsMeta.dhakaDate) -
        parseDateToUtcDays(ev.counterparty.first_seen)
      );
    }

    case "counterparty.confirmed_fraud":
      return ev.type === "TRANSFER"
        ? ctx.fraudPayees.has(ev.counterparty.account_id)
        : null;

    case "counterparty.mins_since_beneficiary_add": {
      if (ev.type !== "TRANSFER") return null;
      const customerId = ev.customer.id;
      const payeeId = ev.counterparty.account_id;
      for (let i = ctx.history.length - 1; i >= 0; i--) {
        const h = ctx.history[i];
        if (
          h.event.type === "BENEFICIARY_ADD" &&
          h.event.customer.id === customerId &&
          h.event.beneficiary.account_id === payeeId
        ) {
          return Math.floor((ev.tsMeta.epochSec - h.tsEpochSec) / 60);
        }
      }
      return null;
    }
  }
}
