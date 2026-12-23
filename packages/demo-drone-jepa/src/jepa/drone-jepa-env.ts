import type { TrainingEnv, WorldSpec } from '@ignitionai/core';
import {
  ACTION_THRUST_DIRS,
  ARENA_HALF_X,
  ARENA_HALF_Z,
  ARENA_MAX_Y,
  ARENA_MIN_Y,
  dist3D,
  DRONE_ACTION_NAMES,
  DRONE_ACTION_REPEAT,
  DRONE_DT,
  DRONE_NUM_ACTIONS,
  DRONE_RADIUS,
  DroneWorld,
  MAX_HORIZ_SPEED,
  MAX_VERT_SPEED,
  WAYPOINT_CAPTURE_RADIUS,
  type DroneActionIndex,
  type DroneHazard,
  type DroneState,
  type DroneTarget,
  type WindState,
} from '../sim/drone-world.js';

export const DRONE_OBS_DIM = 22;
export const DRONE_MAX_HAZARDS = 3;
export const DRONE_HAZARD_ENTITY_DIM = 4;
export const DRONE_PLANNING_HORIZON_SEC = 0.6;

export interface DroneWorldLike {
  drone: DroneState;
  target: DroneTarget;
  hazards: DroneHazard[];
  wind: WindState;
}

export type DroneTrainingScenario =
  | 'open_3d'
  | 'storm_corridor'
  | 'double_storm'
  | 'intruder_patrol'
  | 'wind_storm';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/**
 * Encodes a DroneWorld or DroneWorldSnapshot into the 22D structured observation vector:
 * - ego_target [0, 10] (continuous):
 *   [dirX, dirY, dirZ, distNorm, vxNorm, vyNorm, vzNorm, closingSpeedNorm, windXNorm, windZNorm]
 *   Direction vector & distance never saturate across the full 36x36x12m arena, and
 *   closingSpeedNorm exposes instantaneous 3D target progress directly from state s_{t+1}.
 * - hazards [10, 12] (entity_set: maxEntities=3, entityDim=4):
 *   Nearest 3 active 3D hazard spheres: [relHx, relHy, relHz, dangerProx]
 *   where dangerProx = 0 when absent, ramping smoothly from 0.08 (10m clear) to 1.0 (contact/inside).
 */
export function encodeDroneObservation(world: DroneWorldLike): number[] {
  const obs = new Array<number>(DRONE_OBS_DIM).fill(0);
  const { drone, target, wind, hazards } = world;

  const dx = target.x - drone.x;
  const dy = target.y - drone.y;
  const dz = target.z - drone.z;
  const dist = Math.hypot(dx, dy, dz);
  const safeDenom = Math.max(1.0, dist);
  const dirX = dx / safeDenom;
  const dirY = dy / safeDenom;
  const dirZ = dz / safeDenom;

  const unitDenom = dist > 1e-4 ? dist : 1.0;
  const closingSpeed = (drone.vx * dx + drone.vy * dy + drone.vz * dz) / unitDenom;

  // Group 0: ego_target [0, 10]
  obs[0] = clamp(dirX, -1, 1);
  obs[1] = clamp(dirY, -1, 1);
  obs[2] = clamp(dirZ, -1, 1);
  obs[3] = clamp(dist / 36.0, 0, 1);
  obs[4] = clamp(drone.vx / MAX_HORIZ_SPEED, -1, 1);
  obs[5] = clamp(drone.vy / MAX_VERT_SPEED, -1, 1);
  obs[6] = clamp(drone.vz / MAX_HORIZ_SPEED, -1, 1);
  obs[7] = clamp(closingSpeed / MAX_HORIZ_SPEED, -1, 1);
  obs[8] = clamp((wind.enabled ? wind.x : 0) / 4.0, -1, 1);
  obs[9] = clamp((wind.enabled ? wind.z : 0) / 4.0, -1, 1);

  // Group 1: hazards [10, 12] (nearest 3 active 3D hazards for DeepSets permutation-invariant encoder)
  const candidates: Array<{
    clearance: number;
    hx: number;
    hy: number;
    hz: number;
    dangerProx: number;
  }> = [];

  for (const h of hazards) {
    if (!h.active) continue;
    const hx = h.x - drone.x;
    const hy = h.y - drone.y;
    const hz = h.z - drone.z;
    const centerDist = Math.hypot(hx, hy, hz);
    const clearance = centerDist - h.radius - DRONE_RADIUS;
    if (clearance > 16.0) continue;

    // 1.0 at/inside boundary, smoothly decaying over 9m; 0.08 floor while active inside sensor range
    const dangerProx = clamp(1 - Math.max(0, clearance) / 9.0, 0.08, 1.0);
    candidates.push({ clearance, hx, hy, hz, dangerProx });
  }

  candidates.sort((a, b) => a.clearance - b.clearance);

  for (let i = 0; i < DRONE_MAX_HAZARDS; i++) {
    const c = candidates[i];
    if (!c) break;
    const base = 10 + i * DRONE_HAZARD_ENTITY_DIM;
    obs[base] = clamp(c.hx / 14.0, -1, 1);
    obs[base + 1] = clamp(c.hy / 10.0, -1, 1);
    obs[base + 2] = clamp(c.hz / 14.0, -1, 1);
    obs[base + 3] = c.dangerProx;
  }

  return obs;
}

