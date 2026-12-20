import { CITY_MAP, getZoneAt, type ZoneType } from './map.js';

export type TrafficLightPhase = 'green' | 'amber' | 'red';

export interface TrafficLightState {
  id: string;
  nodeId: string;
  x: number;
  z: number;
  state: TrafficLightPhase;
  timer: number;
  forcedRedTimer: number;
}

export interface NpcVehicle {
  id: string;
  x: number;
  z: number;
  heading: number;
  speed: number;
  targetSpeed: number;
  width: number;
  length: number;
  color: string;
  zone: ZoneType;
  loopNodeIds: string[];
  segmentIndex: number;
  segmentT: number;
  braking: boolean;
  hardBrakeTimer: number;
}

export interface PedestrianAgent {
  id: string;
  x: number;
  z: number;
  heading: number;
  speed: number;
  radius: number;
  color: string;
  zone: ZoneType;
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  progress: number;
  direction: 1 | -1;
  jaywalking: boolean;
  jaywalkTimer: number;
}

export interface CyclistAgent {
  id: string;
  x: number;
  z: number;
  heading: number;
  speed: number;
  radius: number;
  color: string;
  zone: ZoneType;
  loopNodeIds: string[];
  segmentIndex: number;
  segmentT: number;
}

export interface RoadblockObstacle {
  id: string;
  x: number;
  z: number;
  heading: number;
  width: number;
  length: number;
  remainingSec: number;
}

const GREEN_DURATION = 10.0;
const AMBER_DURATION = 2.5;
const RED_DURATION = 9.5;
const FULL_CYCLE = GREEN_DURATION + AMBER_DURATION + RED_DURATION;

function phaseAtTimer(timer: number): TrafficLightPhase {
  const t = ((timer % FULL_CYCLE) + FULL_CYCLE) % FULL_CYCLE;
  if (t < GREEN_DURATION) return 'green';
  if (t < GREEN_DURATION + AMBER_DURATION) return 'amber';
  return 'red';
}

export function createInitialTrafficLights(): TrafficLightState[] {
  return CITY_MAP.trafficLightPositions.map((spec) => ({
    id: spec.id,
    nodeId: spec.nodeId,
    x: spec.x,
    z: spec.z,
    state: phaseAtTimer(spec.initialPhaseOffset),
    timer: spec.initialPhaseOffset,
    forcedRedTimer: 0,
  }));
}

export function stepTrafficLights(lights: TrafficLightState[], dt: number): void {
  for (const light of lights) {
    if (light.forcedRedTimer > 0) {
      light.forcedRedTimer = Math.max(0, light.forcedRedTimer - dt);
      light.state = 'red';
      continue;
    }
    light.timer = (light.timer + dt) % FULL_CYCLE;
    light.state = phaseAtTimer(light.timer);
  }
}

export function injectRedLightAhead(
  lights: TrafficLightState[],
  egoX: number,
  egoZ: number,
  egoHeading: number,
  durationSec = 8.0,
): TrafficLightState {
  const fwdX = Math.cos(egoHeading);
  const fwdZ = Math.sin(egoHeading);

  let best = lights[0];
  let bestScore = Infinity;

  for (const light of lights) {
    const dx = light.x - egoX;
    const dz = light.z - egoZ;
    const dist = Math.hypot(dx, dz);
    const along = dx * fwdX + dz * fwdZ;
    // Prefer a light ahead of ego; fall back to nearest light overall
    const score = along >= -2 ? dist : dist + 150;
    if (score < bestScore) {
      bestScore = score;
      best = light;
    }
  }

  best.forcedRedTimer = durationSec;
  best.state = 'red';
  return best;
}

// ---------------------------------------------------------------------------
// NPC Cars (~12 vehicles across Rocade, Roundabouts, Downtown, Neighborhoods)
// ---------------------------------------------------------------------------

const ROCADE_LOOP = [
  'rr_e', 'rr_ene', 'rr_ne', 'rr_nne', 'rr_n', 'rr_nnw', 'rr_nw', 'rr_wnw',
  'rr_w', 'rr_wsw', 'rr_sw', 'rr_ssw', 'rr_s', 'rr_sse', 'rr_se', 'rr_ese',
];

const DOWNTOWN_OUTER_LOOP = [
  'dt_nw', 'dt_n', 'dt_ne', 'dt_e', 'dt_se', 'dt_s', 'dt_sw', 'dt_w',
];

