import {
  AGE_BAND_SET,
  type AgeBand,
  type AnalystVerdictValue,
  type BeneficiaryBlock,
  type CardEntryMode,
  type CounterpartyBlock,
  type CustomerBlock,
  type CustomerSegment,
  DECISION_SET,
  ENTRY_MODE_SET,
  type ErrorCode,
  EVENT_TYPE_SET,
  type EventType,
  FRAUD_REASON_SET,
  type FraudReason,
  type MerchantBlock,
  type ParsedDhakaTimestamp,
  RAIL_SET,
  type RawRule,
  type RawRuleset,
  type RuleDecision,
  SEGMENT_SET,
  type SessionAccountConfig,
  type SessionConfig,
  type TransferRail,
  type ValidatedEvent,
  VERDICT_SET,
} from "./types";

const DHAKA_TS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DHAKA_OFFSET_SEC = 6 * 3600;

export type ValidationFailure = { ok: false; error: ErrorCode };
export type ValidationSuccess<T> = { ok: true; value: T };
export type ValidationResult<T> = ValidationSuccess<T> | ValidationFailure;

export function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

export function isSafeInt(val: unknown): val is number {
  return typeof val === "number" && Number.isSafeInteger(val);
}

function isValidCalendarDate(
  year: number,
  month: number,
  day: number,
): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/** Parse strict `YYYY-MM-DDTHH:MM:SS+06:00` calendar timestamps into UTC epoch seconds and Dhaka clock components. */
export function parseDhakaTimestamp(val: unknown): ParsedDhakaTimestamp | null {
  if (typeof val !== "string") return null;
  const m = DHAKA_TS_RE.exec(val);
  if (!m) return null;

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);

  if (!isValidCalendarDate(year, month, day)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  const epochSec =
    Date.UTC(year, month - 1, day, hour, minute, second) / 1000 -
    DHAKA_OFFSET_SEC;
  const dhakaDate = `${m[1]}-${m[2]}-${m[3]}`;
  return {
    raw: val,
    epochSec,
    dhakaDate,
    dhakaHour: hour,
    dhakaDateHour: `${dhakaDate}T${m[4]}`,
  };
}

export function isValidDateString(val: unknown): val is string {
  if (typeof val !== "string") return false;
  const m = DATE_RE.exec(val);
  if (!m) return false;
  return isValidCalendarDate(Number(m[1]), Number(m[2]), Number(m[3]));
}

function fail(error: ErrorCode): ValidationFailure {
  return { ok: false, error };
}

function ok<T>(value: T): ValidationSuccess<T> {
  return { ok: true, value };
}

function requirePresent(
  obj: Record<string, unknown>,
  key: string,
): ValidationResult<unknown> {
  if (!Object.hasOwn(obj, key)) return fail("MISSING_FIELD");
  const val = obj[key];
  if (val === null || val === undefined) return fail("MISSING_FIELD");
  return ok(val);
}

function requireString(
  obj: Record<string, unknown>,
  key: string,
  nonEmpty = false,
): ValidationResult<string> {
  const present = requirePresent(obj, key);
  if (!present.ok) return present;
  if (typeof present.value !== "string") return fail("INVALID_FIELD");
  if (nonEmpty && present.value.length === 0) return fail("INVALID_FIELD");
  return ok(present.value);
}

function requireInt(
  obj: Record<string, unknown>,
  key: string,
  minValue: number,
): ValidationResult<number> {
  const present = requirePresent(obj, key);
  if (!present.ok) return present;
  if (!isSafeInt(present.value) || present.value < minValue) {
    return fail("INVALID_FIELD");
  }
  return ok(present.value);
}

function requireBoolean(
  obj: Record<string, unknown>,
  key: string,
): ValidationResult<boolean> {
  const present = requirePresent(obj, key);
  if (!present.ok) return present;
  if (typeof present.value !== "boolean") return fail("INVALID_FIELD");
  return ok(present.value);
}

function requireEnum<T extends string>(
  obj: Record<string, unknown>,
  key: string,
  allowed: ReadonlySet<string>,
): ValidationResult<T> {
  const str = requireString(obj, key);
  if (!str.ok) return str;
  if (!allowed.has(str.value)) return fail("INVALID_FIELD");
  return ok(str.value as T);
}

function requireObject(
  obj: Record<string, unknown>,
  key: string,
): ValidationResult<Record<string, unknown>> {
  const present = requirePresent(obj, key);
  if (!present.ok) return present;
  if (!isPlainObject(present.value)) return fail("INVALID_FIELD");
  return ok(present.value);
}

