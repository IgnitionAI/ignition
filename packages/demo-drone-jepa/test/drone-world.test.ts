import { describe, expect, it } from 'vitest';
import {
  ARENA_HALF_X,
  ARENA_HALF_Z,
  ARENA_MAX_Y,
  ARENA_MIN_Y,
  DRONE_POIS,
  DroneWorld,
  POI_TOUR_ORDER,
  WAYPOINT_CAPTURE_RADIUS,
  type DroneActionIndex,
} from '../src/sim/drone-world.js';

describe('DroneWorld 6-DoF physics & mission simulation', () => {
  it('is strictly deterministic for identical action sequences', () => {
    const a = new DroneWorld({ seed: 7, stormEnabled: true, intruderEnabled: true, windEnabled: true });
    const b = new DroneWorld({ seed: 7, stormEnabled: true, intruderEnabled: true, windEnabled: true });

    const seq: DroneActionIndex[] = [1, 4, 5, 7, 0, 2, 3, 6, 8, 9, 10, 4];
    for (const act of seq) {
      a.step(act);
      b.step(act);
    }

    expect(a.snapshot()).toEqual(b.snapshot());
  });

  it('executes 6-DoF thrust in all 3D axes with banking pitch/roll and stays within arena bounds', () => {
    const world = new DroneWorld({ startPos: { x: 0, y: 5, z: 0 }, tourActive: false });

    // North (+Z) accelerates +vz and tilts pitch forward
    for (let i = 0; i < 6; i++) world.step(1);
    expect(world.drone.z).toBeGreaterThan(1.0);
    expect(world.drone.vz).toBeGreaterThan(2.0);
    expect(Math.abs(world.drone.pitch)).toBeGreaterThan(0.05);

    // Climb (+Y) increases altitude and motor thrust
    const yBefore = world.drone.y;
    for (let i = 0; i < 6; i++) world.step(9);
    expect(world.drone.y).toBeGreaterThan(yBefore + 1.0);

    // Hover (0) damps velocity smoothly
    const speedBeforeHover = Math.hypot(world.drone.vx, world.drone.vy, world.drone.vz);
    for (let i = 0; i < 15; i++) world.step(0);
    const speedAfterHover = Math.hypot(world.drone.vx, world.drone.vy, world.drone.vz);
    expect(speedAfterHover).toBeLessThan(speedBeforeHover * 0.2);

    // Arena clamping prevents escaping bounds
    for (let i = 0; i < 80; i++) world.step(9);
    expect(world.drone.y).toBeLessThanOrEqual(ARENA_MAX_Y);
    for (let i = 0; i < 120; i++) world.step(10);
    expect(world.drone.y).toBeGreaterThanOrEqual(ARENA_MIN_Y);
    for (let i = 0; i < 120; i++) world.step(3);
    expect(world.drone.x).toBeLessThanOrEqual(ARENA_HALF_X);
    for (let i = 0; i < 120; i++) world.step(5);
    expect(world.drone.z).toBeGreaterThanOrEqual(-ARENA_HALF_Z);
  });

  it('applies lateral wind disturbance when crosswind is toggled on', () => {
    const calm = new DroneWorld({ startPos: { x: 0, y: 5, z: 0 }, tourActive: false, windEnabled: false });
    const windy = new DroneWorld({ startPos: { x: 0, y: 5, z: 0 }, tourActive: false, windEnabled: true });

    for (let i = 0; i < 12; i++) {
      calm.step(0);
      windy.step(0);
    }

    expect(Math.hypot(calm.drone.x, calm.drone.z)).toBeLessThan(0.01);
    expect(windy.drone.x).toBeGreaterThan(0.5);
    expect(windy.drone.z).toBeGreaterThan(0.2);
  });

  it('detects storm sphere penetration, intruder movement, and clearance accurately', () => {
    const world = new DroneWorld({
      startPos: { x: 0, y: 5.2, z: 0.5 },
      tourActive: false,
      stormEnabled: true,
      intruderEnabled: true,
    });

    // Drone starts right inside storm-1 (0, 5.2, 0.5, r=3.4)
    expect(world.isInHazard()).toBe(true);
    expect(world.getMinHazardClearance()).toBeLessThan(0);

    const intr = world.hazards.find((h) => h.kind === 'intruder')!;
    const intrStart = { x: intr.x, y: intr.y, z: intr.z };
    for (let i = 0; i < 10; i++) world.step(0);
    expect(Math.hypot(intr.x - intrStart.x, intr.y - intrStart.y, intr.z - intrStart.z)).toBeGreaterThan(1.0);
    expect(world.hazardHits).toBeGreaterThanOrEqual(1);
  });

  it('advances the 4-point POI inspection tour automatically on waypoint capture', () => {
    expect(DRONE_POIS).toHaveLength(4);
    expect(POI_TOUR_ORDER).toHaveLength(4);

    const firstTarget = DRONE_POIS[1]; // Tour Radio (initial tourIndex = 1)
    const world = new DroneWorld({
      startPos: { x: firstTarget.x - 0.5, y: firstTarget.y, z: firstTarget.z },
      tourActive: true,
    });

    expect(world.target.poiId).toBe('tower');
    expect(world.getDistToTarget()).toBeLessThan(WAYPOINT_CAPTURE_RADIUS);

    const res = world.stepTick(0);
    expect(res.capturedWaypoint).toBe(true);
    expect(world.waypointsReached).toBe(1);
    expect(world.target.poiId).toBe('turbine');
  });
});
