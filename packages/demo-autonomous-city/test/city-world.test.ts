import { describe, expect, it } from 'vitest';
import {
  CITY_MAP,
  computeRoute,
  getFreeParkingBays,
  getParkingBayById,
  getSpeedLimitAt,
  getZoneAt,
} from '../src/city/map.js';
import {
  CITY_ACTION_NAMES,
  CitySimulation,
  EGO_MAX_FORWARD_SPEED,
  EGO_MAX_REVERSE_SPEED,
} from '../src/city/simulation.js';

describe('demo-autonomous-city map & A* router', () => {
  it('classifies all 4 urban zones and speed limits accurately', () => {
    expect(getZoneAt(0, 0)).toBe('downtown');
    expect(getSpeedLimitAt(0, 0)).toBe(35);

    expect(getZoneAt(95, 0)).toBe('ring_road');
    expect(getZoneAt(0, 95)).toBe('ring_road');
    expect(getSpeedLimitAt(95, 0)).toBe(90);

    expect(getZoneAt(-16, 54)).toBe('residential_school');
    expect(getSpeedLimitAt(-16, 54)).toBe(30);

    expect(getZoneAt(0, -50)).toBe('commercial_parking');
    expect(getSpeedLimitAt(0, -50)).toBe(30);
    // Inside parking lot is 20 km/h
    expect(getSpeedLimitAt(0, -64)).toBe(20);
  });

  it('defines 8 parking bays (3 occupied, 5 free), 4 traffic lights, 2 roundabouts, and 5 POIs', () => {
    expect(CITY_MAP.parkingBays).toHaveLength(8);
    const freeBays = getFreeParkingBays();
    const occupiedBays = CITY_MAP.parkingBays.filter((b) => b.occupied);
    expect(freeBays).toHaveLength(5);
    expect(occupiedBays).toHaveLength(3);
    expect(freeBays.map((b) => b.id)).toEqual(['P1', 'P2', 'P3', 'P4', 'P5']);

    for (const bay of freeBays) {
      expect(getZoneAt(bay.x, bay.z)).toBe('commercial_parking');
      expect(Number.isFinite(bay.heading)).toBe(true);
    }

    expect(CITY_MAP.trafficLightPositions).toHaveLength(4);
    expect(CITY_MAP.roundabouts).toHaveLength(2);
    expect(CITY_MAP.pois).toHaveLength(5);
    expect(CITY_MAP.crosswalks.some((c) => c.isSchoolZone)).toBe(true);
    expect(CITY_MAP.buildings.some((b) => b.kind === 'school')).toBe(true);
    expect(CITY_MAP.buildings.some((b) => b.kind === 'mall')).toBe(true);
  });

  it('computes valid A* routes across all 4 zones', () => {
    const pairs: Array<[[number, number], [number, number], string[]]> = [
      [[-28, 0], [95, 0], ['downtown', 'ring_road']],
      [[0, 0], [-16, 54], ['downtown', 'residential_school']],
      [[-16, 54], [0, -62], ['residential_school', 'commercial_parking']],
      [[95, 0], [24, 72], ['ring_road', 'residential_school']],
    ];

    for (const [[fx, fz], [tx, tz], expectedZones] of pairs) {
      const route = computeRoute(fx, fz, tx, tz);
      expect(route.waypoints.length).toBeGreaterThanOrEqual(4);
      expect(route.totalDistanceM).toBeGreaterThan(20);
      expect(route.etaSeconds).toBeGreaterThan(1);

      const last = route.waypoints[route.waypoints.length - 1];
      expect(Math.hypot(last.x - tx, last.z - tz)).toBeLessThan(1.0);

      const zonesVisited = new Set(route.waypoints.map((w) => w.zone));
      for (const z of expectedZones) {
        expect(zonesVisited.has(z as never)).toBe(true);
      }

      // Check step continuity between consecutive waypoints
      for (let i = 1; i < route.waypoints.length; i++) {
        const a = route.waypoints[i - 1];
        const b = route.waypoints[i];
        expect(Math.hypot(b.x - a.x, b.z - a.z)).toBeLessThan(25);
      }
    }
  });
});

