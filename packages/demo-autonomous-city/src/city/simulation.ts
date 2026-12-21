import {
  CITY_MAP,
  computeRoute,
  getFreeParkingBays,
  getParkingBayById,
  getSpeedLimitAt,
  getZoneAt,
  projectToRoad,
  resolveBuildingCollision,
  type CityRoute,
  type ParkingBay,
  type ZoneType,
} from './map.js';
import {
  createInitialCyclists,
  createInitialNpcCars,
  createInitialPedestrians,
  createInitialTrafficLights,
  createRoadblockAhead,
  injectHardBrakeAhead,
  injectPedestrianJaywalk,
  injectRedLightAhead,
  stepCyclists,
  stepNpcCars,
  stepPedestrians,
  stepTrafficLights,
  type CyclistAgent,
  type NpcVehicle,
  type PedestrianAgent,
  type RoadblockObstacle,
  type TrafficLightState,
} from './traffic.js';

export const CITY_ACTION_NAMES = [
  'left_accel',
  'straight_accel',
  'right_accel',
  'brake',
  'reverse_left',
  'reverse_right',
] as const;

export type CityActionName = (typeof CITY_ACTION_NAMES)[number];
export type CityActionIndex = 0 | 1 | 2 | 3 | 4 | 5;
export type GearMode = 'D' | 'R' | 'P';
export type SimulationMode = 'navigate' | 'autopark' | 'parked';
export type EventKind = 'pedestrian_jaywalk' | 'red_light' | 'hard_brake' | 'roadblock';

export interface EgoState {
  x: number;
  z: number;
  /** Heading in radians: 0 = +X (East), PI/2 = +Z (North). */
  heading: number;
  /** Signed longitudinal speed in m/s: [-4, 25]. */
  speed: number;
  /** Front wheel steering angle in radians: [-0.68, 0.68]. Positive turns left (+heading). */
  steering: number;
  gear: GearMode;
  zone: ZoneType;
  speedLimitKmh: number;
  /** Signed lateral offset from right-hand lane center (m); + is too far right, - is too far left. */
  laneError: number;
  /** True when ego is on a drivable road, roundabout, or inside the South parking lot. */
  isOnRoad: boolean;
  /** True on steps where ego collided with a building wall. */
  hitBuilding: boolean;
  /** True on steps where ego mounted a sidewalk/curb outside drivable surfaces. */
  hitCurb: boolean;
}

export interface InjectedEventBanner {
  kind: EventKind;
  label: string;
  x: number;
  z: number;
  remainingSec: number;
}

export interface CitySnapshot {
  ego: EgoState;
  route: CityRoute;
  waypointIndex: number;
  destination: { x: number; z: number; label: string };
  mode: SimulationMode;
  targetBayId: string | null;
  npcCars: NpcVehicle[];
  pedestrians: PedestrianAgent[];
  cyclists: CyclistAgent[];
  trafficLights: TrafficLightState[];
  roadblocks: RoadblockObstacle[];
  injectedEvent: InjectedEventBanner | null;
  simTime: number;
  stepCount: number;
  collisions: number;
  nearMisses: number;
}

export const EGO_MAX_FORWARD_SPEED = 25.0; // 90 km/h
export const EGO_MAX_REVERSE_SPEED = -4.0; // -14.4 km/h
export const EGO_MAX_STEER_RAD = 0.68;
export const EGO_WHEELBASE_M = 2.4;

