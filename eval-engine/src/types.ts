export type Dimension =
  | "facts_features"
  | "rule_engine"
  | "concurrency"
  | "out_of_order"
  | "consequences"
  | "ledger"
  | "idempotency"
  | "validation"
  | "isolation";

export const DIMENSION_WEIGHTS: Record<Dimension, { label: string; marks: number }> = {
  facts_features: { label: "Facts & features", marks: 18 },
  rule_engine: { label: "Rule engine", marks: 14 },
  concurrency: { label: "Concurrency", marks: 12 },
  out_of_order: { label: "Out-of-order handling", marks: 12 },
  consequences: { label: "Consequences (Taka)", marks: 12 },
  ledger: { label: "Ledger", marks: 10 },
  idempotency: { label: "Idempotency", marks: 9 },
  validation: { label: "Validation", marks: 7 },
  isolation: { label: "Isolation", marks: 6 },
};

export type Decision = "APPROVE" | "HOLD" | "DECLINE" | "ACK";

export type WaveKind = "seq" | "ooo" | "rush" | "dup" | "drop" | "late";

export interface NightWaveMeta {
  kind: string;
  order?: number[];
  [key: string]: unknown;
}

export interface TakaMeta {
  kind: "FRAUD" | "LEGIT";
  amount: number;
}

export interface DeliverySpec {
  wave: WaveKind;
  block?: number;
  label?: string;
  /** Standard JSON event object sent to POST /decide */
  event: Record<string, unknown>;
  /** Optional raw HTTP body string for testing 400 MALFORMED_JSON */
  rawBody?: string;
  /** Optional sleep before sending this delivery (e.g., 4200ms for late dropped seq) */
  delayBeforeMs?: number;
  /** If true, compare response against the server's first response for (session_id, seq) */
  matchFirstResponse?: boolean;
  /** Primary scoring dimension override for this delivery */
  dimension?: Dimension;
  /** Whether this money-out event is known FRAUD or LEGIT for Taka Saved calculation */
  taka?: TakaMeta;
  /** Optional explicit check for events that must NOT include facts (steps 1-3) */
  forbidFacts?: boolean;
  /** Expected HTTP status */
  status: number;
  /** Expected JSON response body */
  body: Record<string, unknown>;
}

export interface NightScenario {
  night: string;
  description?: string;
  path?: string;
  source?: "static" | "dynamic";
  waves?: NightWaveMeta[];
  saved_reference?: number | null;
  saved_if_answered?: number | null;
  night_taka?: number | null;
  deliveries: DeliverySpec[];
}

export interface ParallelNightBundle {
  suiteName: string;
  description?: string;
  source?: "static" | "dynamic";
  parallelNights: NightScenario[];
}

export type SuiteFile = NightScenario | ParallelNightBundle;

export interface CheckResult {
  night: string;
  seq: number | string;
  deliveryIndex: number;
  field: string;
  dimension: Dimension;
  passed: boolean;
  expected?: unknown;
  actual?: unknown;
  message?: string;
}

export interface DeliveryExecutionResult {
  night: string;
  sessionId: string;
  seq: number | string;
  deliveryIndex: number;
  wave: WaveKind;
  label?: string;
  durationMs: number;
  httpStatus: number | null;
  rawText: string;
  parsedBody: Record<string, unknown> | null;
  transportError?: string;
  checks: CheckResult[];
  takaOutcome?: {
    kind: "FRAUD" | "LEGIT";
    amount: number;
    stopped: boolean;
  };
}

export interface NightRunReport {
  night: string;
  description?: string;
  source: "static" | "dynamic";
  durationMs: number;
  deliveries: DeliveryExecutionResult[];
  savedYou: number;
  savedReference: number | null;
}

export interface DimensionSummary {
  dimension: Dimension;
  label: string;
  maxMarks: number;
  passedChecks: number;
  totalChecks: number;
  earnedMarks: number;
}

export interface LatencyStats {
  count: number;
  minMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  slowWarnings: number;
  timeouts: number;
}

export interface UnitSuiteResult {
  name: string;
  passed: number;
  failed: number;
  skipped: number;
  durationMs: number;
  note?: string;
}

export interface EvaluationSummary {
  targetUrl: string;
  mode: "local-managed" | "remote-url";
  seed?: number;
  healthy: boolean;
  healthLatencyMs: number;
  totalDurationMs: number;
  unitSuites: UnitSuiteResult[];
  nights: NightRunReport[];
  dimensions: DimensionSummary[];
  latencyOverall: LatencyStats;
  latencyByWave: Record<string, LatencyStats>;
  totalScore: number;
  totalChecksPassed: number;
  totalChecks: number;
  totalTakaSaved: number;
}
