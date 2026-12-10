export const EVENT_TYPES = [
  "ANALYST_VERDICT",
  "BENEFICIARY_ADD",
  "BILL_PAY",
  "CARD_TXN",
  "DEVICE_CHANGE",
  "LOGIN",
  "MFS_CASHOUT",
  "PASSWORD_RESET",
  "REMITTANCE_IN",
  "RULES_UPDATE",
  "SALARY_CREDIT",
  "SESSION_END",
  "SESSION_START",
  "SIM_SWAP",
  "TRANSFER",
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

export const EVENT_TYPE_SET: ReadonlySet<string> = new Set(EVENT_TYPES);

export const MONEY_IN_TYPES: ReadonlySet<EventType> = new Set([
  "SALARY_CREDIT",
  "REMITTANCE_IN",
]);

export const MONEY_OUT_TYPES: ReadonlySet<EventType> = new Set([
  "TRANSFER",
  "MFS_CASHOUT",
  "CARD_TXN",
  "BILL_PAY",
]);

export const MONEY_TYPES: ReadonlySet<EventType> = new Set([
  ...MONEY_IN_TYPES,
  ...MONEY_OUT_TYPES,
]);

export const SEGMENTS = [
  "STUDENT",
  "SALARIED",
  "BUSINESS",
  "ELDERLY",
  "EXPAT_FAMILY",
  "GENERAL",
] as const;
export type CustomerSegment = (typeof SEGMENTS)[number];
export const SEGMENT_SET: ReadonlySet<string> = new Set(SEGMENTS);

export const AGE_BANDS = ["18-25", "26-35", "36-45", "46-59", "60+"] as const;
export type AgeBand = (typeof AGE_BANDS)[number];
export const AGE_BAND_SET: ReadonlySet<string> = new Set(AGE_BANDS);

export const RAILS = ["NPSB", "BEFTN", "RTGS", "INTERNAL"] as const;
export type TransferRail = (typeof RAILS)[number];
export const RAIL_SET: ReadonlySet<string> = new Set(RAILS);

export const ENTRY_MODES = ["ONLINE", "POS"] as const;
export type CardEntryMode = (typeof ENTRY_MODES)[number];
export const ENTRY_MODE_SET: ReadonlySet<string> = new Set(ENTRY_MODES);

export const VERDICTS = ["FRAUD", "LEGIT"] as const;
export type AnalystVerdictValue = (typeof VERDICTS)[number];
export const VERDICT_SET: ReadonlySet<string> = new Set(VERDICTS);

export const DECISIONS = ["APPROVE", "HOLD", "DECLINE"] as const;
export type RuleDecision = (typeof DECISIONS)[number];
export const DECISION_SET: ReadonlySet<string> = new Set(DECISIONS);

export const FRAUD_REASONS = [
  "ACCOUNT_TAKEOVER",
  "MULE_ACTIVITY",
  "SOCIAL_ENGINEERING_SCAM",
  "CARD_TESTING",
  "DORMANT_REACTIVATION",
  "NONE",
] as const;
export type FraudReason = (typeof FRAUD_REASONS)[number];
export const FRAUD_REASON_SET: ReadonlySet<string> = new Set(FRAUD_REASONS);

export const SYSTEM_REASONS = [
  "ACCOUNT_FROZEN",
  "INSUFFICIENT_FUNDS",
  "HOLD_CAPACITY_EXCEEDED",
] as const;
export type SystemReason = (typeof SYSTEM_REASONS)[number];

export type ReasonCode = FraudReason | SystemReason;

export type ResponseDecision = RuleDecision | "ACK";

export type ErrorCode =
  | "MALFORMED_JSON"
  | "MISSING_FIELD"
  | "INVALID_FIELD"
  | "UNKNOWN_TYPE"
  | "UNKNOWN_SESSION"
  | "UNKNOWN_ACCOUNT"
  | "PAYLOAD_MISMATCH"
  | "STALE_SEQ"
  | "COMPILATION_FAILED";

export interface ParsedDhakaTimestamp {
  raw: string;
  epochSec: number;
  dhakaDate: string;
  dhakaHour: number;
  dhakaDateHour: string;
}

export interface CustomerBlock {
  id: string;
  segment: CustomerSegment;
  age_band: AgeBand;
  account_age_days: number;
  last_active_days: number;
  avg_monthly_out: number;
  home_geo: string;
}

export interface CounterpartyBlock {
  account_id: string;
  bank: string;
  name: string;
  first_seen: string | null;
}

export interface BeneficiaryBlock {
  account_id: string;
  bank: string;
  name: string;
}

export interface MerchantBlock {
  id: string;
  category: string;
  country: string;
}

export interface SessionAccountConfig {
  account_id: string;
  customer_id: string;
  balance: number;
}

export interface RawRule {
  id: string;
  priority: number;
  enabled: boolean;
  text: string;
  when?: unknown;
  outcome?: unknown;
  stop?: unknown;
}

export interface RawRuleset {
  version: string;
  default: {
    decision: RuleDecision;
    reason: FraudReason;
  };
  rules: RawRule[];
}

export interface SessionConfig {
  night_start: string;
  night_end: string;
  hold_capacity_per_hour: number;
  gap_timeout_ms: number;
  accounts: SessionAccountConfig[];
  rules: RawRuleset;
}

export interface EventEnvelope {
  session_id: string;
  seq: number;
  type: EventType;
  ts: string;
  received_at: string;
  tsMeta: ParsedDhakaTimestamp;
  receivedAtMeta: ParsedDhakaTimestamp;
}

export interface SessionStartEvent extends EventEnvelope {
  type: "SESSION_START";
  config: SessionConfig;
}

export interface SessionEndEvent extends EventEnvelope {
  type: "SESSION_END";
}

export interface RulesUpdateEvent extends EventEnvelope {
  type: "RULES_UPDATE";
  rules: RawRuleset;
}

export interface AnalystVerdictEvent extends EventEnvelope {
  type: "ANALYST_VERDICT";
  ref_seq: number;
  verdict: AnalystVerdictValue;
}

export interface BeneficiaryAddEvent extends EventEnvelope {
  type: "BENEFICIARY_ADD";
  customer: CustomerBlock;
  beneficiary: BeneficiaryBlock;
}

export interface BillPayEvent extends EventEnvelope {
  type: "BILL_PAY";
  customer: CustomerBlock;
  account_id: string;
  amount: number;
  biller_category: string;
}

export interface CardTxnEvent extends EventEnvelope {
  type: "CARD_TXN";
  customer: CustomerBlock;
  account_id: string;
  amount: number;
  card_id: string;
  merchant: MerchantBlock;
  entry_mode: CardEntryMode;
}

export interface DeviceChangeEvent extends EventEnvelope {
  type: "DEVICE_CHANGE";
  customer: CustomerBlock;
  old_device_id: string;
  new_device_id: string;
}

export interface LoginEvent extends EventEnvelope {
  type: "LOGIN";
  customer: CustomerBlock;
  device_id: string;
  geo: string;
  success: boolean;
}

export interface MfsCashoutEvent extends EventEnvelope {
  type: "MFS_CASHOUT";
  customer: CustomerBlock;
  account_id: string;
  amount: number;
  agent_id: string;
  geo: string;
  memo?: string | null;
}

export interface PasswordResetEvent extends EventEnvelope {
  type: "PASSWORD_RESET";
  customer: CustomerBlock;
  device_id: string;
  method: string;
}

export interface RemittanceInEvent extends EventEnvelope {
  type: "REMITTANCE_IN";
  customer: CustomerBlock;
  account_id: string;
  amount: number;
  source_country: string;
}

export interface SalaryCreditEvent extends EventEnvelope {
  type: "SALARY_CREDIT";
  customer: CustomerBlock;
  account_id: string;
  amount: number;
  source: string;
}

export interface SimSwapEvent extends EventEnvelope {
  type: "SIM_SWAP";
  customer: CustomerBlock;
}

export interface TransferEvent extends EventEnvelope {
  type: "TRANSFER";
  customer: CustomerBlock;
  account_id: string;
  amount: number;
  rail: TransferRail;
  device_id: string;
  geo: string;
  counterparty: CounterpartyBlock;
  memo?: string | null;
}

export type ValidatedEvent =
  | SessionStartEvent
  | SessionEndEvent
  | RulesUpdateEvent
  | AnalystVerdictEvent
  | BeneficiaryAddEvent
  | BillPayEvent
  | CardTxnEvent
  | DeviceChangeEvent
  | LoginEvent
  | MfsCashoutEvent
  | PasswordResetEvent
  | RemittanceInEvent
  | SalaryCreditEvent
  | SimSwapEvent
  | TransferEvent;

export type MoneyOutEvent =
  | TransferEvent
  | MfsCashoutEvent
  | CardTxnEvent
  | BillPayEvent;

export type MoneyInEvent = SalaryCreditEvent | RemittanceInEvent;

export type MoneyEvent = MoneyInEvent | MoneyOutEvent;

export function isMoneyInEvent(event: ValidatedEvent): event is MoneyInEvent {
  return MONEY_IN_TYPES.has(event.type);
}

export function isMoneyOutEvent(event: ValidatedEvent): event is MoneyOutEvent {
  return MONEY_OUT_TYPES.has(event.type);
}

export function isMoneyEvent(event: ValidatedEvent): event is MoneyEvent {
  return MONEY_TYPES.has(event.type);
}

export interface FreezeAction {
  type: "FREEZE";
  account_id: string;
}

export interface DecideResponseBody {
  decision: ResponseDecision;
  reason_codes: ReasonCode[];
  matched_rules: string[];
  actions: FreezeAction[];
  balance_after?: number;
  facts?: Record<string, unknown>;
  explanation?: string;
}

export interface ErrorResponseBody {
  error: ErrorCode | "INTERNAL";
}

export interface DecideResult {
  status: 200 | 400 | 409 | 422 | 500;
  body: DecideResponseBody | ErrorResponseBody;
}

export interface RpcDecideResult {
  status: 200 | 400 | 409 | 422 | 500;
  bodyJson: string;
}
