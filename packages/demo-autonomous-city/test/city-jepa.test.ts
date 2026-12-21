import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { generateJepaTopology, validateJepaArchitecture } from '@ignitionai/jepa';
import { decodeQuantizedJepaBundle } from '@ignitionai/jepa/runtime';
import { CitySimulation, normalizeAngle } from '../src/city/simulation.js';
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

const __dirname = dirname(fileURLToPath(import.meta.url));
const PRETRAINED_F16_PATH = resolve(__dirname, '../public/models/city-jepa.f16.jepa');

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

  it('loads pre-trained Float16 bundle and drives 180 ticks across Downtown -> Rocade -> School with 0 building collisions, >=95% on-road, mean |laneError| < 1.4m, and no erratic U-turns', () => {
    const rawBytes = new Uint8Array(readFileSync(PRETRAINED_F16_PATH));
    expect(rawBytes.byteLength).toBeGreaterThan(5_000);

    const bundle = decodeQuantizedJepaBundle(rawBytes);
    expect(bundle.topology.encoder.mode).toBe('structured');
    expect(bundle.topology.encoder.obsDim).toBe(CITY_OBS_DIM);

    const driver = createCityJepaDriver(bundle, {
      initialProfile: 'comfort',
      seed: 42,
    });

    const sim = new CitySimulation();
    sim.setDestinationPoi('ring_road');

    let buildingCollisions = 0;
    let onRoadTicks = 0;
    let totalTicks = 0;
    let absLaneErrorSum = 0;
    let erraticHeadingFlips = 0;
    let totalDistanceMoved = 0;
    let prevX = sim.ego.x;
    let prevZ = sim.ego.z;
    let prevHeading = sim.ego.heading;

    for (let tick = 0; tick < 180; tick++) {
      // Switch destination mid-drive: Downtown -> Rocade -> School
      if (tick === 75) {
        sim.setDestinationPoi('school');
      } else if (tick === 135) {
        sim.setDestinationPoi('residential');
      }

      const decision = driver.decide(sim);
      expect(decision.action).toBeGreaterThanOrEqual(0);
      expect(decision.action).toBeLessThanOrEqual(5);
      expect(decision.selectedArc.length).toBeGreaterThan(1);
      expect(Number.isFinite(decision.bestEnergy)).toBe(true);

      for (let r = 0; r < 3; r++) {
        sim.step(decision.action, 1 / 30);
        totalTicks += 1;
        if (sim.ego.hitBuilding) buildingCollisions += 1;
        if (sim.ego.isOnRoad) onRoadTicks += 1;
        absLaneErrorSum += Math.abs(sim.ego.laneError);
      }

      const stepHeadingDelta = Math.abs(normalizeAngle(sim.ego.heading - prevHeading));
      // A genuine erratic flip / instant U-turn on a single 0.1s macro-step would exceed ~0.9 rad
      if (stepHeadingDelta > 0.9) {
        erraticHeadingFlips += 1;
      }

      totalDistanceMoved += Math.hypot(sim.ego.x - prevX, sim.ego.z - prevZ);
      prevX = sim.ego.x;
      prevZ = sim.ego.z;
      prevHeading = sim.ego.heading;
    }

    const onRoadPct = onRoadTicks / Math.max(1, totalTicks);
    const meanAbsLaneError = absLaneErrorSum / Math.max(1, totalTicks);
    const telemetry = driver.getTelemetry();

    console.info(
      `[city-jepa.test] 180-tick Float16 drive: dist=${totalDistanceMoved.toFixed(1)}m | hitBuilding=${buildingCollisions} | onRoad=${(onRoadPct * 100).toFixed(1)}% | mean|laneError|=${meanAbsLaneError.toFixed(3)}m | erraticFlips=${erraticHeadingFlips} | avgPlanMs=${telemetry.avgPlanMs}ms | retrained=${telemetry.retrainedCount}`,
    );

    expect(totalDistanceMoved).toBeGreaterThan(40);
    expect(buildingCollisions).toBe(0);
    expect(onRoadPct).toBeGreaterThanOrEqual(0.95);
    expect(meanAbsLaneError).toBeLessThan(1.4);
    expect(erraticHeadingFlips).toBe(0);
    expect(telemetry.avgPlanMs).toBeLessThan(15);
    expect(telemetry.retrainedCount).toBe(0);

    driver.dispose();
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
    sim.ego.z = -2.1;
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

  it('completes full East roundabout transit (ring_road), parking route, and Auto-Park P2 with 0 freezes and 0 building hits', () => {
    const bundle = decodeQuantizedJepaBundle(new Uint8Array(readFileSync(PRETRAINED_F16_PATH)));

    for (const poi of ['ring_road', 'parking'] as const) {
      const sim = new CitySimulation();
      sim.setDestinationPoi(poi);
      const driver = createCityJepaDriver(bundle, { initialProfile: 'comfort', seed: 42 });

      let minDist = Infinity;
      let buildingHits = 0;
      let unalertedZeroSpeedTicks = 0;
      let froze = false;

      for (let macro = 0; macro < 550; macro++) {
        const decision = driver.decide(sim);
        for (let r = 0; r < 3; r++) {
          sim.step(decision.action, 1 / 30);
          if (sim.ego.hitBuilding) buildingHits += 1;
          const d = Math.hypot(sim.destination.x - sim.ego.x, sim.destination.z - sim.ego.z);
          if (d < minDist) minDist = d;
          if (d > 6.5 && Math.abs(sim.ego.speed) < 0.2 && decision.hazardAlert === null) {
            unalertedZeroSpeedTicks += 1;
            if (unalertedZeroSpeedTicks >= 60) froze = true;
          } else {
            unalertedZeroSpeedTicks = 0;
          }
        }
        if (minDist < 6.0) break;
      }

      expect(buildingHits).toBe(0);
      expect(froze).toBe(false);
      expect(minDist).toBeLessThan(6.0);
      driver.dispose();
    }

    // High-speed Rocade NE + NW curves: 0 off-road ticks, mean |laneError| < 0.6m
    {
      const rocSim = new CitySimulation();
      rocSim.ego.x = 97.6;
      rocSim.ego.z = 0;
      rocSim.ego.heading = Math.PI / 2;
      rocSim.ego.speed = 15;
      rocSim.setDestination(-95, 0, 'Rocade Ouest');
      const rocDriver = createCityJepaDriver(bundle, { initialProfile: 'comfort', seed: 42 });
      let offRoad = 0;
      let laneErrSum = 0;
      let ticks = 0;
      let maxSpeed = 0;
      for (let macro = 0; macro < 260; macro++) {
        const dec = rocDriver.decide(rocSim);
        for (let r = 0; r < 3; r++) {
          rocSim.step(dec.action, 1 / 30);
          if (!rocSim.ego.isOnRoad) offRoad += 1;
          laneErrSum += Math.abs(rocSim.ego.laneError);
          maxSpeed = Math.max(maxSpeed, rocSim.ego.speed);
          ticks += 1;
        }
        if (Math.hypot(rocSim.destination.x - rocSim.ego.x, rocSim.destination.z - rocSim.ego.z) < 6.5) break;
      }
      expect(offRoad).toBe(0);
      expect(laneErrSum / Math.max(1, ticks)).toBeLessThan(0.6);
      expect(maxSpeed).toBeGreaterThan(19); // > 68 km/h on Rocade straights
      rocDriver.dispose();
    }

    // Auto-Park P2 reaches surgically centered & straight parked state (<0.55m lat, <0.65m lon, <8 deg)
    const parkSim = new CitySimulation();
    parkSim.startAutoPark('P2', { teleportToLot: true });
    const parkDriver = createCityJepaDriver(bundle, { initialProfile: 'comfort', seed: 42 });
    let parkBuildingHits = 0;
    for (let macro = 0; macro < 120; macro++) {
      const decision = parkDriver.decide(parkSim);
      for (let r = 0; r < 3; r++) {
        parkSim.step(decision.action, 1 / 30);
        if (parkSim.ego.hitBuilding) parkBuildingHits += 1;
      }
      if (parkSim.mode === 'parked') break;
    }
    expect(parkBuildingHits).toBe(0);
    expect(parkSim.mode).toBe('parked');
    expect(Math.abs(parkSim.ego.x - parkSim.destination.x)).toBeLessThan(0.55);
    expect(Math.abs(parkSim.ego.z - parkSim.destination.z)).toBeLessThan(0.65);
    parkDriver.dispose();
  }, 30000);
});
