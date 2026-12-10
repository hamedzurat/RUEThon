import type { CheckResult, DeliverySpec, Dimension } from "./types";

const OFFICIAL_FACT_KEYWORDS = new Set([
  "account.balance",
  "txn.hour",
  "txn.geo_is_home",
  "txn.amount_pct_of_monthly_avg",
  "counterparty.is_new",
  "counterparty.first_seen_days",
  "counterparty.confirmed_fraud",
  "counterparty.mins_since_beneficiary_add",
  "f.agents_90m",
  "f.bills_20m",
  "f.card_30m",
  "f.card_cnt_5m",
  "f.card_count_10m",
  "f.card_max_120m",
  "f.card_max_30m",
  "f.card_txn_15m",
  "f.cash_count_60m",
  "f.cash_max_45m",
  "f.cashouts_10m",
  "f.cp_senders_30m",
  "f.cust_amt_60m",
  "f.dev_big_60m",
  "f.dev_fail_30m",
  "f.dev_people_60m",
  "f.devices_60m",
  "f.failed_25m",
  "f.failed_logins_20m",
  "f.failed_logins_30m",
  "f.failed_logins_45m",
  "f.failed_logins_60m",
  "f.last_memo",
  "f.last_out_memo",
  "f.last_reset_method",
  "f.mins_since_device_change",
  "f.mins_since_fail",
  "f.mins_since_login",
  "f.mins_since_out",
  "f.mins_since_reset",
  "f.mins_since_sim_swap",
  "f.new_device",
  "f.out_cnt_60m",
  "f.out_count_10m",
  "f.out_count_15m",
  "f.out_count_20m",
  "f.out_count_25m",
  "f.out_count_30m",
  "f.out_new_sum_90m",
  "f.out_sum_30m_inc",
  "f.out_sum_15m",
  "f.out_sum_30m",
  "f.out_sum_60m",
  "f.out_sum_90m",
  "f.payers_60m",
  "f.senders_15m",
  "f.senders_to_cp_60m",
  "f.small_card_10m",
  "f.tr_max_60m",
]);

const MONEY_EVENT_TYPES = new Set([
  "SALARY_CREDIT",
  "REMITTANCE_IN",
  "TRANSFER",
  "MFS_CASHOUT",
  "CARD_TXN",
  "BILL_PAY",
]);

export function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

/**
 * Strict JSON equality:
 * - booleans never equal numbers (true !== 1)
 * - arrays match element-by-element in order
 * - plain objects match keys and values recursively
 */
export function strictJsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (typeof a !== typeof b) return false;

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!strictJsonEqual(a[i], b[i])) return false;
    }
    return true;
  }

  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!strictJsonEqual(a[k], b[k])) return false;
    }
    return true;
  }

  return false;
}

export function resolveDefaultDimension(spec: DeliverySpec): Dimension {
  if (spec.dimension) return spec.dimension;
  if (spec.wave === "ooo" || spec.wave === "late") return "out_of_order";
  if (spec.wave === "rush") return "concurrency";
  if (spec.wave === "dup") return "idempotency";
  if (spec.status === 400) return "validation";
  if (spec.status === 409) return "idempotency";
  return "rule_engine";
}

function getSeq(spec: DeliverySpec): number | string {
  const s = spec.event?.seq;
  return typeof s === "number" || typeof s === "string" ? s : "?";
}

