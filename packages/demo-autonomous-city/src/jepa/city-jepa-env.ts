import type { TrainingEnv, WorldSpec } from '@ignitionai/core';
import {
  CITY_MAP,
  getFreeParkingBays,
  getParkingBayById,
  isInsideAnyBuilding,
  projectToRoad,
  type ParkingBay,
} from '../city/map.js';
import {
  CITY_ACTION_NAMES,
  CitySimulation,
  EGO_MAX_FORWARD_SPEED,
  normalizeAngle,
  stepEgoKinematics,
  type CityActionIndex,
  type CitySnapshot,
  type EgoKinematicsPose,
  type EventKind,
} from '../city/simulation.js';

export const CITY_OBS_DIM = 26;
export const CITY_DT = 1 / 30;
export const CITY_ACTION_REPEAT = 3;
export const CITY_PLANNING_HORIZON_SEC = 1.0;

export type CitySimLike = Pick<
  CitySimulation,
  | 'ego'
  | 'route'
  | 'waypointIndex'
  | 'destination'
  | 'mode'
  | 'targetBayId'
  | 'npcCars'
  | 'pedestrians'
  | 'cyclists'
  | 'trafficLights'
  | 'roadblocks'
  | 'injectedEvent'
>;

export type TrainingScenario =
  | 'downtown'
  | 'ring_road'
  | 'school'
  | 'hazard_pedestrian'
  | 'hazard_red_light'
  | 'hazard_hard_brake'
  | 'hazard_roadblock'
  | 'autopark';

export interface CityTargetPose {
  x: number;
  z: number;
  heading: number;
  speedLimitMs: number;
  isFinalParkingBay: boolean;
  bay: ParkingBay | null;
  /** Maximum upcoming corner turn angle (rad) within ~14m ahead along the route */
  upcomingTurnRad: number;
}