describe('CitySimulation kinematics, traffic, Auto-Park, and events', () => {
  it('supports all 6 discrete actions including forward up to 25 m/s and reverse down to -4 m/s', () => {
    expect(CITY_ACTION_NAMES).toEqual([
      'left_accel',
      'straight_accel',
      'right_accel',
      'brake',
      'reverse_left',
      'reverse_right',
    ]);

    const sim = new CitySimulation();

    // Accelerate straight for 6 seconds -> approaches 25 m/s in gear D
    for (let i = 0; i < 180; i++) {
      sim.step(1, 1 / 30);
    }
    expect(sim.ego.gear).toBe('D');
    expect(sim.ego.speed).toBeGreaterThan(18);
    expect(sim.ego.speed).toBeLessThanOrEqual(EGO_MAX_FORWARD_SPEED);

    // Brake to full stop
    for (let i = 0; i < 120; i++) {
      sim.step(3, 1 / 30);
    }
    expect(sim.ego.speed).toBeCloseTo(0, 2);

    // Reverse left -> negative speed capped at -4 m/s and gear R
    const headingBefore = sim.ego.heading;
    for (let i = 0; i < 90; i++) {
      sim.step(4, 1 / 30);
    }
    expect(sim.ego.gear).toBe('R');
    expect(sim.ego.speed).toBeLessThan(-2.5);
    expect(sim.ego.speed).toBeGreaterThanOrEqual(EGO_MAX_REVERSE_SPEED);
    expect(sim.ego.heading).not.toBeCloseTo(headingBefore, 2);
  });

  it('cycles traffic lights and animates NPC cars, pedestrians, and cyclists', () => {
    const sim = new CitySimulation();
    const initialSnap = sim.getSnapshot();
    expect(initialSnap.npcCars.length).toBeGreaterThanOrEqual(12);
    expect(initialSnap.pedestrians.length).toBeGreaterThanOrEqual(16);
    expect(initialSnap.cyclists.length).toBeGreaterThanOrEqual(6);
    expect(initialSnap.trafficLights).toHaveLength(4);

    const seenPhases = new Set<string>();
    for (let i = 0; i < 450; i++) {
      sim.step(3, 1 / 30); // 15 seconds total
      for (const light of sim.trafficLights) {
        seenPhases.add(light.state);
      }
    }
    expect(seenPhases.has('green')).toBe(true);
    expect(seenPhases.has('amber')).toBe(true);
    expect(seenPhases.has('red')).toBe(true);

    const afterSnap = sim.getSnapshot();
    const npcMoved = afterSnap.npcCars.some(
      (c, idx) => Math.hypot(c.x - initialSnap.npcCars[idx].x, c.z - initialSnap.npcCars[idx].z) > 5,
    );
    const pedMoved = afterSnap.pedestrians.some(
      (p, idx) =>
        Math.hypot(p.x - initialSnap.pedestrians[idx].x, p.z - initialSnap.pedestrians[idx].z) > 1,
    );
    const cycMoved = afterSnap.cyclists.some(
      (c, idx) => Math.hypot(c.x - initialSnap.cyclists[idx].x, c.z - initialSnap.cyclists[idx].z) > 5,
    );
    expect(npcMoved).toBe(true);
    expect(pedMoved).toBe(true);
    expect(cycMoved).toBe(true);
  });

  it('supports destination switching, POI routing, and Auto-Park completion', () => {
    const sim = new CitySimulation();
    const schoolRoute = sim.setDestinationPoi('school');
    expect(schoolRoute.waypoints.length).toBeGreaterThan(2);
    expect(sim.mode).toBe('navigate');
    expect(sim.destination.label).toBe('École Nord');

    const bay = sim.startAutoPark('P3', { teleportToLot: true });
    expect(bay.id).toBe('P3');
    expect(sim.mode).toBe('autopark');
    expect(sim.targetBayId).toBe('P3');

    // Place ego cleanly inside P3 bay aligned with bay heading and brake -> transitions to 'parked'
    const target = getParkingBayById('P3')!;
    sim.ego.x = target.x;
    sim.ego.z = target.z;
    sim.ego.heading = target.heading;
    sim.ego.speed = 0.2;
    sim.step(3, 1 / 30);
    expect(sim.mode).toBe('parked');
    expect(sim.ego.gear).toBe('P');
    expect(sim.ego.speed).toBe(0);
  });

  it('triggers all 4 spectator hazard events and returns serializable snapshots', () => {
    const sim = new CitySimulation();

    const jaywalk = sim.triggerEvent('pedestrian_jaywalk');
    expect(jaywalk.kind).toBe('pedestrian_jaywalk');
    expect(sim.pedestrians.some((p) => p.jaywalking)).toBe(true);

    const red = sim.triggerEvent('red_light');
    expect(red.kind).toBe('red_light');
    expect(sim.trafficLights.some((t) => t.state === 'red' && t.forcedRedTimer > 0)).toBe(true);

    const hardBrake = sim.triggerEvent('hard_brake');
    expect(hardBrake.kind).toBe('hard_brake');
    expect(sim.npcCars.some((c) => c.braking && c.hardBrakeTimer > 0)).toBe(true);

    const roadblock = sim.triggerEvent('roadblock');
    expect(roadblock.kind).toBe('roadblock');
    expect(sim.roadblocks.length).toBe(1);

    const snap = sim.getSnapshot();
    expect(() => JSON.stringify(snap)).not.toThrow();
    expect(snap.injectedEvent?.kind).toBe('roadblock');
  });
});
