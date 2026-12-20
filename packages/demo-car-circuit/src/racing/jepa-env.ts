import type { TrainingEnv, WorldSpec } from "@ignitionai/core";
import { DRIVING_CONTRACT } from "./driving";
import { observeDriver } from "./observations";
import { RaceWorld, type RaceDriver } from "./race";
import { referenceAction } from "./reference";

export interface RacingJepaEnvOptions {
  /** Number of cars on track including ego (1-4, default: 4) */
  carCount?: number;
  /** Use held-out test track instead of training track (default: false) */
  testTrack?: boolean;
  /** Disable car-to-car collisions (default: false) */
  ghost?: boolean;
  /** Physics frames per macro-step (default: 3 -> 20 Hz decision rate at 60 Hz physics) */
  actionRepeat?: number;
  /** Maximum macro-steps per episode before truncation (default: 300) */
  maxSteps?: number;
  /** Terminate episode on rail/car collision or sustained off-track excursion (default: true) */
  terminateOnHazard?: boolean;
  /** Consecutive off-road physics ticks before hazard termination (default: 9) */
  offroadTerminateTicks?: number;
  /** Randomize starting progress along the circuit on reset() for full-track coverage (default: false) */
  randomizeStart?: boolean;
  /** Optional deterministic RNG seed for start randomization */
  seed?: number;
}

