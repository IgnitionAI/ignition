export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type DroneActionIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

export const DRONE_ACTION_NAMES = [
  'hover',
  'north',
  'northeast',
  'east',
  'southeast',
  'south',
  'southwest',
  'west',
  'northwest',
  'climb',
  'descend',
] as const;

export const DRONE_NUM_ACTIONS = 11;
export const DRONE_DT = 1 / 30;
export const DRONE_ACTION_REPEAT = 3;

export const ARENA_HALF_X = 18;
export const ARENA_HALF_Z = 18;
export const ARENA_MIN_Y = 0.6;
export const ARENA_MAX_Y = 12.0;

export const DRONE_RADIUS = 0.65;
export const WAYPOINT_CAPTURE_RADIUS = 1.35;

export const HORIZ_ACCEL = 11.5;
export const VERT_ACCEL = 9.5;
export const HORIZ_DRAG = 1.0;
export const VERT_DRAG = 1.9;
export const HOVER_BRAKE = 3.4;
export const MAX_HORIZ_SPEED = 8.5;
export const MAX_VERT_SPEED = 5.5;

export const DEFAULT_WIND_VECTOR: { x: number; z: number } = { x: 3.2, z: 1.4 };

const INV_SQRT2 = Math.SQRT1_2;

export const ACTION_THRUST_DIRS: readonly Vec3[] = [
  { x: 0, y: 0, z: 0 }, // 0: hover
  { x: 0, y: 0, z: 1 }, // 1: north (+Z)
  { x: INV_SQRT2, y: 0, z: INV_SQRT2 }, // 2: northeast (+X, +Z)
  { x: 1, y: 0, z: 0 }, // 3: east (+X)
  { x: INV_SQRT2, y: 0, z: -INV_SQRT2 }, // 4: southeast (+X, -Z)
  { x: 0, y: 0, z: -1 }, // 5: south (-Z)
  { x: -INV_SQRT2, y: 0, z: -INV_SQRT2 }, // 6: southwest (-X, -Z)
  { x: -1, y: 0, z: 0 }, // 7: west (-X)
  { x: -INV_SQRT2, y: 0, z: INV_SQRT2 }, // 8: northwest (-X, +Z)
  { x: 0, y: 1, z: 0 }, // 9: climb (+Y)
  { x: 0, y: -1, z: 0 }, // 10: descend (-Y)
];

export type PoiId = 'helipad' | 'tower' | 'turbine' | 'cargo';

export interface DronePoi {
  id: PoiId;
  label: string;
  shortLabel: string;
  x: number;
  y: number;
  z: number;
  accent: string;
}

export const DRONE_POIS: readonly DronePoi[] = [
  {
    id: 'helipad',
    label: 'Helipad Alpha',
    shortLabel: 'Helipad',
    x: -11,
    y: 2.2,
    z: 10,
    accent: '#34d399',
  },
  {
    id: 'tower',
    label: 'Tour Radio',
    shortLabel: 'Tour Radio',
    x: 10,
    y: 8.2,
    z: -9,
    accent: '#38bdf8',
  },
  {
    id: 'turbine',
    label: 'Éolienne Offshore',
    shortLabel: 'Éolienne',
    x: -10,
    y: 6.8,
    z: -10,
    accent: '#818cf8',
  },
  {
    id: 'cargo',
    label: 'Cargo Deck',
    shortLabel: 'Cargo',
    x: 11,
    y: 2.6,
    z: 10,
    accent: '#fbbf24',
  },
];

export const POI_TOUR_ORDER: readonly PoiId[] = ['helipad', 'tower', 'turbine', 'cargo'];

export type HazardKind = 'storm' | 'intruder';

export interface DroneHazard {
  id: string;
  kind: HazardKind;
  label: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  radius: number;
  active: boolean;
}

export interface DroneState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;
  roll: number;
  /** Normalized thrusts [FL, FR, RL, RR] in [0.15, 1.0] */
  motorThrusts: [number, number, number, number];
}

