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
  DRONE_POIS,
  DRONE_RADIUS,
  DroneWorld,
  HORIZ_ACCEL,
  MAX_HORIZ_SPEED,
  MAX_VERT_SPEED,
  VERT_ACCEL,
  WAYPOINT_CAPTURE_RADIUS,
  type DroneActionIndex,
  type DroneHazard,
  type DroneState,
  type DroneTarget,
  type WindState,
} from '../sim/drone-world.js';

export const DRONE_OBS_DIM = 24;
export const DRONE_EGO_DIM = 12;
export const DRONE_MAX_HAZARDS = 3;
export const DRONE_HAZARD_ENTITY_DIM = 4;
export const DRONE_PLANNING_HORIZON_SEC = 1.0;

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
  | 'poi_tour_storms'
  | 'intruder_patrol'
  | 'all_hazards'
  | 'wind_storm'
  | 'vertical_3d'
  | 'hover_hold';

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
 * Encodes a DroneWorld or DroneWorldSnapshot into the 24D structured observation vector:
 * - ego_target [0, 12] (continuous):
 *   [dirX, dirY, dirZ, distNorm, vxNorm, vyNorm, vzNorm, closingSpeedNorm, windXNorm, windZNorm, yNorm, wallProx]
 * - hazards [12, 12] (entity_set: maxEntities=3, entityDim=4):
 *   Nearest 3 active 3D hazard spheres: [relHx, relHy, relHz, dangerProx]
 *   where dangerProx = 0 when absent, ramping smoothly from 0.05 (7.5m clear) to 1.0 (contact/inside).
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

  const minWallDist = Math.min(
    ARENA_HALF_X - Math.abs(drone.x),
    ARENA_HALF_Z - Math.abs(drone.z),
    drone.y - ARENA_MIN_Y,
    ARENA_MAX_Y - drone.y,
  );
  const wallProx = clamp(1 - minWallDist / 4.0, 0, 1);
  const yNorm = clamp((drone.y - 6.3) / 5.7, -1, 1);

  // Group 0: ego_target [0, 12]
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
  obs[10] = yNorm;
  obs[11] = wallProx;

  // Group 1: hazards [12, 12] (nearest 3 active 3D hazards within 7.5m for DeepSets encoder)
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
    if (clearance > 7.5) continue;

    // 1.0 at/inside boundary, smoothly decaying over 7.5m; 0.05 floor while inside sensor range
    const dangerProx = clamp(1 - Math.max(0, clearance) / 7.5, 0.05, 1.0);
    candidates.push({ clearance, hx, hy, hz, dangerProx });
  }

  candidates.sort((a, b) => a.clearance - b.clearance);

  for (let i = 0; i < DRONE_MAX_HAZARDS; i++) {
    const c = candidates[i];
    if (!c) break;
    const base = DRONE_EGO_DIM + i * DRONE_HAZARD_ENTITY_DIM;
    obs[base] = clamp(c.hx / 14.0, -1, 1);
    obs[base + 1] = clamp(c.hy / 10.0, -1, 1);
    obs[base + 2] = clamp(c.hz / 14.0, -1, 1);
    obs[base + 3] = c.dangerProx;
  }

  return obs;
}

/**
 * Builds the 24D latent goal observation:
 * Zero distance to target, settled zero velocity, zero wall proximity, zero hazard proximity.
 */
export function buildDroneGoalObservation(world: DroneWorldLike): number[] {
  const goal = new Array<number>(DRONE_OBS_DIM).fill(0);
  goal[8] = clamp((world.wind.enabled ? world.wind.x : 0) / 4.0, -1, 1);
  goal[9] = clamp((world.wind.enabled ? world.wind.z : 0) / 4.0, -1, 1);
  goal[10] = clamp((world.target.y - 6.3) / 5.7, -1, 1);
  return goal;
}

/**
 * Reference 3D flight controller used ONLY during offline JEPA trajectory collection
 * so the replay buffer spans smooth compass navigation, hovering, and clean 3D detours.
 */
