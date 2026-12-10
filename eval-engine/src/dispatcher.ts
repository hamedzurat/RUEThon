import {
  attachPrecompiledRulesToEvent,
  buildPrecompiledLookup,
  type PrecompiledRulePayload,
} from "./precompiled";
import type {
  DeliveryExecutionResult,
  DeliverySpec,
  NightRunReport,
  NightScenario,
} from "./types";
import { isPlainObject, validateDeliveryResponse } from "./validator";

const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_OOO_STAGGER_MS = 40;

export interface DispatchOptions {
  requestTimeoutMs?: number;
  oooStaggerMs?: number;
  precompiled?: boolean;
  verbose?: boolean;
}

export async function waitForHealth(
  baseUrl: string,
  maxWaitMs = 90000
): Promise<{ healthy: boolean; latencyMs: number; error?: string }> {
  const url = `${baseUrl.replace(/\/+$/, "")}/health`;
  const started = performance.now();
  let lastError = "Unknown error";

  while (performance.now() - started < maxWaitMs) {
    try {
      const res = await fetch(url, {
        method: "GET",
        signal: AbortSignal.timeout(5000),
      });
      const text = await res.text();
      if (res.status === 200) {
        try {
          const json = JSON.parse(text);
          if (isPlainObject(json) && json.status === "ok") {
            return {
              healthy: true,
              latencyMs: Math.round(performance.now() - started),
            };
          }
          lastError = `Unexpected /health body: ${text}`;
        } catch {
          lastError = `Non-JSON /health response: ${text}`;
        }
      } else {
        lastError = `HTTP ${res.status}: ${text}`;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await Bun.sleep(500);
  }

  return {
    healthy: false,
    latencyMs: Math.round(performance.now() - started),
    error: lastError,
  };
}

async function sendSingleDelivery(
  baseUrl: string,
  nightName: string,
  deliveryIndex: number,
  spec: DeliverySpec,
  timeoutMs: number,
  firstResponses: Map<string, { status: number; body: Record<string, unknown> }>,
  precompiledLookup?: Map<string, PrecompiledRulePayload>
): Promise<DeliveryExecutionResult> {
  if (spec.delayBeforeMs && spec.delayBeforeMs > 0) {
    await Bun.sleep(spec.delayBeforeMs);
  }

  const endpoint = `${baseUrl.replace(/\/+$/, "")}/decide`;
  const outgoingEvent =
    precompiledLookup && !spec.rawBody
      ? attachPrecompiledRulesToEvent(spec.event, precompiledLookup)
      : spec.event;
  const payloadText = spec.rawBody ?? JSON.stringify(outgoingEvent);
  const sessionId = String(spec.event?.session_id ?? "");
  const seq =
    typeof spec.event?.seq === "number" || typeof spec.event?.seq === "string"
      ? spec.event.seq
      : "?";
  const seqKey = `${sessionId}::${seq}`;

  const started = performance.now();
  let httpStatus: number | null = null;
  let rawText = "";
  let parsedBody: Record<string, unknown> | null = null;
  let transportError: string | undefined;

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payloadText,
      signal: AbortSignal.timeout(timeoutMs),
    });
    httpStatus = res.status;
    rawText = await res.text();
    try {
      const parsed = JSON.parse(rawText);
      if (isPlainObject(parsed)) {
        parsedBody = parsed;
      }
    } catch {
      parsedBody = null;
    }
  } catch (err) {
    transportError = err instanceof Error ? err.message : String(err);
  }

  const durationMs = Math.round(performance.now() - started);
  const firstForSeq = firstResponses.get(seqKey);

  // Record first response for idempotency checks (skip invalid 400s which don't consume seq)
  if (
    !firstForSeq &&
    httpStatus !== null &&
    httpStatus !== 400 &&
    parsedBody !== null &&
    sessionId &&
    seq !== "?"
  ) {
    firstResponses.set(seqKey, { status: httpStatus, body: parsedBody });
  }

  const checks = validateDeliveryResponse(
    nightName,
    deliveryIndex,
    spec,
    httpStatus,
    rawText,
    parsedBody,
    transportError,
    firstForSeq
  );

  let takaOutcome: DeliveryExecutionResult["takaOutcome"];
  if (spec.taka && parsedBody && typeof parsedBody.decision === "string") {
    const stopped =
      parsedBody.decision === "HOLD" || parsedBody.decision === "DECLINE";
    takaOutcome = {
      kind: spec.taka.kind,
      amount: spec.taka.amount,
      stopped,
    };
  }

  return {
    night: nightName,
    sessionId,
    seq,
    deliveryIndex,
    wave: spec.wave,
    label: spec.label,
    durationMs,
    httpStatus,
    rawText,
    parsedBody,
    transportError,
    checks,
    takaOutcome,
  };
}