function optionalMemo(
  obj: Record<string, unknown>,
): ValidationResult<string | null | undefined> {
  if (
    !Object.hasOwn(obj, "memo") ||
    obj.memo === undefined ||
    obj.memo === null
  ) {
    return ok(obj.memo as null | undefined);
  }
  if (typeof obj.memo !== "string") return fail("INVALID_FIELD");
  return ok(obj.memo);
}

function validateCustomer(
  obj: Record<string, unknown>,
): ValidationResult<CustomerBlock> {
  const rawCust = requireObject(obj, "customer");
  if (!rawCust.ok) return rawCust;
  const c = rawCust.value;

  const id = requireString(c, "id", true);
  if (!id.ok) return id;
  const segment = requireEnum<CustomerSegment>(c, "segment", SEGMENT_SET);
  if (!segment.ok) return segment;
  const ageBand = requireEnum<AgeBand>(c, "age_band", AGE_BAND_SET);
  if (!ageBand.ok) return ageBand;
  const accountAgeDays = requireInt(c, "account_age_days", 0);
  if (!accountAgeDays.ok) return accountAgeDays;
  const lastActiveDays = requireInt(c, "last_active_days", 0);
  if (!lastActiveDays.ok) return lastActiveDays;
  const avgMonthlyOut = requireInt(c, "avg_monthly_out", 0);
  if (!avgMonthlyOut.ok) return avgMonthlyOut;
  const homeGeo = requireString(c, "home_geo");
  if (!homeGeo.ok) return homeGeo;

  return ok({
    id: id.value,
    segment: segment.value,
    age_band: ageBand.value,
    account_age_days: accountAgeDays.value,
    last_active_days: lastActiveDays.value,
    avg_monthly_out: avgMonthlyOut.value,
    home_geo: homeGeo.value,
  });
}

function validateCounterparty(
  obj: Record<string, unknown>,
): ValidationResult<CounterpartyBlock> {
  const rawCp = requireObject(obj, "counterparty");
  if (!rawCp.ok) return rawCp;
  const cp = rawCp.value;

  const accountId = requireString(cp, "account_id");
  if (!accountId.ok) return accountId;
  const bank = requireString(cp, "bank");
  if (!bank.ok) return bank;
  const name = requireString(cp, "name");
  if (!name.ok) return name;

  if (!Object.hasOwn(cp, "first_seen") || cp.first_seen === undefined) {
    return fail("MISSING_FIELD");
  }
  const firstSeen = cp.first_seen;
  if (firstSeen !== null && !isValidDateString(firstSeen)) {
    return fail("INVALID_FIELD");
  }

  return ok({
    account_id: accountId.value,
    bank: bank.value,
    name: name.value,
    first_seen: firstSeen,
  });
}

function validateBeneficiary(
  obj: Record<string, unknown>,
): ValidationResult<BeneficiaryBlock> {
  const rawBen = requireObject(obj, "beneficiary");
  if (!rawBen.ok) return rawBen;
  const b = rawBen.value;

  const accountId = requireString(b, "account_id");
  if (!accountId.ok) return accountId;
  const bank = requireString(b, "bank");
  if (!bank.ok) return bank;
  const name = requireString(b, "name");
  if (!name.ok) return name;

  return ok({
    account_id: accountId.value,
    bank: bank.value,
    name: name.value,
  });
}

function validateMerchant(
  obj: Record<string, unknown>,
): ValidationResult<MerchantBlock> {
  const rawMerch = requireObject(obj, "merchant");
  if (!rawMerch.ok) return rawMerch;
  const m = rawMerch.value;

  const id = requireString(m, "id");
  if (!id.ok) return id;
  const category = requireString(m, "category");
  if (!category.ok) return category;
  const country = requireString(m, "country");
  if (!country.ok) return country;

  return ok({
    id: id.value,
    category: category.value,
    country: country.value,
  });
}

