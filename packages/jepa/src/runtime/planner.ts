import type { AgentInterface, Experience } from '@ignitionai/core';
import type { JepaBundle, JepaPlannerConfig } from '../spec.js';
import { CompiledJepaRuntime } from './bundle.js';

export interface PlanResult {
  action: number;
  bestEnergy: number;
  bestSequence: number[];
  latencyMs: number;
}

function createRng(seed?: number): () => number {
  if (seed === undefined) return Math.random;
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function getDiscreteActionCount(bundle: JepaBundle): number {
  const space = bundle.topology.predictor.actionSpace;
  if (space.type === 'discrete') return space.n;
  if (space.type === 'multidiscrete') {
    return space.nvec.reduce((acc, n) => acc * n, 1);
  }
  throw new Error('[JepaMpcPlanner] Continuous box action planning is not yet supported in v1.');
}

/**
 * Ultra-lightweight latent MPC / CEM planner running on CompiledJepaRuntime (Float32Array).
 * Implements AgentInterface so it drops directly into IgnitionEnv or any real-time game loop.
 */
export class JepaMpcPlanner implements AgentInterface {
  readonly runtime: CompiledJepaRuntime;
  readonly config: JepaPlannerConfig;

  private readonly numActions: number;
  private readonly rng: () => number;
  private readonly z0: Float32Array;
  private readonly zCurr: Float32Array;
  private readonly zNext: Float32Array;
  private readonly goalZ: Float32Array;
  private readonly policyProbsBuf: Float32Array;
  private lastBestSequence: number[] | null = null;

  constructor(bundle: JepaBundle, overrides: Partial<JepaPlannerConfig> = {}) {
    this.runtime = new CompiledJepaRuntime(bundle);
    this.config = { ...bundle.topology.planner, ...overrides };
    this.numActions = getDiscreteActionCount(bundle);
    this.rng = createRng(this.config.seed);

    const latentDim = bundle.topology.encoder.latentDim;
    this.z0 = new Float32Array(latentDim);
    this.zCurr = new Float32Array(latentDim);
    this.zNext = new Float32Array(latentDim);
    this.goalZ = new Float32Array(latentDim);
    this.policyProbsBuf = new Float32Array(this.numActions);
  }

  /**
   * Plans an action by rolling out K candidate sequences over horizon H in latent space
   * and minimizing cumulative cost + hazard penalty + terminal value (+ optional goal distance).
   * When a policy prior head is present, iter-0 seeds `policyPriorFraction` of candidates
   * via latent policy rollouts (1 greedy argmax + stochastic samples) before CEM refinement.
   */
  plan(observation: number[], goalObservation?: number[]): PlanResult {
    const startMs = performance.now();
    const {
      horizon,
      numCandidates,
      cemIterations,
      eliteFraction,
      discount,
      hazardWeight,
      goalWeight,
      warmStart,
    } = this.config;
    const valueWeight = this.config.valueWeight ?? 1.0;
    const policyPriorFraction = this.config.policyPriorFraction ?? 0.4;

    this.runtime.encodeInto(observation, this.z0);
    const hasGoal = Boolean(goalObservation && goalWeight > 0);
    if (hasGoal && goalObservation) {
      this.runtime.encodeInto(goalObservation, this.goalZ);
    }

    const numPolicyCandidates =
      this.runtime.hasPolicyHead && policyPriorFraction > 0
        ? Math.min(numCandidates, Math.max(1, Math.floor(numCandidates * policyPriorFraction)))
        : 0;
    const hasWarmStart = Boolean(warmStart && this.lastBestSequence);
    const warmStartIdx = numPolicyCandidates;
    const constStartIdx = numPolicyCandidates + (hasWarmStart ? 1 : 0);
    const constEndIdx = constStartIdx + this.numActions;
    const arcEndIdx = constEndIdx + this.numActions + 2;

    // Categorical distribution probs[t * numActions + a] for CEM refinement
    const probs = new Float32Array(horizon * this.numActions);
    const uniform = 1 / this.numActions;
    probs.fill(uniform);

    const candidates: number[][] = new Array(numCandidates);
    const energies = new Float32Array(numCandidates);
    const indices = new Int32Array(numCandidates);
    const numElites = Math.max(2, Math.floor(numCandidates * eliteFraction));

    let bestEnergy = Infinity;
    let bestSequence: number[] = new Array(horizon).fill(0);

    for (let iter = 0; iter < cemIterations; iter++) {
      for (let c = 0; c < numCandidates; c++) {
        let seq: number[];

        if (iter === 0 && c < numPolicyCandidates) {
          // Policy prior rollout inside latent world model (c === 0 is greedy argmax)
          seq = this.rolloutPolicySequence(horizon, c === 0);
        } else if (iter === 0 && hasWarmStart && c === warmStartIdx && this.lastBestSequence) {
          // Warm-start: shifted previous best plan
          seq = this.lastBestSequence.slice(1);
          seq.push(seq[seq.length - 1] ?? 0);
        } else if (iter === 0 && c >= constStartIdx && c < constEndIdx) {
          // Constant-action baselines (e.g. full left, straight, full right)
          seq = new Array<number>(horizon).fill(c - constStartIdx);
        } else if (iter === 0 && c < arcEndIdx) {
          // Smooth 2-segment steering arcs (hold action A then switch to B)
          const a1 = Math.floor(this.rng() * this.numActions);
          const a2 = Math.floor(this.rng() * this.numActions);
          const split = Math.max(1, Math.floor(this.rng() * horizon));
          seq = new Array<number>(horizon);
          for (let t = 0; t < horizon; t++) {
            seq[t] = t < split ? a1 : a2;
          }
        } else {
          // Sample from current CEM categorical distribution
          seq = new Array<number>(horizon);
          for (let t = 0; t < horizon; t++) {
            seq[t] = this.sampleCategorical(probs, t * this.numActions);
          }
        }

        candidates[c] = seq;
        const energy = this.evaluateSequence(
          seq,
          discount,
          hazardWeight,
          hasGoal ? goalWeight : 0,
          valueWeight,
        );
        energies[c] = energy;
        indices[c] = c;

        if (energy < bestEnergy) {
          bestEnergy = energy;
          bestSequence = seq;
        }
      }

      // Sort candidate indices by ascending energy
      indices.sort((a, b) => energies[a] - energies[b]);

      // Update categorical distribution from elites with smoothing
      const alpha = 0.7;
      for (let t = 0; t < horizon; t++) {
        const base = t * this.numActions;
        for (let a = 0; a < this.numActions; a++) {
          probs[base + a] *= 1 - alpha;
        }
        const inc = alpha / numElites;
        for (let e = 0; e < numElites; e++) {
          const action = candidates[indices[e]][t];
          probs[base + action] += inc;
        }
        // Small floor to preserve diversity
        let sum = 0;
        for (let a = 0; a < this.numActions; a++) {
          probs[base + a] += 0.02;
          sum += probs[base + a];
        }
        for (let a = 0; a < this.numActions; a++) {
          probs[base + a] /= sum;
        }
      }
    }

    this.lastBestSequence = bestSequence;
    const latencyMs = performance.now() - startMs;

    return {
      action: bestSequence[0],
      bestEnergy,
      bestSequence,
      latencyMs,
    };
  }

  /**
   * O(1) pure policy prior argmax action (no MPC rollouts) for fast inference or ablation.
   */
  getPolicyAction(observation: number[]): number {
    if (!this.runtime.hasPolicyHead) {
      throw new Error('[JepaMpcPlanner] Policy head is not present in this bundle.');
    }
    this.runtime.encodeInto(observation, this.z0);
    this.runtime.predictPolicyProbs(this.z0, this.policyProbsBuf);
    let bestAction = 0;
    let bestProb = this.policyProbsBuf[0];
    for (let a = 1; a < this.numActions; a++) {
      if (this.policyProbsBuf[a] > bestProb) {
        bestProb = this.policyProbsBuf[a];
        bestAction = a;
      }
    }
    return bestAction;
  }

  private rolloutPolicySequence(horizon: number, greedy: boolean): number[] {
    const seq = new Array<number>(horizon);
    this.zCurr.set(this.z0);

    for (let t = 0; t < horizon; t++) {
      this.runtime.predictPolicyProbs(this.zCurr, this.policyProbsBuf);
      let action: number;
      if (greedy) {
        action = 0;
        let bestP = this.policyProbsBuf[0];
        for (let a = 1; a < this.numActions; a++) {
          if (this.policyProbsBuf[a] > bestP) {
            bestP = this.policyProbsBuf[a];
            action = a;
          }
        }
      } else {
        action = this.sampleCategorical(this.policyProbsBuf, 0);
      }
      seq[t] = action;
      if (t < horizon - 1) {
        this.runtime.predictNextInto(this.zCurr, action, this.zNext);
        this.zCurr.set(this.zNext);
      }
    }

    return seq;
  }

  private evaluateSequence(
    seq: number[],
    discount: number,
    hazardWeight: number,
    goalWeight: number,
    valueWeight: number,
  ): number {
    this.zCurr.set(this.z0);
    let totalEnergy = 0;
    let gamma = 1;
    let survival = 1;

    for (let t = 0; t < seq.length; t++) {
      this.runtime.predictNextInto(this.zCurr, seq[t], this.zNext);
      const cost = this.runtime.predictCost(this.zNext);
      const hazard = this.runtime.predictHazard(this.zNext);

      totalEnergy += gamma * (survival * cost + hazardWeight * hazard);
      survival *= Math.max(0, 1 - hazard);
      gamma *= discount;

      this.zCurr.set(this.zNext);
    }

    // Terminal value bootstrap: -valueWeight * gamma^H * survival * V(z_H)
    if (valueWeight > 0 && this.runtime.hasValueHead) {
      totalEnergy += -valueWeight * gamma * survival * this.runtime.predictValue(this.zCurr);
    }

    if (goalWeight > 0) {
      let distSq = 0;
      const dim = this.zCurr.length;
      for (let i = 0; i < dim; i++) {
        const d = this.zCurr[i] - this.goalZ[i];
        distSq += d * d;
      }
      totalEnergy += goalWeight * (distSq / dim);
    }

    return totalEnergy;
  }

  private sampleCategorical(probs: Float32Array, offset: number): number {
    const r = this.rng();
    let acc = 0;
    for (let a = 0; a < this.numActions; a++) {
      acc += probs[offset + a];
      if (r <= acc) return a;
    }
    return this.numActions - 1;
  }

  async getAction(observation: number[], _greedy?: boolean): Promise<number> {
    return this.plan(observation).action;
  }

  remember(_experience: Experience): void {}
  async train(): Promise<void> {}

  reset(): void {
    this.lastBestSequence = null;
  }

  dispose(): void {
    this.lastBestSequence = null;
  }
}