export function validateDeliveryResponse(
  night: string,
  deliveryIndex: number,
  spec: DeliverySpec,
  httpStatus: number | null,
  rawText: string,
  parsedBody: Record<string, unknown> | null,
  transportError?: string,
  firstResponseForSeq?: { status: number; body: Record<string, unknown> }
): CheckResult[] {
  const checks: CheckResult[] = [];
  const seq = getSeq(spec);
  const baseDim = resolveDefaultDimension(spec);

  const push = (
    field: string,
    passed: boolean,
    dimension: Dimension,
    expected?: unknown,
    actual?: unknown,
    message?: string
  ) => {
    checks.push({
      night,
      seq,
      deliveryIndex,
      field,
      dimension,
      passed,
      expected,
      actual,
      message,
    });
  };

  if (transportError || httpStatus === null) {
    push(
      "http.transport",
      false,
      baseDim,
      `HTTP ${spec.status}`,
      transportError ?? "No response",
      transportError ?? "Request failed"
    );
    return checks;
  }

  if (!parsedBody) {
    push(
      "http.json",
      false,
      baseDim,
      "Valid JSON object",
      rawText.slice(0, 200),
      `HTTP ${httpStatus} returned non-JSON or non-object body`
    );
    return checks;
  }

  // If this is a duplicate delivery configured to match the server's first response:
  if (spec.matchFirstResponse && firstResponseForSeq) {
    push(
      "dup.status",
      httpStatus === firstResponseForSeq.status,
      "idempotency",
      firstResponseForSeq.status,
      httpStatus,
      httpStatus === firstResponseForSeq.status
        ? undefined
        : "Duplicate delivery must repeat the first HTTP status"
    );
    push(
      "dup.body",
      strictJsonEqual(parsedBody, firstResponseForSeq.body),
      "idempotency",
      firstResponseForSeq.body,
      parsedBody,
      strictJsonEqual(parsedBody, firstResponseForSeq.body)
        ? undefined
        : "Duplicate delivery must repeat the exact first response body"
    );
    return checks;
  }

  // Status check
  const statusDim: Dimension =
    spec.status === 400
      ? "validation"
      : spec.status === 409
        ? spec.dimension ?? "idempotency"
        : baseDim;

  push(
    "status",
    httpStatus === spec.status,
    statusDim,
    spec.status,
    httpStatus,
    httpStatus === spec.status
      ? undefined
      : `Expected HTTP ${spec.status}, got ${httpStatus}`
  );

  // Error responses (400 / 409 / 422)
  if (spec.status === 400 || spec.status === 409 || spec.status === 422) {
    const expErr = spec.body.error;
    const actErr = parsedBody.error;
    push(
      "error",
      strictJsonEqual(actErr, expErr),
      statusDim,
      expErr,
      actErr,
      strictJsonEqual(actErr, expErr)
        ? undefined
        : `Expected error=${String(expErr)}, got ${String(actErr)}`
    );
    return checks;
  }

  // If server returned non-200 when 200 was expected, stop field comparison cleanly
  if (httpStatus !== 200) {
    push(
      "body",
      false,
      baseDim,
      spec.body,
      parsedBody,
      `Expected HTTP 200 body, got HTTP ${httpStatus}`
    );
    return checks;
  }

  const eventType = String(spec.event?.type ?? "");
  const isMoneyEvent = MONEY_EVENT_TYPES.has(eventType);

  // 1. decision
  const decisionDim: Dimension =
    spec.dimension === "consequences" ||
    spec.dimension === "concurrency" ||
    spec.dimension === "out_of_order" ||
    spec.dimension === "isolation" ||
    spec.dimension === "ledger"
      ? spec.dimension
      : "rule_engine";

  push(
    "decision",
    strictJsonEqual(parsedBody.decision, spec.body.decision),
    decisionDim,
    spec.body.decision,
    parsedBody.decision
  );

  // 2. reason_codes
  push(
    "reason_codes",
    strictJsonEqual(parsedBody.reason_codes, spec.body.reason_codes),
    spec.dimension === "ledger" ? "ledger" : "rule_engine",
    spec.body.reason_codes,
    parsedBody.reason_codes
  );

  // 3. matched_rules
  push(
    "matched_rules",
    strictJsonEqual(parsedBody.matched_rules, spec.body.matched_rules),
    "rule_engine",
    spec.body.matched_rules,
    parsedBody.matched_rules
  );

  // 4. actions
  push(
    "actions",
    strictJsonEqual(parsedBody.actions, spec.body.actions),
    "ledger",
    spec.body.actions,
    parsedBody.actions
  );

  // 5. balance_after
  if (Object.prototype.hasOwnProperty.call(spec.body, "balance_after")) {
    const actBal = parsedBody.balance_after;
    const isInt = typeof actBal === "number" && Number.isInteger(actBal);
    const balOk = isInt && actBal === spec.body.balance_after;
    push(
      "balance_after",
      balOk,
      spec.dimension === "concurrency" || spec.dimension === "isolation"
        ? spec.dimension
        : "ledger",
      spec.body.balance_after,
      actBal
    );
  } else if (!isMoneyEvent) {
    const validNonMoneyBal =
      parsedBody.balance_after === undefined || parsedBody.balance_after === null;
    if (!validNonMoneyBal) {
      push(
        "balance_after",
        false,
        "ledger",
        "omitted or null",
        parsedBody.balance_after,
        "Non-money events must omit balance_after (or send null)"
      );
    }
  }

  // 6. explanation (required non-empty string on every money event, §8.2)
  if (isMoneyEvent) {
    const expOk =
      typeof parsedBody.explanation === "string" &&
      parsedBody.explanation.trim().length > 0;
    push(
      "explanation",
      expOk,
      "rule_engine",
      "non-empty string",
      parsedBody.explanation,
      expOk ? undefined : "Money events require a non-empty explanation string"
    );
  }

  // 7. facts
  const expectedFacts = spec.body.facts;
  if (isPlainObject(expectedFacts)) {
    const actualFacts = isPlainObject(parsedBody.facts) ? parsedBody.facts : null;
    if (!actualFacts) {
      for (const [k, v] of Object.entries(expectedFacts)) {
        push(
          `facts.${k}`,
          false,
          "facts_features",
          v,
          parsedBody.facts,
          "Missing facts object in response"
        );
      }
    } else {
      for (const [k, expVal] of Object.entries(expectedFacts)) {
        const hasKey = Object.prototype.hasOwnProperty.call(actualFacts, k);
        const actVal = hasKey ? actualFacts[k] : "<MISSING_KEY>";
        const ok = hasKey && strictJsonEqual(actVal, expVal);
        push(
          `facts.${k}`,
          ok,
          "facts_features",
          expVal,
          actVal,
          ok ? undefined : `Fact '${k}' mismatch`
        );
      }

      // Check for forbidden leaked keys (event.*, unreferenced official facts, or non-null unknown keys)
      const leakedKeys = Object.keys(actualFacts).filter((k) => {
        if (Object.prototype.hasOwnProperty.call(expectedFacts, k)) return false;
        if (k.startsWith("event.")) return true;
        if (OFFICIAL_FACT_KEYWORDS.has(k)) return true;
        // Per §8.2: names not in keyword table are not graded if echoed as null or left out
        return actualFacts[k] !== null;
      });
      if (leakedKeys.length > 0) {
        push(
          "facts._unexpected_keys",
          false,
          "facts_features",
          Object.keys(expectedFacts),
          leakedKeys,
          `Unexpected or leaked facts keys: ${leakedKeys.join(", ")}`
        );
      }
    }
  } else if (spec.forbidFacts) {
    const validEmpty =
      parsedBody.facts === undefined ||
      (isPlainObject(parsedBody.facts) && Object.keys(parsedBody.facts).length === 0);
    push(
      "facts",
      validEmpty,
      "facts_features",
      "omitted or {}",
      parsedBody.facts,
      validEmpty ? undefined : "Events skipping step 4 must omit facts or send {}"
    );
  }

  return checks;
}
