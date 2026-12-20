import { describe, expect, it } from "vitest";
import {
  BROWSER_JEPA_PRESET,
  createJepaRaceDriver,
  trainRacingJepaPilot,
  type JepaTrainProgress,
} from "../src/racing/jepa-driver";
import { RaceWorld } from "../src/racing/race";
import { referenceAction } from "../src/racing/reference";

describe("JEPA 3D racing UI integration", () => {
  it(
    "streams browser progress callbacks with async yields and drives a live 4-car RaceWorld with telemetry",
    async () => {
      const updates: JepaTrainProgress[] = [];

      const result = await trainRacingJepaPilot({
        ...BROWSER_JEPA_PRESET,
        referenceEpisodes: 2,
        noisyReferenceEpisodes: 2,
        randomExplorationEpisodes: 1,
        maxStepsPerEpisode: 60,
        offlineTrainSteps: 18,
        onlineEpisodes: 1,
        onlineMaxSteps: 20,
        onlineTrainSteps: 6,
        yieldEverySteps: 6,
        seed: 42,
        onProgress: (p) => updates.push({ ...p }),
      });

      const phases = updates.map((u) => u.phase);
      expect(phases[0]).toBe("validating");
      expect(phases).toContain("collecting");
      expect(phases).toContain("training");
      expect(phases).toContain("online");
      expect(phases).toContain("exporting");
      expect(phases[phases.length - 1]).toBe("done");

      const finalUpdate = updates[updates.length - 1];
      expect(finalUpdate.validationPassed).toBe(true);
      expect(finalUpdate.encoderMode).toBe("structured");
      expect(finalUpdate.step).toBe(24);
      expect(finalUpdate.totalSteps).toBe(24);
      expect(finalUpdate.predLoss).not.toBeNull();
      expect(Number.isFinite(finalUpdate.predLoss!)).toBe(true);
      expect(finalUpdate.latentStd).not.toBeNull();
      expect(finalUpdate.latentStd!).toBeGreaterThan(0.05);
      expect(finalUpdate.bundleSizeBytes).toBeGreaterThan(1000);

      // Drive a live 4-car RaceWorld using the exact same loop as RacingScene
      const race = new RaceWorld({ count: 4, ghost: false, countdown: 0 });
      const driver = createJepaRaceDriver(result.bundle, { seed: 42 });

      for (let tick = 0; tick < 180 && !race.finished; tick++) {
        race.step(
          race.drivers.map((d, i) =>
            i === 0 ? driver.action(race, 0) : referenceAction(d.world),
          ),
        );
      }

      const telemetry = driver.getTelemetry();
      expect(telemetry.encoderMode).toBe("structured");
      expect(telemetry.actionRepeat).toBe(3);
      expect(telemetry.planCalls).toBe(60); // 180 ticks / actionRepeat 3
      expect(telemetry.avgPlanMs).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(telemetry.avgPlanMs)).toBe(true);
      expect(telemetry.lastPlan).not.toBeNull();

      const ego = race.drivers[0].world.car;
      expect(Number.isFinite(ego.x)).toBe(true);
      expect(Number.isFinite(ego.z)).toBe(true);
      expect(Number.isFinite(ego.speed)).toBe(true);

      // Reset clears telemetry cleanly for a restart
      driver.reset();
      expect(driver.getTelemetry().planCalls).toBe(0);
      expect(driver.getTelemetry().lastPlan).toBeNull();

      driver.dispose();
    },
    30_000,
  );

  it("cancels browser JEPA training cleanly via AbortSignal", async () => {
    const controller = new AbortController();
    const updates: JepaTrainProgress[] = [];

    await expect(
      trainRacingJepaPilot({
        ...BROWSER_JEPA_PRESET,
        referenceEpisodes: 1,
        noisyReferenceEpisodes: 1,
        randomExplorationEpisodes: 1,
        maxStepsPerEpisode: 40,
        offlineTrainSteps: 30,
        onlineEpisodes: 0,
        yieldEverySteps: 5,
        seed: 7,
        signal: controller.signal,
        onProgress: (p) => {
          updates.push(p);
          if (p.phase === "training" && p.step >= 5) {
            controller.abort();
          }
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(updates.some((u) => u.phase === "training")).toBe(true);
    expect(updates.some((u) => u.phase === "done")).toBe(false);
  }, 20_000);
});
