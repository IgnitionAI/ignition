import type { ActionSpace, AgentInterface, Experience } from '@ignitionai/core';
import type { JepaPlannerConfig, JepaTopologySpec } from '@ignitionai/jepa';
import { createOnnxSession, type OrtSession } from '../runtime-universal';

export interface OnnxJepaTensorNames {
  encoderInput?: string;
  encoderOutput?: string;
  predictorLatentInput?: string;
  predictorActionInput?: string;
  predictorOutput?: string;
  headsInput?: string;
  headsCostOutput?: string;
  headsHazardOutput?: string;
}

/**
 * Session adapter abstraction for running the 3 JEPA ONNX graphs
 * (`encoder.onnx`, `predictor.onnx`, `heads.onnx`).
 *
 * Can be injected directly in unit tests for deterministic MPC verification
 * without native ONNX runtime binaries.
 */
export interface JepaOnnxSessionAdapter {
  encode(obs: Float32Array, batchSize: number, obsDim: number): Promise<Float32Array>;
  predict(
    z: Float32Array,
    action: Float32Array,
    batchSize: number,
    latentDim: number,
    actionDim: number,
  ): Promise<Float32Array>;
  heads(
    z: Float32Array,
    batchSize: number,
    latentDim: number,
  ): Promise<{ cost: Float32Array; hazardProb: Float32Array }>;
  dispose?: () => void;
}

export interface OnnxJepaAgentConfig {
  /** Path or binary buffer for encoder.onnx (required unless sessionAdapter is provided) */
  encoderModel?: string | Buffer | Uint8Array | ArrayBuffer;
  /** Path or binary buffer for predictor.onnx (required unless sessionAdapter is provided) */
  predictorModel?: string | Buffer | Uint8Array | ArrayBuffer;
  /** Path or binary buffer for heads.onnx (required unless sessionAdapter is provided) */
  headsModel?: string | Buffer | Uint8Array | ArrayBuffer;
  /** ONNX execution providers in priority order (default: ['cpu']) */
  executionProviders?: string[];
  /** Injectable session adapter for deterministic unit tests or custom runtimes */
  sessionAdapter?: JepaOnnxSessionAdapter;
  /** Optional full JEPA topology spec (provides defaults for dims, actionSpace, and planner) */
  topology?: JepaTopologySpec;
  /** Action space (discrete or multidiscrete); derived from topology or actionSize if omitted */
  actionSpace?: ActionSpace;
  /** Shorthand for a discrete action space of size N when topology/actionSpace are omitted */
  actionSize?: number;
  /** Observation vector dimension (defaults to topology.encoder.obsDim or observation.length) */
  obsDim?: number;
  /** Latent vector dimension (defaults to topology.encoder.latentDim or encoder output length) */
  latentDim?: number;
  /** Encoded action vector dimension fed into predictor.onnx */
  actionDim?: number;
  /** Planner hyperparameters (overrides topology.planner defaults) */
  planner?: Partial<JepaPlannerConfig>;
  /** Custom ONNX tensor names if they differ from the exporter defaults */
  tensorNames?: OnnxJepaTensorNames;
}

export interface OnnxJepaPlanResult {
  action: number;
  bestEnergy: number;
  bestSequence: number[];
  latencyMs: number;
}

const DEFAULT_PLANNER_CONFIG: JepaPlannerConfig = {
  horizon: 8,
  numCandidates: 32,
  cemIterations: 2,
  eliteFraction: 0.2,
  discount: 0.98,
  hazardWeight: 10,
  goalWeight: 0,
  warmStart: true,
};

const DEFAULT_TENSOR_NAMES: Required<OnnxJepaTensorNames> = {
  encoderInput: 'obs',
  encoderOutput: 'z',
  predictorLatentInput: 'z',
  predictorActionInput: 'action',
  predictorOutput: 'z_next',
  headsInput: 'z',
  headsCostOutput: 'cost',
  headsHazardOutput: 'hazard_prob',
};

async function getOrt() {
  if (typeof window !== 'undefined' || typeof importScripts !== 'undefined') {
    return import('onnxruntime-web');
  }
  return import('onnxruntime-node');
}