export interface DroneTarget {
  x: number;
  y: number;
  z: number;
  poiId: PoiId | null;
  label: string;
}

export interface WindState {
  enabled: boolean;
  x: number;
  z: number;
}

export interface DroneWorldSnapshot {
  drone: DroneState;
  target: DroneTarget;
  hazards: DroneHazard[];
  wind: WindState;
  tourActive: boolean;
  tourIndex: number;
  waypointsReached: number;
  hazardHits: number;
  nearMisses: number;
  inHazard: boolean;
  minHazardClearance: number;
  distToTarget: number;
  stepCount: number;
  simTime: number;
  stormEnabled: boolean;
  intruderEnabled: boolean;
}

export interface DroneWorldOptions {
  seed?: number;
  startPos?: Vec3;
  tourActive?: boolean;
  stormEnabled?: boolean;
  intruderEnabled?: boolean;
  windEnabled?: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function normalizeAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function getPoiById(id: PoiId): DronePoi {
  const found = DRONE_POIS.find((p) => p.id === id);
  return found ?? DRONE_POIS[0];
}

export function dist3D(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  return Math.hypot(ax - bx, ay - by, az - bz);
}

/**
 * Pure deterministic 6-DoF quadcopter integration step.
 * Used both by DroneWorld.step() and by forward 3D arc visualization rollouts.
 */
export function stepDroneKinematics(
  state: DroneState,
  action: DroneActionIndex,
  wind: { x: number; z: number },
  dt = DRONE_DT,
): { next: DroneState; hitBounds: boolean } {
  const idx = clamp(Math.floor(action), 0, DRONE_NUM_ACTIONS - 1);
  const dir = ACTION_THRUST_DIRS[idx];
  const isHover = idx === 0;

  let ax = dir.x * HORIZ_ACCEL + wind.x - HORIZ_DRAG * state.vx;
  let az = dir.z * HORIZ_ACCEL + wind.z - HORIZ_DRAG * state.vz;
  let ay = dir.y * VERT_ACCEL - VERT_DRAG * state.vy;

  if (isHover) {
    ax -= HOVER_BRAKE * state.vx;
    az -= HOVER_BRAKE * state.vz;
    ay -= HOVER_BRAKE * 0.8 * state.vy;
  }

  let vx = state.vx + ax * dt;
  let vy = state.vy + ay * dt;
  let vz = state.vz + az * dt;

  const hSpeed = Math.hypot(vx, vz);
  if (hSpeed > MAX_HORIZ_SPEED) {
    const scale = MAX_HORIZ_SPEED / hSpeed;
    vx *= scale;
    vz *= scale;
  }
  vy = clamp(vy, -MAX_VERT_SPEED, MAX_VERT_SPEED);

  let x = state.x + vx * dt;
  let y = state.y + vy * dt;
  let z = state.z + vz * dt;

  let hitBounds = false;
  if (x < -ARENA_HALF_X) {
    x = -ARENA_HALF_X;
    if (vx < 0) vx = 0;
    hitBounds = true;
  } else if (x > ARENA_HALF_X) {
    x = ARENA_HALF_X;
    if (vx > 0) vx = 0;
    hitBounds = true;
  }
  if (z < -ARENA_HALF_Z) {
    z = -ARENA_HALF_Z;
    if (vz < 0) vz = 0;
    hitBounds = true;
  } else if (z > ARENA_HALF_Z) {
    z = ARENA_HALF_Z;
    if (vz > 0) vz = 0;
    hitBounds = true;
  }
  if (y < ARENA_MIN_Y) {
    y = ARENA_MIN_Y;
    if (vy < 0) vy = 0;
    hitBounds = true;
  } else if (y > ARENA_MAX_Y) {
    y = ARENA_MAX_Y;
    if (vy > 0) vy = 0;
    hitBounds = true;
  }

  // Smooth cinematic yaw toward horizontal flight direction
  let yaw = state.yaw;
  if (hSpeed > 0.45) {
    const desiredYaw = Math.atan2(vx, vz);
    const err = normalizeAngle(desiredYaw - yaw);
    yaw = normalizeAngle(yaw + err * Math.min(1, dt * 6.5));
  }

  // Body-frame blended velocity + acceleration for silky cinematic banking pitch & roll
  const sinY = Math.sin(yaw);
  const cosY = Math.cos(yaw);
  const blendAx = dir.x * HORIZ_ACCEL * 0.45 + vx * 1.45;
  const blendAz = dir.z * HORIZ_ACCEL * 0.45 + vz * 1.45;
  const fwdSignal = blendAx * sinY + blendAz * cosY;
  const rightSignal = blendAx * cosY - blendAz * sinY;

  const targetPitch = clamp(fwdSignal / 30.0, -0.36, 0.36);
  const targetRoll = clamp(-rightSignal / 30.0, -0.36, 0.36);
  const attAlpha = Math.min(1, dt * 7.5);
  const pitch = state.pitch + (targetPitch - state.pitch) * attAlpha;
  const roll = state.roll + (targetRoll - state.roll) * attAlpha;

  // Individual motor thrusts [FL, FR, RL, RR] reflecting hover + climb + attitude
  const baseThrust = clamp(0.55 + (dir.y * 0.28 + ay * 0.015), 0.22, 0.92);
  const pDiff = pitch * 0.35;
  const rDiff = roll * 0.35;
  const motorThrusts: [number, number, number, number] = [
    clamp(baseThrust - pDiff + rDiff, 0.15, 1.0),
    clamp(baseThrust - pDiff - rDiff, 0.15, 1.0),
    clamp(baseThrust + pDiff + rDiff, 0.15, 1.0),
    clamp(baseThrust + pDiff - rDiff, 0.15, 1.0),
  ];

  return {
    next: { x, y, z, vx, vy, vz, yaw, pitch, roll, motorThrusts },
    hitBounds,
  };
}

/**
 * Computes deterministic figure-8 patrol kinematics for the moving intruder drone.
 */
export function computeIntruderPose(simTime: number, phaseOffset = 0): {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
} {
  const t = simTime + phaseOffset;
  const wx = 0.52;
  const wz = 1.04;
  const wy = 0.42;
  const ax = 9.2;
  const az = 7.4;
  const ay = 2.3;
  const baseY = 5.4;

  return {
    x: ax * Math.sin(wx * t),
    y: baseY + ay * Math.cos(wy * t),
    z: az * Math.sin(wz * t),
    vx: ax * wx * Math.cos(wx * t),
    vy: -ay * wy * Math.sin(wy * t),
    vz: az * wz * Math.cos(wz * t),
  };
}

/**
 * Deterministic 3D quadcopter simulation world (30 Hz) with named POIs,
 * 4-point inspection tour, click-to-fly 3D targets, storm spheres, patrolling
 * intruder drone, and lateral crosswind gusts.
 */
export class DroneWorld {
  drone: DroneState;
  target: DroneTarget;
  hazards: DroneHazard[];
  wind: WindState;