const DOWNTOWN_CROSS_LOOP = [
  'dt_w', 'dt_c', 'dt_e', 'dt_ne', 'dt_n', 'dt_c', 'dt_s', 'dt_sw',
];

const EAST_ROUNDABOUT_LOOP = [
  'rb_e_w', 'rb_e_s', 'rb_e_e', 'rb_e_n',
];

const WEST_ROUNDABOUT_LOOP = [
  'rb_w_e', 'rb_w_n', 'rb_w_w', 'rb_w_s',
];

const NORTH_RES_LOOP = [
  'res_w', 'res_c', 'res_e', 'res_ne', 'res_nc', 'res_nw',
];

const SOUTH_COM_LOOP = [
  'com_w', 'com_c', 'com_e', 'com_se', 'com_s', 'com_sw',
];

interface NpcRouteSeed {
  id: string;
  loop: string[];
  startIdx: number;
  startT: number;
  targetSpeed: number;
  color: string;
}

const NPC_SEEDS: NpcRouteSeed[] = [
  // 4 fast cars on the Rocade (ring_road)
  { id: 'npc_rr_1', loop: ROCADE_LOOP, startIdx: 0, startT: 0.2, targetSpeed: 21, color: '#38bdf8' },
  { id: 'npc_rr_2', loop: ROCADE_LOOP, startIdx: 4, startT: 0.4, targetSpeed: 22, color: '#f8fafc' },
  { id: 'npc_rr_3', loop: ROCADE_LOOP, startIdx: 8, startT: 0.1, targetSpeed: 19, color: '#fb7185' },
  { id: 'npc_rr_4', loop: ROCADE_LOOP, startIdx: 12, startT: 0.5, targetSpeed: 23, color: '#a78bfa' },
  // 4 downtown cars
  { id: 'npc_dt_1', loop: DOWNTOWN_OUTER_LOOP, startIdx: 0, startT: 0.3, targetSpeed: 8.5, color: '#94a3b8' },
  { id: 'npc_dt_2', loop: DOWNTOWN_OUTER_LOOP, startIdx: 4, startT: 0.2, targetSpeed: 8.0, color: '#60a5fa' },
  { id: 'npc_dt_3', loop: DOWNTOWN_CROSS_LOOP, startIdx: 1, startT: 0.5, targetSpeed: 7.5, color: '#f59e0b' },
  { id: 'npc_dt_4', loop: DOWNTOWN_CROSS_LOOP, startIdx: 5, startT: 0.1, targetSpeed: 8.2, color: '#cbd5e1' },
  // 2 roundabout cars
  { id: 'npc_rb_e', loop: EAST_ROUNDABOUT_LOOP, startIdx: 0, startT: 0.3, targetSpeed: 8.5, color: '#34d399' },
  { id: 'npc_rb_w', loop: WEST_ROUNDABOUT_LOOP, startIdx: 2, startT: 0.4, targetSpeed: 8.5, color: '#fbbf24' },
  // 2 residential / commercial cars
  { id: 'npc_res_n', loop: NORTH_RES_LOOP, startIdx: 1, startT: 0.2, targetSpeed: 7.0, color: '#e2e8f0' },
  { id: 'npc_com_s', loop: SOUTH_COM_LOOP, startIdx: 0, startT: 0.5, targetSpeed: 7.0, color: '#818cf8' },
];

function sampleLoopPose(loopNodeIds: string[], segmentIndex: number, segmentT: number) {
  const n = loopNodeIds.length;
  const fromNode = CITY_MAP.nodeById[loopNodeIds[segmentIndex % n]];
  const toNode = CITY_MAP.nodeById[loopNodeIds[(segmentIndex + 1) % n]];
  const x = fromNode.x + (toNode.x - fromNode.x) * segmentT;
  const z = fromNode.z + (toNode.z - fromNode.z) * segmentT;
  const heading = Math.atan2(toNode.z - fromNode.z, toNode.x - fromNode.x);
  // Slight right-hand lane offset (+1.7m right of centerline)
  const rightX = Math.sin(heading) * 1.7;
  const rightZ = -Math.cos(heading) * 1.7;
  return { x: x + rightX, z: z + rightZ, heading };
}

