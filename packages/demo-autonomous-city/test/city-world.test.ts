import { describe, expect, it } from 'vitest';
import {
  CITY_MAP,
  computeRoute,
  getFreeParkingBays,
  getParkingBayById,
  getSpeedLimitAt,
  getZoneAt,
  isInsideAnyBuilding,
  projectToRoad,
  resolveBuildingCollision,
} from '../src/city/map.js';
import {
  CITY_ACTION_NAMES,
  CitySimulation,
  EGO_MAX_FORWARD_SPEED,
  EGO_MAX_REVERSE_SPEED,
  stepEgoKinematics,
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

  it('prefers forward continuation over immediate U-turns when heading is provided', () => {
    // Ego at (-20, -2.1) heading East (+X, heading = 0) with destination at dt_nw (-28, 28)
    // Nearest node dt_w (-28, 0) is behind the car; heading-aware A* should continue East to dt_c (0, 0) first
    const routeMidSeg = computeRoute(-20, -2.1, -28, 28, 0);
    expect(routeMidSeg.waypoints.length).toBeGreaterThan(3);
    const firstStepX = routeMidSeg.waypoints[1].x - routeMidSeg.waypoints[0].x;
    expect(firstStepX).toBeGreaterThan(0); // Continues forward East instead of reversing West to dt_w!

    // Ego right at dt_c (0, -2.1) heading East (0) with destination directly behind at dt_w (-28, 0)
    // Should turn left/right around the block rather than doing an immediate 180-degree U-turn West
    const routeAtNode = computeRoute(0, -2.1, -28, 0, 0);
    const firstTurn = routeAtNode.waypoints[1];
    const dx = firstTurn.x - routeAtNode.waypoints[0].x;
    const dz = firstTurn.z - routeAtNode.waypoints[0].z;
    const cosHeading = dx / Math.max(Math.hypot(dx, dz), 1e-4);
    expect(cosHeading).toBeGreaterThan(-0.35);
  });

  it('projects positions onto roads, roundabouts, parking lot, and sidewalks accurately', () => {
    // 1. Downtown right-hand lane facing East (+X): z = -2.1 -> signedRightLaneError ~ 0
    const dtRight = projectToRoad(-14, -2.1, 0);
    expect(dtRight.isOnRoad).toBe(true);
    expect(dtRight.isInParkingLot).toBe(false);
    expect(Math.abs(dtRight.signedRightLaneError)).toBeLessThan(0.05);
    expect(dtRight.distToCurb).toBeGreaterThan(3.5);

    // Shifted 1.2m further right (z = -3.3) -> positive signedRightLaneError ~ +1.2m
    const dtTooRight = projectToRoad(-14, -3.3, 0);
    expect(dtTooRight.isOnRoad).toBe(true);
    expect(dtTooRight.signedRightLaneError).toBeCloseTo(1.2, 2);

    // 2. Rocade right-hand lane facing North (+Z): x = 95 + 2.6 = 97.6 -> signedRightLaneError ~ 0
    const rocadeRight = projectToRoad(97.6, 20, Math.PI / 2);
    expect(rocadeRight.isOnRoad).toBe(true);
    expect(rocadeRight.isInParkingLot).toBe(false);
    expect(Math.abs(rocadeRight.signedRightLaneError)).toBeLessThan(0.05);
    expect(rocadeRight.distToCurb).toBeGreaterThan(4.0);

    // 3. East roundabout ring
    const rbRing = projectToRoad(62, -10, 0);
    expect(rbRing.isOnRoad).toBe(true);
    expect(rbRing.distToCurb).toBeGreaterThan(4.0);

    // 4. Inside South parking lot (P3 bay at x=3, z=-68)
    const inLot = projectToRoad(3, -68, Math.PI / 2);
    expect(inLot.isOnRoad).toBe(true);
    expect(inLot.isInParkingLot).toBe(true);
    expect(inLot.distToCurb).toBeGreaterThan(5.0);

    // 5. Off-road inside a downtown block
    const offRoad = projectToRoad(-16, 16, 0);
    expect(offRoad.isOnRoad).toBe(false);
    expect(offRoad.isInParkingLot).toBe(false);
    expect(offRoad.distToCurb).toBeLessThan(0);
  });

  it('keeps all non-roundabout road corridors clear of buildings and trees, and enforces one-way CCW roundabouts', () => {
    for (const seg of CITY_MAP.segments) {
      if (seg.isRoundabout) {
        expect(seg.bidirectional).toBe(false);
        continue;
      }
      const a = CITY_MAP.nodeById[seg.from];
      const b = CITY_MAP.nodeById[seg.to];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      const steps = Math.max(4, Math.ceil(len / 1.5));
      const dx = (b.x - a.x) / len;
      const dz = (b.z - a.z) / len;
      const nx = dz;
      const nz = -dx;
      const halfW = seg.width * 0.5;

      for (const bld of CITY_MAP.buildings) {
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const cx = a.x + (b.x - a.x) * t;
          const cz = a.z + (b.z - a.z) * t;
          for (const lat of [-halfW, 0, halfW]) {
            const px = cx + nx * lat;
            const pz = cz + nz * lat;
            const ddx = Math.max(Math.abs(px - bld.x) - bld.w * 0.5, 0);
            const ddz = Math.max(Math.abs(pz - bld.z) - bld.d * 0.5, 0);
            expect(
              Math.hypot(ddx, ddz),
              `Road ${seg.id} overlaps ${bld.id} at (${px.toFixed(1)}, ${pz.toFixed(1)})`,
            ).toBeGreaterThanOrEqual(0.5);
          }
        }
      }
    }
  });

  it('never schedules an illegal 180-degree U-turn when destination is behind the vehicle (downtown & Rocade)', () => {
    // 1. Mid-block downtown heading East (+X), destination directly behind (-28, 0)
    const dtRoute = computeRoute(-14, -2.1, -28, 0, 0);
    expect(dtRoute.waypoints.length).toBeGreaterThan(3);
    // Must continue East toward dt_c (0, 0) and loop around a block rather than reversing immediately
    expect(dtRoute.waypoints[1].x).toBeGreaterThan(-14);
    for (let i = 1; i < dtRoute.waypoints.length - 1; i++) {
      const a = dtRoute.waypoints[i - 1];
      const b = dtRoute.waypoints[i];
      const c = dtRoute.waypoints[i + 1];
      const d1 = Math.hypot(b.x - a.x, b.z - a.z);
      const d2 = Math.hypot(c.x - b.x, c.z - b.z);
      if (d1 > 1 && d2 > 1) {
        const cos = ((b.x - a.x) * (c.x - b.x) + (b.z - a.z) * (c.z - b.z)) / (d1 * d2);
        expect(cos).toBeGreaterThan(-0.5); // no 180-degree hairpin reversal
      }
    }

    // 2. On East Rocade heading North (+PI/2), destination behind at (95, -45)
    const rrRoute = computeRoute(97.6, 10, 95, -45, Math.PI / 2);
    expect(rrRoute.waypoints.length).toBeGreaterThan(3);
    // Must continue North toward rr_ene (95, 45) instead of U-turning on the 90 km/h Rocade
    expect(rrRoute.waypoints[1].z).toBeGreaterThan(10);
  });
});