  tourActive: boolean;
  tourIndex: number;
  waypointsReached = 0;
  hazardHits = 0;
  nearMisses = 0;
  stepCount = 0;
  simTime = 0;

  private lastHitBounds = false;
  private wasInHazard = false;
  private wasInNearMiss = false;
  private intruderPhase = 0;

  constructor(options: DroneWorldOptions = {}) {
    const start = options.startPos ?? { x: -11, y: 3.0, z: 10 };
    this.drone = {
      x: clamp(start.x, -ARENA_HALF_X + 1, ARENA_HALF_X - 1),
      y: clamp(start.y, ARENA_MIN_Y + 0.4, ARENA_MAX_Y - 0.5),
      z: clamp(start.z, -ARENA_HALF_Z + 1, ARENA_HALF_Z - 1),
      vx: 0,
      vy: 0,
      vz: 0,
      yaw: 0,
      pitch: 0,
      roll: 0,
      motorThrusts: [0.55, 0.55, 0.55, 0.55],
    };

    this.tourActive = options.tourActive ?? true;
    this.tourIndex = 1; // Start at Helipad, fly first leg to Tour Radio
    const firstPoi = getPoiById(POI_TOUR_ORDER[this.tourIndex]);
    this.target = {
      x: firstPoi.x,
      y: firstPoi.y,
      z: firstPoi.z,
      poiId: firstPoi.id,
      label: firstPoi.label,
    };

    this.intruderPhase = (options.seed ?? 0) * 0.73;
    const intr = computeIntruderPose(0, this.intruderPhase);

    this.hazards = [
      {
        id: 'storm-1',
        kind: 'storm',
        label: 'Zone Orage Alpha',
        x: 0.0,
        y: 5.2,
        z: 0.5,
        vx: 0,
        vy: 0,
        vz: 0,
        radius: 3.4,
        active: options.stormEnabled ?? false,
      },
      {
        id: 'storm-2',
        kind: 'storm',
        label: 'Zone Orage Beta',
        x: -4.2,
        y: 5.8,
        z: -4.8,
        vx: 0,
        vy: 0,
        vz: 0,
        radius: 2.6,
        active: options.stormEnabled ?? false,
      },
      {
        id: 'intruder-1',
        kind: 'intruder',
        label: 'Drone Intrus',
        x: intr.x,
        y: intr.y,
        z: intr.z,
        vx: intr.vx,
        vy: intr.vy,
        vz: intr.vz,
        radius: 2.0,
        active: options.intruderEnabled ?? false,
      },
    ];

    const windEnabled = options.windEnabled ?? false;
    this.wind = {
      enabled: windEnabled,
      x: windEnabled ? DEFAULT_WIND_VECTOR.x : 0,
      z: windEnabled ? DEFAULT_WIND_VECTOR.z : 0,
    };
  }