export function createInitialNpcCars(): NpcVehicle[] {
  return NPC_SEEDS.map((seed) => {
    const pose = sampleLoopPose(seed.loop, seed.startIdx, seed.startT);
    return {
      id: seed.id,
      x: pose.x,
      z: pose.z,
      heading: pose.heading,
      speed: seed.targetSpeed * 0.7,
      targetSpeed: seed.targetSpeed,
      width: 1.9,
      length: 4.3,
      color: seed.color,
      zone: getZoneAt(pose.x, pose.z),
      loopNodeIds: seed.loop,
      segmentIndex: seed.startIdx,
      segmentT: seed.startT,
      braking: false,
      hardBrakeTimer: 0,
    };
  });
}

export function stepNpcCars(
  cars: NpcVehicle[],
  lights: TrafficLightState[],
  roadblocks: RoadblockObstacle[],
  egoX: number,
  egoZ: number,
  dt: number,
): void {
  for (const car of cars) {
    if (car.hardBrakeTimer > 0) {
      car.hardBrakeTimer = Math.max(0, car.hardBrakeTimer - dt);
      car.braking = true;
      car.speed = Math.max(0, car.speed - 12 * dt);
      continue;
    }

    const fwdX = Math.cos(car.heading);
    const fwdZ = Math.sin(car.heading);
    let desiredSpeed = car.targetSpeed;
    let shouldBrake = false;

    // Check red traffic lights ahead
    for (const light of lights) {
      if (light.state === 'green') continue;
      const dx = light.x - car.x;
      const dz = light.z - car.z;
      const along = dx * fwdX + dz * fwdZ;
      const lateral = Math.abs(-dx * fwdZ + dz * fwdX);
      if (along > 3.0 && along < 12.0 && lateral < 4.5) {
        desiredSpeed = 0;
        shouldBrake = true;
        break;
      }
    }

    // Check roadblocks ahead
    for (const rb of roadblocks) {
      const dx = rb.x - car.x;
      const dz = rb.z - car.z;
      const along = dx * fwdX + dz * fwdZ;
      const lateral = Math.abs(-dx * fwdZ + dz * fwdX);
      if (along > 0 && along < 14 && lateral < 3.5) {
        desiredSpeed = 0;
        shouldBrake = true;
        break;
      }
    }

    // Check ego vehicle ahead in the same lane (avoid deadlocking perpendicular cross-traffic)
    const egoDx = egoX - car.x;
    const egoDz = egoZ - car.z;
    const egoAlong = egoDx * fwdX + egoDz * fwdZ;
    const egoLat = Math.abs(-egoDx * fwdZ + egoDz * fwdX);
    if (egoAlong > 0.5 && egoAlong < 12.5 && egoLat < 2.3) {
      desiredSpeed = 0;
      shouldBrake = true;
      if (egoAlong < 5.5) {
        car.speed = 0;
      }
    }

    // Check other NPC cars ahead
    for (const other of cars) {
      if (other.id === car.id) continue;
      const dx = other.x - car.x;
      const dz = other.z - car.z;
      const along = dx * fwdX + dz * fwdZ;
      const lateral = Math.abs(-dx * fwdZ + dz * fwdX);
      if (along > 1.5 && along < 10.5 && lateral < 2.6) {
        desiredSpeed = Math.min(desiredSpeed, other.speed * 0.8);
        if (along < 7.0) shouldBrake = true;
      }
    }

    car.braking = shouldBrake;
    const accel = desiredSpeed > car.speed ? 4.5 : -9.0;
    car.speed = Math.max(0, car.speed + accel * dt);
    if (accel > 0 && car.speed > desiredSpeed) car.speed = desiredSpeed;

    // Advance along loop
    const n = car.loopNodeIds.length;
    const fromNode = CITY_MAP.nodeById[car.loopNodeIds[car.segmentIndex % n]];
    const toNode = CITY_MAP.nodeById[car.loopNodeIds[(car.segmentIndex + 1) % n]];
    const segLen = Math.max(0.1, Math.hypot(toNode.x - fromNode.x, toNode.z - fromNode.z));
    car.segmentT += (car.speed * dt) / segLen;
    while (car.segmentT >= 1) {
      car.segmentT -= 1;
      car.segmentIndex = (car.segmentIndex + 1) % n;
    }

    const pose = sampleLoopPose(car.loopNodeIds, car.segmentIndex, car.segmentT);
    car.x = pose.x;
    car.z = pose.z;
    car.heading = pose.heading;
    car.zone = getZoneAt(car.x, car.z);
  }
}