function createRng(seed?: number): () => number {
  if (seed === undefined) return Math.random;
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function resolveActionSpace(config: OnnxJepaAgentConfig): ActionSpace {
  if (config.actionSpace) return config.actionSpace;
  if (config.topology?.predictor.actionSpace) return config.topology.predictor.actionSpace;
  if (config.actionSize !== undefined && Number.isInteger(config.actionSize) && config.actionSize > 0) {
    return { type: 'discrete', n: config.actionSize };
  }
  throw new Error('OnnxJepaAgent: provide topology, actionSpace, or a positive integer actionSize.');
}

function getDiscreteActionCount(space: ActionSpace): number {
  if (space.type === 'discrete') return space.n;
  if (space.type === 'multidiscrete') {
    return space.nvec.reduce((acc, n) => acc * n, 1);
  }
  throw new Error('OnnxJepaAgent: continuous box action planning is not yet supported.');
}

function getEncodedActionDim(space: ActionSpace): number {
  if (space.type === 'discrete') return space.n;
  if (space.type === 'multidiscrete') {
    return space.nvec.reduce((acc, n) => acc + n, 0);
  }
  return space.shape.reduce((acc, d) => acc * d, 1);
}

function encodeActionAtOffset(
  action: number,
  space: ActionSpace,
  out: Float32Array,
  offset: number,
  actionDim: number,
): void {
  out.fill(0, offset, offset + actionDim);
  if (space.type === 'discrete') {
    if (action >= 0 && action < space.n) {
      out[offset + action] = 1;
    }
    return;
  }
  if (space.type === 'multidiscrete') {
    const nvec = space.nvec;
    const arr = new Array<number>(nvec.length);
    let rem = action;
    for (let i = nvec.length - 1; i >= 0; i--) {
      arr[i] = rem % nvec[i];
      rem = Math.floor(rem / nvec[i]);
    }
    let cursor = offset;
    for (let i = 0; i < nvec.length; i++) {
      const n = nvec[i];
      const v = arr[i] ?? 0;
      if (v >= 0 && v < n) {
        out[cursor + v] = 1;
      }
      cursor += n;
    }
  }
}

class OrtJepaSessionAdapter implements JepaOnnxSessionAdapter {
  private encoderSession: OrtSession | null;
  private predictorSession: OrtSession | null;
  private headsSession: OrtSession | null;
  private readonly names: Required<OnnxJepaTensorNames>;

  constructor(
    encoderSession: OrtSession,
    predictorSession: OrtSession,
    headsSession: OrtSession,
    names: Required<OnnxJepaTensorNames>,
  ) {
    this.encoderSession = encoderSession;
    this.predictorSession = predictorSession;
    this.headsSession = headsSession;
    this.names = names;
  }

  async encode(obs: Float32Array, batchSize: number, obsDim: number): Promise<Float32Array> {
    if (!this.encoderSession) throw new Error('OnnxJepaAgent: encoder session has been disposed.');
    const ort = await getOrt();
    const obsTensor = new ort.Tensor('float32', obs, [batchSize, obsDim]);
    const results = await this.encoderSession.run({ [this.names.encoderInput]: obsTensor });
    const out = results[this.names.encoderOutput];
    if (!out) {
      throw new Error(
        `ONNX encoder output "${this.names.encoderOutput}" not found. Available: ${Object.keys(results).join(', ')}`,
      );
    }
    return out.data as Float32Array;
  }

  async predict(
    z: Float32Array,
    action: Float32Array,
    batchSize: number,
    latentDim: number,
    actionDim: number,
  ): Promise<Float32Array> {
    if (!this.predictorSession) throw new Error('OnnxJepaAgent: predictor session has been disposed.');
    const ort = await getOrt();
    const zTensor = new ort.Tensor('float32', z, [batchSize, latentDim]);
    const actionTensor = new ort.Tensor('float32', action, [batchSize, actionDim]);
    const results = await this.predictorSession.run({
      [this.names.predictorLatentInput]: zTensor,
      [this.names.predictorActionInput]: actionTensor,
    });
    const out = results[this.names.predictorOutput];
    if (!out) {
      throw new Error(
        `ONNX predictor output "${this.names.predictorOutput}" not found. Available: ${Object.keys(results).join(', ')}`,
      );
    }
    return out.data as Float32Array;
  }

  async heads(
    z: Float32Array,
    batchSize: number,
    latentDim: number,
  ): Promise<{ cost: Float32Array; hazardProb: Float32Array }> {
    if (!this.headsSession) throw new Error('OnnxJepaAgent: heads session has been disposed.');
    const ort = await getOrt();
    const zTensor = new ort.Tensor('float32', z, [batchSize, latentDim]);
    const results = await this.headsSession.run({ [this.names.headsInput]: zTensor });
    const costOut = results[this.names.headsCostOutput];
    const hazardOut = results[this.names.headsHazardOutput];
    if (!costOut || !hazardOut) {
      throw new Error(
        `ONNX heads outputs "${this.names.headsCostOutput}"/"${this.names.headsHazardOutput}" not found. Available: ${Object.keys(results).join(', ')}`,
      );
    }
    return {
      cost: costOut.data as Float32Array,
      hazardProb: hazardOut.data as Float32Array,
    };
  }

  dispose(): void {
    this.encoderSession = null;
    this.predictorSession = null;
    this.headsSession = null;
  }
}

/**
 * ONNX-backed Ignition JEPA inference & latent MPC agent implementing `AgentInterface`.
 *
 * Loads `encoder.onnx`, `predictor.onnx`, and `heads.onnx` (or uses an injected
 * `JepaOnnxSessionAdapter`) and runs batched CEM/shooting MPC planning over
 * `horizon` steps in latent space.
 */
export class OnnxJepaAgent implements AgentInterface {
  readonly plannerConfig: JepaPlannerConfig;

  private readonly config: OnnxJepaAgentConfig;
  private readonly actionSpace: ActionSpace;
  private readonly numActions: number;
  private readonly actionDim: number;
  private readonly obsDim?: number;
  private readonly latentDim?: number;
  private readonly tensorNames: Required<OnnxJepaTensorNames>;
  private readonly rng: () => number;

  private adapter: JepaOnnxSessionAdapter | null;
  private lastBestSequence: number[] | null = null;

  constructor(config: OnnxJepaAgentConfig) {
    this.config = config;
    this.actionSpace = resolveActionSpace(config);
    this.numActions = getDiscreteActionCount(this.actionSpace);
    this.actionDim =
      config.actionDim ??
      config.topology?.predictor.actionDim ??
      getEncodedActionDim(this.actionSpace);
    this.obsDim = config.obsDim ?? config.topology?.encoder.obsDim;
    this.latentDim = config.latentDim ?? config.topology?.encoder.latentDim;
    this.plannerConfig = {
      ...(config.topology?.planner ?? DEFAULT_PLANNER_CONFIG),
      ...config.planner,
    };
    this.tensorNames = {
      ...DEFAULT_TENSOR_NAMES,
      ...config.tensorNames,
    };
    this.rng = createRng(this.plannerConfig.seed);
    this.adapter = config.sessionAdapter ?? null;
  }

  /**
   * Loads `encoder.onnx`, `predictor.onnx`, and `heads.onnx` via `createOnnxSession`.
   * If a `sessionAdapter` was injected via the constructor, this is a no-op.
   */
  async load(): Promise<void> {
    if (this.adapter) return;

    const { encoderModel, predictorModel, headsModel } = this.config;
    if (!encoderModel || !predictorModel || !headsModel) {
      throw new Error(
        'OnnxJepaAgent: encoderModel, predictorModel, and headsModel are required when no sessionAdapter is provided.',
      );
    }

    const providers = this.config.executionProviders ?? ['cpu'];
    const [encoderSession, predictorSession, headsSession] = await Promise.all([
      createOnnxSession(encoderModel, providers),
      createOnnxSession(predictorModel, providers),
      createOnnxSession(headsModel, providers),
    ]);

    this.adapter = new OrtJepaSessionAdapter(
      encoderSession,
      predictorSession,
      headsSession,
      this.tensorNames,
    );
  }

  /**
   * Plans an action by rolling out candidate action sequences in latent space
   * via the ONNX encoder, predictor, and energy heads, minimizing discounted
   * cumulative cost + hazard penalty (+ optional goal distance).
   */
  async plan(observation: number[], goalObservation?: number[]): Promise<OnnxJepaPlanResult> {
    if (!this.adapter) {
      throw new Error('OnnxJepaAgent: call load() before plan().');
    }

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
    } = this.plannerConfig;

    const obsDim = this.obsDim ?? observation.length;
    const obsBuf = Float32Array.from(observation);
    const z0 = await this.adapter.encode(obsBuf, 1, obsDim);
    const latentDim = this.latentDim ?? z0.length;

    const hasGoal = Boolean(goalObservation && goalWeight > 0);
    let goalZ: Float32Array | null = null;
    if (hasGoal && goalObservation) {
      goalZ = await this.adapter.encode(Float32Array.from(goalObservation), 1, obsDim);
    }

    const probs = new Float32Array(horizon * this.numActions);
    probs.fill(1 / this.numActions);

    const candidates: number[][] = new Array(numCandidates);
    const indices = new Int32Array(numCandidates);
    const numElites = Math.min(numCandidates, Math.max(2, Math.floor(numCandidates * eliteFraction)));

    const actionBatch = new Float32Array(numCandidates * this.actionDim);

    let bestEnergy = Infinity;
    let bestSequence: number[] = new Array<number>(horizon).fill(0);

    for (let iter = 0; iter < cemIterations; iter++) {
      for (let c = 0; c < numCandidates; c++) {
        let seq: number[];

        if (iter === 0 && c < this.numActions) {
          seq = new Array<number>(horizon).fill(c);
        } else if (iter === 0 && c === this.numActions && warmStart && this.lastBestSequence) {
          seq = this.lastBestSequence.slice(1);
          seq.push(seq[seq.length - 1] ?? 0);
        } else if (iter === 0 && c < this.numActions * 2 + 2) {
          const a1 = Math.floor(this.rng() * this.numActions);
          const a2 = Math.floor(this.rng() * this.numActions);
          const split = Math.max(1, Math.floor(this.rng() * horizon));
          seq = new Array<number>(horizon);
          for (let t = 0; t < horizon; t++) {
            seq[t] = t < split ? a1 : a2;
          }
        } else {
          seq = new Array<number>(horizon);
          for (let t = 0; t < horizon; t++) {
            seq[t] = this.sampleCategorical(probs, t * this.numActions);
          }
        }

        candidates[c] = seq;
        indices[c] = c;
      }

      // Batched latent rollout over `horizon` steps for all `numCandidates`
      let zCurrBatch: Float32Array = new Float32Array(numCandidates * latentDim);
      for (let c = 0; c < numCandidates; c++) {
        zCurrBatch.set(z0, c * latentDim);
      }

      const energies = new Float32Array(numCandidates);
      const survival = new Float32Array(numCandidates);
      survival.fill(1);
      let gamma = 1;

      for (let t = 0; t < horizon; t++) {
        for (let c = 0; c < numCandidates; c++) {
          encodeActionAtOffset(
            candidates[c][t],
            this.actionSpace,
            actionBatch,
            c * this.actionDim,
            this.actionDim,
          );
        }

        const zNextBatch = await this.adapter.predict(
          zCurrBatch,
          actionBatch,
          numCandidates,
          latentDim,
          this.actionDim,
        );
        const { cost, hazardProb } = await this.adapter.heads(zNextBatch, numCandidates, latentDim);

        for (let c = 0; c < numCandidates; c++) {
          const h = hazardProb[c];
          energies[c] += gamma * (survival[c] * cost[c] + hazardWeight * h);
          survival[c] *= Math.max(0, 1 - h);
        }

        gamma *= discount;
        zCurrBatch = zNextBatch;
      }

      if (hasGoal && goalZ) {
        for (let c = 0; c < numCandidates; c++) {
          let distSq = 0;
          const base = c * latentDim;
          for (let i = 0; i < latentDim; i++) {
            const d = zCurrBatch[base + i] - goalZ[i];
            distSq += d * d;
          }
          energies[c] += goalWeight * (distSq / latentDim);
        }
      }

      for (let c = 0; c < numCandidates; c++) {
        if (energies[c] < bestEnergy) {
          bestEnergy = energies[c];
          bestSequence = candidates[c];
        }
      }

      indices.sort((a, b) => energies[a] - energies[b]);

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

  /** Runs latent MPC planning and returns the first action of the lowest-energy sequence. */
  async getAction(observation: number[], _greedy?: boolean): Promise<number> {
    const result = await this.plan(observation);
    return result.action;
  }

  /** No-op — ONNX JEPA inference agents do not accumulate replay experience. */
  remember(_experience: Experience): void {}

  /** No-op — ONNX JEPA inference agents do not train. */
  async train(): Promise<void> {}

  /** Clears warm-start state between episodes. */
  reset(): void {
    this.lastBestSequence = null;
  }

  /** Releases the underlying ONNX sessions and clears planner state. */
  dispose(): void {
    this.adapter?.dispose?.();
    this.adapter = null;
    this.lastBestSequence = null;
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
}