describe('CitySimulation kinematics, 2D collisions, traffic, Auto-Park, and events', () => {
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
    // Clear traffic on the open Rocade straight to test pure longitudinal kinematics
    sim.npcCars = [];
    sim.ego.x = 97.6;
    sim.ego.z = -40;
    sim.ego.heading = Math.PI / 2;

    // Accelerate straight for 6 seconds -> exceeds 18 m/s and caps at 25 m/s in gear D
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

  it('prevents wall penetration when driving straight into a downtown building', () => {
    const sim = new CitySimulation();
    sim.npcCars = [];
    // Place ego right against downtown building b_dt_ne_2 (x=11.2, z=11.4, w=5.0, d=5.2 -> z in [8.8, 14.0])
    sim.ego.x = 11.2;
    sim.ego.z = 7.4;
    sim.ego.heading = Math.PI / 2; // Pointing straight North into the building wall
    sim.ego.speed = 12.0;

    let hitCount = 0;
    for (let i = 0; i < 60; i++) {
      sim.step(1, 1 / 30);
      // Hard invariant: ego can NEVER penetrate any building!
      expect(isInsideAnyBuilding(sim.ego.x, sim.ego.z, 0.5)).toBe(false);
      if (sim.ego.hitBuilding) hitCount += 1;
    }

    expect(hitCount).toBeGreaterThan(0);
    expect(sim.collisions).toBeGreaterThan(0);

    // Also verify resolveBuildingCollision directly from deep inside a building
    const resolved = resolveBuildingCollision(16.2, 16.2, 1.35);
    expect(resolved.hitBuilding).toBe(true);
    expect(isInsideAnyBuilding(resolved.x, resolved.z, 1.3)).toBe(false);
  });

  it('physically separates ego from NPC cars without clipping overlap', () => {
    const sim = new CitySimulation();
    // Place ego directly behind npcCars[0] along its real heading so ego overtakes into it
    const npc = sim.npcCars[0];
    npc.targetSpeed = 0;
    npc.speed = 0;
    sim.ego.x = npc.x - Math.cos(npc.heading) * 2.8;
    sim.ego.z = npc.z - Math.sin(npc.heading) * 2.8;
    sim.ego.heading = npc.heading;
    sim.ego.speed = 12;

    const initialCollisions = sim.collisions;
    let minSpeedAfterImpact = Infinity;
    for (let i = 0; i < 20; i++) {
      npc.speed = 0;
      sim.step(1, 1 / 30);
      const dist = Math.hypot(sim.ego.x - npc.x, sim.ego.z - npc.z);
      expect(dist).toBeGreaterThanOrEqual(2.55);
      if (sim.collisions > initialCollisions) {
        minSpeedAfterImpact = Math.min(minSpeedAfterImpact, sim.ego.speed);
      }
    }

    expect(sim.collisions).toBeGreaterThan(initialCollisions);
    expect(minSpeedAfterImpact).toBeLessThan(6);
  });

  it('applies speed-dependent steering damping and curb resistance off-road', () => {
    // Low-speed maneuver (Auto-Park / slow turn): nimble steering lock > 0.5 rad
    let lowPose = { x: 0, z: 0, heading: 0, speed: 0, steering: 0 };
    for (let i = 0; i < 12; i++) {
      lowPose = stepEgoKinematics({ ...lowPose, speed: 1.2 }, 0, 1 / 30);
    }
    expect(lowPose.steering).toBeGreaterThan(0.5);

    // High-speed highway cruise: tightly damped steering prevents wild U-turns
    let highPose = { x: 97.6, z: 0, heading: Math.PI / 2, speed: 22.0, steering: 0 };
    for (let i = 0; i < 20; i++) {
      highPose = stepEgoKinematics(highPose, 0, 1 / 30);
    }
    expect(Math.abs(highPose.steering)).toBeLessThan(0.05);

    // Driving onto sidewalk off-road triggers hitCurb and damps speed
    const sim = new CitySimulation();
    sim.npcCars = [];
    sim.ego.x = -14;
    sim.ego.z = 7.2; // Outside downtown avenue (halfWidth = 6m)
    sim.ego.heading = Math.PI / 2;
    sim.ego.speed = 10;
    sim.step(1, 1 / 30);
    expect(sim.ego.hitCurb).toBe(true);
    expect(sim.ego.speed).toBeLessThan(7.5);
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