export function injectHardBrakeAhead(
  cars: NpcVehicle[],
  egoX: number,
  egoZ: number,
  egoHeading: number,
): NpcVehicle {
  // Reposition the last downtown/neighborhood NPC directly ahead of ego and slam its brakes
  const target = cars[cars.length - 1];
  const placeDist = 14.5;
  target.x = Math.max(-110, Math.min(110, egoX + Math.cos(egoHeading) * placeDist));
  target.z = Math.max(-110, Math.min(110, egoZ + Math.sin(egoHeading) * placeDist));
  target.heading = egoHeading;
  target.speed = 2.0;
  target.braking = true;
  target.hardBrakeTimer = 6.0;
  target.zone = getZoneAt(target.x, target.z);
  return target;
}

// ---------------------------------------------------------------------------
// Pedestrians (~16 walking sidewalks & crosswalks, denser downtown & school)
// ---------------------------------------------------------------------------

interface PedSeed {
  id: string;
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  speed: number;
  progress: number;
  color: string;
}

const PEDESTRIAN_SEEDS: PedSeed[] = [
  // 8 Downtown pedestrians (crosswalks spanning sidewalk-to-sidewalk outside 12m roads)
  { id: 'ped_dt_1', startX: -7.5, startZ: 7.2, endX: 7.5, endZ: 7.2, speed: 1.4, progress: 0.2, color: '#f97316' },
  { id: 'ped_dt_2', startX: -7.5, startZ: -7.2, endX: 7.5, endZ: -7.2, speed: 1.35, progress: 0.7, color: '#ec4899' },
  { id: 'ped_dt_3', startX: 7.2, startZ: -7.5, endX: 7.2, endZ: 7.5, speed: 1.45, progress: 0.4, color: '#eab308' },
  { id: 'ped_dt_4', startX: -7.2, startZ: -7.5, endX: -7.2, endZ: 7.5, speed: 1.35, progress: 0.85, color: '#22d3ee' },
  { id: 'ped_dt_5', startX: -21, startZ: -7.5, endX: -21, endZ: 7.5, speed: 1.35, progress: 0.3, color: '#fb7185' },
  { id: 'ped_dt_6', startX: 21, startZ: -7.5, endX: 21, endZ: 7.5, speed: 1.45, progress: 0.6, color: '#a855f7' },
  { id: 'ped_dt_7', startX: -22, startZ: 21, endX: -6, endZ: 21, speed: 1.25, progress: 0.5, color: '#38bdf8' },
  { id: 'ped_dt_8', startX: 6, startZ: -21, endX: 22, endZ: -21, speed: 1.25, progress: 0.15, color: '#4ade80' },
  // 6 North School-zone pedestrians (École Nord)
  { id: 'ped_sch_1', startX: -16, startZ: 48, endX: -16, endZ: 60, speed: 1.4, progress: 0.25, color: '#facc15' },
  { id: 'ped_sch_2', startX: -6, startZ: 48, endX: -6, endZ: 60, speed: 1.35, progress: 0.75, color: '#fb923c' },
  { id: 'ped_sch_3', startX: -6, startZ: 62, endX: 6, endZ: 62, speed: 1.3, progress: 0.5, color: '#f43f5e' },
  { id: 'ped_sch_4', startX: -26, startZ: 60, endX: -10, endZ: 60, speed: 1.2, progress: 0.35, color: '#34d399' },
  { id: 'ped_sch_5', startX: 8, startZ: 60, endX: 24, endZ: 60, speed: 1.25, progress: 0.65, color: '#60a5fa' },
  { id: 'ped_sch_6', startX: -14, startZ: 69, endX: 4, endZ: 69, speed: 1.15, progress: 0.4, color: '#c084fc' },
  // 2 Commercial parking lot pedestrians
  { id: 'ped_mall_1', startX: -6.5, startZ: -55, endX: 6.5, endZ: -55, speed: 1.25, progress: 0.3, color: '#f472b6' },
  { id: 'ped_mall_2', startX: -18, startZ: -74, endX: 18, endZ: -74, speed: 1.2, progress: 0.6, color: '#2dd4bf' },
];