  reset(options: DroneWorldOptions = {}): void {
    const fresh = new DroneWorld(options);
    this.drone = fresh.drone;
    this.target = fresh.target;
    this.hazards = fresh.hazards;
    this.wind = fresh.wind;
    this.tourActive = fresh.tourActive;
    this.tourIndex = fresh.tourIndex;
    this.waypointsReached = 0;
    this.hazardHits = 0;
    this.nearMisses = 0;
    this.stepCount = 0;
    this.simTime = 0;
    this.lastHitBounds = false;
    this.wasInHazard = false;
    this.wasInNearMiss = false;
    this.intruderPhase = fresh.intruderPhase;
  }

  setTarget(x: number, y: number, z: number, label = 'Cible 3D'): void {
    this.tourActive = false;
    this.target = {
      x: clamp(x, -ARENA_HALF_X + 1.2, ARENA_HALF_X - 1.2),
      y: clamp(y, ARENA_MIN_Y + 0.8, ARENA_MAX_Y - 0.8),
      z: clamp(z, -ARENA_HALF_Z + 1.2, ARENA_HALF_Z - 1.2),
      poiId: null,
      label,
    };
  }

  selectPoi(poiId: PoiId): void {
    const poi = getPoiById(poiId);
    this.tourActive = false;
    const idx = POI_TOUR_ORDER.indexOf(poiId);
    if (idx >= 0) this.tourIndex = idx;
    this.target = {
      x: poi.x,
      y: poi.y,
      z: poi.z,
      poiId: poi.id,
      label: poi.label,
    };
  }