export interface ArcPoint {
  x: number;
  z: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Computes the right-hand lane center point for a route waypoint given its segment direction.
 */
function offsetWaypointToRightLane(
  wpX: number,
  wpZ: number,
  dirX: number,
  dirZ: number,
  zone: string,
): { x: number; z: number } {
  if (zone === 'commercial_parking') {
    return { x: wpX, z: wpZ };
  }
  const laneOffset = zone === 'ring_road' ? 2.6 : 2.1;
  // Right-hand normal for (dirX, dirZ) with +X East, +Z North is (dirZ, -dirX)
  const ox = wpX + dirZ * laneOffset;
  const oz = wpZ - dirX * laneOffset;
  if (isInsideAnyBuilding(ox, oz, 0.8)) {
    return { x: wpX, z: wpZ };
  }
  return { x: ox, z: oz };
}

/**
 * Resolves the active pure-pursuit right-hand lane lookahead target (8-12m ahead)
 * or final parking bay pose for the ego vehicle.
 */
export function resolveActiveTarget(sim: CitySimLike): CityTargetPose {
  const { ego } = sim;

  if (sim.mode === 'autopark' && sim.targetBayId) {
    const bay = getParkingBayById(sim.targetBayId) ?? null;
    if (bay) {
      const distToBay = Math.hypot(bay.x - ego.x, bay.z - ego.z);
      if (distToBay <= 14.0) {
        return {
          x: bay.x,
          z: bay.z,
          heading: bay.heading,
          speedLimitMs: 0,
          isFinalParkingBay: true,
          bay,
          upcomingTurnRad: 0,
        };
      }
    }
  }

  const waypoints = sim.route.waypoints;
  if (waypoints.length === 0) {
    const dx = sim.destination.x - ego.x;
    const dz = sim.destination.z - ego.z;
    const dist = Math.hypot(dx, dz);
    return {
      x: sim.destination.x,
      z: sim.destination.z,
      heading: dist > 0.25 ? Math.atan2(dz, dx) : ego.heading,
      speedLimitMs: ego.speedLimitKmh / 3.6,
      isFinalParkingBay: false,
      bay: sim.targetBayId ? (getParkingBayById(sim.targetBayId) ?? null) : null,
      upcomingTurnRad: 0,
    };
  }

  const wpIdx = Math.min(sim.waypointIndex, waypoints.length - 1);
  const activeWp = waypoints[wpIdx];

  // Helper to get segment unit direction arriving at waypoint index k
  const getSegmentDir = (k: number): { dx: number; dz: number } => {
    let sx = 0;
    let sz = 0;
    if (k > 0) {
      sx = waypoints[k].x - waypoints[k - 1].x;
      sz = waypoints[k].z - waypoints[k - 1].z;
    } else if (k + 1 < waypoints.length) {
      sx = waypoints[k + 1].x - waypoints[k].x;
      sz = waypoints[k + 1].z - waypoints[k].z;
    } else {
      sx = waypoints[k].x - ego.x;
      sz = waypoints[k].z - ego.z;
    }
    const len = Math.hypot(sx, sz);
    if (len < 1e-4) {
      return { dx: Math.cos(ego.heading), dz: Math.sin(ego.heading) };
    }
    return { dx: sx / len, dz: sz / len };
  };

  // Pure-pursuit lookahead: 8m at low speed, up to 12m at highway speed
  const lookaheadM = clamp(8.0 + Math.max(0, ego.speed) * 0.22, 8.0, 12.0);

  // Build right-lane polyline starting from the closest point on the current active segment
  const currDir = getSegmentDir(wpIdx);
  const currLaneEnd = offsetWaypointToRightLane(
    activeWp.x,
    activeWp.z,
    currDir.dx,
    currDir.dz,
    activeWp.zone,
  );

  let startPt = currLaneEnd;
  let segStartIdx = wpIdx;

  if (wpIdx > 0) {
    const prevWp = waypoints[wpIdx - 1];
    const prevLane = offsetWaypointToRightLane(
      prevWp.x,
      prevWp.z,
      currDir.dx,
      currDir.dz,
      activeWp.zone,
    );
    const abX = currLaneEnd.x - prevLane.x;
    const abZ = currLaneEnd.z - prevLane.z;
    const abLenSq = abX * abX + abZ * abZ;
    if (abLenSq > 1e-4) {
      const t = clamp(((ego.x - prevLane.x) * abX + (ego.z - prevLane.z) * abZ) / abLenSq, 0, 1);
      startPt = { x: prevLane.x + abX * t, z: prevLane.z + abZ * t };
    }
  } else {
    // Before reaching wp 0, walk from ego projection onto first segment if ahead
    startPt = { x: ego.x, z: ego.z };
    segStartIdx = 0;
  }

  let targetX = currLaneEnd.x;
  let targetZ = currLaneEnd.z;
  let remaining = lookaheadM;
  let cursorX = startPt.x;
  let cursorZ = startPt.z;
  let prevDirX = currDir.dx;
  let prevDirZ = currDir.dz;
  let upcomingTurnRad = 0;
  let distWalkedForTurn = 0;

  const turnLookaheadM = Math.max(16.0, Math.abs(ego.speed) * 1.9);

  // Walk along right-hand lane vertices from segStartIdx forward
  for (let k = segStartIdx; k < waypoints.length; k++) {
    const wp = waypoints[k];
    const segDir = getSegmentDir(k);
    const lanePt = offsetWaypointToRightLane(wp.x, wp.z, segDir.dx, segDir.dz, wp.zone);

    const stepDx = lanePt.x - cursorX;
    const stepDz = lanePt.z - cursorZ;
    const stepLen = Math.hypot(stepDx, stepDz);

    // Measure upcoming corner angle within speed-scaled lookahead (up to ~42m on Rocade)
    if (k > segStartIdx) {
      const dot = clamp(prevDirX * segDir.dx + prevDirZ * segDir.dz, -1, 1);
      const turnAngle = Math.acos(dot);
      if (distWalkedForTurn < turnLookaheadM && turnAngle > upcomingTurnRad) {
        upcomingTurnRad = turnAngle;
      }
      // Anti-corner-cutting guard: if a sharp turn (> ~30 deg) begins at cursor
      // and ego is still > 4.5m from the corner entry, hold target at the corner entry
      // so the car stays in its right lane until entering the intersection.
      if (turnAngle > 0.52) {
        const distToCorner = Math.hypot(cursorX - ego.x, cursorZ - ego.z);
        if (distToCorner > 4.5 && remaining > 0) {
          targetX = cursorX;
          targetZ = cursorZ;
          remaining = 0;
        }
      }
    }

    if (remaining > 0) {
      if (stepLen >= remaining && stepLen > 1e-4) {
        const frac = remaining / stepLen;
        targetX = cursorX + stepDx * frac;
        targetZ = cursorZ + stepDz * frac;
        remaining = 0;
      } else {
        remaining -= stepLen;
        targetX = lanePt.x;
        targetZ = lanePt.z;
      }
    }

    distWalkedForTurn += stepLen;
    cursorX = lanePt.x;
    cursorZ = lanePt.z;
    prevDirX = segDir.dx;
    prevDirZ = segDir.dz;

    if (remaining <= 0 && distWalkedForTurn >= turnLookaheadM) break;
  }

  const dx = targetX - ego.x;
  const dz = targetZ - ego.z;
  const dist = Math.hypot(dx, dz);
  const targetHeading = dist > 0.25 ? Math.atan2(dz, dx) : ego.heading;

  return {
    x: targetX,
    z: targetZ,
    heading: targetHeading,
    speedLimitMs: activeWp.speedLimitKmh / 3.6,
    isFinalParkingBay: false,
    bay: sim.targetBayId ? (getParkingBayById(sim.targetBayId) ?? null) : null,
    upcomingTurnRad,
  };
}

/**
 * Computes red/amber traffic light proximity in [0, 1] ahead of ego.
 */
export function computeRedLightProximity(sim: CitySimLike): number {
  const { ego } = sim;
  const fwdX = Math.cos(ego.heading);
  const fwdZ = Math.sin(ego.heading);
  let maxProx = 0;

  for (const light of sim.trafficLights) {
    if (light.state !== 'red' && light.state !== 'amber') continue;
    const dx = light.x - ego.x;
    const dz = light.z - ego.z;
    const relFwd = dx * fwdX + dz * fwdZ;
    const relLat = -dx * fwdZ + dz * fwdX;
    if (relFwd > 2.0 && relFwd < 28.0 && Math.abs(relLat) < 6.5) {
      const weight = light.state === 'red' ? 1.0 : 0.65;
      const prox = clamp(1 - (relFwd - 2.0) / 26.0, 0, 1) * weight;
      if (prox > maxProx) maxProx = prox;
    }
  }
  return maxProx;
}

/**
 * Encodes a CitySimulation or CitySnapshot into the structured 26D observation vector:
 * - ego [0, 6]: [speedNorm, cos(roadHeadingErr), sin(roadHeadingErr), speedLimitNorm, redLightProximity, curbClearanceNorm]
 * - route_ahead [6, 4]: [relGoalFwd, relGoalLat, signedRightLaneErrorNorm, parkingModeFlag]
 * - vehicles [10, 8] (entity_set 2x4): [relFwd, relLat, relSpeed, present]
 * - vulnerable_users [18, 8] (entity_set 2x4): [relFwd, relLat, relSpeed, present]
 */
export function encodeCityObservation(sim: CitySimLike): number[] {
  const obs = new Array<number>(CITY_OBS_DIM).fill(0);
  const { ego } = sim;
  const fwdX = Math.cos(ego.heading);
  const fwdZ = Math.sin(ego.heading);
  const leftX = -fwdZ;
  const leftZ = fwdX;

  const target = resolveActiveTarget(sim);
  const proj = projectToRoad(ego.x, ego.z, ego.heading);
  const goalDx = target.x - ego.x;
  const goalDz = target.z - ego.z;
  const goalRelFwd = goalDx * fwdX + goalDz * fwdZ;
  const goalRelLat = goalDx * leftX + goalDz * leftZ;

  // Road heading alignment on streets; parking bay alignment inside final bay approach
  const roadHeadingErr = target.isFinalParkingBay
    ? normalizeAngle(target.heading - ego.heading)
    : normalizeAngle(proj.roadHeading - ego.heading);
  const speedLimitNorm = clamp((ego.speedLimitKmh / 3.6) / EGO_MAX_FORWARD_SPEED, 0, 1);
  const redLightProx = computeRedLightProximity(sim);
  const curbClearanceNorm = clamp(proj.distToCurb / 4.0, -1, 1);
  const signedRightLaneErrorNorm =
    proj.isInParkingLot || target.isFinalParkingBay
      ? 0
      : clamp(proj.signedRightLaneError / 4.0, -1, 1);

  // Group 0: ego [0, 6]
  obs[0] = clamp(ego.speed / EGO_MAX_FORWARD_SPEED, -1, 1);
  obs[1] = Math.cos(roadHeadingErr);
  obs[2] = Math.sin(roadHeadingErr);
  obs[3] = speedLimitNorm;
  obs[4] = redLightProx;
  obs[5] = curbClearanceNorm;

  // Group 1: route_ahead [6, 4]
  obs[6] = clamp(goalRelFwd / 35.0, -1, 1);
  obs[7] = clamp(goalRelLat / 20.0, -1, 1);
  obs[8] = signedRightLaneErrorNorm;
  obs[9] = sim.mode === 'autopark' ? 1 : sim.mode === 'parked' ? 0.5 : 0;

  // Group 2: vehicles [10, 8] — 2 nearest NPC cars or roadblocks
  const vehicleCandidates: Array<{ dist: number; relFwd: number; relLat: number; relSpeed: number }> = [];
  for (const car of sim.npcCars) {
    const dx = car.x - ego.x;
    const dz = car.z - ego.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 45) continue;
    const relFwd = dx * fwdX + dz * fwdZ;
    const relLat = dx * leftX + dz * leftZ;
    const carVelAlongEgo =
      car.speed * (Math.cos(car.heading) * fwdX + Math.sin(car.heading) * fwdZ);
    vehicleCandidates.push({
      dist,
      relFwd,
      relLat,
      relSpeed: carVelAlongEgo - ego.speed,
    });
  }
  for (const rb of sim.roadblocks) {
    const dx = rb.x - ego.x;
    const dz = rb.z - ego.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 45) continue;
    const relFwd = dx * fwdX + dz * fwdZ;
    const relLat = dx * leftX + dz * leftZ;
    vehicleCandidates.push({
      dist,
      relFwd,
      relLat,
      relSpeed: -ego.speed,
    });
  }
  vehicleCandidates.sort((a, b) => a.dist - b.dist);

  for (let i = 0; i < 2; i++) {
    const base = 10 + i * 4;
    const v = vehicleCandidates[i];
    if (v) {
      obs[base] = clamp(v.relFwd / 35.0, -1, 1);
      obs[base + 1] = clamp(v.relLat / 20.0, -1, 1);
      obs[base + 2] = clamp(v.relSpeed / EGO_MAX_FORWARD_SPEED, -1, 1);
      obs[base + 3] = 1;
    }
  }

  // Group 3: vulnerable_users [18, 8] — 2 nearest pedestrians or cyclists
  const vulnerableCandidates: Array<{ dist: number; relFwd: number; relLat: number; relSpeed: number }> = [];
  for (const ped of sim.pedestrians) {
    const dx = ped.x - ego.x;
    const dz = ped.z - ego.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 35) continue;
    const relFwd = dx * fwdX + dz * fwdZ;
    const relLat = dx * leftX + dz * leftZ;
    const velAlongEgo =
      ped.speed * (Math.cos(ped.heading) * fwdX + Math.sin(ped.heading) * fwdZ);
    vulnerableCandidates.push({
      dist,
      relFwd,
      relLat,
      relSpeed: velAlongEgo - ego.speed,
    });
  }
  for (const cyc of sim.cyclists) {
    const dx = cyc.x - ego.x;
    const dz = cyc.z - ego.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 35) continue;
    const relFwd = dx * fwdX + dz * fwdZ;
    const relLat = dx * leftX + dz * leftZ;
    const velAlongEgo =
      cyc.speed * (Math.cos(cyc.heading) * fwdX + Math.sin(cyc.heading) * fwdZ);
    vulnerableCandidates.push({
      dist,
      relFwd,
      relLat,
      relSpeed: velAlongEgo - ego.speed,
    });
  }
  vulnerableCandidates.sort((a, b) => a.dist - b.dist);

  for (let i = 0; i < 2; i++) {
    const base = 18 + i * 4;
    const u = vulnerableCandidates[i];
    if (u) {
      obs[base] = clamp(u.relFwd / 30.0, -1, 1);
      obs[base + 1] = clamp(u.relLat / 15.0, -1, 1);
      obs[base + 2] = clamp(u.relSpeed / 15.0, -1, 1);
      obs[base + 3] = 1;
    }
  }

  return obs;
}

