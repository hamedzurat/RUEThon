import { runNightScenario, waitForHealth } from "./dispatcher";
import { generateDynamicSuites } from "./generator";
import { discoverStaticSuites, startLocalWranglerServer } from "./runner";
import type {
  CheckResult,
  DeliveryExecutionResult,
  NightRunReport,
  NightScenario,
  ParallelNightBundle,
  SuiteFile,
} from "./types";

interface StressArgs {
  runs: number;
  concurrency: number;
  url?: string;
  precompiled: boolean;
  timeoutMs: number;
  baseSeed: number;
}

function parseArgs(argv: string[]): StressArgs {
  let runs = 100;
  let concurrency = 5;
  let url: string | undefined;
  let precompiled = false;
  let timeoutMs = 8000;
  let baseSeed = 1;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--runs" && argv[i + 1]) runs = Math.max(1, Number(argv[++i]) || 100);
    else if (a === "--concurrency" && argv[i + 1]) concurrency = Math.max(1, Number(argv[++i]) || 5);
    else if (a === "--url" && argv[i + 1]) url = argv[++i];
    else if (a === "--precompiled") precompiled = true;
    else if (a === "--timeout-ms" && argv[i + 1]) timeoutMs = Number(argv[++i]) || 8000;
    else if (a === "--base-seed" && argv[i + 1]) baseSeed = Number(argv[++i]) || 1;
  }

  return { runs, concurrency, url, precompiled, timeoutMs, baseSeed };
}

function isParallelBundle(data: SuiteFile): data is ParallelNightBundle {
  return typeof data === "object" && data !== null && "parallelNights" in data;
}

function namespaceScenario(scenario: NightScenario, runTag: string): NightScenario {
  const clone = structuredClone(scenario);
  clone.night = `${clone.night}-${runTag}`;
  for (const d of clone.deliveries) {
    if (typeof d.event?.session_id === "string" && d.event.session_id !== "S-NOPE-999") {
      d.event.session_id = `${d.event.session_id}-${runTag}`;
    } else if (d.event?.session_id === "S-NOPE-999") {
      d.event.session_id = `S-NOPE-999-${runTag}`;
    }
  }
  return clone;
}

function namespaceSuite(suite: SuiteFile, runTag: string): SuiteFile {
  if (isParallelBundle(suite)) {
    return {
      ...suite,
      parallelNights: suite.parallelNights.map((n) => namespaceScenario(n, runTag)),
    };
  }
  return namespaceScenario(suite, runTag);
}

interface FailureSample {
  runIndex: number;
  seed: number;
  night: string;
  deliveryIndex: number;
  seq: number | string;
  wave: string;
  label?: string;
  durationMs: number;
  check: CheckResult;
}

interface RunOutcome {
  runIndex: number;
  seed: number;
  durationMs: number;
  totalChecks: number;
  passedChecks: number;
  failures: FailureSample[];
  durations: number[];
  waveDurations: Record<string, number[]>;
}

async function runSingleIteration(
  targetUrl: string,
  runIndex: number,
  seed: number,
  staticTemplateSuites: SuiteFile[],
  precompiled: boolean,
  timeoutMs: number
): Promise<RunOutcome> {
  const started = performance.now();
  const runTag = `R${runIndex}`;
  const staticSuites = staticTemplateSuites.map((s) => namespaceSuite(s, runTag));
  const dynamicSuites = generateDynamicSuites(seed, 3);
  const allSuites = [...staticSuites, ...dynamicSuites];

  const reports: NightRunReport[] = [];
  for (const suite of allSuites) {
    if (isParallelBundle(suite)) {
      const res = await Promise.all(
        suite.parallelNights.map((n) =>
          runNightScenario(targetUrl, n, { requestTimeoutMs: timeoutMs, precompiled })
        )
      );
      reports.push(...res);
    } else {
      reports.push(
        await runNightScenario(targetUrl, suite, { requestTimeoutMs: timeoutMs, precompiled })
      );
    }
  }

  let totalChecks = 0;
  let passedChecks = 0;
  const failures: FailureSample[] = [];
  const durations: number[] = [];
  const waveDurations: Record<string, number[]> = {};

  for (const rep of reports) {
    for (const deliv of rep.deliveries as DeliveryExecutionResult[]) {
      durations.push(deliv.durationMs);
      (waveDurations[deliv.wave] ??= []).push(deliv.durationMs);
      for (const chk of deliv.checks) {
        totalChecks++;
        if (chk.passed) {
          passedChecks++;
        } else {
          failures.push({
            runIndex,
            seed,
            night: rep.night,
            deliveryIndex: deliv.deliveryIndex,
            seq: deliv.seq,
            wave: deliv.wave,
            label: deliv.label,
            durationMs: deliv.durationMs,
            check: chk,
          });
        }
      }
    }
  }

  return {
    runIndex,
    seed,
    durationMs: Math.round(performance.now() - started),
    totalChecks,
    passedChecks,
    failures,
    durations,
    waveDurations,
  };
}

function pct(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
}