  startInspectionTour(): void {
    this.tourActive = true;
    // Choose the next POI that isn't already right under the drone
    for (let offset = 0; offset < POI_TOUR_ORDER.length; offset++) {
      const idx = (this.tourIndex + offset) % POI_TOUR_ORDER.length;
      const poi = getPoiById(POI_TOUR_ORDER[idx]);
      if (dist3D(this.drone.x, this.drone.y, this.drone.z, poi.x, poi.y, poi.z) > 2.5) {
        this.tourIndex = idx;
        this.target = {
          x: poi.x,
          y: poi.y,
          z: poi.z,
          poiId: poi.id,
          label: poi.label,
        };
        return;
      }
    }
  }

  setStormEnabled(enabled: boolean, placeOnCorridor = true): void {
    const storm1 = this.hazards.find((h) => h.id === 'storm-1');
    const storm2 = this.hazards.find((h) => h.id === 'storm-2');
    if (storm1) {
      storm1.active = enabled;
      if (enabled && placeOnCorridor) {
        // Place primary storm directly along the drone-to-target corridor when far enough away
        const d = this.getDistToTarget();
        if (d > 8.5) {
          const midX = clamp((this.drone.x + this.target.x) * 0.5, -10, 10);
          const midY = clamp((this.drone.y + this.target.y) * 0.5, 3.2, 8.2);
          const midZ = clamp((this.drone.z + this.target.z) * 0.5, -10, 10);
          // Ensure storm never spawns directly on top of the drone or target
          const dDrone = dist3D(midX, midY, midZ, this.drone.x, this.drone.y, this.drone.z);
          const dTarget = dist3D(midX, midY, midZ, this.target.x, this.target.y, this.target.z);
          if (dDrone > storm1.radius + 1.8 && dTarget > storm1.radius + 1.8) {
            storm1.x = midX;
            storm1.y = midY;
            storm1.z = midZ;
          } else {
            storm1.x = 0;
            storm1.y = 5.2;
            storm1.z = 0.5;
          }
        } else {
          storm1.x = 0;
          storm1.y = 5.2;
          storm1.z = 0.5;
        }
      }
    }
    if (storm2) {
      storm2.active = enabled;
    }
  }

  setIntruderEnabled(enabled: boolean): void {
    const intr = this.hazards.find((h) => h.id === 'intruder-1');
    if (intr) {
      intr.active = enabled;
    }
  }

  setWindEnabled(enabled: boolean): void {
    this.wind.enabled = enabled;
    this.wind.x = enabled ? DEFAULT_WIND_VECTOR.x : 0;
    this.wind.z = enabled ? DEFAULT_WIND_VECTOR.z : 0;
  }

  setCustomWind(wx: number, wz: number): void {
    this.wind.enabled = Math.hypot(wx, wz) > 0.05;
    this.wind.x = wx;
    this.wind.z = wz;
  }

  setHazards(hazards: DroneHazard[]): void {
    this.hazards = hazards.map((h) => ({ ...h }));
  }

  isStormEnabled(): boolean {
    return this.hazards.some((h) => h.kind === 'storm' && h.active);
  }

  isIntruderEnabled(): boolean {
    return this.hazards.some((h) => h.kind === 'intruder' && h.active);
  }

  getDistToTarget(): number {
    return dist3D(
      this.drone.x,
      this.drone.y,
      this.drone.z,
      this.target.x,
      this.target.y,
      this.target.z,
    );
  }

  /**
   * Minimum surface-to-surface clearance to any active hazard sphere (negative when penetrating).
   */
  getMinHazardClearance(): number {
    let minClearance = Infinity;
    for (const h of this.hazards) {
      if (!h.active) continue;
      const d = dist3D(this.drone.x, this.drone.y, this.drone.z, h.x, h.y, h.z);
      const clearance = d - h.radius - DRONE_RADIUS;
      if (clearance < minClearance) minClearance = clearance;
    }
    return minClearance;
  }

  /**
   * True when penetrating any active 3D hazard sphere or hitting arena boundaries.
   */
  isInHazard(): boolean {
    if (this.lastHitBounds) return true;
    return this.getMinHazardClearance() <= 0;
  }