/**
 * Dynamically builds the 26D target observation for latent goal-reaching energy:
 * - Navigation mode: cruising smoothly centered in the right-hand lane, aligned with the road.
 * - Auto-Park mode: stopped (speed=0) at the selected parking bay pose (bayX, bayZ, bayHeading).
 */
export function buildCityGoalObservation(sim: CitySimLike): number[] {
  const goal = new Array<number>(CITY_OBS_DIM).fill(0);
  const target = resolveActiveTarget(sim);
  const speedLimitNorm = clamp((sim.ego.speedLimitKmh / 3.6) / EGO_MAX_FORWARD_SPEED, 0, 1);

  if (sim.mode === 'autopark' && target.isFinalParkingBay) {
    // Goal: parked cleanly inside bay with speed = 0 and headingErr = 0
    goal[0] = 0;
    goal[1] = 1; // cos(0)
    goal[2] = 0; // sin(0)
    goal[3] = speedLimitNorm;
    goal[4] = 0; // no red light
    goal[5] = 0.5; // inside parking lot apron
    goal[6] = 0; // relGoalFwd = 0
    goal[7] = 0; // relGoalLat = 0
    goal[8] = 0; // signedRightLaneErrorNorm = 0
    goal[9] = 1; // parkingModeFlag = 1
    return goal;
  }

  // Navigation mode: centered in right-hand lane, aligned with road, healthy curb clearance
  goal[0] = clamp(speedLimitNorm * 0.85, 0.15, 0.95);
  goal[1] = 1; // cos(0) aligned with roadHeading
  goal[2] = 0; // sin(0)
  goal[3] = speedLimitNorm;
  goal[4] = 0; // clear of red lights
  goal[5] = 0.7; // healthy curb clearance (~2.8m inside drivable road)
  goal[6] = 0.28; // smooth forward lookahead progress
  goal[7] = 0; // zero lateral offset to right-lane lookahead
  goal[8] = 0; // signedRightLaneError = 0 (centered in right-hand lane)
  goal[9] = sim.mode === 'autopark' ? 1 : 0;
  return goal;
}