async function main() {
  const args = parseArgs(Bun.argv.slice(2));
  const staticTemplateSuites = discoverStaticSuites("all").map((s) => s.data);

  let targetUrl = args.url ?? "";
  let managed: Awaited<ReturnType<typeof startLocalWranglerServer>> | null = null;
  const startedAll = performance.now();

  try {
    if (!targetUrl) {
      managed = await startLocalWranglerServer();
      targetUrl = managed.baseUrl;
    } else {
      const h = await waitForHealth(targetUrl, 90000);
      if (!h.healthy) {
        throw new Error(`Health check failed: ${h.error}`);
      }
    }

    const outcomes: RunOutcome[] = [];
    for (let offset = 0; offset < args.runs; offset += args.concurrency) {
      const batchSize = Math.min(args.concurrency, args.runs - offset);
      const batch = Array.from({ length: batchSize }, (_, k) => {
        const runIndex = offset + k + 1;
        const seed = args.baseSeed + offset + k;
        return runSingleIteration(
          targetUrl,
          runIndex,
          seed,
          staticTemplateSuites,
          args.precompiled,
          args.timeoutMs
        );
      });
      const res = await Promise.all(batch);
      outcomes.push(...res);
      const batchFails = res.filter((r) => r.failures.length > 0).length;
      const done = offset + batchSize;
      console.error(
        `[progress] ${done}/${args.runs} runs complete (batch failures: ${batchFails})`
      );
    }

    const totalElapsedMs = Math.round(performance.now() - startedAll);
    const passedRuns = outcomes.filter((o) => o.failures.length === 0).length;
    const failedRuns = outcomes.length - passedRuns;
    const totalChecks = outcomes.reduce((a, o) => a + o.totalChecks, 0);
    const passedChecks = outcomes.reduce((a, o) => a + o.passedChecks, 0);
    const allFailures = outcomes.flatMap((o) => o.failures);

    const allDurations = outcomes.flatMap((o) => o.durations).sort((a, b) => a - b);
    const waveMap = new Map<string, number[]>();
    for (const o of outcomes) {
      for (const [w, arr] of Object.entries(o.waveDurations)) {
        const bucket = waveMap.get(w) ?? [];
        bucket.push(...arr);
        waveMap.set(w, bucket);
      }
    }

    console.log("======================================================================");
    console.log(`NIGHT WATCH ${args.runs}-RUN RELIABILITY REPORT (${targetUrl})`);
    console.log("======================================================================");
    console.log(
      `Runs Passed: ${passedRuns}/${args.runs} | Failed Runs: ${failedRuns} | Concurrency: ${args.concurrency} | Precompiled: ${args.precompiled}`
    );
    console.log(
      `Total Checks: ${passedChecks}/${totalChecks} (${((passedChecks / Math.max(1, totalChecks)) * 100).toFixed(4)}%) | Total Requests: ${allDurations.length} | Wall Time: ${(totalElapsedMs / 1000).toFixed(1)}s`
    );
    console.log(
      `Latency Overall: min=${allDurations[0] ?? 0}ms p50=${pct(allDurations, 0.5)}ms p95=${pct(allDurations, 0.95)}ms p99=${pct(allDurations, 0.99)}ms max=${allDurations[allDurations.length - 1] ?? 0}ms | >=7s=${allDurations.filter((d) => d >= 7000).length} | >=8s=${allDurations.filter((d) => d >= 8000).length}`
    );
    for (const [w, arr] of [...waveMap.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      arr.sort((a, b) => a - b);
      console.log(
        `  wave=${w.padEnd(5)} (${String(arr.length).padStart(5)}): min=${arr[0]}ms p50=${pct(arr, 0.5)}ms p95=${pct(arr, 0.95)}ms p99=${pct(arr, 0.99)}ms max=${arr[arr.length - 1]}ms`
      );
    }

    if (allFailures.length > 0) {
      // Group failures by night-prefix + field + message
      const grouped = new Map<
        string,
        { count: number; runs: number[]; sample: FailureSample }
      >();
      for (const f of allFailures) {
        const nightPrefix = f.night.replace(/-R\d+$/, "").replace(/-\d+$/, "");
        const key = `${nightPrefix} :: ${f.check.dimension} :: ${f.check.field} :: ${f.check.message ?? ""}`;
        const entry = grouped.get(key);
        if (entry) {
          entry.count++;
          if (!entry.runs.includes(f.runIndex)) entry.runs.push(f.runIndex);
        } else {
          grouped.set(key, { count: 1, runs: [f.runIndex], sample: f });
        }
      }

      console.log("");
      console.log(`Mistakes Detected (${allFailures.length} failed checks across ${failedRuns} runs):`);
      console.log("----------------------------------------------------------------------");
      for (const [key, g] of grouped.entries()) {
        const runPreview = g.runs.slice(0, 10).join(",") + (g.runs.length > 10 ? "..." : "");
        console.log(
          `- [${g.count}x in runs ${runPreview}] ${key}`
        );
        console.log(
          `    sample run=#${g.sample.runIndex} (seed=${g.sample.seed}) night=${g.sample.night} seq=${g.sample.seq} wave=${g.sample.wave} dur=${g.sample.durationMs}ms`
        );
        console.log(
          `    expected=${JSON.stringify(g.sample.check.expected)} actual=${JSON.stringify(g.sample.check.actual)}`
        );
      }
    } else {
      console.log("");
      console.log(`ZERO mistakes detected across all ${args.runs} runs!`);
    }

    process.exit(failedRuns === 0 ? 0 : 1);
  } finally {
    if (managed) {
      await managed.stop();
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
