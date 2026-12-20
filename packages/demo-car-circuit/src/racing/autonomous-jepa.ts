import type { TrainingEnv, WorldSpec } from "@ignitionai/core";
import {
  JepaAgent,
  validateJepaArchitecture,
  type JepaAgentConfig,
  type JepaBundle,
  type JepaTopologyOverrides,
  type JepaTrainMetrics,
  type ValidationReport,
} from "@ignitionai/jepa";
import {
  JepaMpcPlanner,
  type PlanResult,
} from "@ignitionai/jepa/runtime";

export type AutonomousDrivingProfile = "prudent" | "aggressive";

export type AutonomousActionName =
  | "left_accel"
  | "straight_accel"
  | "right_accel"
  | "brake"
  | "coast";

export const AUTONOMOUS_ACTION_NAMES: readonly AutonomousActionName[] =
  Object.freeze([
    "left_accel",
    "straight_accel",
    "right_accel",
    "brake",
    "coast",
  ]);

export const ARENA_HALF_SIZE = 10;
export const AUTONOMOUS_MAX_SPEED = 6.0;
export const AUTONOMOUS_DT = 0.05;
export const AUTONOMOUS_ACTION_REPEAT = 3;

export const PROFILE_WEIGHTS: Readonly<
  Record<AutonomousDrivingProfile, Readonly<{ hazardWeight: number; goalWeight: number }>>
> = Object.freeze({
  prudent: Object.freeze({ hazardWeight: 25, goalWeight: 2.0 }),
  aggressive: Object.freeze({ hazardWeight: 3, goalWeight: 4.5 }),
});

export interface AutonomousCarState {
  x: number;
  y: number;
  angle: number;
  speed: number;
}

export interface HazardZone {
  x: number;
  y: number;
  radius: number;
  enabled: boolean;
}

export interface GoalPoint {
  x: number;
  y: number;
}

