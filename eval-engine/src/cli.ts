import { runNightScenario, waitForHealth } from "./dispatcher";
import { generateDynamicSuites } from "./generator";
import {
  discoverStaticSuites,
  runUnitSuites,
  startLocalWranglerServer,
} from "./runner";
import { formatTerminalReport, scoreEvaluation } from "./scorer";
import type { NightRunReport, NightScenario, SuiteFile, UnitSuiteResult } from "./types";

interface CliArgs {
  url?: string;
  local: boolean;
  suite: string;
  dynamic: boolean;
  dynamicNights: number;
  seed: number;
  precompiled: boolean;
  skipUnit: boolean;
  skipHealth: boolean;
  json: boolean;
  timeoutMs: number;
}

function parseArgs(argv: string[]): CliArgs {
  let url: string | undefined;
  let local = false;
  let suite = "all";
  let dynamic = true;
  let dynamicNights = 3;
  let seed = Math.floor(Date.now() % 100000);
  let precompiled = false;
  let skipUnit = false;
  let skipHealth = false;
  let json = false;
  let timeoutMs = 8000;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--url" && argv[i + 1]) {
      url = argv[++i];
    } else if (arg === "--local") {
      local = true;
    } else if (arg === "--suite" && argv[i + 1]) {
      suite = argv[++i];
    } else if (arg === "--no-dynamic") {
      dynamic = false;
    } else if (arg === "--dynamic-only") {
      suite = "none";
      dynamic = true;
    } else if (arg === "--dynamic-nights" && argv[i + 1]) {
      dynamicNights = Math.max(0, Number(argv[++i]) || 3);
    } else if (arg === "--seed" && argv[i + 1]) {
      seed = Number(argv[++i]) || 42;
    } else if (arg === "--precompiled") {
      precompiled = true;
    } else if (arg === "--skip-unit") {
      skipUnit = true;
    } else if (arg === "--skip-health") {
      skipHealth = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--timeout-ms" && argv[i + 1]) {
      timeoutMs = Number(argv[++i]) || 8000;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "Night Watch Tester & Runtime Grader",
          "",
          "Usage:",
          "  bun run src/cli.ts [--local | --url <base_url>] [options]",
          "",
          "Options:",
          "  --local                Auto-start local `wrangler dev`, run all tests, then shut down",
          "  --url <base_url>       Evaluate an already-running local or public HTTPS URL",
          "  --suite <filter>       Static suite filter: all | night0 | <name> | none (default: all)",
          "  --no-dynamic           Skip dynamically generated runtime nights",
          "  --dynamic-only         Run only dynamically generated runtime nights",
          "  --dynamic-nights <N>   Number of dynamic runtime nights to generate (default: 3)",
          "  --seed <N>             Deterministic PRNG seed for dynamic nights",
          "  --precompiled          Attach precompiled ASTs (when/outcome/stop) to bypass LLM compiler",
          "  --skip-unit            Skip Vitest / Bun unit test discovery",
          "  --skip-health          Skip initial GET /health readiness check",
          "  --timeout-ms <N>       Per-request HTTP timeout in ms (default: 8000)",
          "  --json                 Emit JSON report instead of terminal table",
        ].join("\n")
      );
      process.exit(0);
    }
  }

  // Default to --local if neither --url nor --local was supplied
  if (!url && !local) {
    local = true;
  }

  // When filtering a specific static suite (like --suite night0), default dynamic off unless --dynamic-only
  if (suite !== "all" && suite !== "none" && !argv.includes("--dynamic-nights")) {
    dynamic = false;
  }

  return {
    url,
    local,
    suite,
    dynamic,
    dynamicNights,
    seed,
    precompiled,
    skipUnit,
    skipHealth,
    json,
    timeoutMs,
  };
}

function isParallelBundle(
  data: SuiteFile
): data is { suiteName: string; description?: string; parallelNights: NightScenario[] } {
  return (
    typeof data === "object" &&
    data !== null &&
    "parallelNights" in data &&
    Array.isArray(data.parallelNights)
  );
}

async function executeSuiteList(
  targetUrl: string,
  suites: SuiteFile[],
  timeoutMs: number,
  precompiled: boolean
): Promise<NightRunReport[]> {
  const nights: NightRunReport[] = [];
  for (const suite of suites) {
    if (isParallelBundle(suite)) {
      const parallelReports = await Promise.all(
        suite.parallelNights.map((n) =>
          runNightScenario(targetUrl, n, { requestTimeoutMs: timeoutMs, precompiled })
        )
      );
      nights.push(...parallelReports);
    } else {
      const report = await runNightScenario(targetUrl, suite, {
        requestTimeoutMs: timeoutMs,
        precompiled,
      });
      nights.push(report);
    }
  }
  return nights;
}

async function main() {
  const args = parseArgs(Bun.argv.slice(2));
  const started = performance.now();

  const unitSuites: UnitSuiteResult[] = args.skipUnit
    ? []
    : await runUnitSuites();

  const staticSuites: SuiteFile[] =
    args.suite === "none"
      ? []
      : discoverStaticSuites(args.suite).map((s) => s.data);

  const dynamicSuites: SuiteFile[] =
    args.dynamic && args.dynamicNights > 0
      ? generateDynamicSuites(args.seed, args.dynamicNights)
      : [];

  const allSuites = [...staticSuites, ...dynamicSuites];

  let targetUrl = args.url ?? "";
  let healthy = true;
  let healthLatencyMs = 0;
  let managedServer: Awaited<ReturnType<typeof startLocalWranglerServer>> | null = null;

  try {
    if (args.local && !args.url) {
      managedServer = await startLocalWranglerServer();
      targetUrl = managedServer.baseUrl;
      healthy = true;
      healthLatencyMs = managedServer.healthLatencyMs;
    } else if (!args.skipHealth) {
      const h = await waitForHealth(targetUrl, 90000);
      healthy = h.healthy;
      healthLatencyMs = h.latencyMs;
      if (!healthy) {
        console.error(`Health check failed after ${h.latencyMs}ms: ${h.error}`);
        process.exit(2);
      }
    }

    const nights = await executeSuiteList(
      targetUrl,
      allSuites,
      args.timeoutMs,
      args.precompiled
    );
    const totalDurationMs = Math.round(performance.now() - started);

    const summary = scoreEvaluation(
      targetUrl,
      healthy,
      healthLatencyMs,
      totalDurationMs,
      nights,
      {
        mode: managedServer ? "local-managed" : "remote-url",
        seed: args.dynamic ? args.seed : undefined,
        unitSuites,
      }
    );

    if (args.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(formatTerminalReport(summary));
    }

    const exitCode = summary.totalChecksPassed === summary.totalChecks ? 0 : 1;
    process.exit(exitCode);
  } finally {
    if (managedServer) {
      await managedServer.stop();
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