function createRng(seed?: number): () => number {
  if (seed === undefined) return Math.random;
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function toDiscreteAction(action: number | number[]): number {
  if (typeof action === "number") {
    return Math.max(0, Math.min(DRIVING_CONTRACT.actionCount - 1, Math.round(action)));
  }
  const throttleIdx = Math.max(0, Math.min(2, Math.round(action[0] ?? 1)));
  const steerIdx = Math.max(0, Math.min(2, Math.round(action[1] ?? 1)));
  return throttleIdx * 3 + steerIdx;
}

function wrapProgressDelta(curr: number, prev: number): number {
  let delta = curr - prev;
  if (delta > 0.5) delta -= 1;
  if (delta < -0.5) delta += 1;
  return delta;
}

/**
 * Multi-car circuit racing TrainingEnv with declarative WorldSpec for Ignition JEPA.
 *
 * - Ego is driver 0 in a 4-car RaceWorld; opponents (1..N-1) are driven by referenceAction.
 * - Steps `actionRepeat` physics frames (default 3 -> 50ms) per macro-step.
 * - Exposes a structured 20D observation spec (ego, lookahead, opponents entity_set) so
 *   generateJepaTopology() auto-builds a permutation-invariant DeepSets structured encoder.
 * - Provides dense forward-progress reward + explicit off-track/barrier/collision hazard
 *   penalties and terminal hazard signals for costHead and hazardHead.
 */
export class RacingJepaEnv implements TrainingEnv {
  readonly actions = DRIVING_CONTRACT.actionCount;
  readonly actionRepeat: number;
  readonly worldSpec: WorldSpec;

  private readonly carCount: number;
  private readonly testTrack: boolean;
  private readonly ghost: boolean;
  private readonly maxSteps: number;
  private readonly terminateOnHazard: boolean;
  private readonly offroadTerminateTicks: number;
  private readonly randomizeStart: boolean;
  private readonly rng: () => number;

  private race!: RaceWorld;
  private macroSteps = 0;
  private lastReward = 0;
  private episodeTerminated = false;
  private episodeTruncated = false;

  constructor(options: RacingJepaEnvOptions = {}) {
    this.carCount = options.carCount ?? 4;
    this.testTrack = options.testTrack ?? false;
    this.ghost = options.ghost ?? false;
    this.actionRepeat = options.actionRepeat ?? 3;
    this.maxSteps = options.maxSteps ?? 300;
    this.terminateOnHazard = options.terminateOnHazard ?? true;
    this.offroadTerminateTicks = options.offroadTerminateTicks ?? 9;
    this.randomizeStart = options.randomizeStart ?? false;
    this.rng = createRng(options.seed);

    this.worldSpec = {
      dt: DRIVING_CONTRACT.dt,
      actionRepeat: this.actionRepeat,
      planningHorizonSec: 0.5,
      actionSpace: { type: "multidiscrete", nvec: [3, 3] },
      observations: [
        { name: "ego", slice: [0, 4], kind: "continuous" },
        { name: "lookahead", slice: [4, 4], kind: "continuous" },
        {
          name: "opponents",
          slice: [8, 12],
          kind: "entity_set",
          entityDim: 4,
          maxEntities: 3,
        },
      ],
      stochasticity: "high",
      inferenceBudgetMs: 4,
    };

    this.reset();
  }

  reset(): void {
    this.race = new RaceWorld({
      count: this.carCount,
      test: this.testTrack,
      countdown: 0,
      ghost: this.ghost,
    });

    if (this.randomizeStart) {
      const startProgress = this.rng();
      const baseSpeed = 4 + this.rng() * 18;
      for (const driver of this.race.drivers) {
        const defaultSide = this.carCount === 1 ? 0 : driver.id % 2 ? 1.6 : -1.6;
        const side =
          driver.id === 0 ? (this.rng() - 0.5) * 6.4 : defaultSide;
        const backMeters = Math.floor(driver.id / 2) * 5;
        const prog =
          (((startProgress - backMeters / this.race.track.length) % 1) + 1) % 1;
        const sample = this.race.track.sample(prog);
        const car = driver.world.car;
        car.x = sample.x - Math.sin(sample.angle) * side;
        car.z = sample.z + Math.cos(sample.angle) * side;
        car.angle =
          sample.angle + (driver.id === 0 ? (this.rng() - 0.5) * 0.5 : 0);
        car.speed = driver.id === 0 ? baseSpeed : Math.min(16, baseSpeed);
        car.steering = 0;
        const near = this.race.track.nearest(car.x, car.z);
        driver.lastProgress = near.progress;
        driver.safeProgress = near.progress;
        driver.motionAnchor = { x: car.x, z: car.z };
      }
    }

    this.macroSteps = 0;
    this.lastReward = 0;
    this.episodeTerminated = false;
    this.episodeTruncated = false;
  }

  observe(): number[] {
    return observeDriver(this.race, 0);
  }

  step(action: number | number[]): void {
    if (this.episodeTerminated || this.episodeTruncated) {
      this.lastReward = 0;
      return;
    }

    const egoAction = toDiscreteAction(action);
    const ego = this.race.drivers[0];
    const prevNear = this.race.track.nearest(ego.world.car.x, ego.world.car.z);
    const prevCollisions = ego.collisions;
    const prevRescues = ego.rescues;
    let offroadFrames = 0;

    for (let f = 0; f < this.actionRepeat; f++) {
      if (this.race.finished) break;
      const actions = this.race.drivers.map((d) =>
        d.id === 0 ? egoAction : referenceAction(d.world),
      );
      this.race.step(actions);
      if (ego.offroadTicks > 0) {
        offroadFrames++;
      }
    }

    this.macroSteps++;

    const car = ego.world.car;
    const currNear = this.race.track.nearest(car.x, car.z);
    const deltaProgress = wrapProgressDelta(currNear.progress, prevNear.progress);
    const forwardMeters = deltaProgress * this.race.track.length;

    const halfWidth = this.race.track.width / 2;
    const lateralRatio = Math.min(1.6, currNear.distance / halfWidth);
    const headingError = Math.atan2(
      Math.sin(currNear.angle - car.angle),
      Math.cos(currNear.angle - car.angle),
    );
    const headingNorm = headingError / Math.PI;
    const deltaCollisions = ego.collisions - prevCollisions;
    const deltaRescues = ego.rescues - prevRescues;

    // Dense forward-progress reward + track centering + heading alignment
    let r = forwardMeters * 1.5;
    r += 0.35 * Math.cos(headingError) * Math.min(1, car.speed / 8);
    r -= 1.0 * lateralRatio * lateralRatio;
    r -= 1.5 * headingNorm * headingNorm;

    // Off-track, barrier/car collision, and rescue hazard penalties
    if (offroadFrames > 0) {
      r -= 1.0 * offroadFrames;
    }
    if (deltaCollisions > 0) {
      r -= 4.0 * deltaCollisions;
    }
    if (deltaRescues > 0) {
      r -= 5.0 * deltaRescues;
    }

    const hitHazard =
      deltaCollisions > 0 ||
      deltaRescues > 0 ||
      ego.offroadTicks >= this.offroadTerminateTicks;

    if (this.terminateOnHazard && hitHazard) {
      this.episodeTerminated = true;
      // Ensure negative reward on hazard termination so JepaTrainer labels hazardTarget = 1
      r = Math.min(r, -3.5);
    }

    if (!this.episodeTerminated && (this.macroSteps >= this.maxSteps || this.race.finished)) {
      this.episodeTruncated = true;
    }

    this.lastReward = r;
  }

  reward(): number {
    return this.lastReward;
  }

  terminated(): boolean {
    return this.episodeTerminated;
  }

  truncated(): boolean {
    return this.episodeTruncated;
  }

  done(): boolean {
    return this.episodeTerminated || this.episodeTruncated;
  }

  /** Underlying RaceWorld for inspection or telemetry. */
  getRace(): RaceWorld {
    return this.race;
  }

  /** Ego RaceDriver (driver 0). */
  getEgoDriver(): RaceDriver {
    return this.race.drivers[0];
  }

  /** Reference controller action for the current ego car state (used for offline data collection). */
  getReferenceAction(): number {
    return referenceAction(this.race.drivers[0].world);
  }
}