/**
 * Builds the 22D latent goal observation:
 * Zero distance to target, positive closing / settled arrival, zero hazard proximity.
 */
export function buildDroneGoalObservation(world: DroneWorldLike): number[] {
  const goal = new Array<number>(DRONE_OBS_DIM).fill(0);
  goal[8] = clamp((world.wind.enabled ? world.wind.x : 0) / 4.0, -1, 1);
  goal[9] = clamp((world.wind.enabled ? world.wind.z : 0) / 4.0, -1, 1);
  return goal;
}

/**
 * Reference 3D flight controller used ONLY during offline JEPA trajectory collection
 * so the replay buffer spans both direct flights and safe 3D hazard detours.
 */
export function referenceDronePolicy(
  world: DroneWorldLike,
  avoidanceWeight = 1.6,
): DroneActionIndex {
  const { drone, target, hazards, wind } = world;

  let desX = target.x - drone.x;
  let desY = target.y - drone.y;
  let desZ = target.z - drone.z;
  const dist = Math.hypot(desX, desY, desZ);

  if (dist < 0.7 && Math.hypot(drone.vx, drone.vy, drone.vz) < 1.2) {
    return 0;
  }

  if (dist > 1e-4) {
    const speedScale = Math.min(1.0, dist / 2.6);
    desX = (desX / dist) * 6.8 * speedScale;
    desY = (desY / dist) * 4.5 * speedScale;
    desZ = (desZ / dist) * 6.8 * speedScale;
  }

  // Repulsive + tangential 3D detour around active hazards when avoidanceWeight > 0
  if (avoidanceWeight > 0) {
    for (const h of hazards) {
      if (!h.active) continue;
      const rx = drone.x - h.x;
      const ry = drone.y - h.y;
      const rz = drone.z - h.z;
      const centerDist = Math.hypot(rx, ry, rz);
      const clearance = centerDist - h.radius - DRONE_RADIUS;
      const margin = 3.6 * Math.max(0.5, avoidanceWeight * 0.65);

      if (clearance < margin && centerDist > 1e-4) {
        const strength = ((margin - clearance) / margin) * 10.5 * avoidanceWeight;
        const nx = rx / centerDist;
        const ny = ry / centerDist;
        const nz = rz / centerDist;

        const swirlX = -nz * 0.6;
        const swirlZ = nx * 0.6;
        const liftY = drone.y < ARENA_MAX_Y - 2.6 ? 0.5 : -0.35;

        desX += (nx + swirlX) * strength;
        desY += (ny + liftY) * strength * 0.85;
        desZ += (nz + swirlZ) * strength;
      }
    }
  }

  const wx = wind.enabled ? wind.x : 0;
  const wz = wind.enabled ? wind.z : 0;
  const reqAx = (desX - drone.vx) * 2.4 - wx;
  const reqAy = (desY - drone.vy) * 2.6;
  const reqAz = (desZ - drone.vz) * 2.4 - wz;

  let bestAction: DroneActionIndex = 0;
  let bestScore = Infinity;

  for (let a = 0; a < DRONE_NUM_ACTIONS; a++) {
    const dir = ACTION_THRUST_DIRS[a];
    const ax = dir.x * 11.5;
    const ay = dir.y * 9.5;
    const az = dir.z * 11.5;
    const err =
      (ax - reqAx) * (ax - reqAx) +
      (ay - reqAy) * (ay - reqAy) * 1.15 +
      (az - reqAz) * (az - reqAz);
    if (err < bestScore) {
      bestScore = err;
      bestAction = a as DroneActionIndex;
    }
  }

  return bestAction;
}