/**
 * Pure kinematic forward-rollout helper for 3D Perception visualization.
 * Projects candidate action sequences from a CitySnapshot or EgoKinematicsPose
 * into world-space { x, z } polylines.
 */
export function rolloutCandidateArcs(
  simSnapshot: CitySnapshot | EgoKinematicsPose,
  sequences: number[][],
  dt = CITY_DT,
  actionRepeat = CITY_ACTION_REPEAT,
): ArcPoint[][] {
  const startPose: EgoKinematicsPose =
    'ego' in simSnapshot
      ? {
          x: simSnapshot.ego.x,
          z: simSnapshot.ego.z,
          heading: simSnapshot.ego.heading,
          speed: simSnapshot.ego.speed,
          steering: simSnapshot.ego.steering,
        }
      : { ...simSnapshot };

  return sequences.map((seq) => {
    const arc: ArcPoint[] = [{ x: startPose.x, z: startPose.z }];
    let pose = { ...startPose };
    for (let t = 0; t < seq.length; t++) {
      const action = seq[t];
      for (let r = 0; r < actionRepeat; r++) {
        pose = stepEgoKinematics(pose, action, dt);
      }
      arc.push({ x: pose.x, z: pose.z });
    }
    return arc;
  });
}

/**
 * Detects an immediate urban hazard ahead of ego and returns a concise alert string.
 */