export function referenceDronePolicy(
  world: DroneWorldLike,
  avoidanceWeight = 1.8,
): DroneActionIndex {
  const { drone, target, hazards, wind } = world;

  let desX = target.x - drone.x;
  let desY = target.y - drone.y;
  let desZ = target.z - drone.z;
  const dist = Math.hypot(desX, desY, desZ);

  if (dist < 0.75 && Math.hypot(drone.vx, drone.vy, drone.vz) < 1.25) {
    return 0;
  }

  if (dist > 1e-4) {
    const speedScale = Math.min(1.0, dist / 1.6);
    desX = (desX / dist) * 7.4 * speedScale;
    desY = (desY / dist) * 4.8 * speedScale;
    desZ = (desZ / dist) * 7.4 * speedScale;
  }

  // Smooth 3D tangential + radial detour around active hazards when avoidanceWeight > 0
  if (avoidanceWeight > 0) {
    for (const h of hazards) {
      if (!h.active) continue;
      const rx = drone.x - h.x;
      const ry = drone.y - h.y;
      const rz = drone.z - h.z;
      const centerDist = Math.hypot(rx, ry, rz);
      const clearance = centerDist - h.radius - DRONE_RADIUS;
      const margin = 4.4 * Math.max(0.55, avoidanceWeight * 0.6);

      if (clearance < margin && centerDist > 1e-4) {
        const ratio = (margin - clearance) / margin;
        const strength = (ratio * 1.1 + ratio * ratio * 0.8) * 10.0 * avoidanceWeight;
        const nx = rx / centerDist;
        const ny = ry / centerDist;
        const nz = rz / centerDist;

        // Deterministic tangent swirl perpendicular to the line-of-sight
        const tLen = Math.hypot(-nz, nx) || 1.0;
        const swirlX = (-nz / tLen) * 0.72;
        const swirlZ = (nx / tLen) * 0.72;
        const liftY = drone.y < ARENA_MAX_Y - 2.8 ? 0.52 : -0.4;

        desX += (nx * 1.05 + swirlX) * strength;
        desY += (ny + liftY) * strength * 0.7;
        desZ += (nz * 1.05 + swirlZ) * strength;
      }
    }
  }

  // Gentle soft arena-margin push away from walls/floor/ceiling
  const wallMargin = 2.6;
  if (drone.x > ARENA_HALF_X - wallMargin) desX -= (drone.x - (ARENA_HALF_X - wallMargin)) * 3.0;
  if (drone.x < -ARENA_HALF_X + wallMargin) desX -= (drone.x + (ARENA_HALF_X - wallMargin)) * 3.0;
  if (drone.z > ARENA_HALF_Z - wallMargin) desZ -= (drone.z - (ARENA_HALF_Z - wallMargin)) * 3.0;
  if (drone.z < -ARENA_HALF_Z + wallMargin) desZ -= (drone.z + (ARENA_HALF_Z - wallMargin)) * 3.0;
  if (drone.y < ARENA_MIN_Y + 1.0) desY += (ARENA_MIN_Y + 1.0 - drone.y) * 3.0;
  if (drone.y > ARENA_MAX_Y - 1.0) desY -= (drone.y - (ARENA_MAX_Y - 1.0)) * 3.0;

  const wx = wind.enabled ? wind.x : 0;
  const wz = wind.enabled ? wind.z : 0;
  const reqAx = (desX - drone.vx) * 2.5 - wx;
  const reqAy = (desY - drone.vy) * 2.8;
  const reqAz = (desZ - drone.vz) * 2.5 - wz;

  let bestAction: DroneActionIndex = 0;
  let bestScore = Infinity;

  for (let a = 0; a < DRONE_NUM_ACTIONS; a++) {
    const dir = ACTION_THRUST_DIRS[a];
    const ax = dir.x * HORIZ_ACCEL;
    const ay = dir.y * VERT_ACCEL;
    const az = dir.z * HORIZ_ACCEL;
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
 * Ignition TrainingEnv wrapping DroneWorld with a declarative 24D structured WorldSpec
 * (12D ego_target continuous vector + 3x4D hazards DeepSets entity_set).
 *
 * Task reward (costHead) tracks 3D target closing speed, proximity & calm hovering, while
 * hazard termination (hazardHead) strictly flags storm/intruder/bounds violations.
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
  private scenarioCounter = 0;
  private activeScenario: DroneTrainingScenario = 'open_3d';

  constructor(options: DroneJepaEnvOptions = {}) {
    this.world = new DroneWorld({ tourActive: false, seed: options.seed ?? 42 });
    this.maxEpisodeSteps = options.maxEpisodeSteps ?? 75;
    this.rng = createRng(options.seed ?? 42);

    this.worldSpec = {
      dt: DRONE_DT,
      actionRepeat: DRONE_ACTION_REPEAT,
      planningHorizonSec: DRONE_PLANNING_HORIZON_SEC,
      actionSpace: { type: 'discrete', n: DRONE_NUM_ACTIONS },
      stochasticity: 'low',
      inferenceBudgetMs: 12,
      observations: [
        {
          name: 'ego_target',
          slice: [0, DRONE_EGO_DIM],
          kind: 'continuous',
          bounds: [-1, 1],
        },
        {
          name: 'hazards',
          slice: [DRONE_EGO_DIM, DRONE_MAX_HAZARDS * DRONE_HAZARD_ENTITY_DIM],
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
      Math.abs(x) >= ARENA_HALF_X - 0.25 ||
      Math.abs(z) >= ARENA_HALF_Z - 0.25 ||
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

    const unitDenom = currDist > 1e-4 ? currDist : 1.0;
    const closingSpeed = (drone.vx * dx + drone.vy * dy + drone.vz * dz) / unitDenom;
    const closingNorm = clamp(closingSpeed / MAX_HORIZ_SPEED, -1, 1);
    const distNorm = clamp(currDist / 36.0, 0, 1);
    const speedSq = drone.vx * drone.vx + drone.vy * drone.vy + drone.vz * drone.vz;
    const speedNormSq = speedSq / (MAX_HORIZ_SPEED * MAX_HORIZ_SPEED);

    const inHazard = res.inHazard || this.hazardFlag();
    if (inHazard) {
      this.lastReward = -0.2;
      this.isTerminatedFlag = true;
      this.isTruncatedFlag = false;
      return;
    }

    // Pure, state-predictable task reward: strong closing speed & proximity along all 3 axes (X, Y, Z)
    let reward = closingNorm * 3.2 - distNorm * 1.8 - 0.02 * speedNormSq;

    if (currDist < 0.85 && Math.sqrt(speedSq) < 1.2) {
      reward += 0.6;
    }

    if (currDist < WAYPOINT_CAPTURE_RADIUS) {
      reward += 1.6;
      if (this.activeScenario !== 'hover_hold') {
        if (
          this.activeScenario === 'poi_tour_storms' ||
          (this.activeScenario === 'all_hazards' && this.world.target.poiId !== null)
        ) {
          this.advanceNextPoi();
        } else {
          this.sampleRandomTargetAwayFromHazards();
        }
      }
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
      'poi_tour_storms',
      'vertical_3d',
      'all_hazards',
      'double_storm',
      'intruder_patrol',
      'all_hazards',
      'vertical_3d',
      'hover_hold',
    ];
    this.activeScenario = scenario ?? scenarios[this.scenarioCounter % scenarios.length];
    this.scenarioCounter += 1;

    if (this.activeScenario === 'all_hazards') {
      const usePoi = this.rng() < 0.55;
      if (usePoi) {
        const startPoi = DRONE_POIS[Math.floor(this.rng() * DRONE_POIS.length)];
        const nextIdx = (DRONE_POIS.indexOf(startPoi) + 1) % DRONE_POIS.length;
        const targetPoi = DRONE_POIS[nextIdx];
        this.world.reset({
          startPos: {
            x: startPoi.x + (this.rng() - 0.5) * 2.4,
            y: clamp(startPoi.y + (this.rng() - 0.5) * 1.8, 1.8, 9.8),
            z: startPoi.z + (this.rng() - 0.5) * 2.4,
          },
          tourActive: false,
          stormEnabled: true,
          intruderEnabled: true,
          windEnabled: true,
          seed: Math.floor(this.rng() * 10000),
        });
        this.world.setTarget(targetPoi.x, targetPoi.y, targetPoi.z, targetPoi.label);
        this.world.target.poiId = targetPoi.id;
      } else {
        const sx = (this.rng() * 2 - 1) * 13.0;
        const sy = 1.8 + this.rng() * 8.4;
        const sz = (this.rng() * 2 - 1) * 13.0;
        let tx = (this.rng() * 2 - 1) * 13.0;
        let ty = 1.8 + this.rng() * 8.4;
        let tz = (this.rng() * 2 - 1) * 13.0;
        for (let tries = 0; tries < 12; tries++) {
          if (dist3D(sx, sy, sz, tx, ty, tz) >= 10.0) break;
          tx = (this.rng() * 2 - 1) * 13.0;
          ty = 1.8 + this.rng() * 8.4;
          tz = (this.rng() * 2 - 1) * 13.0;
        }
        this.world.reset({
          startPos: { x: sx, y: sy, z: sz },
          tourActive: false,
          stormEnabled: true,
          intruderEnabled: true,
          windEnabled: true,
          seed: Math.floor(this.rng() * 10000),
        });
        this.world.setTarget(tx, ty, tz, 'All Hazards WP');
      }
      if (this.rng() < 0.5) {
        this.world.setCustomWind(
          (this.rng() * 2 - 1) * 3.8,
          (this.rng() * 2 - 1) * 3.8,
        );
      }
      this.finishReset();
      return;
    }

    if (this.activeScenario === 'vertical_3d') {
      const baseX = (this.rng() * 2 - 1) * 11.0;
      const baseZ = (this.rng() * 2 - 1) * 11.0;
      const startY = 1.6 + this.rng() * 8.8;
      const deltaSign = startY > 6.5 ? -1 : startY < 5.0 ? 1 : this.rng() > 0.5 ? 1 : -1;
      const ty = clamp(startY + deltaSign * (3.0 + this.rng() * 4.8), 1.6, 10.6);
      this.world.reset({
        startPos: {
          x: baseX + (this.rng() - 0.5) * 2.5,
          y: startY,
          z: baseZ + (this.rng() - 0.5) * 2.5,
        },
        tourActive: false,
        stormEnabled: false,
        windEnabled: this.rng() < 0.25,
        seed: Math.floor(this.rng() * 10000),
      });
      this.world.setTarget(baseX, ty, baseZ, 'Vertical WP');
      this.finishReset();
      return;
    }

    if (this.activeScenario === 'poi_tour_storms') {
      const startPoi = DRONE_POIS[Math.floor(this.rng() * DRONE_POIS.length)];
      const nextIdx = (DRONE_POIS.indexOf(startPoi) + 1) % DRONE_POIS.length;
      const targetPoi = DRONE_POIS[nextIdx];
      this.world.reset({
        startPos: {
          x: startPoi.x + (this.rng() - 0.5) * 2.0,
          y: clamp(startPoi.y + (this.rng() - 0.5) * 1.5, 1.8, 9.5),
          z: startPoi.z + (this.rng() - 0.5) * 2.0,
        },
        tourActive: false,
        stormEnabled: true,
        intruderEnabled: this.rng() < 0.45,
        windEnabled: this.rng() < 0.4,
        seed: Math.floor(this.rng() * 10000),
      });
      this.world.setTarget(targetPoi.x, targetPoi.y, targetPoi.z, targetPoi.label);
      this.finishReset();
      return;
    }

    if (this.activeScenario === 'hover_hold') {
      const tx = (this.rng() * 2 - 1) * 11.0;
      const ty = 2.2 + this.rng() * 7.6;
      const tz = (this.rng() * 2 - 1) * 11.0;
      this.world.reset({
        startPos: {
          x: tx + (this.rng() - 0.5) * 3.8,
          y: clamp(ty + (this.rng() - 0.5) * 2.2, 1.6, 10.2),
          z: tz + (this.rng() - 0.5) * 3.8,
        },
        tourActive: false,
        stormEnabled: this.rng() < 0.35,
        windEnabled: this.rng() < 0.35,
        seed: Math.floor(this.rng() * 10000),
      });
      this.world.setTarget(tx, ty, tz, 'Hover WP');
      this.finishReset();
      return;
    }

    const startX = (this.rng() * 2 - 1) * 13.0;
    const startY = 1.8 + this.rng() * 8.4;
    const startZ = (this.rng() * 2 - 1) * 13.0;

    this.world.reset({
      startPos: { x: startX, y: startY, z: startZ },
      tourActive: false,
      seed: Math.floor(this.rng() * 10000),
    });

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

    if (this.activeScenario === 'storm_corridor' || this.activeScenario === 'wind_storm') {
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
    } else if (this.activeScenario === 'double_storm') {
      const sx = clamp((startX + tx) * 0.5, -10, 10);
      const sy = clamp((startY + ty) * 0.5, 2.8, 8.8);
      const sz = clamp((startZ + tz) * 0.5, -10, 10);
      this.world.hazards[0].x = sx;
      this.world.hazards[0].y = sy;
      this.world.hazards[0].z = sz;
      this.world.hazards[0].radius = 3.2;
      this.world.hazards[0].active = true;
      this.world.hazards[1].x = clamp(sx + (this.rng() > 0.5 ? 5.2 : -5.2), -11, 11);
      this.world.hazards[1].y = clamp(sy + (this.rng() - 0.5) * 2.2, 2.6, 8.8);
      this.world.hazards[1].z = clamp(sz + (this.rng() - 0.5) * 4.5, -11, 11);
      this.world.hazards[1].radius = 2.6;
      this.world.hazards[1].active = true;
      this.world.hazards[2].active = false;
    } else if (this.activeScenario === 'intruder_patrol') {
      this.world.hazards[0].active = this.rng() > 0.4;
      this.world.hazards[1].active = this.rng() > 0.6;
      this.world.hazards[2].active = true;
    }

    if (this.activeScenario === 'wind_storm' || this.rng() < 0.35) {
      const wx = (this.rng() * 2 - 1) * 3.5;
      const wz = (this.rng() * 2 - 1) * 3.5;
      this.world.setCustomWind(wx, wz);
    }

    this.finishReset();
  }

  private finishReset(): void {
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
  }

  private advanceNextPoi(): void {
    const currentIdx = this.world.target.poiId
      ? DRONE_POIS.findIndex((p) => p.id === this.world.target.poiId)
      : Math.floor(this.rng() * DRONE_POIS.length);
    const nextPoi = DRONE_POIS[(currentIdx + 1) % DRONE_POIS.length];
    this.world.setTarget(nextPoi.x, nextPoi.y, nextPoi.z, nextPoi.label);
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