export function createInitialPedestrians(): PedestrianAgent[] {
  return PEDESTRIAN_SEEDS.map((seed) => {
    const x = seed.startX + (seed.endX - seed.startX) * seed.progress;
    const z = seed.startZ + (seed.endZ - seed.startZ) * seed.progress;
    const heading = Math.atan2(seed.endZ - seed.startZ, seed.endX - seed.startX);
    return {
      id: seed.id,
      x,
      z,
      heading,
      speed: seed.speed,
      radius: 0.45,
      color: seed.color,
      zone: getZoneAt(x, z),
      startX: seed.startX,
      startZ: seed.startZ,
      endX: seed.endX,
      endZ: seed.endZ,
      progress: seed.progress,
      direction: 1,
      jaywalking: false,
      jaywalkTimer: 0,
    };
  });
}

export function stepPedestrians(
  peds: PedestrianAgent[],
  dt: number,
  egoX = 9999,
  egoZ = 9999,
  egoSpeed = 0,
): void {
  for (let idx = 0; idx < peds.length; idx++) {
    const ped = peds[idx];
    if (ped.jaywalkTimer > 0) {
      ped.jaywalkTimer = Math.max(0, ped.jaywalkTimer - dt);
      if (ped.jaywalkTimer === 0) {
        ped.jaywalking = false;
        const seed = PEDESTRIAN_SEEDS[idx];
        if (seed) {
          ped.startX = seed.startX;
          ped.startZ = seed.startZ;
          ped.endX = seed.endX;
          ped.endZ = seed.endZ;
          ped.progress = seed.progress;
        }
      }
    }

    const segLen = Math.max(0.5, Math.hypot(ped.endX - ped.startX, ped.endZ - ped.startZ));
    const dx = (ped.endX - ped.startX) * ped.direction;
    const dz = (ped.endZ - ped.startZ) * ped.direction;
    const dirX = dx / segLen;
    const dirZ = dz / segLen;

    // Only pause if ego is actively moving toward the pedestrian; if ego stopped to yield, finish crossing!
    const toEgoX = egoX - ped.x;
    const toEgoZ = egoZ - ped.z;
    const egoDist = Math.hypot(toEgoX, toEgoZ);
    const walkingIntoMovingEgo =
      Math.abs(egoSpeed) > 0.5 && egoDist < 2.6 && toEgoX * dirX + toEgoZ * dirZ > 0.2;

    if (!walkingIntoMovingEgo) {
      const effSpeed = ped.jaywalking ? 2.6 : ped.speed;
      ped.progress += (ped.direction * effSpeed * dt) / segLen;
      if (ped.progress >= 1) {
        ped.progress = 1;
        ped.direction = -1;
      } else if (ped.progress <= 0) {
        ped.progress = 0;
        ped.direction = 1;
      }

      ped.x = ped.startX + (ped.endX - ped.startX) * ped.progress;
      ped.z = ped.startZ + (ped.endZ - ped.startZ) * ped.progress;
    }

    const curDx = (ped.endX - ped.startX) * ped.direction;
    const curDz = (ped.endZ - ped.startZ) * ped.direction;
    ped.heading = Math.atan2(curDz, curDx);
    ped.zone = getZoneAt(ped.x, ped.z);
  }
}

export function injectPedestrianJaywalk(
  peds: PedestrianAgent[],
  egoX: number,
  egoZ: number,
  egoHeading: number,
): PedestrianAgent {
  const ped = peds[0];
  const fwdX = Math.cos(egoHeading);
  const fwdZ = Math.sin(egoHeading);
  const leftX = -fwdZ;
  const leftZ = fwdX;

  const aheadDist = 11.5;
  const cx = egoX + fwdX * aheadDist;
  const cz = egoZ + fwdZ * aheadDist;

  // Cross full road width (+8m to -8m) so pedestrian clears the lane onto the opposite sidewalk
  ped.startX = cx + leftX * 8.0;
  ped.startZ = cz + leftZ * 8.0;
  ped.endX = cx - leftX * 8.0;
  ped.endZ = cz - leftZ * 8.0;
  ped.progress = 0.28;
  ped.direction = 1;
  ped.jaywalking = true;
  ped.jaywalkTimer = 6.5;
  ped.x = ped.startX + (ped.endX - ped.startX) * ped.progress;
  ped.z = ped.startZ + (ped.endZ - ped.startZ) * ped.progress;
  ped.heading = Math.atan2(ped.endZ - ped.startZ, ped.endX - ped.startX);
  ped.zone = getZoneAt(ped.x, ped.z);
  return ped;
}

