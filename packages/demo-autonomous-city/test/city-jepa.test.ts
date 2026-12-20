import { describe, expect, it } from 'vitest';
import { generateJepaTopology, validateJepaArchitecture } from '@ignitionai/jepa';
import { CitySimulation } from '../src/city/simulation.js';
import {
  CITY_OBS_DIM,
  CityJepaEnv,
  rolloutCandidateArcs,
} from '../src/jepa/city-jepa-env.js';
import {
  createCityJepaDriver,
  DRIVING_PROFILES,
  trainCityJepaPilot,
  type CityJepaTrainProgress,
} from '../src/jepa/city-jepa-pilot.js';

describe('CityJepaEnv & Ignition JEPA Urban / Auto-Park Pilot', () => {
  it('generates a valid structured DeepSets JEPA topology with 0 tensor leaks', () => {
    const env = new CityJepaEnv();
    const obs = env.observe();
    const goalObs = env.goalObservation();

    expect(obs).toHaveLength(CITY_OBS_DIM);
    expect(goalObs).toHaveLength(CITY_OBS_DIM);
    expect(obs.every((v) => Number.isFinite(v))).toBe(true);

    const topology = generateJepaTopology(env, { seed: 42 });
    expect(topology.encoder.mode).toBe('structured');
    expect(topology.encoder.obsDim).toBe(CITY_OBS_DIM);
    expect(topology.predictor.actionSpace).toEqual({ type: 'discrete', n: 6 });

    const report = validateJepaArchitecture(topology, {
      runDryRun: true,
      env,
      seed: 42,
    });
    expect(report.valid).toBe(true);
    expect(report.errors).toHaveLength(0);
    expect(report.metrics.dryRunRan).toBe(true);
    expect(report.metrics.tensorLeakCount).toBe(0);
  });

  it('switches goalObservation dynamically between navigation and Auto-Park and projects candidate arcs', () => {
    const env = new CityJepaEnv();
    env.reset('downtown');
    const navGoal = env.goalObservation();
    expect(navGoal[0]).toBeGreaterThan(0); // cruising speed target in navigation mode
    expect(navGoal[9]).toBe(0); // parkingModeFlag = 0

    env.reset('autopark');
    const parkGoal = env.goalObservation();
    expect(parkGoal[0]).toBe(0); // speed = 0 in bay
    expect(parkGoal[1]).toBe(1); // cos(0) = 1 aligned with bay heading
    expect(parkGoal[9]).toBe(1); // parkingModeFlag = 1

    const snapshot = env.sim.getSnapshot();
    const arcs = rolloutCandidateArcs(snapshot, [
      [1, 1, 1, 1],
      [4, 4, 4, 4],
    ]);
    expect(arcs).toHaveLength(2);
    expect(arcs[0]).toHaveLength(5);
    expect(arcs[1]).toHaveLength(5);
    // Forward arc moves +X, reverse arc moves -X
    expect(arcs[0][4].x).toBeGreaterThan(snapshot.ego.x);
    expect(arcs[1][4].x).toBeLessThan(snapshot.ego.x);
  });

  it('trains one frozen JEPA world model and plans multi-zone routes, hazards, profile switches, and Auto-Park with 0 retraining and avgPlanMs < 15ms', async () => {
    const progressEvents: CityJepaTrainProgress[] = [];
    const trained = await trainCityJepaPilot({
      episodes: 16,
      maxStepsPerEpisode: 32,
      trainSteps: 32,
      batchSize: 20,
      seed: 123,
      onProgress: (p) => progressEvents.push(p),
    });

    expect(trained.validationReport.valid).toBe(true);
    expect(trained.validationReport.metrics.tensorLeakCount).toBe(0);
    expect(trained.bundle.topology.encoder.mode).toBe('structured');
    expect(trained.bundleBytes).toBeGreaterThan(1000);
    expect(progressEvents.some((e) => e.phase === 'done')).toBe(true);

    const driver = createCityJepaDriver(trained.bundle, {
      initialProfile: 'comfort',
      seed: 123,
    });

    // 1. Multi-zone navigation route (downtown -> Rocade)
    const sim = new CitySimulation();
    sim.setDestinationPoi('ring_road');
    const startX = sim.ego.x;
    let totalDistanceMoved = 0;
    let lastX = sim.ego.x;
    let lastZ = sim.ego.z;

    for (let step = 0; step < 60; step++) {
      const decision = driver.decide(sim);
      expect(decision.action).toBeGreaterThanOrEqual(0);
      expect(decision.action).toBeLessThanOrEqual(5);
      expect(decision.selectedArc.length).toBeGreaterThan(1);
      expect(decision.rejectedArcs.length).toBeGreaterThanOrEqual(1);
      expect(Number.isFinite(decision.bestEnergy)).toBe(true);

      for (let r = 0; r < 3; r++) {
        sim.step(decision.action, 1 / 30);
      }
      totalDistanceMoved += Math.hypot(sim.ego.x - lastX, sim.ego.z - lastZ);
      lastX = sim.ego.x;
      lastZ = sim.ego.z;
    }

    expect(totalDistanceMoved).toBeGreaterThan(10);
    expect(sim.ego.x).toBeGreaterThan(startX + 5);

    // 2. Live profile switch ('comfort' -> 'dynamic') with 0 retraining
    expect(driver.getTelemetry().hazardWeight).toBe(DRIVING_PROFILES.comfort.hazardWeight);
    driver.setProfile('dynamic');
    expect(driver.getProfile()).toBe('dynamic');
    expect(driver.getTelemetry().hazardWeight).toBe(DRIVING_PROFILES.dynamic.hazardWeight);
    expect(driver.getTelemetry().retrainedCount).toBe(0);
    driver.setProfile('comfort');

    // 3. Injected pedestrian hazard reaction
    sim.reset();
    sim.ego.speed = 8.5;
    sim.setDestinationPoi('ring_road');
    sim.triggerEvent('pedestrian_jaywalk');
    const pedDecision = driver.decide(sim);
    expect(pedDecision.hazardAlert).not.toBeNull();
    expect(pedDecision.action).toBe(3); // brakes for jaywalking pedestrian

    // 4. Injected forced red light reaction
    sim.reset();
    sim.ego.x = -14;
    sim.ego.z = 0;
    sim.ego.heading = 0;
    sim.ego.speed = 8.0;
    sim.setDestinationPoi('ring_road');
    sim.triggerEvent('red_light');
    const redDecision = driver.decide(sim);
    expect(redDecision.hazardAlert).not.toBeNull();
    expect(redDecision.action).toBe(3); // brakes for red light ahead

    // 5. XPeng APA Auto-Park maneuver (uses reverse gear / moves into bay with 0 retraining)
    sim.reset();
    const bay = sim.startAutoPark('P1', { teleportToLot: true });
    const initBayDist = Math.hypot(bay.x - sim.ego.x, bay.z - sim.ego.z);
    let usedReverse = false;
    let minBayDist = initBayDist;

    for (let step = 0; step < 50; step++) {
      const decision = driver.decide(sim);
      if (decision.action === 4 || decision.action === 5) {
        usedReverse = true;
      }
      for (let r = 0; r < 3; r++) {
        sim.step(decision.action, 1 / 30);
        if (sim.ego.gear === 'R') usedReverse = true;
      }
      const d = Math.hypot(bay.x - sim.ego.x, bay.z - sim.ego.z);
      if (d < minBayDist) minBayDist = d;
      if (sim.mode === 'parked') break;
    }

    expect(usedReverse).toBe(true);
    expect(minBayDist).toBeLessThan(initBayDist - 1.0);

    // 6. Real-time latency & zero-retraining telemetry
    const telemetry = driver.getTelemetry();
    expect(telemetry.encoderMode).toBe('structured');
    expect(telemetry.retrainedCount).toBe(0);
    expect(telemetry.avgPlanMs).toBeLessThan(15);

    driver.dispose();
  }, 20000);
});
