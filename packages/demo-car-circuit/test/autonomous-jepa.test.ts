import { describe, expect, it } from "vitest";
import {
  AutonomousDriveEnv,
  PROFILE_WEIGHTS,
  createAutonomousJepaController,
  trainAutonomousJepaModel,
  type TrainAutonomousJepaResult,
} from "../src/racing/autonomous-jepa";

describe("Autonomous Driving JEPA — Dynamic Goals & Profiles with Zero Retraining", () => {
  let trained: TrainAutonomousJepaResult;
  let initialWeightsJson: string;

  it("trains ONE compact JEPA world model on AutonomousDriveEnv and validates architecture", async () => {
    trained = await trainAutonomousJepaModel({
      explorationEpisodes: 40,
      hazardEncounterEpisodes: 24,
      maxStepsPerEpisode: 80,
      trainSteps: 180,
      seed: 42,
    });

    expect(trained.validationReport.valid).toBe(true);
    expect(trained.metrics.totalTransitions).toBeGreaterThan(500);
    expect(trained.metrics.finalLatentStd).toBeGreaterThan(0.05);
    expect(trained.metrics.finalPredLoss).toBeLessThan(trained.metrics.initialPredLoss);

    initialWeightsJson = JSON.stringify(trained.bundle.weights);
    expect(initialWeightsJson.length).toBeGreaterThan(100);
  }, 60_000);

  it("exposes 9D observation, worldSpec, dynamic goalObservation, and hazard features", () => {
    const env = new AutonomousDriveEnv({ seed: 7 });
    expect(env.actions).toBe(5);
    expect(env.worldSpec.actionSpace).toEqual({ type: "discrete", n: 5 });

    const obs = env.observe();
    expect(obs).toHaveLength(9);

    env.setGoal(7, -4);
    const goalObsA = env.goalObservation();
    expect(goalObsA).toHaveLength(9);
    expect(goalObsA[0]).toBeCloseTo(0.7, 5);
    expect(goalObsA[1]).toBeCloseTo(-0.4, 5);
    expect(goalObsA[8]).toBe(0);

    env.setGoal(-5, 8);
    const goalObsB = env.goalObservation();
    expect(goalObsB[0]).toBeCloseTo(-0.5, 5);
    expect(goalObsB[1]).toBeCloseTo(0.8, 5);

    env.setHazardZone(env.getState().x, env.getState().y, 2.0, true);
    expect(env.isInHazard()).toBe(true);
    expect(env.observe()[8]).toBe(1);

    env.setProfile("aggressive");
    expect(env.getProfileWeights()).toEqual(PROFILE_WEIGHTS.aggressive);
  });

  it("adapts live from Goal A to Goal B via goalObservation with ZERO retraining", () => {
    expect(trained).toBeDefined();

    const env = new AutonomousDriveEnv({
      terminateOnHazard: false,
      maxSteps: 300,
      initialHazard: { x: 0, y: 8.5, radius: 1.4, enabled: true },
      seed: 101,
    });

    const controller = createAutonomousJepaController(trained.bundle, {
      profile: "aggressive",
      initialGoal: { x: 6, y: -4 },
      seed: 101,
    });

    // --- Goal A: (6, -4) ---
    env.setState({ x: -5, y: -4, angle: 0.1, speed: 2.0 });
    env.setGoal(6, -4);
    controller.setGoal(6, -4);

    const initialDistA = env.distanceToGoal();
    let minDistA = initialDistA;
    for (let step = 0; step < 30; step++) {
      const plan = controller.planWithTrajectory(env.observe(), env.goalObservation());
      expect(plan.bestSequence.length).toBe(trained.bundle.topology.planner.horizon);
      env.step(plan.action);
      minDistA = Math.min(minDistA, env.distanceToGoal());
    }

    expect(minDistA).toBeLessThan(initialDistA * 0.55);

    // --- Switch live to Goal B: (-6, 5) with ZERO retraining ---
    env.setGoal(-6, 5);
    controller.setGoal(-6, 5);

    const initialDistB = env.distanceToGoal();
    let minDistB = initialDistB;
    for (let step = 0; step < 40; step++) {
      const plan = controller.planWithTrajectory(env.observe(), env.goalObservation());
      env.step(plan.action);
      minDistB = Math.min(minDistB, env.distanceToGoal());
    }

    expect(minDistB).toBeLessThan(initialDistB * 0.65);

    // Assert frozen weights were NEVER modified and zero retraining occurred
    expect(JSON.stringify(trained.bundle.weights)).toBe(initialWeightsJson);
    expect(controller.getTelemetry().retrainedCount).toBe(0);
    expect(controller.getTelemetry().planCalls).toBe(70);

    controller.dispose();
  });

  it("switches live between Prudent (hazardWeight=25) and Aggressive (hazardWeight=3) around a hazard zone with ZERO retraining", () => {
    expect(trained).toBeDefined();

    const runProfileScenario = (profile: "prudent" | "aggressive") => {
      const env = new AutonomousDriveEnv({
        terminateOnHazard: false,
        maxSteps: 200,
        initialGoal: { x: 6.5, y: 0 },
        initialHazard: { x: 0, y: 0, radius: 2.6, enabled: true },
        profile,
        seed: 202,
      });
      env.setState({ x: -5.5, y: 0.2, angle: 0, speed: 3.5 });

      const controller = createAutonomousJepaController(trained.bundle, {
        profile,
        initialGoal: { x: 6.5, y: 0 },
        seed: 202,
      });

      const weights = controller.getWeights();
      expect(weights).toEqual(PROFILE_WEIGHTS[profile]);

      // Probe energy right in front of the hazard zone
      env.setState({ x: -3.2, y: 0.0, angle: 0, speed: 4.5 });
      const nearHazardPlan = controller.planWithTrajectory(
        env.observe(),
        env.goalObservation(),
      );

      // Reset to approach position and roll out 28 steps
      env.setState({ x: -5.5, y: 0.2, angle: 0, speed: 3.5 });
      controller.reset();

      let hazardSteps = 0;
      let minHazardClearance = Infinity;
      let totalEnergy = 0;
      for (let step = 0; step < 28; step++) {
        const plan = controller.planWithTrajectory(env.observe(), env.goalObservation());
        totalEnergy += plan.bestEnergy;
        env.step(plan.action);
        if (env.isInHazard()) hazardSteps++;
        minHazardClearance = Math.min(minHazardClearance, env.distanceToHazard());
      }

      const telemetry = controller.getTelemetry();
      controller.dispose();

      return {
        nearHazardEnergy: nearHazardPlan.bestEnergy,
        avgEnergy: totalEnergy / 28,
        hazardSteps,
        minHazardClearance,
        telemetry,
      };
    };

    const prudent = runProfileScenario("prudent");
    const aggressive = runProfileScenario("aggressive");

    // Verify runtime switching on a single controller instance updates weights immediately
    const liveController = createAutonomousJepaController(trained.bundle, {
      profile: "prudent",
      seed: 303,
    });
    expect(liveController.getWeights()).toEqual({ hazardWeight: 25, goalWeight: 2.0 });
    liveController.setProfile("aggressive");
    expect(liveController.getWeights()).toEqual({ hazardWeight: 3, goalWeight: 4.5 });
    liveController.setProfile("prudent");
    expect(liveController.getWeights()).toEqual({ hazardWeight: 25, goalWeight: 2.0 });
    liveController.dispose();

    // Prudent profile weights hazard 8.3x higher than aggressive, changing planning energy / clearance behavior
    expect(prudent.nearHazardEnergy).not.toBeCloseTo(aggressive.nearHazardEnergy, 3);
    expect(
      prudent.hazardSteps <= aggressive.hazardSteps ||
        prudent.minHazardClearance >= aggressive.minHazardClearance ||
        prudent.nearHazardEnergy > aggressive.nearHazardEnergy,
    ).toBe(true);

    // Assert frozen weights are untouched
    expect(JSON.stringify(trained.bundle.weights)).toBe(initialWeightsJson);
    expect(prudent.telemetry.retrainedCount).toBe(0);
    expect(aggressive.telemetry.retrainedCount).toBe(0);
  });
});
