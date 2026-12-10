import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { waitForHealth } from "./dispatcher";
import type { SuiteFile, UnitSuiteResult } from "./types";

export interface LoadedSuite {
  file: string;
  data: SuiteFile;
}

export function getRepoRoot(): string {
  return resolve(import.meta.dir, "..", "..");
}

export function getEvalRoot(): string {
  return resolve(import.meta.dir, "..");
}

export function discoverStaticSuites(suiteFilter = "all"): LoadedSuite[] {
  const suitesDir = join(getEvalRoot(), "suites");
  const files = readdirSync(suitesDir)
    .filter((f) => f.endsWith(".json"))
    .sort();

  const selected =
    suiteFilter === "all"
      ? files
      : files.filter((f) => {
          const stem = f.replace(/\.json$/, "");
          return f === suiteFilter || stem === suiteFilter || stem.includes(suiteFilter);
        });

  if (selected.length === 0) {
    throw new Error(
      `No suites matched '${suiteFilter}'. Available: ${files.join(", ")}`
    );
  }

  return selected.map((file) => {
    const raw = Bun.file(join(suitesDir, file));
    return { file, data: JSON.parse(require("node:fs").readFileSync(join(suitesDir, file), "utf8")) as SuiteFile };
  });
}

export async function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr && typeof addr === "object") {
        const port = addr.port;
        srv.close(() => resolvePort(port));
      } else {
        srv.close(() => reject(new Error("Failed to allocate port")));
      }
    });
  });
}

export async function runUnitSuites(): Promise<UnitSuiteResult[]> {
  const repoRoot = getRepoRoot();
  const bunBin = process.execPath;
  const results: UnitSuiteResult[] = [];

  // 1. Run eval-engine Bun tests
  {
    const started = performance.now();
    const proc = Bun.spawn([bunBin, "test", "eval-engine/tests"], {
      cwd: repoRoot,
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = await new Response(proc.stdout).text();
    const stderr = await new Response(proc.stderr).text();
    const code = await proc.exited;
    const durationMs = Math.round(performance.now() - started);
    const combined = `${stdout}\n${stderr}`;
    const passMatch = /(\d+)\s+pass/.exec(combined);
    const failMatch = /(\d+)\s+fail/.exec(combined);
    const passed = passMatch ? Number(passMatch[1]) : code === 0 ? 1 : 0;
    const failed = failMatch ? Number(failMatch[1]) : code === 0 ? 0 : 1;
    results.push({
      name: "eval-engine (bun test)",
      passed,
      failed,
      skipped: 0,
      durationMs,
    });
  }

  // 2. Discover & run Vitest suite in repoRoot/test/*.test.ts
  const testDir = join(repoRoot, "test");
  let hasVitestFiles = false;
  try {
    hasVitestFiles = readdirSync(testDir).some((f) => f.endsWith(".test.ts"));
  } catch {
    hasVitestFiles = false;
  }

  if (hasVitestFiles) {
    const started = performance.now();
    const proc = Bun.spawn([bunBin, "x", "vitest", "run", "--reporter=json"], {
      cwd: repoRoot,
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = await new Response(proc.stdout).text();
    const stderr = await new Response(proc.stderr).text();
    await proc.exited;
    const durationMs = Math.round(performance.now() - started);

    let passed = 0;
    let failed = 0;
    let skipped = 0;
    let note: string | undefined;

    try {
      const jsonStart = stdout.indexOf("{");
      if (jsonStart !== -1) {
        const report = JSON.parse(stdout.slice(jsonStart)) as {
          numPassedTests?: number;
          numFailedTests?: number;
          numPendingTests?: number;
          testResults?: Array<{ name: string; status: string; message?: string }>;
        };
        passed = report.numPassedTests ?? 0;
        failed = report.numFailedTests ?? 0;
        skipped = report.numPendingTests ?? 0;

        const failedSuites = (report.testResults ?? []).filter(
          (r) => r.status === "failed"
        );
        if (failedSuites.length > 0 && failed === 0) {
          failed = failedSuites.length;
        }
        const missingProblemSet = failedSuites.some((s) =>
          (s.message ?? "").includes("BYTECITY_AIHackathon_RUET_CSEFEST_2K27")
        );
        if (missingProblemSet) {
          note =
            "test/night0.test.ts failed to import gitignored BYTECITY_AIHackathon_RUET_CSEFEST_2K27/ (covered by eval-engine night0.json)";
        }
      }
    } catch {
      const mPass = /(\d+)\s+passed/.exec(`${stdout}\n${stderr}`);
      const mFail = /(\d+)\s+failed/.exec(`${stdout}\n${stderr}`);
      passed = mPass ? Number(mPass[1]) : 0;
      failed = mFail ? Number(mFail[1]) : 1;
    }

    results.push({
      name: "repo unit suite (vitest)",
      passed,
      failed,
      skipped,
      durationMs,
      note,
    });
  }

  return results;
}

export interface ManagedServer {
  baseUrl: string;
  healthLatencyMs: number;
  stop: () => Promise<void>;
}

export async function startLocalWranglerServer(): Promise<ManagedServer> {
  const repoRoot = getRepoRoot();
  const port = await findFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const bunBin = process.execPath;
  const persistDir = mkdtempSync(join(tmpdir(), "nw-wrangler-"));

  const proc = Bun.spawn(
    [
      bunBin,
      "x",
      "wrangler",
      "dev",
      "--port",
      String(port),
      "--local",
      "--persist-to",
      persistDir,
    ],
    {
      cwd: repoRoot,
      stdout: "pipe",
      stderr: "pipe",
    }
  );

  const stop = async () => {
    try {
      if (process.platform === "win32" && proc.pid) {
        const killer = Bun.spawn(["taskkill", "/F", "/T", "/PID", String(proc.pid)], {
          stdout: "ignore",
          stderr: "ignore",
        });
        await killer.exited;
      } else {
        proc.kill("SIGKILL");
      }
    } catch {
      // Ignore cleanup errors
    }
    try {
      rmSync(persistDir, { recursive: true, force: true });
    } catch {
      // Ignore temp dir cleanup errors
    }
  };

  const health = await waitForHealth(baseUrl, 45000);
  if (!health.healthy) {
    const stderr = await new Response(proc.stderr).text().catch(() => "");
    await stop();
    throw new Error(
      `Local wrangler dev server failed /health on ${baseUrl}: ${health.error}\n${stderr.slice(0, 600)}`
    );
  }

  return {
    baseUrl,
    healthLatencyMs: health.latencyMs,
    stop,
  };
}
