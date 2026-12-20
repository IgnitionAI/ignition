import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { DriverCheckpoint } from "../src/racing/learned-driver";
import {
  FAST_BENCHMARK_JEPA_PRESET,
  createJepaBenchmarkPolicy,
  createLearnedBenchmarkPolicy,
  createReferenceBenchmarkPolicy,
  evaluatePolicyRace,
  runHeadToHeadRace,
  trainBenchmarkJepaPilot,
} from "../src/racing/jepa-benchmark";

const REPORTS_DIR = resolve(
  __dirname,
  "../src/public/reports/racing-q-v3",
);

function loadCheckpoint(filename: string): DriverCheckpoint {
  return JSON.parse(
    readFileSync(resolve(REPORTS_DIR, filename), "utf8"),
  ) as DriverCheckpoint;
}

describe("JEPA+ vs DQN head-to-head benchmark harness", () => {
  it(
    "loads dqn-11.json and double-dqn-11.json and runs a short head-to-head comparison against a JEPA+ pilot",
    async () => {
      const dqnCheckpoint = loadCheckpoint("dqn-11.json");
      const doubleDqnCheckpoint = loadCheckpoint("double-dqn-11.json");

      const trainResult = await trainBenchmarkJepaPilot(FAST_BENCHMARK_JEPA_PRESET);
      expect(trainResult.validationReport.valid).toBe(true);
      expect(trainResult.totalTransitions).toBeGreaterThan(0);
      expect(trainResult.totalUpdates).toBe(20);
      expect(trainResult.bundleSizes.rawJsonBytes).toBeGreaterThan(0);
      expect(trainResult.bundleSizes.float16Bytes).toBeLessThan(
        trainResult.bundleSizes.rawJsonBytes,
      );
      expect(trainResult.bundleSizes.int8Bytes).toBeLessThan(
        trainResult.bundleSizes.float16Bytes,
      );

      const jepaPolicy = createJepaBenchmarkPolicy("JEPA+", trainResult.bundle, {
        seed: 42,
      });
      const dqnPolicy = createLearnedBenchmarkPolicy("DQN-11", dqnCheckpoint);
      const ddqnPolicy = createLearnedBenchmarkPolicy("Double-DQN-11", doubleDqnCheckpoint);
      const refPolicy = createReferenceBenchmarkPolicy("Reference");

      try {
        expect(jepaPolicy.actionRepeat).toBe(6);
        expect(dqnPolicy.actionRepeat).toBe(6);
        expect(ddqnPolicy.actionRepeat).toBe(6);
        expect(refPolicy.actionRepeat).toBe(1);

        // Short solo evaluation on Alpine Park (maxTicks = 300 -> 5s of race time)
        const dqnSolo = evaluatePolicyRace(dqnPolicy, {
          seed: 211,
          test: false,
          traffic: false,
          maxTicks: 300,
        });
        expect(dqnSolo.track).toBe("alpine-park-v1");
        expect(dqnSolo.planCalls).toBe(50);
        expect(dqnSolo.progress).toBeGreaterThan(0);
        expect(Number.isFinite(dqnSolo.avgPlanMs)).toBe(true);

        // Short 4-car direct head-to-head race on Alpine Park
        const h2h = runHeadToHeadRace(
          [jepaPolicy, dqnPolicy, ddqnPolicy, refPolicy],
          { test: false, seed: 211, maxTicks: 300 },
        );
        expect(h2h.track).toBe("alpine-park-v1");
        expect(h2h.standings).toHaveLength(4);
        expect(h2h.standings.map((s) => s.rank)).toEqual([1, 2, 3, 4]);
        for (const car of h2h.standings) {
          expect(car.planCalls).toBeGreaterThan(0);
          expect(Number.isFinite(car.avgPlanMs)).toBe(true);
          expect(car.progress).toBeGreaterThanOrEqual(0);
        }

        // Short 4-car head-to-head on held-out Harbour track
        const h2hHarbour = runHeadToHeadRace(
          [jepaPolicy, dqnPolicy, ddqnPolicy, refPolicy],
          { test: true, seed: 211, maxTicks: 240 },
        );
        expect(h2hHarbour.track).toBe("harbour-test-v1");
        expect(h2hHarbour.standings).toHaveLength(4);
      } finally {
        jepaPolicy.dispose?.();
        dqnPolicy.dispose?.();
        ddqnPolicy.dispose?.();
        refPolicy.dispose?.();
      }
    },
    30_000,
  );
});