function validateRulesetObject(
  rawRules: Record<string, unknown>,
): ValidationResult<RawRuleset> {
  const version = requireString(rawRules, "version");
  if (!version.ok) return version;

  const defObj = requireObject(rawRules, "default");
  if (!defObj.ok) return defObj;

  const decision = requireEnum<RuleDecision>(
    defObj.value,
    "decision",
    DECISION_SET,
  );
  if (!decision.ok) return decision;
  const reason = requireEnum<FraudReason>(
    defObj.value,
    "reason",
    FRAUD_REASON_SET,
  );
  if (!reason.ok) return reason;

  const rulesPresent = requirePresent(rawRules, "rules");
  if (!rulesPresent.ok) return rulesPresent;
  if (!Array.isArray(rulesPresent.value)) return fail("INVALID_FIELD");

  const rules: RawRule[] = [];
  for (const item of rulesPresent.value) {
    if (!isPlainObject(item)) return fail("INVALID_FIELD");
    const id = requireString(item, "id", true);
    if (!id.ok) return id;
    const priorityPresent = requirePresent(item, "priority");
    if (!priorityPresent.ok) return priorityPresent;
    if (!isSafeInt(priorityPresent.value)) return fail("INVALID_FIELD");
    const enabled = requireBoolean(item, "enabled");
    if (!enabled.ok) return enabled;
    const text = requireString(item, "text");
    if (!text.ok) return text;

    rules.push({
      id: id.value,
      priority: priorityPresent.value,
      enabled: enabled.value,
      text: text.value,
      when: item.when,
      outcome: Object.hasOwn(item, "outcome") ? item.outcome : item.then,
      stop: item.stop,
    });
  }

  return ok({
    version: version.value,
    default: {
      decision: decision.value,
      reason: reason.value,
    },
    rules,
  });
}

function validateSessionConfig(
  obj: Record<string, unknown>,
): ValidationResult<SessionConfig> {
  const rawCfg = requireObject(obj, "config");
  if (!rawCfg.ok) return rawCfg;
  const cfg = rawCfg.value;

  const nightStartStr = requireString(cfg, "night_start");
  if (!nightStartStr.ok) return nightStartStr;
  const nightStart = parseDhakaTimestamp(nightStartStr.value);
  if (!nightStart) return fail("INVALID_FIELD");

  const nightEndStr = requireString(cfg, "night_end");
  if (!nightEndStr.ok) return nightEndStr;
  const nightEnd = parseDhakaTimestamp(nightEndStr.value);
  if (!nightEnd || nightEnd.epochSec < nightStart.epochSec) {
    return fail("INVALID_FIELD");
  }

  const holdCap = requireInt(cfg, "hold_capacity_per_hour", 0);
  if (!holdCap.ok) return holdCap;

  const gapTimeout = requireInt(cfg, "gap_timeout_ms", 1);
  if (!gapTimeout.ok) return gapTimeout;

  const rawAccounts = requirePresent(cfg, "accounts");
  if (!rawAccounts.ok) return rawAccounts;
  if (!Array.isArray(rawAccounts.value)) return fail("INVALID_FIELD");

  const accounts: SessionAccountConfig[] = [];
  for (const acc of rawAccounts.value) {
    if (!isPlainObject(acc)) return fail("INVALID_FIELD");
    const accountId = requireString(acc, "account_id", true);
    if (!accountId.ok) return accountId;
    const customerId = requireString(acc, "customer_id", true);
    if (!customerId.ok) return customerId;
    const balance = requireInt(acc, "balance", 0);
    if (!balance.ok) return balance;
    accounts.push({
      account_id: accountId.value,
      customer_id: customerId.value,
      balance: balance.value,
    });
  }

  const rawRulesObj = requireObject(cfg, "rules");
  if (!rawRulesObj.ok) return rawRulesObj;
  const rules = validateRulesetObject(rawRulesObj.value);
  if (!rules.ok) return rules;

  return ok({
    night_start: nightStartStr.value,
    night_end: nightEndStr.value,
    hold_capacity_per_hour: holdCap.value,
    gap_timeout_ms: gapTimeout.value,
    accounts,
    rules: rules.value,
  });
}

export interface ValidatedEnvelope {
  session_id: string;
  seq: number;
  type: EventType;
  ts: string;
  received_at: string;
  tsMeta: ParsedDhakaTimestamp;
  receivedAtMeta: ParsedDhakaTimestamp;
}

/** Validate raw JSON body shape and envelope fields before routing to a session DO. */
export function validateEnvelope(
  raw: unknown,
): ValidationResult<ValidatedEnvelope> {
  if (!isPlainObject(raw)) return fail("MALFORMED_JSON");

  const sessionIdPresent = requirePresent(raw, "session_id");
  if (!sessionIdPresent.ok) return sessionIdPresent;
  const seqPresent = requirePresent(raw, "seq");
  if (!seqPresent.ok) return seqPresent;
  const typePresent = requirePresent(raw, "type");
  if (!typePresent.ok) return typePresent;
  const tsPresent = requirePresent(raw, "ts");
  if (!tsPresent.ok) return tsPresent;
  const receivedAtPresent = requirePresent(raw, "received_at");
  if (!receivedAtPresent.ok) return receivedAtPresent;

  if (typeof typePresent.value !== "string") return fail("INVALID_FIELD");
  if (!EVENT_TYPE_SET.has(typePresent.value)) return fail("UNKNOWN_TYPE");

  if (
    typeof sessionIdPresent.value !== "string" ||
    sessionIdPresent.value.length === 0
  ) {
    return fail("INVALID_FIELD");
  }
  if (!isSafeInt(seqPresent.value) || seqPresent.value < 1) {
    return fail("INVALID_FIELD");
  }
  const tsMeta = parseDhakaTimestamp(tsPresent.value);
  if (!tsMeta) return fail("INVALID_FIELD");

  const receivedAtMeta = parseDhakaTimestamp(receivedAtPresent.value);
  if (!receivedAtMeta || receivedAtMeta.epochSec < tsMeta.epochSec) {
    return fail("INVALID_FIELD");
  }

  return ok({
    session_id: sessionIdPresent.value,
    seq: seqPresent.value,
    type: typePresent.value as EventType,
    ts: tsPresent.value as string,
    received_at: receivedAtPresent.value as string,
    tsMeta,
    receivedAtMeta,
  });
}