export function detectHazardAlert(
  sim: CitySimLike,
  safetyMarginScale = 1.0,
): string | null {
  const { ego } = sim;
  const fwdX = Math.cos(ego.heading);
  const fwdZ = Math.sin(ego.heading);
  const leftX = -fwdZ;
  const leftZ = fwdX;
  const speed = Math.max(0, ego.speed);
  const stoppingDist = Math.max(3.8, (speed * speed) / 14 + 3.2) * safetyMarginScale;

  // 1. Pedestrians / cyclists in forward corridor
  for (const ped of sim.pedestrians) {
    const dx = ped.x - ego.x;
    const dz = ped.z - ego.z;
    const relFwd = dx * fwdX + dz * fwdZ;
    const relLat = dx * leftX + dz * leftZ;
    if (relFwd > 0.3 && relFwd < stoppingDist + 2.5 && Math.abs(relLat) < 2.1 * safetyMarginScale) {
      return ped.jaywalking
        ? 'Piéton surgit — freinage JEPA'
        : 'Piéton sur passage — ralentissement';
    }
  }
  for (const cyc of sim.cyclists) {
    const dx = cyc.x - ego.x;
    const dz = cyc.z - ego.z;
    const relFwd = dx * fwdX + dz * fwdZ;
    const relLat = dx * leftX + dz * leftZ;
    if (relFwd > 0.3 && relFwd < stoppingDist + 2.0 && Math.abs(relLat) < 2.0 * safetyMarginScale) {
      return 'Cycliste proche — marge de sécurité';
    }
  }

  // 2. Red traffic light ahead
  const redProx = computeRedLightProximity(sim);
  if (redProx > 0.42 && sim.mode === 'navigate') {
    return 'Feu rouge — arrêt anticipé';
  }

  // 3. Roadblocks ahead
  for (const rb of sim.roadblocks) {
    const dx = rb.x - ego.x;
    const dz = rb.z - ego.z;
    const relFwd = dx * fwdX + dz * fwdZ;
    const relLat = dx * leftX + dz * leftZ;
    if (relFwd > 0.5 && relFwd < stoppingDist + 4.0 && Math.abs(relLat) < 3.0 * safetyMarginScale) {
      return 'Travaux sur la voie — contournement';
    }
  }

  // 4. Slow / hard-braking NPC vehicle directly ahead
  for (const car of sim.npcCars) {
    const dx = car.x - ego.x;
    const dz = car.z - ego.z;
    const relFwd = dx * fwdX + dz * fwdZ;
    const relLat = dx * leftX + dz * leftZ;
    if (relFwd > 0.5 && relFwd < stoppingDist + 2.5 && Math.abs(relLat) < 2.5) {
      if (car.braking || car.speed < speed - 2.0 || relFwd < 7.0) {
        return car.braking
          ? 'Freinage brusque devant — ralentissement'
          : 'Trafic dense — distance maintenue';
      }
    }
  }

  return null;
}

/**
 * Reference urban & Auto-Park policy used for diverse offline JEPA trajectory collection.
 */
