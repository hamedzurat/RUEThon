import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { generateDynamicSuites } from "./generator";
import type { NightScenario, ParallelNightBundle, SuiteFile } from "./types";

function parseArgs(argv: string[]): { seed: number; count: number; outDir: string } {
  let seed = 42;
  let count = 3;
  let outDir = resolve(import.meta.dir, "..", "runtime-cases");

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--seed" && argv[i + 1]) seed = Number(argv[++i]) || 42;
    else if (a === "--count" && argv[i + 1]) count = Math.max(1, Number(argv[++i]) || 3);
    else if (a === "--out" && argv[i + 1]) outDir = resolve(argv[++i]);
  }
  return { seed, count, outDir };
}

function suiteFilename(index: number, item: SuiteFile): string {
  const num = String(index + 1).padStart(2, "0");
  if ("parallelNights" in item) {
    const slug = (item as ParallelNightBundle).suiteName.toLowerCase().replace(/[^a-z0-9]+/g, "_");
    return `dyn_${num}_${slug}.json`;
  }
  const slug = (item as NightScenario).night.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  return `dyn_${num}_${slug}.json`;
}

function main() {
  const { seed, count, outDir } = parseArgs(Bun.argv.slice(2));
  mkdirSync(outDir, { recursive: true });

  const suites = generateDynamicSuites(seed, count);
  for (let i = 0; i < suites.length; i++) {
    const item = suites[i];
    const filename = suiteFilename(i, item);
    const dest = join(outDir, filename);
    writeFileSync(dest, JSON.stringify(item, null, 2) + "\n", "utf8");
    const deliveries =
      "parallelNights" in item
        ? item.parallelNights.reduce((a, n) => a + n.deliveries.length, 0)
        : item.deliveries.length;
    console.log(`Wrote ${dest} (${deliveries} deliveries)`);
  }
}

main();
