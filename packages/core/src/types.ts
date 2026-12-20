export type TFBackend = 'webgpu' | 'webgl' | 'cpu' | 'wasm' | 'node' | 'auto';

// ─── Observation & Action Spaces ────────────────────────────────────────────

export interface DiscreteSpace {
  type: 'discrete';
  /** Number of discrete actions/observations */
  n: number;
}

export interface BoxSpace {
  type: 'box';
  low: number[];
  high: number[];
  shape: number[];
}

export interface MultiDiscreteSpace {
  type: 'multidiscrete';
  /** Number of discrete values per dimension */
  nvec: number[];
}

export type ActionSpace = DiscreteSpace | BoxSpace | MultiDiscreteSpace;
export type ObservationSpace = DiscreteSpace | BoxSpace | MultiDiscreteSpace;

// ─── Experience (replay buffer entry) ───────────────────────────────────────

export interface Experience {
  state: number[];
  action: number | number[];
  reward: number;
  nextState: number[];
  /** True when the episode ended due to a terminal condition (agent failed, goal reached…) */
  terminated: boolean;
  /** True when the episode ended due to a time/step limit, not a terminal condition */
  truncated: boolean;
  info?: Record<string, unknown>;
}

// ─── Step result returned by IgnitionEnv.step() ─────────────────────────────

export interface StepResult {
  observation: number[];
  reward: number;
  terminated: boolean;
  truncated: boolean;
  info?: Record<string, unknown>;
}

// ─── Agent interfaces ────────────────────────────────────────────────────────

export interface AgentInterface {
  getAction(observation: number[], greedy?: boolean): Promise<number | number[]>;
  remember(experience: Experience): void;
  train(): Promise<void>;
  /** Whether the collected transitions are ready for an automatic update. */
  shouldTrain?(): boolean;
  /** Discard on-policy data when execution leaves the training trajectory. */
  discardRollout?(): void;
  /** Release TF/GPU/WASM resources held by the agent */
  dispose?(): void;
  /** Reset agent internal state (epsilon, memory, counters…) */
  reset?(): void;

  // ── Persistence (optional) ───────────────────────────────────────────────

  /** Save the agent's model and state. Returns URI or void. */
  save?(modelId: string, metadata?: Record<string, unknown>): Promise<string | void>;

  /** Load a previously saved model and state. */
  load?(modelId: string): Promise<void>;

  /** Serialize internal state (epsilon, stepCount, etc.) for checkpointing. */
  getState?(): Record<string, unknown>;

  /** Restore internal state from a serialized object. */
  setState?(state: Record<string, unknown>): void;
}

/**
 * Extends AgentInterface with checkpoint persistence.
 * Implement this on agents that support saving to external storage (e.g. HF Hub).
 */
export interface CheckpointableAgent extends AgentInterface {
  saveCheckpoint(repoId: string, token: string, checkpointName: string): Promise<void>;
}

// ─── Environment interfaces ─────────────────────────────────────────────────

/**
 * Lookup order for episode-end flags: canonical method first, then the `is*` alias.
 * The first defined function wins. Construction requires `done()` or `isDone()`.
 */
export const EPISODE_FLAG_NAMES = {
  truncated: ['truncated', 'isTruncated'],
  terminated: ['terminated', 'isTerminated'],
  done: ['done', 'isDone'],
} as const;

export type ObservationGroupKind = 'continuous' | 'periodic_angle' | 'entity_set';

export interface ObservationGroupSpec {
  name: string;
  /** [startIndex, length] slice into the flat observe() array */
  slice: [number, number];
  kind: ObservationGroupKind;
  /** Feature count per entity when kind === 'entity_set' */
  entityDim?: number;
  /** Maximum number of entities packed in the slice when kind === 'entity_set' */
  maxEntities?: number;
  /** Optional expected [min, max] bounds for normalization/validation */
  bounds?: [number, number];
}

export type WorldStochasticity = 'deterministic' | 'low' | 'high';

/**
 * Optional declarative world/dynamics metadata on a TrainingEnv.
 * Used by world-model architectures (such as Ignition JEPA) to auto-generate
 * and validate an adapted encoder, latent space, predictor, and planning horizon.
 */
export interface WorldSpec {
  /** Simulation step duration in seconds (e.g. 0.05 for 20 Hz, 1/60 for 60 Hz) */
  dt: number;
  /** Desired physical anticipation horizon in seconds */
  planningHorizonSec?: number;
  /** Number of environment steps per macro-action during planning (default: 1) */
  actionRepeat?: number;
  /** Structured action space (overrides flat actions count when provided) */
  actionSpace?: ActionSpace;
  /** Semantic slices describing the flat observe() vector */
  observations?: ObservationGroupSpec[];
  /** Degree of non-determinism / uncontrolled dynamics (e.g. opponents) */
  stochasticity?: WorldStochasticity;
  /** Target inference latency budget in ms per decision (default: 4) */
  inferenceBudgetMs?: number;
  /** Optional target observation provider for latent goal-reaching energy */
  goalObservation?: () => number[];
}

/**
 * Contract for a training environment. The developer implements this
 * to describe their game/simulation for RL training.
 */
export interface TrainingEnv {
  /** Available actions: named list or count */
  actions: string[] | number;
  /** Return the current observation as a number array */
  observe(): number[];
  /** Apply an action to the environment */
  step(action: number | number[]): void;
  /** Return the reward for the current state */
  reward(): number;
  /**
   * Return true if the episode is over.
   * Required unless isDone() is provided. Construction (type, Zod, validateTrainingEnv)
   * accepts done() alone, isDone() alone, or both.
   */
  done?(): boolean;
  /** Retrocompatible alias of done(). Accepted alone when done() is omitted. */
  isDone?(): boolean;
  /** Optional explicit terminal condition; overrides legacy done(). */
  terminated?(): boolean;
  /** Retrocompatible alias of terminated(). */
  isTerminated?(): boolean;
  /** Optional external episode limit (default: false). */
  truncated?(): boolean;
  /** Retrocompatible alias of truncated(). */
  isTruncated?(): boolean;
  /** Reset the environment for a new episode */
  reset(): void;
  /** Optional declarative world dynamics spec for auto-generating world models (e.g. JEPA) */
  worldSpec?: WorldSpec;
}

/**
 * Minimal contract for inference (production). No training, no rewards.
 */
export interface InferenceEnv {
  /** Return the current observation */
  observe(): number[];
  /** Apply an action */
  step(action: number | number[]): void;
}

// ─── Auto-configuration ─────────────────────────────────────────────────────

export type AlgorithmType = 'dqn' | 'double-dqn' | 'ppo' | 'qtable' | 'jepa';

/**
 * Factory function that creates an agent from a merged config.
 * Used by IgnitionEnv.train() to auto-create agents.
 */
export type AgentFactory = (config: Record<string, unknown>) => AgentInterface;

type TrainingEnvCore = {
  actions: string[] | number;
  observe(): number[];
  step(action: number | number[]): void;
  reward(): number;
  reset(): void;
};

type ExtendsTrainingEnv<T> = T extends TrainingEnv ? true : false;

/** Compile-time check: canonical only, alias only, and both must satisfy TrainingEnv. */
const trainingEnvDoneCombinations: {
  canonical: ExtendsTrainingEnv<TrainingEnvCore & { done(): boolean }>;
  alias: ExtendsTrainingEnv<TrainingEnvCore & { isDone(): boolean }>;
  both: ExtendsTrainingEnv<TrainingEnvCore & { done(): boolean; isDone(): boolean }>;
} = { canonical: true, alias: true, both: true };
void trainingEnvDoneCombinations;
