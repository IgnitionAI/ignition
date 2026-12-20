import type { TrainingEnv, WorldSpec } from '@ignitionai/core';
import {
  CITY_MAP,
  getFreeParkingBays,
  getParkingBayById,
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
}

export interface ArcPoint {
  x: number;
  z: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Resolves the active navigation waypoint or parking bay pose for the ego vehicle.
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
        };
      }
    }
  }

  const waypoints = sim.route.waypoints;
  const wpIdx = Math.min(sim.waypointIndex, Math.max(0, waypoints.length - 1));
  const wp =
    waypoints.length > 0
      ? waypoints[wpIdx]
      : {
          x: sim.destination.x,
          z: sim.destination.z,
          speedLimitKmh: ego.speedLimitKmh,
          zone: ego.zone,
        };

  // Compute road-segment tangent so we keep the ego car cleanly in the right-hand lane
  // (French right-hand traffic: +2.2m to the right of travel direction, away from sidewalks).
  let segDirX = wp.x - ego.x;
  let segDirZ = wp.z - ego.z;
  if (waypoints.length >= 2) {
    const prevWp = wpIdx > 0 ? waypoints[wpIdx - 1] : null;
    const nextWp = wpIdx + 1 < waypoints.length ? waypoints[wpIdx + 1] : null;
    if (prevWp) {
      segDirX = wp.x - prevWp.x;
      segDirZ = wp.z - prevWp.z;
    } else if (nextWp) {
      segDirX = nextWp.x - wp.x;
      segDirZ = nextWp.z - wp.z;
    }
  }
  const segLen = Math.hypot(segDirX, segDirZ);
  let targetX = wp.x;
  let targetZ = wp.z;
  if (segLen > 0.5 && wp.zone !== 'commercial_parking') {
    const dirX = segDirX / segLen;
    const dirZ = segDirZ / segLen;
    // Right-hand normal for (dirX, dirZ) with +X East, +Z North is (dirZ, -dirX)
    const laneOffset = wp.zone === 'ring_road' ? 2.6 : 2.1;
    targetX = wp.x + dirZ * laneOffset;
    targetZ = wp.z - dirX * laneOffset;
  }

  const dx = targetX - ego.x;
  const dz = targetZ - ego.z;
  const dist = Math.hypot(dx, dz);
  const targetHeading = dist > 0.25 ? Math.atan2(dz, dx) : ego.heading;

  return {
    x: targetX,
    z: targetZ,
    heading: targetHeading,
    speedLimitMs: wp.speedLimitKmh / 3.6,
    isFinalParkingBay: false,
    bay: sim.targetBayId ? (getParkingBayById(sim.targetBayId) ?? null) : null,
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
 * - ego [0, 6]: [speedNorm, cos(headingErr), sin(headingErr), speedLimitNorm, redLightProximity, reverseFlag]
 * - route_ahead [6, 4]: [relGoalX, relGoalZ, distNorm, parkingModeFlag]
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
  const goalDx = target.x - ego.x;
  const goalDz = target.z - ego.z;
  const goalDist = Math.hypot(goalDx, goalDz);
  const goalRelFwd = goalDx * fwdX + goalDz * fwdZ;
  const goalRelLat = goalDx * leftX + goalDz * leftZ;

  const headingErr = normalizeAngle(target.heading - ego.heading);
  const speedLimitNorm = clamp((ego.speedLimitKmh / 3.6) / EGO_MAX_FORWARD_SPEED, 0, 1);
  const redLightProx = computeRedLightProximity(sim);
  const reverseFlag = ego.gear === 'R' || ego.speed < -0.1 ? 1 : 0;

  // Group 0: ego [0, 6]
  obs[0] = clamp(ego.speed / EGO_MAX_FORWARD_SPEED, -1, 1);
  obs[1] = Math.cos(headingErr);
  obs[2] = Math.sin(headingErr);
  obs[3] = speedLimitNorm;
  obs[4] = redLightProx;
  obs[5] = reverseFlag;

  // Group 1: route_ahead [6, 4]
  obs[6] = clamp(goalRelFwd / 35.0, -1, 1);
  obs[7] = clamp(goalRelLat / 35.0, -1, 1);
  obs[8] = clamp(goalDist / 50.0, 0, 1);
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
 * - Navigation mode: cruising smoothly at the active waypoint aligned with the route.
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
    goal[5] = 0; // stopped
    goal[6] = 0; // relGoalX = 0
    goal[7] = 0; // relGoalZ = 0
    goal[8] = 0; // distNorm = 0
    goal[9] = 1; // parkingModeFlag = 1
    return goal;
  }

  // Navigation mode: aligned with route, cruising near zone speed limit, clear of hazards
  goal[0] = clamp(speedLimitNorm * 0.85, 0.15, 0.95);
  goal[1] = 1; // cos(0)
  goal[2] = 0; // sin(0)
  goal[3] = speedLimitNorm;
  goal[4] = 0;
  goal[5] = 0;
  goal[6] = 0;
  goal[7] = 0;
  goal[8] = 0;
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
    const dx = target.bay.x - ego.x;
    const dz = target.bay.z - ego.z;
    const dist = Math.hypot(dx, dz);
    const relFwd = dx * fwdX + dz * fwdZ;
    const relLat = dx * leftX + dz * leftZ;

    if (dist < 1.25) {
      return 3; // brake inside bay to trigger parked state
    }

    // If bay is behind or strongly offset laterally while close, use reverse gear!
    if (relFwd < 1.0) {
      // Reversing into the bay: positive steering turns rear right (heading decreases when speed < 0)
      // Since yawRate = (speed / L) * tan(steering) and speed < 0:
      // steering > 0 (reverse_left, action 4) -> yawRate < 0 (nose swings right, tail swings left/+relLat)
      // steering < 0 (reverse_right, action 5) -> yawRate > 0 (nose swings left, tail swings right/-relLat)
      if (Math.abs(ego.speed) > 2.4) return 3;
      return relLat >= 0 ? 4 : 5;
    }

    // Forward gentle approach toward bay
    if (ego.speed > 3.0) return 3;
    if (relLat > 0.6) return 0;
    if (relLat < -0.6) return 2;
    return 1;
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

  // Speed limit compliance
  const targetSpeedMs = Math.max(4.5, target.speedLimitMs * 0.92);
  if (ego.speed > targetSpeedMs + 1.2) {
    return 3;
  }

  // Pure pursuit steering toward waypoint
  const headingErr = normalizeAngle(target.heading - ego.heading);
  if (headingErr > 0.14) return 0; // left_accel
  if (headingErr < -0.14) return 2; // right_accel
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

    for (let r = 0; r < CITY_ACTION_REPEAT; r++) {
      this.sim.step(a, CITY_DT);
      if (this.sim.mode === 'parked') break;
    }

    this.episodeSteps += 1;

    const target = resolveActiveTarget(this.sim);
    const goalDist = Math.hypot(target.x - this.sim.ego.x, target.z - this.sim.ego.z);
    const progress = clamp(this.prevGoalDist - goalDist, -2.5, 2.5);
    const headingErr = Math.abs(normalizeAngle(target.heading - this.sim.ego.heading));
    const redProx = computeRedLightProximity(this.sim);

    const newCollisions = this.sim.collisions - this.prevCollisions;
    const newNearMisses = this.sim.nearMisses - this.prevNearMisses;

    let r = progress * 0.65 + Math.cos(headingErr) * 0.15;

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

    // Collision -> hazard terminal event
    if (newCollisions > 0) {
      r = -8.0;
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
        this.sim.ego.x = 95;
        this.sim.ego.z = -20;
        this.sim.ego.heading = Math.PI / 2;
        this.sim.ego.speed = 16;
        this.sim.setDestinationPoi('school');
        break;
      case 'school':
        this.sim.ego.x = -20;
        this.sim.ego.z = 54;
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
        this.sim.ego.x = -16;
        this.sim.ego.z = 0;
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
