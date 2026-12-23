import type { AgentInterface, Experience, TrainingEnv } from '@ignitionai/core';
import { generateJepaTopology, type JepaTopologyOverrides } from './generator.js';
import { JepaMpcPlanner } from './runtime/planner.js';
import type { JepaBundle, JepaTopologySpec } from './spec.js';
import {
  JepaTrainer,
  type JepaTrainerConfig,
  type JepaTrainMetrics,
  type OfflineCollectOptions,
} from './trainer.js';

export interface JepaAgentConfig extends JepaTrainerConfig {
  /** Minimum transitions in buffer before online training starts */
  minBufferSize?: number;
  /** Exploration probability during Phase 2 online MPC collection */
  explorationNoise?: number;
  /** Refresh compiled runtime planner every N train() calls */
  plannerSyncInterval?: number;
}

/**
 * Full Ignition JEPA agent implementing AgentInterface:
 * - Auto-generates & validates JEPA topology from TrainingEnv
 * - Supports Phase 1 offline collection & pre-training
 * - Supports Phase 2 online MPC-guided refinement via IgnitionEnv
 * - Exports a zero-dependency JepaBundle for @ignitionai/jepa/runtime
 */
export class JepaAgent implements AgentInterface {
  readonly topology: JepaTopologySpec;
  readonly trainer: JepaTrainer;

  private planner: JepaMpcPlanner;
  private readonly minBufferSize: number;
  private readonly explorationNoise: number;
  private readonly plannerSyncInterval: number;
  private readonly numActions: number;
  private readonly rng: () => number;
  private updatesSinceSync = 0;
  private lastMetrics: JepaTrainMetrics | null = null;

  constructor(topology: JepaTopologySpec, config: JepaAgentConfig = {}) {
    this.topology = topology;
    this.trainer = new JepaTrainer(topology, config);
    this.planner = new JepaMpcPlanner(this.trainer.exportBundle());
    this.minBufferSize = config.minBufferSize ?? 128;
    this.explorationNoise = config.explorationNoise ?? 0.1;
    this.plannerSyncInterval = config.plannerSyncInterval ?? 10;

    const space = topology.predictor.actionSpace;
    this.numActions =
      space.type === 'discrete'
        ? space.n
        : space.type === 'multidiscrete'
          ? space.nvec.reduce((a, b) => a * b, 1)
          : 1;

    if (config.seed !== undefined) {
      let state = config.seed >>> 0;
      this.rng = () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
      };
    } else {
      this.rng = Math.random;
    }
  }

  /**
   * Convenience factory: inspects `env`, generates and validates the JEPA topology,
   * and returns a ready-to-train JepaAgent.
   */
  static fromEnv(
    env: TrainingEnv,
    topologyOverrides?: JepaTopologyOverrides,
    agentConfig?: JepaAgentConfig,
  ): JepaAgent {
    const topology = generateJepaTopology(env, topologyOverrides);
    return new JepaAgent(topology, agentConfig);
  }

  /** Phase 1: collect trajectories offline and pre-train the world model + energy heads. */
  pretrainOffline(
    env: TrainingEnv,
    collectOptions: OfflineCollectOptions,
    trainSteps: number,
  ): JepaTrainMetrics[] {
    this.trainer.collectOffline(env, collectOptions);
    const history = this.trainer.trainOffline(trainSteps);
    if (history.length > 0) {
      this.lastMetrics = history[history.length - 1];
    }
    this.syncPlanner();
    return history;
  }

  syncPlanner(): void {
    this.planner = new JepaMpcPlanner(this.trainer.exportBundle());
    this.updatesSinceSync = 0;
  }

  async getAction(observation: number[], greedy = false): Promise<number> {
    if (!greedy && (this.trainer.buffer.size() < this.minBufferSize || this.rng() < this.explorationNoise)) {
      return Math.floor(this.rng() * this.numActions);
    }
    return this.planner.plan(observation).action;
  }

  remember(experience: Experience): void {
    this.trainer.buffer.add(experience);
  }

  shouldTrain(): boolean {
    return this.trainer.buffer.size() >= this.minBufferSize;
  }

  async train(): Promise<void> {
    if (!this.shouldTrain()) return;
    this.lastMetrics = this.trainer.trainStep();
    this.updatesSinceSync++;
    if (this.updatesSinceSync >= this.plannerSyncInterval) {
      this.syncPlanner();
    }
  }

  getLastMetrics(): JepaTrainMetrics | null {
    return this.lastMetrics;
  }

  exportBundle(metadata?: Record<string, unknown>): JepaBundle {
    return this.trainer.exportBundle(metadata);
  }

  reset(): void {
    this.planner.reset();
  }

  dispose(): void {
    this.planner.dispose();
    this.trainer.dispose();
  }
}