export function referenceCityPolicy(
  sim: CitySimLike,
  safetyMarginScale = 1.0,
): CityActionIndex {
  const { ego } = sim;
  if (sim.mode === 'parked') return 3;

  const fwdX = Math.cos(ego.heading);
  const fwdZ = Math.sin(ego.heading);
  const leftX = -fwdZ;
  const leftZ = fwdX;
  const target = resolveActiveTarget(sim);

  // Auto-Park final maneuver (inside the shopping center parking lot)
  if (sim.mode === 'autopark' && target.isFinalParkingBay && target.bay) {
    const bay = target.bay;
    const dxBay = ego.x - bay.x;
    const dzBay = ego.z - bay.z; // > 0 means still North of bay center (toward aisle)
    const headingErr = normalizeAngle(bay.heading - ego.heading); // bay.heading = +PI/2 (nose North)
    const absHeadingErr = Math.abs(headingErr);

    // 1. Already squarely centered and straight inside the bay -> brake to trigger 'parked'
    if (Math.abs(dxBay) < 0.5 && Math.abs(dzBay) < 0.6 && absHeadingErr < 0.13) {
      return 3;
    }

    // 2. If overshot too far South past bay center, pull forward gently while correcting heading
    if (dzBay < -0.55) {
      if (ego.speed > 1.8) return 3;
      if (headingErr > 0.08) return 0; // turn nose left (+heading)
      if (headingErr < -0.08) return 2; // turn nose right (-heading)
      return 1;
    }

    // 3. Reverse into the bay:
    //    When reversing (speed < 0), yawRate = (speed / L) * tan(steering):
    //    - action 5 (reverse_right, steer < 0) => yawRate > 0 (increases heading toward +PI/2, swings tail South-West)
    //    - action 4 (reverse_left,  steer > 0) => yawRate < 0 (decreases heading away from +PI/2, swings tail South-East)
    if (Math.abs(ego.speed) > 2.2) return 3;

    // Desired heading while backing in: tilt slightly toward bay.x to eliminate lateral offset dxBay
    const lateralCorrectionRad = clamp(dxBay * 0.25, -0.35, 0.35);
    const desiredHeading = normalizeAngle(bay.heading - lateralCorrectionRad);
    const errToDesired = normalizeAngle(desiredHeading - ego.heading);

    if (errToDesired > 0.04) {
      return 5; // reverse_right increases heading
    }
    if (errToDesired < -0.04) {
      return 4; // reverse_left decreases heading
    }
    return dxBay >= 0 ? 5 : 4;
  }

  // Safety checks for navigation mode
  const speed = Math.max(0, ego.speed);
  const stopDist = Math.max(3.8, (speed * speed) / 14 + 3.0) * safetyMarginScale;

  // Vulnerable users ahead -> brake immediately
  for (const ped of sim.pedestrians) {
    const dx = ped.x - ego.x;
    const dz = ped.z - ego.z;
    const relFwd = dx * fwdX + dz * fwdZ;
    const relLat = dx * leftX + dz * leftZ;
    if (relFwd > 0.2 && relFwd < stopDist + 2.5 && Math.abs(relLat) < 2.1 * safetyMarginScale) {
      return 3;
    }
  }
  for (const cyc of sim.cyclists) {
    const dx = cyc.x - ego.x;
    const dz = cyc.z - ego.z;
    const relFwd = dx * fwdX + dz * fwdZ;
    const relLat = dx * leftX + dz * leftZ;
    if (relFwd > 0.2 && relFwd < stopDist + 2.0 && Math.abs(relLat) < 2.0 * safetyMarginScale) {
      return 3;
    }
  }

  // Red light ahead -> brake smoothly
  const redProx = computeRedLightProximity(sim);
  if (redProx > 0.45 && speed > 0.5) {
    return 3;
  }

  // Roadblock ahead -> steer around if possible, else brake
  for (const rb of sim.roadblocks) {
    const dx = rb.x - ego.x;
    const dz = rb.z - ego.z;
    const relFwd = dx * fwdX + dz * fwdZ;
    const relLat = dx * leftX + dz * leftZ;
    if (relFwd > 0.5 && relFwd < stopDist + 3.0 && Math.abs(relLat) < 2.6) {
      if (relFwd < 4.5 && speed > 4.0) return 3;
      return relLat >= 0 ? 2 : 0;
    }
  }

  // Slow / braking NPC vehicle ahead -> brake
  for (const car of sim.npcCars) {
    const dx = car.x - ego.x;
    const dz = car.z - ego.z;
    const relFwd = dx * fwdX + dz * fwdZ;
    const relLat = dx * leftX + dz * leftZ;
    if (relFwd > 0.5 && relFwd < stopDist + 2.0 && Math.abs(relLat) < 2.4) {
      if (car.braking || car.speed < speed - 1.5 || relFwd < 6.5) {
        return 3;
      }
    }
  }

  // Speed limit compliance + smooth curve deceleration for Rocade bends & 90-degree city turns
  const headingErr = normalizeAngle(target.heading - ego.heading);
  const absHeadingErr = Math.abs(headingErr);
  let targetSpeedMs = Math.max(4.5, target.speedLimitMs * 0.92);
  if (target.upcomingTurnRad > 0.22) {
    const curveSpeedMs =
      ego.zone === 'ring_road'
        ? clamp(15.5 - target.upcomingTurnRad * 6.5, 9.0, 15.0)
        : 4.2;
    targetSpeedMs = Math.min(targetSpeedMs, curveSpeedMs);
  }
  if (absHeadingErr > 0.45) {
    targetSpeedMs = Math.min(targetSpeedMs, ego.zone === 'ring_road' ? 9.5 : 4.2);
  }
  if (ego.speed > targetSpeedMs + 1.0) {
    return 3;
  }

  // Curb / sidewalk protection: if drifting close to road edge outside parking lot, steer back toward lane center
  const proj = projectToRoad(ego.x, ego.z, ego.heading);
  if (!proj.isInParkingLot && proj.distToCurb < 1.1) {
    if (proj.signedRightLaneError > 0.5) return 0; // too close to right curb -> steer left
    if (proj.signedRightLaneError < -1.5) return 2; // too close to left curb -> steer right
  }

  // Pure pursuit steering toward right-hand lane lookahead point (smooth deadband, no weaving)
  if (headingErr > 0.09) return 0; // left_accel
  if (headingErr < -0.09) return 2; // right_accel
  return 1; // straight_accel
}