export function normalizeAngle(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export interface EgoKinematicsPose {
  x: number;
  z: number;
  heading: number;
  speed: number;
  steering: number;
}

/**
 * Pure bicycle-model kinematics step for the ego vehicle.
 * Features speed-dependent steering damping (tight lock at low speed for
 * 90° turns & Auto-Park, smooth stability at highway speed) and realistic
 * longitudinal acceleration/braking.
 * Exported for both CitySimulation and JEPA candidate arc rollouts.
 */
export function stepEgoKinematics(
  pose: EgoKinematicsPose,
  action: number,
  dt: number,
): EgoKinematicsPose {
  const a = clamp(Math.round(action), 0, 5) as CityActionIndex;

  // Speed-dependent steering limit preserves full nimble lock <= 22 km/h for city turns,
  // roundabouts, and Auto-Park while clamping tightly at highway speeds on the Rocade.
  const excessSpeed = Math.max(0, Math.abs(pose.speed) - 6.0);
  const maxSteer = EGO_MAX_STEER_RAD / (1 + 0.052 * excessSpeed * excessSpeed);

  let targetSteer = 0;
  let accel = 0;
  let braking = false;
  let reversing = false;

  switch (a) {
    case 0: // left_accel
      targetSteer = Math.min(0.56, maxSteer);
      accel = 4.2;
      break;
    case 1: // straight_accel
      targetSteer = 0;
      accel = 4.6;
      break;
    case 2: // right_accel
      targetSteer = -Math.min(0.56, maxSteer);
      accel = 4.2;
      break;
    case 3: // brake
      targetSteer = 0;
      braking = true;
      break;
    case 4: // reverse_left
      targetSteer = Math.min(0.64, maxSteer);
      accel = -3.5;
      reversing = true;
      break;
    case 5: // reverse_right
      targetSteer = -Math.min(0.64, maxSteer);
      accel = -3.5;
      reversing = true;
      break;
  }

  // Smooth steering actuator with slightly faster self-centering toward 0
  const maxSteerRate = targetSteer === 0 ? 3.4 : 2.6; // rad/s
  const steerDelta = clamp(targetSteer - pose.steering, -maxSteerRate * dt, maxSteerRate * dt);
  const steering = clamp(pose.steering + steerDelta, -maxSteer, maxSteer);

  let speed = pose.speed;
  if (braking) {
    const decel = 10.5 * dt;
    if (Math.abs(speed) <= decel) {
      speed = 0;
    } else {
      speed -= Math.sign(speed) * decel;
    }
  } else if (reversing) {
    if (speed > 0.2) {
      // Brake smoothly before shifting into reverse
      speed = Math.max(0, speed - 9.5 * dt);
    } else {
      speed = clamp(speed + accel * dt, EGO_MAX_REVERSE_SPEED, 0);
    }
  } else {
    if (speed < -0.2) {
      // Brake smoothly before shifting into drive
      speed = Math.min(0, speed + 8.5 * dt);
    } else {
      // Realistic aerodynamic/rolling drag + mild tire scrub during sharp turns
      const aeroDrag = 0.0045 * speed * speed;
      const cornerScrub = 0.35 * Math.abs(steering) * Math.abs(speed);
      speed = clamp(speed + (accel - aeroDrag - cornerScrub) * dt, 0, EGO_MAX_FORWARD_SPEED);
    }
  }

  const yawRate = (speed / EGO_WHEELBASE_M) * Math.tan(steering);
  const heading = normalizeAngle(pose.heading + yawRate * dt);
  const x = clamp(pose.x + speed * Math.cos(heading) * dt, -115, 115);
  const z = clamp(pose.z + speed * Math.sin(heading) * dt, -115, 115);

  return { x, z, heading, speed, steering };
}

export class CitySimulation {
  ego!: EgoState;
  route!: CityRoute;
  waypointIndex = 0;
  destination: { x: number; z: number; label: string } = { x: 95, z: 0, label: 'Rocade Express' };
  mode: SimulationMode = 'navigate';
  targetBayId: string | null = null;
  npcCars: NpcVehicle[] = [];
  pedestrians: PedestrianAgent[] = [];
  cyclists: CyclistAgent[] = [];
  trafficLights: TrafficLightState[] = [];
  roadblocks: RoadblockObstacle[] = [];
  injectedEvent: InjectedEventBanner | null = null;
  simTime = 0;
  stepCount = 0;
  collisions = 0;
  nearMisses = 0;

  private roadblockCounter = 0;

  constructor() {
    this.reset();
  }

  reset(): CitySnapshot {
    const startX = -28;
    const startZ = -2.1; // Right-hand lane center when facing East (+X)
    const startHeading = 0; // Facing East toward downtown center & Rocade
    const startZone = getZoneAt(startX, startZ);
    const startProj = projectToRoad(startX, startZ, startHeading);
    this.ego = {
      x: startX,
      z: startZ,
      heading: startHeading,
      speed: 0,
      steering: 0,
      gear: 'D',
      zone: startZone,
      speedLimitKmh: getSpeedLimitAt(startX, startZ),
      laneError: startProj.signedRightLaneError,
      isOnRoad: startProj.isOnRoad,
      hitBuilding: false,
      hitCurb: false,
    };
    this.mode = 'navigate';
    this.targetBayId = null;
    this.destination = { x: 95, z: 45, label: 'Rocade Express' };
    this.route = computeRoute(
      startX,
      startZ,
      this.destination.x,
      this.destination.z,
      this.ego.heading,
    );
    this.waypointIndex = 0;

    this.npcCars = createInitialNpcCars();
    this.pedestrians = createInitialPedestrians();
    this.cyclists = createInitialCyclists();
    this.trafficLights = createInitialTrafficLights();
    this.roadblocks = [];
    this.injectedEvent = null;
    this.simTime = 0;
    this.stepCount = 0;
    this.collisions = 0;
    this.nearMisses = 0;
    this.roadblockCounter = 0;

    return this.getSnapshot();
  }

  setDestination(x: number, z: number, label = 'Destination personnalisée'): CityRoute {
    const clampedX = clamp(x, -110, 110);
    const clampedZ = clamp(z, -110, 110);
    this.mode = 'navigate';
    this.targetBayId = null;
    this.destination = { x: clampedX, z: clampedZ, label };
    this.route = computeRoute(this.ego.x, this.ego.z, clampedX, clampedZ, this.ego.heading);
    this.waypointIndex = 0;
    if (this.ego.gear === 'P') {
      this.ego.gear = 'D';
    }
    return this.route;
  }

  setDestinationPoi(poiId: string): CityRoute {
    const poi = CITY_MAP.pois.find((p) => p.id === poiId) ?? CITY_MAP.pois[0];
    return this.setDestination(poi.x, poi.z, poi.name);
  }

  startAutoPark(
    bayId?: string,
    options: { teleportToLot?: boolean } = {},
  ): ParkingBay {
    const freeBays = getFreeParkingBays();
    let bay = bayId ? getParkingBayById(bayId) : undefined;
    if (!bay || bay.occupied) {
      bay = freeBays[0];
    }

    if (options.teleportToLot) {
      // Place ego cleanly in the wide parking aisle just past the bay, ready to reverse-park
      this.ego.x = bay.approachX + 4.5;
      this.ego.z = bay.approachZ;
      this.ego.heading = 0; // Facing East along aisle
      this.ego.speed = 0;
      this.ego.steering = 0;
      this.ego.zone = getZoneAt(this.ego.x, this.ego.z);
      this.ego.speedLimitKmh = getSpeedLimitAt(this.ego.x, this.ego.z);
      const proj = projectToRoad(this.ego.x, this.ego.z, this.ego.heading);
      this.ego.laneError = proj.signedRightLaneError;
      this.ego.isOnRoad = proj.isOnRoad;
      this.ego.hitBuilding = false;
      this.ego.hitCurb = false;
    }

    this.mode = 'autopark';
    this.targetBayId = bay.id;
    this.destination = { x: bay.x, z: bay.z, label: `Auto-Park ${bay.label}` };
    this.route = computeRoute(
      this.ego.x,
      this.ego.z,
      bay.approachX,
      bay.approachZ,
      this.ego.heading,
    );
    // Append the final bay pose as the terminal waypoint
    this.route.waypoints.push({
      x: bay.x,
      z: bay.z,
      speedLimitKmh: 15,
      zone: 'commercial_parking',
    });
    this.waypointIndex = 0;
    this.ego.gear = 'D';
    return bay;
  }

  triggerEvent(kind: EventKind): InjectedEventBanner {
    let banner: InjectedEventBanner;

    switch (kind) {
      case 'pedestrian_jaywalk': {
        const ped = injectPedestrianJaywalk(
          this.pedestrians,
          this.ego.x,
          this.ego.z,
          this.ego.heading,
        );
        banner = {
          kind,
          label: 'Piéton surgit sur la chaussée',
          x: ped.x,
          z: ped.z,
          remainingSec: 6.5,
        };
        break;
      }
      case 'red_light': {
        const light = injectRedLightAhead(
          this.trafficLights,
          this.ego.x,
          this.ego.z,
          this.ego.heading,
          8.0,
        );
        banner = {
          kind,
          label: 'Feu rouge forcé devant le véhicule',
          x: light.x,
          z: light.z,
          remainingSec: 8.0,
        };
        break;
      }
      case 'hard_brake': {
        const car = injectHardBrakeAhead(
          this.npcCars,
          this.ego.x,
          this.ego.z,
          this.ego.heading,
        );
        banner = {
          kind,
          label: 'Freinage brusque véhicule devant',
          x: car.x,
          z: car.z,
          remainingSec: 6.0,
        };
        break;
      }
      case 'roadblock': {
        this.roadblockCounter += 1;
        const rb = createRoadblockAhead(
          this.ego.x,
          this.ego.z,
          this.ego.heading,
          this.roadblockCounter,
        );
        // Keep at most 2 active roadblocks
        if (this.roadblocks.length >= 2) this.roadblocks.shift();
        this.roadblocks.push(rb);
        banner = {
          kind,
          label: 'Zone de travaux / obstacle sur la voie',
          x: rb.x,
          z: rb.z,
          remainingSec: rb.remainingSec,
        };
        break;
      }
    }

    this.injectedEvent = banner;
    return banner;
  }

  step(action: number, dt = 1 / 30): CitySnapshot {
    const safeDt = clamp(dt, 1 / 120, 0.1);
    const a = clamp(Math.round(action), 0, 5) as CityActionIndex;

    this.ego.hitBuilding = false;
    this.ego.hitCurb = false;

    // 1. Step ego kinematics + 2D building & curb physics (unless already parked)
    if (this.mode === 'parked') {
      this.ego.speed = 0;
      this.ego.gear = 'P';
    } else {
      const nextPose = stepEgoKinematics(this.ego, a, safeDt);

      // 1a. Solid circle-vs-AABB building collision resolution (0 wall penetration!)
      const bCol = resolveBuildingCollision(nextPose.x, nextPose.z, 1.35);
      if (bCol.hitBuilding) {
        nextPose.x = bCol.x;
        nextPose.z = bCol.z;
        // Kill velocity into the wall & strongly damp impact speed
        const vx = nextPose.speed * Math.cos(nextPose.heading);
        const vz = nextPose.speed * Math.sin(nextPose.heading);
        const vDotN = vx * bCol.normalX + vz * bCol.normalZ;
        if (vDotN < 0) {
          nextPose.speed *= 0.25;
        } else {
          nextPose.speed *= 0.25;
        }
        if (Math.abs(nextPose.speed) < 0.08) nextPose.speed = 0;
        this.ego.hitBuilding = true;
        this.collisions += 1;
      }

      // 1b. Drivable road-corridor projection & sidewalk/curb resistance
      let proj = projectToRoad(nextPose.x, nextPose.z, nextPose.heading);
      if (!proj.isOnRoad) {
        this.ego.hitCurb = true;
        nextPose.speed *= 0.65;
        const penetration = -proj.distToCurb;
        if (penetration > 0.8) {
          const toRoadX = proj.nearestX - nextPose.x;
          const toRoadZ = proj.nearestZ - nextPose.z;
          const toRoadDist = Math.hypot(toRoadX, toRoadZ);
          if (toRoadDist > 1e-4) {
            const push = (penetration - 0.8) * 0.7;
            nextPose.x = clamp(nextPose.x + (toRoadX / toRoadDist) * push, -115, 115);
            nextPose.z = clamp(nextPose.z + (toRoadZ / toRoadDist) * push, -115, 115);
            // Re-assert building non-penetration after curb pushback
            const reCol = resolveBuildingCollision(nextPose.x, nextPose.z, 1.35);
            if (reCol.hitBuilding) {
              nextPose.x = reCol.x;
              nextPose.z = reCol.z;
            }
            proj = projectToRoad(nextPose.x, nextPose.z, nextPose.heading);
          }
        }
      }

      this.ego.x = nextPose.x;
      this.ego.z = nextPose.z;
      this.ego.heading = nextPose.heading;
      this.ego.speed = nextPose.speed;
      this.ego.steering = nextPose.steering;
      this.ego.zone = getZoneAt(this.ego.x, this.ego.z);
      this.ego.speedLimitKmh = getSpeedLimitAt(this.ego.x, this.ego.z);
      this.ego.laneError = proj.signedRightLaneError;
      this.ego.isOnRoad = proj.isOnRoad;

      if (this.ego.speed < -0.1 || ((a === 4 || a === 5) && this.ego.speed <= 0.15)) {
        this.ego.gear = 'R';
      } else {
        this.ego.gear = 'D';
      }
    }

    // 2. Smooth route waypoint progression (advance within 5.5m or when passed along segment)
    while (this.waypointIndex < this.route.waypoints.length - 1) {
      const wp = this.route.waypoints[this.waypointIndex];
      const nextWp = this.route.waypoints[this.waypointIndex + 1];
      const dist = Math.hypot(wp.x - this.ego.x, wp.z - this.ego.z);
      if (dist < 5.5) {
        this.waypointIndex += 1;
        continue;
      }
      const segX = nextWp.x - wp.x;
      const segZ = nextWp.z - wp.z;
      const segLenSq = segX * segX + segZ * segZ;
      if (segLenSq > 1e-4) {
        const projT = ((this.ego.x - wp.x) * segX + (this.ego.z - wp.z) * segZ) / segLenSq;
        const distToNext = Math.hypot(nextWp.x - this.ego.x, nextWp.z - this.ego.z);
        if (projT > 0.15 && distToNext < dist && dist < 14.0) {
          this.waypointIndex += 1;
          continue;
        }
      }
      break;
    }

    // 3. Auto-Park completion check (strict centering & straight alignment inside bay)
    if (this.mode === 'autopark' && this.targetBayId) {
      const bay = getParkingBayById(this.targetBayId);
      if (bay) {
        const dxBay = Math.abs(this.ego.x - bay.x);
        const dzBay = Math.abs(this.ego.z - bay.z);
        const headingErr = Math.abs(normalizeAngle(this.ego.heading - bay.heading));
        const aligned = headingErr < 0.14 || Math.abs(headingErr - Math.PI) < 0.14;
        if (dxBay < 0.55 && dzBay < 0.65 && aligned && Math.abs(this.ego.speed) < 1.0) {
          this.mode = 'parked';
          this.ego.speed = 0;
          this.ego.gear = 'P';
        }
      }
    }

    // 4. Step traffic lights, roadblocks, NPCs, pedestrians, cyclists
    stepTrafficLights(this.trafficLights, safeDt);

    for (let i = this.roadblocks.length - 1; i >= 0; i--) {
      this.roadblocks[i].remainingSec -= safeDt;
      if (this.roadblocks[i].remainingSec <= 0) {
        this.roadblocks.splice(i, 1);
      }
    }

    stepNpcCars(
      this.npcCars,
      this.trafficLights,
      this.roadblocks,
      this.ego.x,
      this.ego.z,
      safeDt,
    );
    stepPedestrians(this.pedestrians, safeDt, this.ego.x, this.ego.z, this.ego.speed);
    stepCyclists(this.cyclists, safeDt);

    // 5. Update injected event banner timer
    if (this.injectedEvent) {
      this.injectedEvent.remainingSec -= safeDt;
      if (this.injectedEvent.remainingSec <= 0) {
        this.injectedEvent = null;
      }
    }

    // 6. Physical car-to-car separation & proximity / safety counters
    let hit = false;
    let near = false;
    if (this.mode !== 'parked') {
      let separatedFromNpc = false;
      for (const car of this.npcCars) {
        const dx = this.ego.x - car.x;
        const dz = this.ego.z - car.z;
        const d = Math.hypot(dx, dz);
        if (d < 2.6) {
          hit = true;
          separatedFromNpc = true;
          const nx = d > 1e-4 ? dx / d : Math.cos(this.ego.heading + Math.PI);
          const nz = d > 1e-4 ? dz / d : Math.sin(this.ego.heading + Math.PI);
          const push = 2.6 - d;
          this.ego.x = clamp(this.ego.x + nx * push, -115, 115);
          this.ego.z = clamp(this.ego.z + nz * push, -115, 115);
          this.ego.speed *= 0.4;
        } else if (d < 4.2) {
          near = true;
        }
      }
      if (separatedFromNpc) {
        // Ensure NPC separation never pushes ego into a building
        const bCol = resolveBuildingCollision(this.ego.x, this.ego.z, 1.35);
        if (bCol.hitBuilding) {
          this.ego.x = bCol.x;
          this.ego.z = bCol.z;
          this.ego.hitBuilding = true;
        }
        const postProj = projectToRoad(this.ego.x, this.ego.z, this.ego.heading);
        this.ego.laneError = postProj.signedRightLaneError;
        this.ego.isOnRoad = postProj.isOnRoad;
      }
    }
    for (const ped of this.pedestrians) {
      const d = Math.hypot(ped.x - this.ego.x, ped.z - this.ego.z);
      if (d < 1.4) hit = true;
      else if (d < 3.2) near = true;
    }
    for (const cyc of this.cyclists) {
      const d = Math.hypot(cyc.x - this.ego.x, cyc.z - this.ego.z);
      if (d < 1.6) hit = true;
      else if (d < 3.4) near = true;
    }
    if (hit) this.collisions += 1;
    else if (near) this.nearMisses += 1;

    this.simTime += safeDt;
    this.stepCount += 1;

    return this.getSnapshot();
  }

  getSnapshot(): CitySnapshot {
    return {
      ego: { ...this.ego },
      route: {
        waypoints: this.route.waypoints.map((w) => ({ ...w })),
        totalDistanceM: this.route.totalDistanceM,
        etaSeconds: this.route.etaSeconds,
      },
      waypointIndex: this.waypointIndex,
      destination: { ...this.destination },
      mode: this.mode,
      targetBayId: this.targetBayId,
      npcCars: this.npcCars.map((c) => ({ ...c, loopNodeIds: [...c.loopNodeIds] })),
      pedestrians: this.pedestrians.map((p) => ({ ...p })),
      cyclists: this.cyclists.map((c) => ({ ...c, loopNodeIds: [...c.loopNodeIds] })),
      trafficLights: this.trafficLights.map((t) => ({ ...t })),
      roadblocks: this.roadblocks.map((r) => ({ ...r })),
      injectedEvent: this.injectedEvent ? { ...this.injectedEvent } : null,
      simTime: this.simTime,
      stepCount: this.stepCount,
      collisions: this.collisions,
      nearMisses: this.nearMisses,
    };
  }
}