interface IndexedDelivery {
  index: number;
  spec: DeliverySpec;
}

/**
 * Reorders an OOO wave block according to scenario.waves[*].order if provided.
 */
function orderOooBlock(
  batch: IndexedDelivery[],
  scenario: NightScenario
): IndexedDelivery[] {
  const seqSet = new Set(batch.map((b) => b.spec.event?.seq));
  const waveMeta = (scenario.waves ?? []).find(
    (w) =>
      w.kind === "ooo" &&
      Array.isArray(w.order) &&
      w.order.length === batch.length &&
      w.order.every((s) => seqSet.has(s))
  );
  if (!waveMeta?.order) return batch;

  const bySeq = new Map<unknown, IndexedDelivery>();
  for (const item of batch) {
    bySeq.set(item.spec.event?.seq, item);
  }
  const ordered: IndexedDelivery[] = [];
  for (const s of waveMeta.order) {
    const found = bySeq.get(s);
    if (found) ordered.push(found);
  }
  return ordered.length === batch.length ? ordered : batch;
}

export async function runNightScenario(
  baseUrl: string,
  scenario: NightScenario,
  options: DispatchOptions = {}
): Promise<NightRunReport> {
  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const oooStaggerMs = options.oooStaggerMs ?? DEFAULT_OOO_STAGGER_MS;
  const precompiledLookup = options.precompiled
    ? buildPrecompiledLookup()
    : undefined;
  const firstResponses = new Map<
    string,
    { status: number; body: Record<string, unknown> }
  >();
  const resultsByIndex = new Map<number, DeliveryExecutionResult>();
  const started = performance.now();

  const deliveries = scenario.deliveries;
  let i = 0;

  while (i < deliveries.length) {
    const curr = deliveries[i];

    // Simulated dropped packet: never transmitted in this wave
    if (curr.wave === "drop") {
      i++;
      continue;
    }

    // Concurrent batch for OOO or RUSH waves
    if ((curr.wave === "ooo" || curr.wave === "rush") && curr.block !== undefined) {
      const waveKind = curr.wave;
      const blockId = curr.block;
      const batch: IndexedDelivery[] = [];
      while (
        i < deliveries.length &&
        deliveries[i].wave === waveKind &&
        deliveries[i].block === blockId
      ) {
        batch.push({ index: i, spec: deliveries[i] });
        i++;
      }

      const sendBatch =
        waveKind === "ooo" ? orderOooBlock(batch, scenario) : batch;

      const promises = sendBatch.map(async (item, pos) => {
        if (waveKind === "ooo" && pos > 0 && oooStaggerMs > 0) {
          await Bun.sleep(pos * oooStaggerMs);
        }
        const res = await sendSingleDelivery(
          baseUrl,
          scenario.night,
          item.index,
          item.spec,
          timeoutMs,
          firstResponses,
          precompiledLookup
        );
        resultsByIndex.set(item.index, res);
      });

      await Promise.all(promises);
      continue;
    }

    // Sequential / dup / late single delivery
    const res = await sendSingleDelivery(
      baseUrl,
      scenario.night,
      i,
      curr,
      timeoutMs,
      firstResponses,
      precompiledLookup
    );
    resultsByIndex.set(i, res);
    i++;
  }

  const orderedResults = [...resultsByIndex.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, r]) => r);

  let savedYou = 0;
  for (const r of orderedResults) {
    if (r.takaOutcome?.stopped) {
      savedYou +=
        r.takaOutcome.kind === "FRAUD"
          ? r.takaOutcome.amount
          : -1.5 * r.takaOutcome.amount;
    }
  }

  return {
    night: scenario.night,
    description: scenario.description,
    source: scenario.source ?? "static",
    durationMs: Math.round(performance.now() - started),
    deliveries: orderedResults,
    savedYou,
    savedReference:
      typeof scenario.saved_reference === "number"
        ? scenario.saved_reference
        : null,
  };
}