export interface AutonomousDriveEnvOptions {
  /** Physics sub-steps per macro-step (default: 3 -> 0.15s per decision) */
  actionRepeat?: number;
  /** Max macro-steps per episode before truncation (default: 160) */
  maxSteps?: number;
  /** Terminate episode when entering hazard zone or arena boundary (default: true) */
  terminateOnHazard?: boolean;
  /** Randomize car pose on reset() for uniform arena coverage (default: false) */
  randomizeStart?: boolean;
  /** Randomize hazard zone position & radius on reset() (default: false) */
  randomizeHazard?: boolean;
  /** Initial goal position (default: { x: 6, y: 6 }) */
  initialGoal?: GoalPoint;
  /** Initial hazard zone (default: { x: 0, y: 0, radius: 2.4, enabled: true }) */
  initialHazard?: Partial<HazardZone>;
  /** Initial driving profile (default: 'prudent') */
  profile?: AutonomousDrivingProfile;
  /** Optional deterministic RNG seed */
  seed?: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function wrapAngle(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function createRng(seed?: number): () => number {
  if (seed === undefined) return Math.random;
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/**
 * Pure kinematic step used by AutonomousDriveEnv and UI trajectory previews.
 */
export function stepAutonomousKinematics(
  state: AutonomousCarState,
  action: number,
  dt = AUTONOMOUS_DT,
  substeps = AUTONOMOUS_ACTION_REPEAT,
): { state: AutonomousCarState; hitBoundary: boolean } {
  const act = clamp(Math.round(action), 0, AUTONOMOUS_ACTION_NAMES.length - 1);
  let { x, y, angle, speed } = state;
  let hitBoundary = false;

  const accel = 4.8;
  const brakeDecel = 7.5;
  const coastDrag = 1.1;
  const turnRate = 2.6;

  for (let s = 0; s < substeps; s++) {
    let steer = 0;
    if (act === 0) {
      steer = 1;
      speed = Math.min(AUTONOMOUS_MAX_SPEED, speed + accel * dt);
    } else if (act === 1) {
      speed = Math.min(AUTONOMOUS_MAX_SPEED, speed + accel * dt);
    } else if (act === 2) {
      steer = -1;
      speed = Math.min(AUTONOMOUS_MAX_SPEED, speed + accel * dt);
    } else if (act === 3) {
      speed = Math.max(0, speed - brakeDecel * dt);
    } else {
      speed = Math.max(0, speed - coastDrag * dt);
    }

    if (steer !== 0) {
      const turnScale = 0.45 + 0.55 * (speed / AUTONOMOUS_MAX_SPEED);
      angle = wrapAngle(angle + steer * turnRate * turnScale * dt);
    }

    x += Math.cos(angle) * speed * dt;
    y += Math.sin(angle) * speed * dt;

    if (Math.abs(x) >= ARENA_HALF_SIZE || Math.abs(y) >= ARENA_HALF_SIZE) {
      if (x >= ARENA_HALF_SIZE && Math.cos(angle) > 0) {
        angle = wrapAngle(Math.PI - angle);
      } else if (x <= -ARENA_HALF_SIZE && Math.cos(angle) < 0) {
        angle = wrapAngle(Math.PI - angle);
      }
      if (y >= ARENA_HALF_SIZE && Math.sin(angle) > 0) {
        angle = wrapAngle(-angle);
      } else if (y <= -ARENA_HALF_SIZE && Math.sin(angle) < 0) {
        angle = wrapAngle(-angle);
      }
      x = clamp(x, -ARENA_HALF_SIZE + 0.05, ARENA_HALF_SIZE - 0.05);
      y = clamp(y, -ARENA_HALF_SIZE + 0.05, ARENA_HALF_SIZE - 0.05);
      speed *= 0.45;
      hitBoundary = true;
    }
  }

  return { state: { x, y, angle, speed }, hitBoundary };
}

/**
 * Open 2D autonomous driving arena implementing Ignition's TrainingEnv + WorldSpec.
 *
 * Demonstrates JEPA's core advantage over RL/DQN:
 * - The world model learns arena kinematics and relative hazard geometry once.
 * - Dynamic goals (setGoal / goalObservation), moving/toggleable hazard zones
 *   (setHazardZone), and Prudent vs Aggressive profiles (setProfile) all adapt
 *   instantly at runtime with ZERO retraining.
 */
export class AutonomousDriveEnv implements TrainingEnv {
  readonly actions = AUTONOMOUS_ACTION_NAMES.length;
  readonly actionRepeat: number;
  readonly worldSpec: WorldSpec;

  private readonly maxSteps: number;
  private readonly terminateOnHazard: boolean;
  private readonly randomizeStart: boolean;
  private readonly randomizeHazard: boolean;
  private readonly rng: () => number;

  private car: AutonomousCarState = { x: -6, y: -5, angle: 0.4, speed: 2.0 };
  private goal: GoalPoint;
  private hazard: HazardZone;
  private profile: AutonomousDrivingProfile;

  private macroSteps = 0;
  private lastReward = 0;
  private episodeTerminated = false;
  private episodeTruncated = false;

  constructor(options: AutonomousDriveEnvOptions = {}) {
    this.actionRepeat = options.actionRepeat ?? AUTONOMOUS_ACTION_REPEAT;
    this.maxSteps = options.maxSteps ?? 160;
    this.terminateOnHazard = options.terminateOnHazard ?? true;
    this.randomizeStart = options.randomizeStart ?? false;
    this.randomizeHazard = options.randomizeHazard ?? false;
    this.rng = createRng(options.seed);

    this.goal = {
      x: clamp(options.initialGoal?.x ?? 6, -ARENA_HALF_SIZE + 1, ARENA_HALF_SIZE - 1),
      y: clamp(options.initialGoal?.y ?? 6, -ARENA_HALF_SIZE + 1, ARENA_HALF_SIZE - 1),
    };
    this.hazard = {
      x: options.initialHazard?.x ?? 0,
      y: options.initialHazard?.y ?? 0,
      radius: options.initialHazard?.radius ?? 2.4,
      enabled: options.initialHazard?.enabled ?? true,
    };
    this.profile = options.profile ?? "prudent";

    this.worldSpec = {
      dt: AUTONOMOUS_DT,
      actionRepeat: this.actionRepeat,
      planningHorizonSec: 1.2,
      actionSpace: { type: "discrete", n: this.actions },
      observations: [
        { name: "ego", slice: [0, 5], kind: "continuous" },
        { name: "hazard", slice: [5, 4], kind: "continuous" },
      ],
      stochasticity: "low",
      inferenceBudgetMs: 4,
    };

    this.reset();
  }

  setGoal(x: number, y: number): void {
    this.goal = {
      x: clamp(x, -ARENA_HALF_SIZE + 0.5, ARENA_HALF_SIZE - 0.5),
      y: clamp(y, -ARENA_HALF_SIZE + 0.5, ARENA_HALF_SIZE - 0.5),
    };
  }

  getGoal(): GoalPoint {
    return { ...this.goal };
  }

  setHazardZone(x: number, y: number, radius: number, enabled = true): void {
    this.hazard = {
      x: clamp(x, -ARENA_HALF_SIZE + 1, ARENA_HALF_SIZE - 1),
      y: clamp(y, -ARENA_HALF_SIZE + 1, ARENA_HALF_SIZE - 1),
      radius: Math.max(0.5, Math.min(5.0, radius)),
      enabled,
    };
  }

  setHazardEnabled(enabled: boolean): void {
    this.hazard = { ...this.hazard, enabled };
  }

  getHazardZone(): HazardZone {
    return { ...this.hazard };
  }

  setProfile(profile: AutonomousDrivingProfile): void {
    this.profile = profile;
  }

  getProfile(): AutonomousDrivingProfile {
    return this.profile;
  }

  getProfileWeights(): { hazardWeight: number; goalWeight: number } {
    return { ...PROFILE_WEIGHTS[this.profile] };
  }

  getState(): AutonomousCarState {
    return { ...this.car };
  }

  setState(state: Partial<AutonomousCarState>): void {
    this.car = {
      x: clamp(state.x ?? this.car.x, -ARENA_HALF_SIZE, ARENA_HALF_SIZE),
      y: clamp(state.y ?? this.car.y, -ARENA_HALF_SIZE, ARENA_HALF_SIZE),
      angle: wrapAngle(state.angle ?? this.car.angle),
      speed: clamp(state.speed ?? this.car.speed, 0, AUTONOMOUS_MAX_SPEED),
    };
  }

  distanceToGoal(): number {
    return Math.hypot(this.goal.x - this.car.x, this.goal.y - this.car.y);
  }

  distanceToHazard(): number {
    if (!this.hazard.enabled) return Infinity;
    return Math.hypot(this.hazard.x - this.car.x, this.hazard.y - this.car.y) - this.hazard.radius;
  }

  isInHazard(): boolean {
    if (!this.hazard.enabled) return false;
    return Math.hypot(this.hazard.x - this.car.x, this.hazard.y - this.car.y) <= this.hazard.radius;
  }

  reset(): void {
    if (this.randomizeHazard) {
      this.hazard = {
        x: (this.rng() * 2 - 1) * 5.5,
        y: (this.rng() * 2 - 1) * 5.5,
        radius: 1.8 + this.rng() * 1.4,
        enabled: true,
      };
    }

    if (this.randomizeStart) {
      let x = 0;
      let y = 0;
      for (let attempt = 0; attempt < 16; attempt++) {
        x = (this.rng() * 2 - 1) * (ARENA_HALF_SIZE - 1.5);
        y = (this.rng() * 2 - 1) * (ARENA_HALF_SIZE - 1.5);
        if (
          !this.hazard.enabled ||
          Math.hypot(x - this.hazard.x, y - this.hazard.y) > this.hazard.radius + 0.6
        ) {
          break;
        }
      }
      this.car = {
        x,
        y,
        angle: (this.rng() * 2 - 1) * Math.PI,
        speed: 0.8 + this.rng() * (AUTONOMOUS_MAX_SPEED - 1.2),
      };
    } else {
      this.car = { x: -6, y: -5, angle: 0.4, speed: 2.0 };
    }

    this.macroSteps = 0;
    this.lastReward = 0;
    this.episodeTerminated = false;
    this.episodeTruncated = false;
  }

  private encodeHazardFeatures(x: number, y: number, forceSafe = false): [number, number, number, number] {
    if (!this.hazard.enabled) {
      return [1, 1, 1, 0];
    }
    const dx = this.hazard.x - x;
    const dy = this.hazard.y - y;
    const dist = Math.hypot(dx, dy);
    const hx = clamp(dx / ARENA_HALF_SIZE, -1, 1);
    const hy = clamp(dy / ARENA_HALF_SIZE, -1, 1);
    const clearance = dist - this.hazard.radius;
    const distNorm = clamp(clearance / ARENA_HALF_SIZE, 0, 1);
    const inZone = forceSafe ? 0 : dist <= this.hazard.radius ? 1 : 0;
    return [hx, hy, distNorm, inZone];
  }

  /**
   * 9D observation:
   * [x/10, y/10, cos(angle), sin(angle), speed/maxSpeed, hx, hy, distNorm, inZone]
   */
  observe(): number[] {
    const [hx, hy, distNorm, inZone] = this.encodeHazardFeatures(this.car.x, this.car.y, false);
    return [
      this.car.x / ARENA_HALF_SIZE,
      this.car.y / ARENA_HALF_SIZE,
      Math.cos(this.car.angle),
      Math.sin(this.car.angle),
      this.car.speed / AUTONOMOUS_MAX_SPEED,
      hx,
      hy,
      distNorm,
      inZone,
    ];
  }

  /**
   * Constructs the target observation at the active waypoint (gx, gy) so a frozen
   * JepaMpcPlanner can steer toward ANY dynamic goal via plan(obs, goalObs) without retraining.
   */
  goalObservation(): number[] {
    const dx = this.goal.x - this.car.x;
    const dy = this.goal.y - this.car.y;
    const dist = Math.hypot(dx, dy);
    const desiredAngle = dist > 0.35 ? Math.atan2(dy, dx) : this.car.angle;
    // Maintain cruise speed on approach, then brake smoothly to 0 inside the 1.5m arrival zone
    const targetSpeedNorm =
      dist < 1.5 ? clamp((dist / 1.5) * 0.25, 0, 0.25) : clamp(0.35 + dist / 10, 0.35, 0.92);
    const [hx, hy, distNorm] = this.encodeHazardFeatures(this.goal.x, this.goal.y, true);
    return [
      this.goal.x / ARENA_HALF_SIZE,
      this.goal.y / ARENA_HALF_SIZE,
      Math.cos(desiredAngle),
      Math.sin(desiredAngle),
      targetSpeedNorm,
      hx,
      hy,
      distNorm,
      0,
    ];
  }

  step(action: number | number[]): void {
    if (this.episodeTerminated || this.episodeTruncated) {
      this.lastReward = 0;
      return;
    }

    const act = typeof action === "number" ? action : (action[0] ?? 1);
    const { state: nextCar, hitBoundary } = stepAutonomousKinematics(
      this.car,
      act,
      AUTONOMOUS_DT,
      this.actionRepeat,
    );
    this.car = nextCar;
    this.macroSteps++;

    const inHazard = this.isInHazard();
    // Safe transitions have 0 reward (cost ≈ 0) so the frozen world model is 100% goal-agnostic;
    // ONLY the forbidden hazard zone triggers negative reward + termination so hazardHead
    // learns crisp hazard avoidance while MPC energy is cleanly driven by goalWeight and hazardWeight.
    let r = 0;
    if (inHazard) {
      r = -4.0;
      if (this.terminateOnHazard) {
        this.episodeTerminated = true;
      }
    } else if (hitBoundary && this.terminateOnHazard) {
      r = 0;
      this.episodeTruncated = true;
    }

    if (!this.episodeTerminated && this.macroSteps >= this.maxSteps) {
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
}

export type AutonomousJepaTrainPhase =
  | "validating"
  | "collecting"
  | "training"
  | "exporting"
  | "done";

export interface AutonomousJepaTrainProgress {
  phase: AutonomousJepaTrainPhase;
  step: number;
  totalSteps: number;
  predLoss: number | null;
  hazardLoss: number | null;
  latentStd: number | null;
  transitions: number;
}

export interface TrainAutonomousJepaOptions {
  /** Smooth open-arena exploration episodes (default: 40) */
  explorationEpisodes?: number;
  /** Targeted hazard-encounter episodes so hazardHead learns crisp boundaries (default: 24) */
  hazardEncounterEpisodes?: number;
  /** Max macro-steps per training episode (default: 80) */
  maxStepsPerEpisode?: number;
  /** Gradient update steps (default: 220) */
  trainSteps?: number;
  /** Optional topology overrides */
  topologyOverrides?: JepaTopologyOverrides;
  /** Optional agent config overrides */
  agentConfig?: JepaAgentConfig;
  /** Deterministic RNG seed (default: 42) */
  seed?: number;
  /** Optional progress callback for browser UI */
  onProgress?: (progress: AutonomousJepaTrainProgress) => void;
  /** Optional AbortSignal */
  signal?: AbortSignal;
  /** Yield to event loop every N training steps (default: 8 when onProgress is set, 0 otherwise) */
  yieldEverySteps?: number;
}

export interface AutonomousJepaTrainMetrics {
  history: JepaTrainMetrics[];
  initialPredLoss: number;
  finalPredLoss: number;
  finalHazardLoss: number;
  finalLatentStd: number;
  totalTransitions: number;
  bundleSizeBytes: number;
}

export interface TrainAutonomousJepaResult {
  bundle: JepaBundle;
  metrics: AutonomousJepaTrainMetrics;
  validationReport: ValidationReport;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
}

/**
 * Trains ONE compact, goal-agnostic JEPA world model on open-arena exploration +
 * hazard encounters, validates its architecture, and returns a frozen JepaBundle.
 */
export async function trainAutonomousJepaModel(
  options: TrainAutonomousJepaOptions = {},
): Promise<TrainAutonomousJepaResult> {
  const seed = options.seed ?? 42;
  const rng = createRng(seed + 7919);
  const { onProgress, signal } = options;
  const yieldEvery = options.yieldEverySteps ?? (onProgress ? 8 : 0);

  throwIfAborted(signal);

  const env = new AutonomousDriveEnv({
    actionRepeat: AUTONOMOUS_ACTION_REPEAT,
    maxSteps: options.maxStepsPerEpisode ?? 80,
    terminateOnHazard: true,
    randomizeStart: true,
    randomizeHazard: true,
    seed,
  });

  const agent = JepaAgent.fromEnv(
    env,
    {
      latentDim: 16,
      encoderHiddenDims: [32, 32],
      predictorHiddenDims: [32],
      horizon: 8,
      numCandidates: 40,
      cemIterations: 3,
      hazardWeight: PROFILE_WEIGHTS.prudent.hazardWeight,
      valueWeight: 0,
      policyPriorFraction: 0,
      seed,
      ...options.topologyOverrides,
    },
    {
      batchSize: 32,
      jepaLr: 4e-3,
      headLr: 8e-3,
      rewardScale: 100.0,
      seed,
      ...options.agentConfig,
    },
  );

  try {
    const validationReport =
      agent.trainer.validationReport ??
      validateJepaArchitecture(agent.topology, { runDryRun: true, seed });

    if (!validationReport.valid) {
      const msg = validationReport.errors.map((e) => `[${e.code}] ${e.message}`).join("; ");
      throw new Error(`[AutonomousJEPA] Architecture validation failed: ${msg}`);
    }

    onProgress?.({
      phase: "validating",
      step: 1,
      totalSteps: 1,
      predLoss: null,
      hazardLoss: null,
      latentStd: null,
      transitions: 0,
    });
    if (yieldEvery > 0) await yieldToEventLoop();

    const explorationEpisodes = options.explorationEpisodes ?? 40;
    const hazardEncounterEpisodes = options.hazardEncounterEpisodes ?? 24;
    const totalEpisodes = explorationEpisodes + hazardEncounterEpisodes;
    const maxStepsPerEpisode = options.maxStepsPerEpisode ?? 80;

    // Phase 1a: Smooth open-arena exploration (action-chunked curves, straight runs, braking, coasting)
    for (let ep = 0; ep < explorationEpisodes; ep++) {
      throwIfAborted(signal);
      let heldAction = Math.floor(rng() * env.actions);
      agent.trainer.collectOffline(env, {
        episodes: 1,
        maxStepsPerEpisode,
        seed: seed + ep * 31,
        policy: (_obs, step) => {
          if (step % 5 === 0 || rng() < 0.22) {
            // Bias slightly toward driving actions (0,1,2) so trajectories cover the arena
            heldAction = rng() < 0.8 ? Math.floor(rng() * 3) : 3 + Math.floor(rng() * 2);
          }
          return heldAction;
        },
      });
      if (yieldEvery > 0 && (ep + 1) % 6 === 0) {
        onProgress?.({
          phase: "collecting",
          step: ep + 1,
          totalSteps: totalEpisodes,
          predLoss: null,
          hazardLoss: null,
          latentStd: null,
          transitions: agent.trainer.buffer.size(),
        });
        await yieldToEventLoop();
      }
    }

    // Phase 1b: Targeted hazard encounters so hazardHead learns crisp danger boundaries
    for (let ep = 0; ep < hazardEncounterEpisodes; ep++) {
      throwIfAborted(signal);
      agent.trainer.collectOffline(env, {
        episodes: 1,
        maxStepsPerEpisode: 40,
        seed: seed + 10000 + ep * 37,
        policy: (obs) => {
          // Steer roughly toward the hazard zone with noise so the car crosses the boundary
          const hx = obs[5];
          const hy = obs[6];
          const desired = Math.atan2(hy, hx);
          const current = Math.atan2(obs[3], obs[2]);
          const diff = wrapAngle(desired - current);
          if (rng() < 0.15) return Math.floor(rng() * 3);
          if (diff > 0.2) return 0; // left_accel
          if (diff < -0.2) return 2; // right_accel
          return 1; // straight_accel
        },
      });
      if (yieldEvery > 0 && (ep + 1) % 6 === 0) {
        onProgress?.({
          phase: "collecting",
          step: explorationEpisodes + ep + 1,
          totalSteps: totalEpisodes,
          predLoss: null,
          hazardLoss: null,
          latentStd: null,
          transitions: agent.trainer.buffer.size(),
        });
        await yieldToEventLoop();
      }
    }

    // Phase 2: Train world model + hazard/cost heads
    const trainSteps = options.trainSteps ?? 220;
    const history: JepaTrainMetrics[] = [];
    for (let step = 0; step < trainSteps; step++) {
      throwIfAborted(signal);
      const m = agent.trainer.trainStep();
      history.push(m);
      if (yieldEvery > 0 && ((step + 1) % yieldEvery === 0 || step === trainSteps - 1)) {
        onProgress?.({
          phase: "training",
          step: step + 1,
          totalSteps: trainSteps,
          predLoss: m.predLoss,
          hazardLoss: m.hazardLoss,
          latentStd: m.latentStd,
          transitions: agent.trainer.buffer.size(),
        });
        await yieldToEventLoop();
      }
    }

    onProgress?.({
      phase: "exporting",
      step: 1,
      totalSteps: 1,
      predLoss: history[history.length - 1]?.predLoss ?? null,
      hazardLoss: history[history.length - 1]?.hazardLoss ?? null,
      latentStd: history[history.length - 1]?.latentStd ?? null,
      transitions: agent.trainer.buffer.size(),
    });

    const bundle = agent.exportBundle({
      task: "autonomous-dynamic-goals-2d",
      trainedAt: new Date().toISOString(),
      retrainedCount: 0,
    });
    const bundleSizeBytes = JSON.stringify(bundle).length;
    const first = history[0];
    const last = history[history.length - 1];

    onProgress?.({
      phase: "done",
      step: trainSteps,
      totalSteps: trainSteps,
      predLoss: last?.predLoss ?? null,
      hazardLoss: last?.hazardLoss ?? null,
      latentStd: last?.latentStd ?? null,
      transitions: agent.trainer.buffer.size(),
    });

    return {
      bundle,
      metrics: {
        history,
        initialPredLoss: first?.predLoss ?? 0,
        finalPredLoss: last?.predLoss ?? 0,
        finalHazardLoss: last?.hazardLoss ?? 0,
        finalLatentStd: last?.latentStd ?? 0,
        totalTransitions: agent.trainer.buffer.size(),
        bundleSizeBytes,
      },
      validationReport,
    };
  } finally {
    agent.dispose();
  }
}

export interface AutonomousJepaControllerOptions {
  /** Initial driving profile (default: 'prudent') */
  profile?: AutonomousDrivingProfile;
  /** Initial waypoint (default: { x: 6, y: 6 }) */
  initialGoal?: GoalPoint;
  /** Optional planner horizon override */
  horizon?: number;
  /** Optional planner candidate count override */
  numCandidates?: number;
  /** Optional planner CEM iterations override */
  cemIterations?: number;
  /** Optional deterministic planner seed */
  seed?: number;
}

export interface AutonomousControllerTelemetry {
  encoderMode: string;
  profile: AutonomousDrivingProfile;
  hazardWeight: number;
  goalWeight: number;
  avgPlanMs: number;
  maxPlanMs: number;
  planCalls: number;
  retrainedCount: 0;
  lastPlan: PlanResult | null;
}

export interface AutonomousJepaController {
  readonly planner: JepaMpcPlanner;
  setGoal(x: number, y: number): void;
  getGoal(): GoalPoint;
  setProfile(profile: AutonomousDrivingProfile): void;
  getProfile(): AutonomousDrivingProfile;
  getWeights(): { hazardWeight: number; goalWeight: number };
  planWithTrajectory(obs: number[], goalObs: number[]): PlanResult;
  getTelemetry(): AutonomousControllerTelemetry;
  reset(): void;
  dispose(): void;
}

/**
 * Wraps JepaMpcPlanner from @ignitionai/jepa/runtime (zero TF.js dependency!)
 * with live goal switching and Prudent / Aggressive runtime energy weights.
 * Weights of the underlying JEPA world model are NEVER modified or retrained.
 */
export function createAutonomousJepaController(
  bundle: JepaBundle,
  options: AutonomousJepaControllerOptions = {},
): AutonomousJepaController {
  let profile: AutonomousDrivingProfile = options.profile ?? "prudent";
  let goal: GoalPoint = {
    x: options.initialGoal?.x ?? 6,
    y: options.initialGoal?.y ?? 6,
  };

  const weights = PROFILE_WEIGHTS[profile];
  const planner = new JepaMpcPlanner(bundle, {
    horizon: options.horizon ?? bundle.topology.planner.horizon,
    numCandidates: options.numCandidates ?? bundle.topology.planner.numCandidates,
    cemIterations: options.cemIterations ?? bundle.topology.planner.cemIterations,
    hazardWeight: weights.hazardWeight,
    goalWeight: weights.goalWeight,
    valueWeight: 0,
    policyPriorFraction: 0,
    seed: options.seed ?? bundle.topology.planner.seed,
  });

  let planCalls = 0;
  let totalPlanMs = 0;
  let maxPlanMs = 0;
  let lastPlan: PlanResult | null = null;

  return {
    planner,
    setGoal(x: number, y: number): void {
      goal = {
        x: clamp(x, -ARENA_HALF_SIZE + 0.5, ARENA_HALF_SIZE - 0.5),
        y: clamp(y, -ARENA_HALF_SIZE + 0.5, ARENA_HALF_SIZE - 0.5),
      };
      // Clear warm-start sequence when the goal jumps so CEM immediately searches fresh arcs
      planner.reset();
    },
    getGoal(): GoalPoint {
      return { ...goal };
    },
    setProfile(nextProfile: AutonomousDrivingProfile): void {
      profile = nextProfile;
      const nextWeights = PROFILE_WEIGHTS[nextProfile];
      planner.config.hazardWeight = nextWeights.hazardWeight;
      planner.config.goalWeight = nextWeights.goalWeight;
      planner.reset();
    },
    getProfile(): AutonomousDrivingProfile {
      return profile;
    },
    getWeights(): { hazardWeight: number; goalWeight: number } {
      return {
        hazardWeight: planner.config.hazardWeight,
        goalWeight: planner.config.goalWeight,
      };
    },
    planWithTrajectory(obs: number[], goalObs: number[]): PlanResult {
      const result = planner.plan(obs, goalObs);
      planCalls++;
      totalPlanMs += result.latencyMs;
      if (result.latencyMs > maxPlanMs) maxPlanMs = result.latencyMs;
      lastPlan = result;
      return result;
    },
    getTelemetry(): AutonomousControllerTelemetry {
      return {
        encoderMode: bundle.topology.encoder.mode,
        profile,
        hazardWeight: planner.config.hazardWeight,
        goalWeight: planner.config.goalWeight,
        avgPlanMs: planCalls > 0 ? totalPlanMs / planCalls : 0,
        maxPlanMs,
        planCalls,
        retrainedCount: 0,
        lastPlan,
      };
    },
    reset(): void {
      planner.reset();
      planCalls = 0;
      totalPlanMs = 0;
      maxPlanMs = 0;
      lastPlan = null;
    },
    dispose(): void {
      planner.dispose();
    },
  };
}