export interface DroneJepaEnvOptions {
  maxEpisodeSteps?: number;
  seed?: number;
}

/**
 * Ignition TrainingEnv wrapping DroneWorld with a declarative 22D structured WorldSpec
 * (10D ego_target continuous vector + 3x4D hazards DeepSets entity_set).
 *
 * Task reward (costHead) tracks 3D target closing speed & proximity, while hazard
 * termination (hazardHead) strictly flags storm/intruder/bounds violations — cleanly
 * decoupling task efficiency from runtime safety tuning via `hazardWeight`.
 */
export class DroneJepaEnv implements TrainingEnv {
  readonly actions: string[] = [...DRONE_ACTION_NAMES];
  readonly world: DroneWorld;
  readonly maxEpisodeSteps: number;
  readonly worldSpec: WorldSpec;

  private rng: () => number;
  private episodeSteps = 0;
  private lastReward = 0;
  private isTerminatedFlag = false;
  private isTruncatedFlag = false;
  private prevDist = 0;
  private scenarioCounter = 0;

  constructor(options: DroneJepaEnvOptions = {}) {
    this.world = new DroneWorld({ tourActive: false, seed: options.seed ?? 42 });
    this.maxEpisodeSteps = options.maxEpisodeSteps ?? 85;
    this.rng = createRng(options.seed ?? 42);

    this.worldSpec = {
      dt: DRONE_DT,
      actionRepeat: DRONE_ACTION_REPEAT,
      planningHorizonSec: DRONE_PLANNING_HORIZON_SEC,
      actionSpace: { type: 'discrete', n: DRONE_NUM_ACTIONS },
      stochasticity: 'low',
      inferenceBudgetMs: 4,
      observations: [
        {
          name: 'ego_target',
          slice: [0, 10],
          kind: 'continuous',
          bounds: [-1, 1],
        },
        {
          name: 'hazards',
          slice: [10, 12],
          kind: 'entity_set',
          entityDim: DRONE_HAZARD_ENTITY_DIM,
          maxEntities: DRONE_MAX_HAZARDS,
          bounds: [-1, 1],
        },
      ],
      goalObservation: () => this.goalObservation(),
    };

    this.reset();
  }

  observe(): number[] {
    return encodeDroneObservation(this.world);
  }

  goalObservation(): number[] {
    return buildDroneGoalObservation(this.world);
  }

  /**
   * Hazard signal used during training so hazardHead learns a crisp safety envelope
   * slightly outside storm/intruder shells (clearance <= 0.45m) and arena limits.
   */
  hazardFlag(): boolean {
    if (this.world.isInHazard()) return true;
    if (this.world.getMinHazardClearance() <= 0.45) return true;
    const { x, y, z } = this.world.drone;
    if (
      Math.abs(x) >= ARENA_HALF_X - 0.2 ||
      Math.abs(z) >= ARENA_HALF_Z - 0.2 ||
      y <= ARENA_MIN_Y + 0.05 ||
      y >= ARENA_MAX_Y - 0.05
    ) {
      return true;
    }
    return false;
  }

