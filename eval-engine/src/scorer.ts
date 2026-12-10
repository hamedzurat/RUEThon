import {
  DIMENSION_WEIGHTS,
  type CheckResult,
  type Dimension,
  type DimensionSummary,
  type EvaluationSummary,
  type LatencyStats,
  type NightRunReport,
  type UnitSuiteResult,
} from "./types";

function computeLatencyStats(durations: number[]): LatencyStats {
  if (durations.length === 0) {
    return {
      count: 0,
      minMs: 0,
      p50Ms: 0,
      p95Ms: 0,
      maxMs: 0,
      slowWarnings: 0,
      timeouts: 0,
    };
  }
  const sorted = [...durations].sort((a, b) => a - b);
  const idx = (p: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
  return {
    count: sorted.length,
    minMs: sorted[0],
    p50Ms: idx(0.5),
    p95Ms: idx(0.95),
    maxMs: sorted[sorted.length - 1],
    slowWarnings: sorted.filter((d) => d >= 7000 && d < 8000).length,
    timeouts: sorted.filter((d) => d >= 8000).length,
  };
}

export function scoreEvaluation(
  targetUrl: string,
  healthy: boolean,
  healthLatencyMs: number,
  totalDurationMs: number,
  nights: NightRunReport[],
  options?: {
    mode?: "local-managed" | "remote-url";
    seed?: number;
    unitSuites?: UnitSuiteResult[];
  }
): EvaluationSummary {
  const allChecks: CheckResult[] = [];
  const allDurations: number[] = [];
  const byWave = new Map<string, number[]>();

  for (const n of nights) {
    for (const d of n.deliveries) {
      allChecks.push(...d.checks);
      allDurations.push(d.durationMs);
      const list = byWave.get(d.wave) ?? [];
      list.push(d.durationMs);
      byWave.set(d.wave, list);
    }
  }

  const dimensions: DimensionSummary[] = [];
  let totalScore = 0;
  let totalChecksPassed = 0;

  // Compute Taka saved ratio across nights that have positive reference savings
  const fraudNights = nights.filter(
    (n) => n.savedReference !== null && n.savedReference > 0
  );
  const takaRatioAvg =
    fraudNights.length > 0
      ? fraudNights.reduce((acc, n) => {
          const ref = n.savedReference!;
          const ratio = Math.max(0, Math.min(1, n.savedYou / ref));
          return acc + ratio;
        }, 0) / fraudNights.length
      : null;

  for (const dim of Object.keys(DIMENSION_WEIGHTS) as Dimension[]) {
    const meta = DIMENSION_WEIGHTS[dim];
    const dimChecks = allChecks.filter((c) => c.dimension === dim);
    const passed = dimChecks.filter((c) => c.passed).length;
    const total = dimChecks.length;

    let earned = 0;
    if (dim === "consequences" && takaRatioAvg !== null && total === 0) {
      earned = Number((meta.marks * takaRatioAvg).toFixed(2));
    } else if (dim === "consequences" && takaRatioAvg !== null && total > 0) {
      const checkFrac = passed / total;
      earned = Number((meta.marks * Math.min(checkFrac, takaRatioAvg)).toFixed(2));
    } else if (total > 0) {
      earned = Number((meta.marks * (passed / total)).toFixed(2));
    } else {
      earned = 0;
    }

    totalScore += earned;
    totalChecksPassed += passed;
    dimensions.push({
      dimension: dim,
      label: meta.label,
      maxMarks: meta.marks,
      passedChecks: passed,
      totalChecks: total,
      earnedMarks: earned,
    });
  }

  const latencyByWave: Record<string, LatencyStats> = {};
  for (const [wave, list] of [...byWave.entries()].sort((a, b) =>
    a[0].localeCompare(b[0])
  )) {
    latencyByWave[wave] = computeLatencyStats(list);
  }

  const totalTakaSaved = nights.reduce((acc, n) => acc + n.savedYou, 0);

  return {
    targetUrl,
    mode: options?.mode ?? "remote-url",
    seed: options?.seed,
    healthy,
    healthLatencyMs,
    totalDurationMs,
    unitSuites: options?.unitSuites ?? [],
    nights,
    dimensions,
    latencyOverall: computeLatencyStats(allDurations),
    latencyByWave,
    totalScore: Number(totalScore.toFixed(2)),
    totalChecksPassed,
    totalChecks: allChecks.length,
    totalTakaSaved,
  };
}

export function formatTerminalReport(summary: EvaluationSummary): string {
  const lines: string[] = [];
  lines.push("======================================================================");
  lines.push(`NIGHT WATCH TESTER & RUNTIME SCORECARD  (${summary.targetUrl})`);
  lines.push("======================================================================");
  lines.push(
    `Mode: ${summary.mode}` +
      (summary.seed !== undefined ? ` | Seed: ${summary.seed}` : "") +
      ` | Health: ${summary.healthy ? "OK" : "FAILED"} (${summary.healthLatencyMs} ms)` +
      ` | Total Time: ${summary.totalDurationMs} ms`
  );
  lines.push(
    `Runtime Checks: ${summary.totalChecksPassed}/${summary.totalChecks}` +
      ` | Taka Saved (measured nights): ${summary.totalTakaSaved}`
  );

  if (summary.unitSuites.length > 0) {
    lines.push("");
    lines.push("Discovered Unit / Repo Test Suites:");
    lines.push("----------------------------------------------------------------------");
    for (const u of summary.unitSuites) {
      const icon = u.failed === 0 ? "PASS" : "WARN";
      lines.push(
        `[${icon}] ${u.name}: ${u.passed} passed, ${u.failed} failed, ${u.skipped} skipped (${u.durationMs} ms)`
      );
      if (u.note) {
        lines.push(`       note: ${u.note}`);
      }
    }
  }

  lines.push("");
  lines.push("Contest Dimension Scorecard (100 Marks):");
  lines.push("----------------------------------------------------------------------");
  lines.push("Dimension                 | Passed/Total | Max  | Earned");
  lines.push("----------------------------------------------------------------------");

  let activeMax = 0;
  for (const d of summary.dimensions) {
    if (d.totalChecks > 0) activeMax += d.maxMarks;
    const countStr = `${d.passedChecks}/${d.totalChecks}`.padEnd(12);
    const maxStr = String(d.maxMarks).padEnd(4);
    lines.push(
      `${d.label.padEnd(25)} | ${countStr} | ${maxStr} | ${d.earnedMarks.toFixed(2)}`
    );
  }
  lines.push("----------------------------------------------------------------------");
  lines.push(
    `Score over covered dimensions: ${summary.totalScore.toFixed(2)} / ${activeMax.toFixed(2)} (full scale: 100.00)`
  );

  lines.push("");
  lines.push("Runtime Latency & 8s SLA Profile:");
  lines.push("----------------------------------------------------------------------");
  const ov = summary.latencyOverall;
  lines.push(
    `Overall (${ov.count} reqs): min=${ov.minMs}ms | p50=${ov.p50Ms}ms | p95=${ov.p95Ms}ms | max=${ov.maxMs}ms | >=7s=${ov.slowWarnings} | >=8s=${ov.timeouts}`
  );
  for (const [wave, st] of Object.entries(summary.latencyByWave)) {
    lines.push(
      `  wave=${wave.padEnd(5)} (${String(st.count).padStart(3)}): min=${st.minMs}ms p50=${st.p50Ms}ms p95=${st.p95Ms}ms max=${st.maxMs}ms`
    );
  }

  lines.push("");
  lines.push("Runtime Night Results:");
  lines.push("----------------------------------------------------------------------");
  for (const night of summary.nights) {
    const nightChecks = night.deliveries.flatMap((d) => d.checks);
    const passed = nightChecks.filter((c) => c.passed).length;
    const statusIcon = passed === nightChecks.length ? "PASS" : "FAIL";
    const srcTag = night.source === "dynamic" ? "DYNAMIC" : "STATIC";
    lines.push(
      `[${statusIcon}][${srcTag}] Night ${night.night}: ${passed}/${nightChecks.length} checks (${night.durationMs} ms)`
    );

    const failures = night.deliveries.filter((d) =>
      d.checks.some((c) => !c.passed)
    );
    for (const deliv of failures) {
      const labelSuffix = deliv.label ? ` (${deliv.label})` : "";
      lines.push(
        `  -> delivery #${deliv.deliveryIndex} [seq=${deliv.seq}, wave=${deliv.wave}]${labelSuffix} (${deliv.durationMs} ms)`
      );
      for (const chk of deliv.checks) {
        if (!chk.passed) {
          lines.push(
            `     - [${chk.dimension}] ${chk.field}: expected=${JSON.stringify(chk.expected)} actual=${JSON.stringify(chk.actual)}` +
              (chk.message ? ` (${chk.message})` : "")
          );
        }
      }
    }
  }

  return lines.join("\n");
}