/**
 * Ignition TrainingEnv wrapping CitySimulation with a declarative 26D structured WorldSpec
 * (ego, route_ahead, vehicles entity_set, vulnerable_users entity_set).
 */
export class CityJepaEnv implements TrainingEnv {
  readonly actions: string[] = [...CITY_ACTION_NAMES];
  readonly sim: CitySimulation;
  readonly maxEpisodeSteps: number;

  readonly worldSpec: WorldSpec;

  private episodeSteps = 0;
  private lastReward = 0;
  private isTerminatedFlag = false;
  private isTruncatedFlag = false;
  private prevGoalDist = 0;
  private prevCollisions = 0;
  private prevNearMisses = 0;
  private scenarioCounter = 0;

  constructor(options: { maxEpisodeSteps?: number } = {}) {
    this.sim = new CitySimulation();
    this.maxEpisodeSteps = options.maxEpisodeSteps ?? 120;

    this.worldSpec = {
      dt: CITY_DT,
      actionRepeat: CITY_ACTION_REPEAT,
      planningHorizonSec: CITY_PLANNING_HORIZON_SEC,
      actionSpace: { type: 'discrete', n: 6 },
      stochasticity: 'high',
      inferenceBudgetMs: 4,
      observations: [
        { name: 'ego', slice: [0, 6], kind: 'continuous', bounds: [-1, 1] },
        { name: 'route_ahead', slice: [6, 4], kind: 'continuous', bounds: [-1, 1] },
        {
          name: 'vehicles',
          slice: [10, 8],
          kind: 'entity_set',
          entityDim: 4,
          maxEntities: 2,
          bounds: [-1, 1],
        },
        {
          name: 'vulnerable_users',
          slice: [18, 8],
          kind: 'entity_set',
          entityDim: 4,
          maxEntities: 2,
          bounds: [-1, 1],
        },
      ],
      goalObservation: () => this.goalObservation(),
    };

    this.reset();
  }

  observe(): number[] {
    return encodeCityObservation(this.sim);
  }

  goalObservation(): number[] {
    return buildCityGoalObservation(this.sim);
  }

  step(action: number | number[]): void {
    const a = (Array.isArray(action) ? action[0] : action) as CityActionIndex;

    let hitBuildingAny = false;
    let mountedSidewalkAny = false;
    for (let r = 0; r < CITY_ACTION_REPEAT; r++) {
      this.sim.step(a, CITY_DT);
      if (this.sim.ego.hitBuilding) hitBuildingAny = true;
      if (!this.sim.ego.isOnRoad && this.sim.mode !== 'autopark') mountedSidewalkAny = true;
      if (this.sim.mode === 'parked') break;
    }

    this.episodeSteps += 1;

    const target = resolveActiveTarget(this.sim);
    const proj = projectToRoad(this.sim.ego.x, this.sim.ego.z, this.sim.ego.heading);
    const goalDist = Math.hypot(target.x - this.sim.ego.x, target.z - this.sim.ego.z);
    const progress = clamp(this.prevGoalDist - goalDist, -2.5, 2.5);
    const roadHeadingErr = normalizeAngle(proj.roadHeading - this.sim.ego.heading);
    const cosRoadAlign = Math.cos(roadHeadingErr);
    const redProx = computeRedLightProximity(this.sim);

    const newCollisions = this.sim.collisions - this.prevCollisions;
    const newNearMisses = this.sim.nearMisses - this.prevNearMisses;

    let r = progress * 0.55;

    // Strong dense reward for staying centered in the right-hand lane & aligned with road direction
    if (!proj.isInParkingLot && this.sim.mode !== 'autopark') {
      const absLaneErr = Math.abs(proj.signedRightLaneError);
      if (absLaneErr < 0.8) {
        r += 0.5 * (1 - absLaneErr / 0.8);
      } else {
        r -= clamp((absLaneErr - 0.8) * 0.28, 0, 1.4);
      }

      if (cosRoadAlign > 0.85) {
        r += 0.35 * ((cosRoadAlign - 0.85) / 0.15);
      } else if (cosRoadAlign < 0.5) {
        r -= 0.55 * (0.5 - cosRoadAlign);
      }
    } else {
      const targetHeadingErr = Math.abs(normalizeAngle(target.heading - this.sim.ego.heading));
      r += Math.cos(targetHeadingErr) * 0.25;
    }

    // Penalize overspeeding above zone limit
    const speedLimitMs = this.sim.ego.speedLimitKmh / 3.6;
    if (this.sim.ego.speed > speedLimitMs + 1.5) {
      r -= (this.sim.ego.speed - speedLimitMs) * 0.18;
    }

    // Penalize running a red light
    if (redProx > 0.55 && this.sim.ego.speed > 1.2 && this.sim.mode === 'navigate') {
      r -= 1.8;
    }

    // Near miss penalty
    if (newNearMisses > 0) {
      r -= 1.5;
    }

    // Hard negative hazard terminal event: building collision, sidewalk mount, or car/pedestrian crash
    const offRoadViolation =
      (mountedSidewalkAny || !proj.isOnRoad) && !proj.isInParkingLot && this.sim.mode !== 'autopark';

    if (hitBuildingAny || offRoadViolation || newCollisions > 0) {
      r = -5.0;
      this.isTerminatedFlag = true;
    } else if (this.sim.mode === 'parked') {
      r = 10.0;
      this.isTerminatedFlag = true;
    }

    if (this.episodeSteps >= this.maxEpisodeSteps) {
      this.isTruncatedFlag = true;
    }

    this.lastReward = r;
    this.prevGoalDist = goalDist;
    this.prevCollisions = this.sim.collisions;
    this.prevNearMisses = this.sim.nearMisses;
  }