  step(action: number | number[]): void {
    const idx = (Array.isArray(action) ? action[0] : action) as DroneActionIndex;
    const res = this.world.step(idx, DRONE_ACTION_REPEAT, DRONE_DT);
    this.episodeSteps += 1;

    const { drone, target } = this.world;
    const dx = target.x - drone.x;
    const dy = target.y - drone.y;
    const dz = target.z - drone.z;
    const currDist = Math.hypot(dx, dy, dz);
    const progress = this.prevDist - currDist;
    this.prevDist = currDist;

    const unitDenom = currDist > 1e-4 ? currDist : 1.0;
    const closingSpeed = (drone.vx * dx + drone.vy * dy + drone.vz * dz) / unitDenom;
    const closingNorm = clamp(closingSpeed / MAX_HORIZ_SPEED, -1, 1);
    const distNorm = clamp(currDist / 36.0, 0, 1);
    const speedNormSq =
      (drone.vx * drone.vx + drone.vy * drone.vy + drone.vz * drone.vz) /
      (MAX_HORIZ_SPEED * MAX_HORIZ_SPEED);

    const inHazard = res.inHazard || this.hazardFlag();
    if (inHazard) {
      // Negative terminal reward flags hazardHead (terminated && reward < 0 -> 1.0)
      // and zeroes future value in valueHead, without injecting a large spike into costHead
      // (which receives 25% oversampled hazard transitions).
      this.lastReward = -0.15;
      this.isTerminatedFlag = true;
      this.isTruncatedFlag = false;
      return;
    }

    // Pure, state-predictable task reward: high when closing rapidly & near target
    let reward = closingNorm * 2.8 - distNorm * 1.4 - 0.04 * speedNormSq;

    if (currDist < WAYPOINT_CAPTURE_RADIUS) {
      reward += 2.2;
      this.sampleRandomTargetAwayFromHazards();
      this.prevDist = this.world.getDistToTarget();
    }

    this.lastReward = reward;
    this.isTerminatedFlag = false;
    this.isTruncatedFlag = this.episodeSteps >= this.maxEpisodeSteps;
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

  reset(scenario?: DroneTrainingScenario): void {
    const scenarios: DroneTrainingScenario[] = [
      'open_3d',
      'storm_corridor',
      'storm_corridor',
      'double_storm',
      'intruder_patrol',
      'wind_storm',
    ];
    const activeScenario = scenario ?? scenarios[this.scenarioCounter % scenarios.length];
    this.scenarioCounter += 1;

    const startX = (this.rng() * 2 - 1) * 13.0;
    const startY = 1.8 + this.rng() * 8.4;
    const startZ = (this.rng() * 2 - 1) * 13.0;

    this.world.reset({
      startPos: { x: startX, y: startY, z: startZ },
      tourActive: false,
      seed: Math.floor(this.rng() * 10000),
    });

    // Pick target across the full 3D arena (at least 9m away)
    let tx = (this.rng() * 2 - 1) * 13.5;
    let ty = 1.8 + this.rng() * 8.5;
    let tz = (this.rng() * 2 - 1) * 13.5;
    for (let tries = 0; tries < 12; tries++) {
      if (dist3D(startX, startY, startZ, tx, ty, tz) >= 9.0) break;
      tx = (this.rng() * 2 - 1) * 13.5;
      ty = 1.8 + this.rng() * 8.5;
      tz = (this.rng() * 2 - 1) * 13.5;
    }
    this.world.setTarget(tx, ty, tz, 'Training WP');

    if (activeScenario === 'storm_corridor' || activeScenario === 'wind_storm') {
      const frac = 0.35 + this.rng() * 0.3;
      const sx = clamp(startX + (tx - startX) * frac + (this.rng() - 0.5) * 1.2, -11, 11);
      const sy = clamp(startY + (ty - startY) * frac + (this.rng() - 0.5) * 0.8, 2.6, 8.8);
      const sz = clamp(startZ + (tz - startZ) * frac + (this.rng() - 0.5) * 1.2, -11, 11);
      const radius = 2.8 + this.rng() * 1.0;
      this.world.hazards[0].x = sx;
      this.world.hazards[0].y = sy;
      this.world.hazards[0].z = sz;
      this.world.hazards[0].radius = radius;
      this.world.hazards[0].active = true;
      this.world.hazards[1].active = false;
      this.world.hazards[2].active = false;
    } else if (activeScenario === 'double_storm') {
      const sx = clamp((startX + tx) * 0.5, -10, 10);
      const sy = clamp((startY + ty) * 0.5, 2.8, 8.8);
      const sz = clamp((startZ + tz) * 0.5, -10, 10);
      this.world.hazards[0].x = sx;
      this.world.hazards[0].y = sy;
      this.world.hazards[0].z = sz;
      this.world.hazards[0].radius = 3.1;
      this.world.hazards[0].active = true;
      this.world.hazards[1].x = clamp(sx + (this.rng() > 0.5 ? 5.2 : -5.2), -11, 11);
      this.world.hazards[1].y = clamp(sy + (this.rng() - 0.5) * 2.2, 2.6, 8.8);
      this.world.hazards[1].z = clamp(sz + (this.rng() - 0.5) * 4.5, -11, 11);
      this.world.hazards[1].radius = 2.6;
      this.world.hazards[1].active = true;
      this.world.hazards[2].active = false;
    } else if (activeScenario === 'intruder_patrol') {
      this.world.hazards[0].active = this.rng() > 0.5;
      this.world.hazards[1].active = false;
      this.world.hazards[2].active = true;
    }

    if (activeScenario === 'wind_storm' || this.rng() < 0.3) {
      const wx = (this.rng() * 2 - 1) * 3.5;
      const wz = (this.rng() * 2 - 1) * 3.5;
      this.world.setCustomWind(wx, wz);
    }

    // Ensure start & target begin safely outside any active hazard sphere
    for (const h of this.world.hazards) {
      if (!h.active) continue;
      if (
        dist3D(this.world.drone.x, this.world.drone.y, this.world.drone.z, h.x, h.y, h.z) <
        h.radius + 1.8
      ) {
        h.active = false;
      }
      if (
        dist3D(this.world.target.x, this.world.target.y, this.world.target.z, h.x, h.y, h.z) <
        h.radius + 1.8
      ) {
        h.active = false;
      }
    }

    this.episodeSteps = 0;
    this.lastReward = 0;
    this.isTerminatedFlag = false;
    this.isTruncatedFlag = false;
    this.prevDist = this.world.getDistToTarget();
  }

  private sampleRandomTargetAwayFromHazards(): void {
    for (let tries = 0; tries < 16; tries++) {
      const tx = (this.rng() * 2 - 1) * 13.5;
      const ty = 1.8 + this.rng() * 8.5;
      const tz = (this.rng() * 2 - 1) * 13.5;
      if (dist3D(this.world.drone.x, this.world.drone.y, this.world.drone.z, tx, ty, tz) < 7.5) {
        continue;
      }
      let safe = true;
      for (const h of this.world.hazards) {
        if (h.active && dist3D(tx, ty, tz, h.x, h.y, h.z) < h.radius + 1.8) {
          safe = false;
          break;
        }
      }
      if (safe) {
        this.world.setTarget(tx, ty, tz, 'Training WP');
        return;
      }
    }
    this.world.setTarget(0, 6.0, 0, 'Training WP');
  }
}
