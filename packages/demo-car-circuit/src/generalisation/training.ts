/**
 * RL 3 — training core shared by the bench script and the tests.
 *
 * Trains one DQN on the TRAINING circuit of `circuit-evaluation-v1` only, through
 * the public IgnitionEnv loop (getAction → step → remember → train). The held-out
 * test circuit is never instantiated here: it is only seen by evaluateCircuit(),
 * after training, on the frozen weights.
 *
 * No checkpoint selection: the evaluated policy is the network as it stands when
 * the declared budget of environment steps is spent.
 */
import { IgnitionEnv, type AgentInterface, type TrainingEnv } from '@ignitionai/core';
import { CircuitEnv, type CircuitEpisode } from '../circuit-env';
import { CIRCUIT_PROTOCOL } from '../evaluation';

export interface Rl3AgentDeclaration {
  class: string;
  inputSize: number;
  actionSize: number;
  hiddenLayers: number[];
  lr: number;
  gamma: number;
  epsilon: number;
  epsilonDecay: number;
  minEpsilon: number;
  batchSize: number;
  memorySize: number;
  targetUpdateFrequency: number;
  backend: 'cpu';
  doubleQ: boolean;
}

export interface Rl3Experiment {
  experiment: 'rl3-generalisation';
  protocolId: string;
  seeds: number[];
  algorithm: 'dqn';
  training: {
    circuit: 'training';
    startWaypoints: 'uniform';
    startSeedRule: string;
    maxStepsPerEpisode: number;
    targetLaps: number;
  };
  budget: { envStepsPerRun: number };
  agent: Rl3AgentDeclaration;
}

export interface TrainingEpisodeRow {
  seed: number;
  phase: 'train';
  circuit: 'training';
  episode: number;
  start: number;
  endReason: CircuitEpisode['endReason'];
  laps: number;
  transitions: number;
  return: number;
  /** Environment steps done when the episode ended (1-based, cumulative). */
  envStepsEnd: number;
}

/** Same LCG as the RL 1 / RL 2 scripts and DQNAgent's seeded stream. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** Training starts: own seeded stream, independent of the agent's exploration stream. */
export function trainingStartStream(seed: number): () => number {
  return mulberry32(seed * 7919 + 13);
}

/** DQN config for one run. Everything comes from experiment.json except the seed. */
export function buildAgentConfig(experiment: Rl3Experiment, seed: number) {
  const a = experiment.agent;
  return {
    inputSize: a.inputSize,
    actionSize: a.actionSize,
    hiddenLayers: [...a.hiddenLayers],
    lr: a.lr,
    gamma: a.gamma,
    epsilon: a.epsilon,
    epsilonDecay: a.epsilonDecay,
    minEpsilon: a.minEpsilon,
    batchSize: a.batchSize,
    memorySize: a.memorySize,
    targetUpdateFrequency: a.targetUpdateFrequency,
    backend: a.backend,
    doubleQ: a.doubleQ,
    seed,
  };
}

/**
 * The training circuit of the protocol with a new seeded start waypoint at every
 * episode. Delegates physics, reward and episode end to an unmodified CircuitEnv.
 */
export class TrainingCircuit implements TrainingEnv {
  readonly actions = ['steer_left', 'straight', 'steer_right'];
  world: CircuitEnv;
  startWaypoint = 0;
  private readonly pickStart: () => number;
  private episodeReturn = 0;

  constructor(
    private readonly experiment: Rl3Experiment,
    seed: number,
    private readonly onEpisode?: (episode: CircuitEpisode & { start: number; return: number }) => void,
  ) {
    if (experiment.training.circuit !== 'training') throw new Error('RL 3 trains on the training circuit only');
    this.pickStart = trainingStartStream(seed);
    this.world = this.nextWorld();
  }

  private nextWorld(): CircuitEnv {
    const track = CIRCUIT_PROTOCOL.circuits.training;
    // OvalTrack has 65 waypoints; CircuitEnv accepts 0..63 as a start.
    const probe = new CircuitEnv(track.straightLength, track.radius, track.halfWidth);
    const starts = probe.track.waypoints.length - 1;
    this.startWaypoint = Math.floor(this.pickStart() * starts);
    this.episodeReturn = 0;
    return new CircuitEnv(track.straightLength, track.radius, track.halfWidth, {
      startWaypoint: this.startWaypoint,
      maxSteps: this.experiment.training.maxStepsPerEpisode,
      targetLaps: this.experiment.training.targetLaps,
    });
  }

  observe(): number[] { return this.world.observe(); }
  step(action: number | number[]): void {
    this.world.step(action);
    this.episodeReturn += this.world.reward();
  }
  reward(): number { return this.world.reward(); }
  terminated(): boolean { return this.world.terminated(); }
  truncated(): boolean { return this.world.truncated(); }
  done(): boolean { return this.world.done(); }

  reset(): void {
    if (this.world.done()) {
      this.world.reset();
      const episode = this.world.lastEpisode;
      if (episode) this.onEpisode?.({ ...episode, start: this.startWaypoint, return: this.episodeReturn });
    }
    this.world = this.nextWorld();
  }

  /** Steps and return of the episode still running (used when the budget ends mid-episode). */
  partial(): { start: number; transitions: number; laps: number; return: number } {
    return { start: this.startWaypoint, transitions: this.world.stepCount, laps: this.world.laps, return: this.episodeReturn };
  }
}

export interface TrainingResult {
  episodes: TrainingEpisodeRow[];
  envSteps: number;
  partialEpisodeAtBudget: ReturnType<TrainingCircuit['partial']>;
}

/**
 * Runs exactly `envSteps` (default: the declared budget) training steps through
 * IgnitionEnv.step(). The caller owns the agent and its weights afterwards.
 */
export async function runTraining(options: {
  experiment: Rl3Experiment;
  seed: number;
  agent: AgentInterface;
  envSteps?: number;
  onEpisode?: (row: TrainingEpisodeRow) => void;
}): Promise<TrainingResult> {
  const { experiment, seed, agent } = options;
  const envSteps = options.envSteps ?? experiment.budget.envStepsPerRun;
  if (!Number.isInteger(envSteps) || envSteps < 1) throw new Error('envSteps must be a positive integer');
  const episodes: TrainingEpisodeRow[] = [];
  let step = 0;
  const env = new TrainingCircuit(experiment, seed, (e) => {
    const row: TrainingEpisodeRow = {
      seed, phase: 'train', circuit: 'training', episode: episodes.length, start: e.start,
      endReason: e.endReason, laps: e.completedLaps, transitions: e.transitions,
      return: e.return, envStepsEnd: step,
    };
    episodes.push(row);
    options.onEpisode?.(row);
  });
  const loop = new IgnitionEnv(env);
  loop.agent = agent;
  for (step = 1; step <= envSteps; step++) {
    await loop.step();
  }
  return { episodes, envSteps, partialEpisodeAtBudget: env.partial() };
}
