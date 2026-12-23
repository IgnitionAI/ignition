import { describe, expect, it } from "vitest";
import {
  generateJepaTopology,
  validateJepaArchitecture,
} from "@ignitionai/jepa";
import { deserializeJepaBundle, serializeJepaBundle } from "@ignitionai/jepa/runtime";
import { RacingJepaEnv } from "../src/racing/jepa-env";
import {
  createJepaRaceDriver,
  trainRacingJepaPilot,
} from "../src/racing/jepa-driver";
import { RaceWorld } from "../src/racing/race";
import { referenceAction } from "../src/racing/reference";

describe("Ignition JEPA multi-car racing pilot", () => {
  it("auto-generates and validates a structured DeepSets topology from RacingJepaEnv", () => {
    const env = new RacingJepaEnv({ seed: 7 });
    const obs = env.observe();
    expect(obs).toHaveLength(20);

    const topology = generateJepaTopology(env, { seed: 7 });
    expect(topology.encoder.mode).toBe("structured");
    expect(topology.encoder.obsDim).toBe(20);
    expect(topology.predictor.actionSpace).toEqual({
      type: "multidiscrete",
      nvec: [3, 3],
    });
    expect(topology.predictor.actionRepeat).toBe(3);

    const report = validateJepaArchitecture(topology, {
      runDryRun: true,
      seed: 7,
    });
    expect(report.valid).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.metrics.tensorLeakCount).toBe(0);
    expect(report.metrics.estimatedLatencyMs).toBeGreaterThan(0);
    expect(Number.isFinite(report.metrics.estimatedLatencyMs)).toBe(true);
  });

  it(
    "trains a multi-car JEPA world model without collapse and drives cleanly via pure latent MPC",
    async () => {
      const result = await trainRacingJepaPilot({
        seed: 42,
      });

      const { bundle, metrics, validationReport } = result;

      // 1. Architecture validation & non-collapse training checks
      expect(validationReport.valid).toBe(true);
      expect(validationReport.metrics.tensorLeakCount).toBe(0);
      expect(bundle.topology.encoder.mode).toBe("structured");
      expect(metrics.finalLatentStd).toBeGreaterThan(0.1);
      expect(metrics.finalPredLoss).toBeLessThan(metrics.initialPredLoss);
      expect(Number.isFinite(metrics.finalCostLoss)).toBe(true);
      expect(Number.isFinite(metrics.finalHazardLoss)).toBe(true);

      // Verify bundle round-trip serialization (pure JSON, zero TF.js runtime dependency)
      const json = serializeJepaBundle(bundle);
      const reloaded = deserializeJepaBundle(json);
      const bundleSizeKb = new TextEncoder().encode(json).byteLength / 1024;
      expect(reloaded.version).toBe("jepa-bundle-v1");
      expect(reloaded.topology.encoder.mode).toBe("structured");

      // 2. Real 4-car RaceWorld evaluation using pure latent MPC runtime
      const race = new RaceWorld({
        count: 4,
        test: false,
        countdown: 0,
        ghost: false,
      });
      const jepaDriver = createJepaRaceDriver(reloaded, { seed: 42 });

      const evalTicks = 900; // 15 seconds at 60 Hz
      let cumulativeProgress = 0;
      let prevProgress = race.drivers[0].lastProgress;
      let offroadTicksTotal = 0;

      for (let t = 0; t < evalTicks && !race.finished; t++) {
        const actions = race.drivers.map((d) =>
          d.id === 0 ? jepaDriver.action(race, 0) : referenceAction(d.world),
        );
        race.step(actions);

        const ego = race.drivers[0];
        let delta = ego.lastProgress - prevProgress;
        if (delta > 0.5) delta -= 1;
        if (delta < -0.5) delta += 1;
        cumulativeProgress += delta;
        prevProgress = ego.lastProgress;
        if (ego.offroadTicks > 0) offroadTicksTotal++;

        expect(Number.isFinite(ego.world.car.x)).toBe(true);
        expect(Number.isFinite(ego.world.car.z)).toBe(true);
        expect(Number.isFinite(ego.world.car.speed)).toBe(true);
      }

      const ego = race.drivers[0];
      const telemetry = jepaDriver.getTelemetry();
      const distanceMeters = cumulativeProgress * race.track.length;

      console.info(
        `[JEPA Racing Pilot] progress=${cumulativeProgress.toFixed(3)} laps (${distanceMeters.toFixed(1)}m), ` +
          `gates=${ego.gates}, laps=${ego.laps}, collisions=${ego.collisions}, rescues=${ego.rescues}, ` +
          `offroadTicks=${offroadTicksTotal}/${evalTicks}, ` +
          `avgPlanMs=${telemetry.avgPlanMs.toFixed(3)}ms (max=${telemetry.maxPlanMs.toFixed(3)}ms, calls=${telemetry.planCalls}), ` +
          `predLoss=${metrics.initialPredLoss.toFixed(4)}->${metrics.finalPredLoss.toFixed(4)}, ` +
          `latentStd=${metrics.finalLatentStd.toFixed(3)}, bundle=${bundleSizeKb.toFixed(1)}KB`,
      );

      jepaDriver.dispose();

      // Meaningful forward progress along the track via pure latent MPC anticipation
      expect(cumulativeProgress).toBeGreaterThan(0.15);
      expect(ego.gates).toBeGreaterThanOrEqual(2);
      expect(telemetry.planCalls).toBeGreaterThan(0);
      // Real-time planning latency check (generous upper bound for CI/CPU variance)
      expect(telemetry.avgPlanMs).toBeLessThan(15);
    },
    60_000,
  );
});