  /**
   * Advances simulation by a single physics tick (default 1/30 s).
   */
  stepTick(action: DroneActionIndex, dt = DRONE_DT): { capturedWaypoint: boolean; inHazard: boolean } {
    this.simTime += dt;
    this.stepCount += 1;

    // Gentle deterministic gust modulation when wind is active
    const effWind = this.wind.enabled
      ? {
          x: this.wind.x * (1 + 0.15 * Math.sin(this.simTime * 1.4)),
          z: this.wind.z * (1 + 0.15 * Math.cos(this.simTime * 1.1)),
        }
      : { x: 0, z: 0 };

    // Update patrolling intruder drone
    for (const h of this.hazards) {
      if (h.kind === 'intruder' && h.active) {
        const pose = computeIntruderPose(this.simTime, this.intruderPhase);
        h.x = pose.x;
        h.y = pose.y;
        h.z = pose.z;
        h.vx = pose.vx;
        h.vy = pose.vy;
        h.vz = pose.vz;
      }
    }

    const { next, hitBounds } = stepDroneKinematics(this.drone, action, effWind, dt);
    this.drone = next;
    this.lastHitBounds = hitBounds;

    const clearance = this.getMinHazardClearance();
    const inHazard = hitBounds || clearance <= 0;
    const inNearMiss = !inHazard && clearance < 1.1;

    if (inHazard && !this.wasInHazard) {
      this.hazardHits += 1;
    }
    if (inNearMiss && !this.wasInNearMiss) {
      this.nearMisses += 1;
    }
    this.wasInHazard = inHazard;
    this.wasInNearMiss = inNearMiss;

    let capturedWaypoint = false;
    if (this.getDistToTarget() < WAYPOINT_CAPTURE_RADIUS) {
      capturedWaypoint = true;
      if (this.tourActive) {
        this.waypointsReached += 1;
        this.tourIndex = (this.tourIndex + 1) % POI_TOUR_ORDER.length;
        const nextPoi = getPoiById(POI_TOUR_ORDER[this.tourIndex]);
        this.target = {
          x: nextPoi.x,
          y: nextPoi.y,
          z: nextPoi.z,
          poiId: nextPoi.id,
          label: nextPoi.label,
        };
      }
    }

    return { capturedWaypoint, inHazard };
  }

  /**
   * Advances simulation by `repeat` physics ticks (macro-action step).
   */
  step(
    action: DroneActionIndex,
    repeat = DRONE_ACTION_REPEAT,
    dt = DRONE_DT,
  ): { capturedWaypoint: boolean; inHazard: boolean } {
    let capturedAny = false;
    let hazardAny = false;
    for (let i = 0; i < repeat; i++) {
      const r = this.stepTick(action, dt);
      if (r.capturedWaypoint) capturedAny = true;
      if (r.inHazard) hazardAny = true;
    }
    return { capturedWaypoint: capturedAny, inHazard: hazardAny };
  }

  snapshot(): DroneWorldSnapshot {
    return {
      drone: {
        ...this.drone,
        motorThrusts: [...this.drone.motorThrusts] as [number, number, number, number],
      },
      target: { ...this.target },
      hazards: this.hazards.map((h) => ({ ...h })),
      wind: { ...this.wind },
      tourActive: this.tourActive,
      tourIndex: this.tourIndex,
      waypointsReached: this.waypointsReached,
      hazardHits: this.hazardHits,
      nearMisses: this.nearMisses,
      inHazard: this.isInHazard(),
      minHazardClearance: this.getMinHazardClearance(),
      distToTarget: this.getDistToTarget(),
      stepCount: this.stepCount,
      simTime: this.simTime,
      stormEnabled: this.isStormEnabled(),
      intruderEnabled: this.isIntruderEnabled(),
    };
  }
}
