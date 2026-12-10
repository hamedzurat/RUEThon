import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { generateDynamicSuites } from "../src/generator";
import {
  createOracleSession,
  ORACLE_FEATURE_DEFS,
  type OracleCompiledRuleset,
  stepOracle,
} from "../src/oracle";
import type { NightScenario, ParallelNightBundle } from "../src/types";

describe("Reference Oracle", () => {
  test("matches Night 0 (P-03) sequentially", async () => {
    const night0 = (await Bun.file(
      resolve(import.meta.dir, "..", "suites", "night0.json")
    ).json()) as NightScenario;

    const r1: OracleCompiledRuleset = {
      version: "R-1",
      default: { decision: "APPROVE", reason: "NONE" },
      rules: [
        {
          id: "R-ATO-02",
          priority: 10,
          enabled: true,
          text: "",
          when: {
            all: [
              { fact: "f.mins_since_sim_swap", op: "lte", value: 60 },
              { fact: "counterparty.is_new", op: "eq", value: true },
              {
                any: [
                  { fact: "event.amount", op: "gte", value: 50000 },
                  { fact: "f.out_count_10m", op: "gte", value: 1 },
                ],
              },
            ],
          },
          then: { decision: "DECLINE", reason: "ACCOUNT_TAKEOVER", freeze: true },
          stop: true,
        },
      ],
    };

    const r2: OracleCompiledRuleset = {
      version: "R-2",
      default: { decision: "APPROVE", reason: "NONE" },
      rules: [
        r1.rules[0],
        {
          id: "R-ATO-03",
          priority: 20,
          enabled: true,
          text: "",
          when: {
            all: [
              { fact: "f.failed_logins_45m", op: "gte", value: 2 },
              { fact: "f.mins_since_sim_swap", op: "lte", value: 60 },
            ],
          },
          then: { decision: "HOLD", reason: "ACCOUNT_TAKEOVER", freeze: false },
          stop: false,
        },
      ],
    };

    const session = createOracleSession();
    for (const d of night0.deliveries) {
      const rs =
        d.event.type === "SESSION_START"
          ? r1
          : d.event.type === "RULES_UPDATE"
            ? r2
            : undefined;
      const out = stepOracle(session, d.event, rs);
      expect(out.status).toBe(d.status);
      expect(out.body.decision).toBe(d.body.decision);
      expect(out.body.reason_codes).toEqual(d.body.reason_codes);
      expect(out.body.matched_rules).toEqual(d.body.matched_rules);
      expect(out.body.actions).toEqual(d.body.actions);
      if (d.body.balance_after !== undefined) {
        expect(out.body.balance_after).toBe(d.body.balance_after);
      }
      if (d.body.facts !== undefined) {
        expect(out.body.facts).toEqual(d.body.facts);
      }
    }
  });
});

describe("Dynamic Runtime Suite Generator", () => {
  test("covers all 49 f.* features, 30-request rush burst, and deterministic seed chaos", () => {
    const suitesA = generateDynamicSuites(12345, 3);
    const suitesB = generateDynamicSuites(12345, 3);
    expect(suitesA).toEqual(suitesB);
    expect(suitesA.length).toBe(3);

    // 1. Verify all 49 features appear in facts on DYN-49
    const dyn49 = suitesA[0] as NightScenario;
    const seenFeatures = new Set<string>();
    for (const d of dyn49.deliveries) {
      const facts = d.body.facts as Record<string, unknown> | undefined;
      if (facts) {
        for (const k of Object.keys(facts)) seenFeatures.add(k);
      }
    }
    for (const k of Object.keys(ORACLE_FEATURE_DEFS)) {
      expect(seenFeatures.has(k)).toBe(true);
    }

    // 2. Verify 30-req rush burst + parallel isolation bundle
    const bundle = suitesA[1] as ParallelNightBundle;
    expect(bundle.parallelNights.length).toBe(2);
    const rushDeliveries = bundle.parallelNights[0].deliveries.filter(
      (d) => d.wave === "rush"
    );
    expect(rushDeliveries.length).toBe(30);

    // 3. Verify chaos night has OOO, dup, drop, late, 400, and positive saved_reference
    const chaos = suitesA[2] as NightScenario;
    expect(chaos.saved_reference).toBeGreaterThan(0);
    expect(chaos.deliveries.some((d) => d.wave === "ooo")).toBe(true);
    expect(chaos.deliveries.some((d) => d.wave === "dup")).toBe(true);
    expect(chaos.deliveries.some((d) => d.wave === "drop")).toBe(true);
    expect(chaos.deliveries.some((d) => d.wave === "late")).toBe(true);
    expect(chaos.deliveries.some((d) => d.status === 400)).toBe(true);
  });
});