  reward(): number {
    return this.lastReward;
  }

  terminated(): boolean {
    return this.isTerminatedFlag;
  }

  truncated(): boolean {
    return this.isTruncatedFlag;
  }

  done(): boolean {
    return this.isTerminatedFlag || this.isTruncatedFlag;
  }

  reset(scenario?: TrainingScenario): void {
    this.sim.reset();
    const scenarios: TrainingScenario[] = [
      'downtown',
      'ring_road',
      'school',
      'hazard_pedestrian',
      'hazard_red_light',
      'hazard_hard_brake',
      'hazard_roadblock',
      'autopark',
    ];
    const chosen = scenario ?? scenarios[this.scenarioCounter % scenarios.length];
    this.scenarioCounter += 1;

    switch (chosen) {
      case 'downtown':
        this.sim.setDestinationPoi('downtown');
        break;
      case 'ring_road':
        // Right-hand lane (+2.6m East of x=95 centerline) heading North on East Rocade
        this.sim.ego.x = 97.6;
        this.sim.ego.z = -20;
        this.sim.ego.heading = Math.PI / 2;
        this.sim.ego.speed = 16;
        this.sim.setDestinationPoi('school');
        break;
      case 'school':
        // Right-hand lane (-2.1m South of z=54 centerline) heading East in School zone
        this.sim.ego.x = -20;
        this.sim.ego.z = 51.9;
        this.sim.ego.heading = 0;
        this.sim.ego.speed = 6;
        this.sim.setDestinationPoi('residential');
        break;
      case 'hazard_pedestrian':
        this.sim.ego.speed = 7.5;
        this.sim.setDestinationPoi('ring_road');
        this.sim.triggerEvent('pedestrian_jaywalk' as EventKind);
        break;
      case 'hazard_red_light':
        // Right-hand lane (-2.1m South of z=0 centerline) approaching downtown red light
        this.sim.ego.x = -16;
        this.sim.ego.z = -2.1;
        this.sim.ego.heading = 0;
        this.sim.ego.speed = 8.0;
        this.sim.setDestinationPoi('ring_road');
        this.sim.triggerEvent('red_light' as EventKind);
        break;
      case 'hazard_hard_brake':
        this.sim.ego.speed = 9.0;
        this.sim.setDestinationPoi('ring_road');
        this.sim.triggerEvent('hard_brake' as EventKind);
        break;
      case 'hazard_roadblock':
        this.sim.ego.speed = 8.0;
        this.sim.setDestinationPoi('ring_road');
        this.sim.triggerEvent('roadblock' as EventKind);
        break;
      case 'autopark': {
        const freeBays = getFreeParkingBays();
        const bay = freeBays[this.scenarioCounter % freeBays.length] ?? CITY_MAP.parkingBays[0];
        this.sim.startAutoPark(bay.id, { teleportToLot: true });
        break;
      }
    }

    this.episodeSteps = 0;
    this.lastReward = 0;
    this.isTerminatedFlag = false;
    this.isTruncatedFlag = false;
    const target = resolveActiveTarget(this.sim);
    this.prevGoalDist = Math.hypot(target.x - this.sim.ego.x, target.z - this.sim.ego.z);
    this.prevCollisions = this.sim.collisions;
    this.prevNearMisses = this.sim.nearMisses;
  }
}