/** Validate all type-specific fields on an already-envelope-validated event. */
export function validateEventFields(
  raw: Record<string, unknown>,
  envelope?: ValidatedEnvelope,
): ValidationResult<ValidatedEvent> {
  const envRes = envelope ? ok(envelope) : validateEnvelope(raw);
  if (!envRes.ok) return envRes;
  const env = envRes.value;

  switch (env.type) {
    case "SESSION_START": {
      if (env.seq !== 1) return fail("INVALID_FIELD");
      const config = validateSessionConfig(raw);
      if (!config.ok) return config;
      return ok({ ...env, type: "SESSION_START", config: config.value });
    }
    case "SESSION_END": {
      return ok({ ...env, type: "SESSION_END" });
    }
    case "RULES_UPDATE": {
      const rawRulesObj = requireObject(raw, "rules");
      if (!rawRulesObj.ok) return rawRulesObj;
      const rules = validateRulesetObject(rawRulesObj.value);
      if (!rules.ok) return rules;
      return ok({ ...env, type: "RULES_UPDATE", rules: rules.value });
    }
    case "ANALYST_VERDICT": {
      const refSeq = requireInt(raw, "ref_seq", 1);
      if (!refSeq.ok) return refSeq;
      const verdict = requireEnum<AnalystVerdictValue>(
        raw,
        "verdict",
        VERDICT_SET,
      );
      if (!verdict.ok) return verdict;
      return ok({
        ...env,
        type: "ANALYST_VERDICT",
        ref_seq: refSeq.value,
        verdict: verdict.value,
      });
    }
    case "BENEFICIARY_ADD": {
      const customer = validateCustomer(raw);
      if (!customer.ok) return customer;
      const beneficiary = validateBeneficiary(raw);
      if (!beneficiary.ok) return beneficiary;
      return ok({
        ...env,
        type: "BENEFICIARY_ADD",
        customer: customer.value,
        beneficiary: beneficiary.value,
      });
    }
    case "BILL_PAY": {
      const customer = validateCustomer(raw);
      if (!customer.ok) return customer;
      const accountId = requireString(raw, "account_id");
      if (!accountId.ok) return accountId;
      const amount = requireInt(raw, "amount", 1);
      if (!amount.ok) return amount;
      const billerCategory = requireString(raw, "biller_category");
      if (!billerCategory.ok) return billerCategory;
      return ok({
        ...env,
        type: "BILL_PAY",
        customer: customer.value,
        account_id: accountId.value,
        amount: amount.value,
        biller_category: billerCategory.value,
      });
    }
    case "CARD_TXN": {
      const customer = validateCustomer(raw);
      if (!customer.ok) return customer;
      const accountId = requireString(raw, "account_id");
      if (!accountId.ok) return accountId;
      const amount = requireInt(raw, "amount", 1);
      if (!amount.ok) return amount;
      const cardId = requireString(raw, "card_id");
      if (!cardId.ok) return cardId;
      const merchant = validateMerchant(raw);
      if (!merchant.ok) return merchant;
      const entryMode = requireEnum<CardEntryMode>(
        raw,
        "entry_mode",
        ENTRY_MODE_SET,
      );
      if (!entryMode.ok) return entryMode;
      return ok({
        ...env,
        type: "CARD_TXN",
        customer: customer.value,
        account_id: accountId.value,
        amount: amount.value,
        card_id: cardId.value,
        merchant: merchant.value,
        entry_mode: entryMode.value,
      });
    }
    case "DEVICE_CHANGE": {
      const customer = validateCustomer(raw);
      if (!customer.ok) return customer;
      const oldDeviceId = requireString(raw, "old_device_id");
      if (!oldDeviceId.ok) return oldDeviceId;
      const newDeviceId = requireString(raw, "new_device_id");
      if (!newDeviceId.ok) return newDeviceId;
      return ok({
        ...env,
        type: "DEVICE_CHANGE",
        customer: customer.value,
        old_device_id: oldDeviceId.value,
        new_device_id: newDeviceId.value,
      });
    }
    case "LOGIN": {
      const customer = validateCustomer(raw);
      if (!customer.ok) return customer;
      const deviceId = requireString(raw, "device_id");
      if (!deviceId.ok) return deviceId;
      const geo = requireString(raw, "geo");
      if (!geo.ok) return geo;
      const success = requireBoolean(raw, "success");
      if (!success.ok) return success;
      return ok({
        ...env,
        type: "LOGIN",
        customer: customer.value,
        device_id: deviceId.value,
        geo: geo.value,
        success: success.value,
      });
    }
    case "MFS_CASHOUT": {
      const customer = validateCustomer(raw);
      if (!customer.ok) return customer;
      const accountId = requireString(raw, "account_id");
      if (!accountId.ok) return accountId;
      const amount = requireInt(raw, "amount", 1);
      if (!amount.ok) return amount;
      const agentId = requireString(raw, "agent_id");
      if (!agentId.ok) return agentId;
      const geo = requireString(raw, "geo");
      if (!geo.ok) return geo;
      const memo = optionalMemo(raw);
      if (!memo.ok) return memo;
      return ok({
        ...env,
        type: "MFS_CASHOUT",
        customer: customer.value,
        account_id: accountId.value,
        amount: amount.value,
        agent_id: agentId.value,
        geo: geo.value,
        memo: memo.value,
      });
    }
    case "PASSWORD_RESET": {
      const customer = validateCustomer(raw);
      if (!customer.ok) return customer;
      const deviceId = requireString(raw, "device_id");
      if (!deviceId.ok) return deviceId;
      const method = requireString(raw, "method");
      if (!method.ok) return method;
      return ok({
        ...env,
        type: "PASSWORD_RESET",
        customer: customer.value,
        device_id: deviceId.value,
        method: method.value,
      });
    }
    case "REMITTANCE_IN": {
      const customer = validateCustomer(raw);
      if (!customer.ok) return customer;
      const accountId = requireString(raw, "account_id");
      if (!accountId.ok) return accountId;
      const amount = requireInt(raw, "amount", 1);
      if (!amount.ok) return amount;
      const sourceCountry = requireString(raw, "source_country");
      if (!sourceCountry.ok) return sourceCountry;
      return ok({
        ...env,
        type: "REMITTANCE_IN",
        customer: customer.value,
        account_id: accountId.value,
        amount: amount.value,
        source_country: sourceCountry.value,
      });
    }
    case "SALARY_CREDIT": {
      const customer = validateCustomer(raw);
      if (!customer.ok) return customer;
      const accountId = requireString(raw, "account_id");
      if (!accountId.ok) return accountId;
      const amount = requireInt(raw, "amount", 1);
      if (!amount.ok) return amount;
      const source = requireString(raw, "source");
      if (!source.ok) return source;
      return ok({
        ...env,
        type: "SALARY_CREDIT",
        customer: customer.value,
        account_id: accountId.value,
        amount: amount.value,
        source: source.value,
      });
    }
    case "SIM_SWAP": {
      const customer = validateCustomer(raw);
      if (!customer.ok) return customer;
      return ok({
        ...env,
        type: "SIM_SWAP",
        customer: customer.value,
      });
    }
    case "TRANSFER": {
      const customer = validateCustomer(raw);
      if (!customer.ok) return customer;
      const accountId = requireString(raw, "account_id");
      if (!accountId.ok) return accountId;
      const amount = requireInt(raw, "amount", 1);
      if (!amount.ok) return amount;
      const rail = requireEnum<TransferRail>(raw, "rail", RAIL_SET);
      if (!rail.ok) return rail;
      const deviceId = requireString(raw, "device_id");
      if (!deviceId.ok) return deviceId;
      const geo = requireString(raw, "geo");
      if (!geo.ok) return geo;
      const counterparty = validateCounterparty(raw);
      if (!counterparty.ok) return counterparty;
      const memo = optionalMemo(raw);
      if (!memo.ok) return memo;
      return ok({
        ...env,
        type: "TRANSFER",
        customer: customer.value,
        account_id: accountId.value,
        amount: amount.value,
        rail: rail.value,
        device_id: deviceId.value,
        geo: geo.value,
        counterparty: counterparty.value,
        memo: memo.value,
      });
    }
  }
}
