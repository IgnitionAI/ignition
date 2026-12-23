import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { decodeQuantizedJepaBundle } from '@ignitionai/jepa/runtime';
import {
  DRONE_NUM_ACTIONS,
  DroneWorld,
  WAYPOINT_CAPTURE_RADIUS,
} from '../src/sim/drone-world.js';
import {
  DRONE_EGO_DIM,
  DRONE_HAZARD_ENTITY_DIM,
  DRONE_MAX_HAZARDS,
  DRONE_OBS_DIM,
  DroneJepaEnv,
} from '../src/jepa/drone-jepa-env.js';
import {
  createDroneJepaPilotFromBinary,
} from '../src/jepa/drone-jepa-pilot.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const modelPath = resolve(__dirname, '../public/models/drone-jepa.f16.jepa');

describe('Drone JEPA v2 Proof Suite (Float16 runtime, zero TF.js)', () => {
  it('declares a valid 24D structured DeepSets WorldSpec with 11 symmetric actions', () => {
    const env = new DroneJepaEnv({ seed: 11 });
    expect(DRONE_NUM_ACTIONS).toBe(11);
    expect(env.worldSpec.actionSpace).toEqual({ type: 'discrete', n: 11 });
    expect(env.worldSpec.observations).toHaveLength(2);
    expect(env.worldSpec.observations?.[0]).toMatchObject({
      name: 'ego_target',
      kind: 'continuous',
      slice: [0, DRONE_EGO_DIM],
    });
    expect(env.worldSpec.observations?.[1]).toMatchObject({
      name: 'hazards',
      kind: 'entity_set',
      entityDim: DRONE_HAZARD_ENTITY_DIM,
      maxEntities: DRONE_MAX_HAZARDS,
      slice: [DRONE_EGO_DIM, DRONE_MAX_HAZARDS * DRONE_HAZARD_ENTITY_DIM],
    });
    expect(env.observe()).toHaveLength(DRONE_OBS_DIM);
    expect(env.goalObservation()).toHaveLength(DRONE_OBS_DIM);
  });

  it('boots pre-trained Float16 binary cleanly with @ignitionai/jepa/runtime and plans < 15 ms with horizon 10 arcs', () => {
    expect(existsSync(modelPath)).toBe(true);
    const bytes = new Uint8Array(readFileSync(modelPath));
    expect(bytes.byteLength).toBeGreaterThan(8_000);
    expect(bytes.byteLength).toBeLessThan(120_000);

    const decoded = decodeQuantizedJepaBundle(bytes);
    expect(decoded.topology.encoder.mode).toBe('structured');
    expect(decoded.topology.encoder.obsDim).toBe(DRONE_OBS_DIM);
    expect(decoded.topology.planner.horizon).toBe(10);

    const pilot = createDroneJepaPilotFromBinary(bytes, { initialProfile: 'prudent', seed: 42 });
    const world = new DroneWorld({ stormEnabled: true, intruderEnabled: true });

    // Warm up JIT once, then time 20 live plans
    pilot.plan(world);
    let totalMs = 0;
    let lastDecision = pilot.plan(world);
    const runs = 20;
    for (let i = 0; i < runs; i++) {
      lastDecision = pilot.plan(world);
      totalMs += lastDecision.planMs;
      world.step(lastDecision.action);
    }

    const avgMs = totalMs / runs;
    console.log(
      `[DRONE_V2_BENCH] bundle=${(bytes.byteLength / 1024).toFixed(1)}KB avgPlanMs=${avgMs.toFixed(2)}ms horizon=${decoded.topology.planner.horizon}`,
    );
    expect(avgMs).toBeLessThan(process.env.CI ? 60 : 15);
    expect(lastDecision.plannedArc).toHaveLength(11);
    expect(lastDecision.rejectedArcs.length).toBeGreaterThanOrEqual(2);
    expect(lastDecision.rejectedArcs.length).toBeLessThanOrEqual(5);
    for (const rej of lastDecision.rejectedArcs) {
      expect(rej.points).toHaveLength(lastDecision.plannedArc.length);
      expect(Number.isFinite(rej.hazardScore)).toBe(true);
      expect(Number.isFinite(rej.energy)).toBe(true);
    }

    const telemetry = pilot.getTelemetry();
    expect(telemetry.retrainedCount).toBe(0);
    expect(telemetry.encoderMode).toBe('structured');
    expect(telemetry.bundleBytes).toBe(bytes.byteLength);

    pilot.dispose();
  });

  it('flies the LIVE BOOT 4-POI tour with storms ON cleanly (>= 4 POIs in 30s, <= 1 brief rim skim, smooth)', () => {
    const bytes = new Uint8Array(readFileSync(modelPath));
    const pilot = createDroneJepaPilotFromBinary(bytes, { initialProfile: 'prudent', seed: 42 });
    const world = new DroneWorld({
      tourActive: true,
      stormEnabled: true,
      intruderEnabled: false,
      windEnabled: false,
      seed: 7,
    });

    let actionChanges = 0;
    let hazardTicks = 0;
    let lastAct: number | null = null;
    let minClearance = Infinity;

    for (let step = 0; step < 300; step++) {
      const decision = pilot.plan(world);
      if (lastAct !== null && decision.action !== lastAct) actionChanges += 1;
      lastAct = decision.action;
      const res = world.step(decision.action);
      if (res.inHazard) hazardTicks += 1;
      const clr = world.getMinHazardClearance();
      if (clr < minClearance) minClearance = clr;
    }

    const s = world.snapshot();
    const changePct = (actionChanges / 300) * 100;
    console.log(
      `[LIVE_BOOT_STORM] wp=${s.waypointsReached} hazardHits=${s.hazardHits} hazardTicks=${hazardTicks} minClr=${minClearance.toFixed(2)}m actionChanges=${actionChanges}/300 (${changePct.toFixed(1)}%)`,
    );
    expect(s.waypointsReached).toBeGreaterThanOrEqual(4);
    expect(s.hazardHits).toBeLessThanOrEqual(1);
    expect(hazardTicks).toBeLessThanOrEqual(6);
    expect(minClearance).toBeGreaterThan(-0.5);
    expect(changePct).toBeLessThan(55);
    expect(pilot.getTelemetry().retrainedCount).toBe(0);
    pilot.dispose();
  }, 30_000);

  it('handles ALL hazards active (storm + intruder + crosswind) cleanly (>= 3 POIs, <= 1 hit in 35s)', () => {
    const bytes = new Uint8Array(readFileSync(modelPath));
    const pilot = createDroneJepaPilotFromBinary(bytes, { initialProfile: 'prudent', seed: 42 });
    const world = new DroneWorld({
      tourActive: true,
      stormEnabled: true,
      intruderEnabled: true,
      windEnabled: true,
      seed: 7,
    });

    let minClearance = Infinity;
    for (let step = 0; step < 350; step++) {
      const decision = pilot.plan(world);
      world.step(decision.action);
      const clr = world.getMinHazardClearance();
      if (clr < minClearance) minClearance = clr;
    }

    const s = world.snapshot();
    console.log(
      `[ALL_HAZARDS] wp=${s.waypointsReached} hazardHits=${s.hazardHits} minClr=${minClearance.toFixed(2)}m`,
    );
    expect(s.waypointsReached).toBeGreaterThanOrEqual(3);
    expect(s.hazardHits).toBeLessThanOrEqual(1);
    pilot.dispose();
  }, 30_000);

  it('arrives at a single clicked 3D target and hovers stably nearby', () => {
    const bytes = new Uint8Array(readFileSync(modelPath));
    const pilot = createDroneJepaPilotFromBinary(bytes, { initialProfile: 'prudent', seed: 42 });
    const world = new DroneWorld({
      startPos: { x: -10, y: 3.0, z: 8 },
      tourActive: false,
      stormEnabled: false,
    });
    world.setTarget(4, 6.5, -4, 'Clicked Point');

    let arrivedStep = -1;
    for (let step = 0; step < 120; step++) {
      const d = pilot.plan(world);
      world.step(d.action);
      if (world.getDistToTarget() < WAYPOINT_CAPTURE_RADIUS) {
        arrivedStep = step;
        break;
      }
    }
    expect(arrivedStep).toBeGreaterThanOrEqual(0);

    let maxHoverDist = 0;
    for (let step = 0; step < 30; step++) {
      const d = pilot.plan(world);
      world.step(d.action);
      const dist = world.getDistToTarget();
      if (dist > maxHoverDist) maxHoverDist = dist;
    }
    console.log(`[HOVER_HOLD] arrivedStep=${arrivedStep} maxHoverDist=${maxHoverDist.toFixed(2)}m`);
    expect(maxHoverDist).toBeLessThan(2.0);
    pilot.dispose();
  }, 30_000);

  it('reaches >= 90% of unseen dynamic 3D waypoints across multiple seeds with zero retraining', () => {
    const bytes = new Uint8Array(readFileSync(modelPath));
    const unseenWaypoints: Array<{ start: [number, number, number]; target: [number, number, number] }> = [
      { start: [-11, 2.5, 10], target: [10, 8.2, -9] },
      { start: [10, 8.2, -9], target: [-10, 6.8, -10] },
      { start: [-10, 6.8, -10], target: [11, 2.6, 10] },
      { start: [11, 2.6, 10], target: [-11, 2.2, 10] },
      { start: [-12, 3.0, -11], target: [9, 9.0, 8] },
      { start: [12, 9.5, 9], target: [-8, 2.5, -6] },
      { start: [0, 2.2, 12], target: [0, 9.2, -11] },
      { start: [-13, 6.0, 0], target: [12, 4.0, 2] },
      { start: [8, 3.5, -12], target: [-9, 8.5, 11] },
      { start: [3, 9.0, 10], target: [-11, 3.0, -9] },
    ];

    const seeds = [11, 29, 47];
    let totalTrials = 0;
    let totalCaptured = 0;

    for (const seed of seeds) {
      const pilot = createDroneJepaPilotFromBinary(bytes, { initialProfile: 'prudent', seed });
      for (const wp of unseenWaypoints) {
        totalTrials += 1;
        const world = new DroneWorld({
          startPos: { x: wp.start[0], y: wp.start[1], z: wp.start[2] },
          tourActive: false,
          seed,
        });
        world.setTarget(wp.target[0], wp.target[1], wp.target[2], 'Unseen 3D WP');
        pilot.reset();

        let reached = false;
        for (let step = 0; step < 120; step++) {
          const decision = pilot.plan(world);
          world.step(decision.action);
          if (world.getDistToTarget() < WAYPOINT_CAPTURE_RADIUS) {
            reached = true;
            break;
          }
        }
        if (reached) totalCaptured += 1;
      }
      expect(pilot.getTelemetry().retrainedCount).toBe(0);
      pilot.dispose();
    }

    const captureRate = totalCaptured / totalTrials;
    console.log(`[UNSEEN_3D] captured=${totalCaptured}/${totalTrials} (${(captureRate * 100).toFixed(1)}%)`);
    expect(captureRate).toBeGreaterThanOrEqual(0.9);
  }, 45_000);

  it('measurably improves safety while capturing >= 5/6 storm targets when hazardWeight rises (0 retraining)', () => {
    const bytes = new Uint8Array(readFileSync(modelPath));

    const stormScenarios: Array<{
      start: [number, number, number];
      target: [number, number, number];
      storm: [number, number, number, number];
    }> = [
      { start: [-12, 5.5, 0], target: [12, 5.5, 0], storm: [0, 5.5, 0, 3.4] },
      { start: [0, 5.5, -12], target: [0, 5.5, 12], storm: [0, 5.5, 0, 3.4] },
      { start: [-11, 3.0, 10], target: [10, 8.2, -9], storm: [-0.5, 5.6, 0.5, 3.5] },
      { start: [11, 7.5, 10], target: [-10, 3.5, -9], storm: [0.5, 5.5, 0.5, 3.4] },
      { start: [-10, 6.0, -10], target: [10, 6.0, 10], storm: [0, 6.0, 0, 3.5] },
      { start: [12, 4.5, -8], target: [-12, 6.5, 8], storm: [0, 5.5, 0, 3.3] },
    ];

    function evaluateHazardWeight(hazardWeight: number) {
      const pilot = createDroneJepaPilotFromBinary(bytes, { hazardWeight, seed: 42 });
      let totalHits = 0;
      let totalHazardTicks = 0;
      let sumMinClearance = 0;
      let captured = 0;

      for (const sc of stormScenarios) {
        const world = new DroneWorld({
          startPos: { x: sc.start[0], y: sc.start[1], z: sc.start[2] },
          tourActive: false,
        });
        world.setTarget(sc.target[0], sc.target[1], sc.target[2], 'Storm Target');
        world.setHazards([
          {
            id: 'storm-test',
            kind: 'storm',
            label: 'Test Storm',
            x: sc.storm[0],
            y: sc.storm[1],
            z: sc.storm[2],
            vx: 0,
            vy: 0,
            vz: 0,
            radius: sc.storm[3],
            active: true,
          },
        ]);
        pilot.reset();

        let epMinClearance = Infinity;
        for (let step = 0; step < 110; step++) {
          const decision = pilot.plan(world);
          const res = world.step(decision.action);
          const cl = world.getMinHazardClearance();
          if (cl < epMinClearance) epMinClearance = cl;
          if (res.inHazard) totalHazardTicks += 1;
          if (world.getDistToTarget() < WAYPOINT_CAPTURE_RADIUS) {
            captured += 1;
            break;
          }
        }
        totalHits += world.hazardHits;
        sumMinClearance += epMinClearance;
      }

      const retrainedCount = pilot.getTelemetry().retrainedCount;
      pilot.dispose();
      return {
        totalHits,
        totalHazardTicks,
        avgMinClearance: sumMinClearance / stormScenarios.length,
        captured,
        retrainedCount,
      };
    }

    const reckless = evaluateHazardWeight(0);
    const prudent = evaluateHazardWeight(30);
    console.log(
      `[SAFETY_SHIFT] hw=0: cap=${reckless.captured}/6 hits=${reckless.totalHits} ticks=${reckless.totalHazardTicks} clr=${reckless.avgMinClearance.toFixed(2)}m | hw=30: cap=${prudent.captured}/6 hits=${prudent.totalHits} ticks=${prudent.totalHazardTicks} clr=${prudent.avgMinClearance.toFixed(2)}m`,
    );

    expect(reckless.retrainedCount).toBe(0);
    expect(prudent.retrainedCount).toBe(0);
    expect(prudent.captured).toBeGreaterThanOrEqual(5);
    expect(prudent.totalHazardTicks).toBeLessThan(reckless.totalHazardTicks);
    expect(prudent.avgMinClearance).toBeGreaterThan(reckless.avgMinClearance + 0.5);
  }, 45_000);
});