// ---------------------------------------------------------------------------
// Cyclists (~6 riding downtown & residential bike lanes)
// ---------------------------------------------------------------------------

interface CyclistSeed {
  id: string;
  loop: string[];
  startIdx: number;
  startT: number;
  speed: number;
  color: string;
}

const CYCLIST_SEEDS: CyclistSeed[] = [
  { id: 'cyc_1', loop: DOWNTOWN_OUTER_LOOP, startIdx: 1, startT: 0.4, speed: 5.0, color: '#22c55e' },
  { id: 'cyc_2', loop: DOWNTOWN_OUTER_LOOP, startIdx: 5, startT: 0.7, speed: 4.8, color: '#06b6d4' },
  { id: 'cyc_3', loop: DOWNTOWN_CROSS_LOOP, startIdx: 2, startT: 0.3, speed: 4.6, color: '#eab308' },
  { id: 'cyc_4', loop: NORTH_RES_LOOP, startIdx: 0, startT: 0.5, speed: 4.9, color: '#10b981' },
  { id: 'cyc_5', loop: NORTH_RES_LOOP, startIdx: 3, startT: 0.2, speed: 4.5, color: '#38bdf8' },
  { id: 'cyc_6', loop: SOUTH_COM_LOOP, startIdx: 2, startT: 0.6, speed: 4.7, color: '#f97316' },
];

function sampleBikeLanePose(loopNodeIds: string[], segmentIndex: number, segmentT: number) {
  const n = loopNodeIds.length;
  const fromNode = CITY_MAP.nodeById[loopNodeIds[segmentIndex % n]];
  const toNode = CITY_MAP.nodeById[loopNodeIds[(segmentIndex + 1) % n]];
  const x = fromNode.x + (toNode.x - fromNode.x) * segmentT;
  const z = fromNode.z + (toNode.z - fromNode.z) * segmentT;
  const heading = Math.atan2(toNode.z - fromNode.z, toNode.x - fromNode.x);
  // Bike lane along outer right curb (+3.2m right of centerline)
  const rightX = Math.sin(heading) * 3.2;
  const rightZ = -Math.cos(heading) * 3.2;
  return { x: x + rightX, z: z + rightZ, heading };
}

export function createInitialCyclists(): CyclistAgent[] {
  return CYCLIST_SEEDS.map((seed) => {
    const pose = sampleBikeLanePose(seed.loop, seed.startIdx, seed.startT);
    return {
      id: seed.id,
      x: pose.x,
      z: pose.z,
      heading: pose.heading,
      speed: seed.speed,
      radius: 0.65,
      color: seed.color,
      zone: getZoneAt(pose.x, pose.z),
      loopNodeIds: seed.loop,
      segmentIndex: seed.startIdx,
      segmentT: seed.startT,
    };
  });
}

export function stepCyclists(cyclists: CyclistAgent[], dt: number): void {
  for (const cyc of cyclists) {
    const n = cyc.loopNodeIds.length;
    const fromNode = CITY_MAP.nodeById[cyc.loopNodeIds[cyc.segmentIndex % n]];
    const toNode = CITY_MAP.nodeById[cyc.loopNodeIds[(cyc.segmentIndex + 1) % n]];
    const segLen = Math.max(0.1, Math.hypot(toNode.x - fromNode.x, toNode.z - fromNode.z));
    cyc.segmentT += (cyc.speed * dt) / segLen;
    while (cyc.segmentT >= 1) {
      cyc.segmentT -= 1;
      cyc.segmentIndex = (cyc.segmentIndex + 1) % n;
    }
    const pose = sampleBikeLanePose(cyc.loopNodeIds, cyc.segmentIndex, cyc.segmentT);
    cyc.x = pose.x;
    cyc.z = pose.z;
    cyc.heading = pose.heading;
    cyc.zone = getZoneAt(cyc.x, cyc.z);
  }
}

export function createRoadblockAhead(
  egoX: number,
  egoZ: number,
  egoHeading: number,
  counter: number,
): RoadblockObstacle {
  const aheadDist = 17.0;
  return {
    id: `roadblock_${counter}`,
    x: Math.max(-110, Math.min(110, egoX + Math.cos(egoHeading) * aheadDist)),
    z: Math.max(-110, Math.min(110, egoZ + Math.sin(egoHeading) * aheadDist)),
    heading: egoHeading,
    width: 3.4,
    length: 2.2,
    remainingSec: 12.0,
  };
}
