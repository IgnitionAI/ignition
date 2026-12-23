import * as tf from '@tensorflow/tfjs';
import type { ActionSpace, Experience, TrainingEnv } from '@ignitionai/core';
import { SequenceReplayBuffer } from './buffer.js';
import { computeVicregLoss, JepaModelTFJS } from './model-tfjs.js';
import type { JepaBundle, JepaTopologySpec } from './spec.js';
import { validateJepaArchitecture, type ValidationReport } from './validator.js';

export interface JepaTrainerConfig {
  jepaLr?: number;
  headLr?: number;
  batchSize?: number;
  /** Rollout steps used in training loss (default: min(topology.predictor.horizon, 6)) */
  trainHorizon?: number;
  /** Reward scaling factor so cost = -reward / rewardScale stays well-conditioned */
  rewardScale?: number;
  /** Discount factor gamma for TD(0) terminal value head V(z) (default: 0.99) */
  valueGamma?: number;
  /** Positive-class weight for rare hazard terminations in hazardHead BCE loss (default: 1) */
  hazardPosWeight?: number;
  /** Capacity of the SequenceReplayBuffer */
  bufferCapacity?: number;
  /** Skip pre-training validation (not recommended; default: false) */
  skipValidation?: boolean;
  seed?: number;
}

export interface JepaTrainMetrics {
  step: number;
  predLoss: number;
  vicregLoss: number;
  costLoss: number;
  hazardLoss: number;
  valueLoss: number;
  policyLoss: number;
  latentStd: number;
}

export interface OfflineCollectOptions {
  episodes: number;
  maxStepsPerEpisode?: number;
  /** Optional custom exploration/reference policy; defaults to smooth action-chunked exploration */
  policy?: (obs: number[], step: number) => number | number[];
  /** Probability of holding the previous action during default exploration (produces smooth trajectories) */
  actionStickyProb?: number;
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

export function encodeActionToArray(
  action: number | number[],
  actionSpace: ActionSpace,
  out: Float32Array,
  offset: number,
): void {
  if (actionSpace.type === 'discrete') {
    const idx = typeof action === 'number' ? action : action[0];
    if (idx >= 0 && idx < actionSpace.n) {
      out[offset + idx] = 1;
    }
    return;
  }
  if (actionSpace.type === 'multidiscrete') {
    const arr = Array.isArray(action) ? action : decodeMultiDiscrete(action, actionSpace.nvec);
    let cursor = offset;
    for (let i = 0; i < actionSpace.nvec.length; i++) {
      const n = actionSpace.nvec[i];
      const v = arr[i] ?? 0;
      if (v >= 0 && v < n) {
        out[cursor + v] = 1;
      }
      cursor += n;
    }
    return;
  }
  const arr = Array.isArray(action) ? action : [action];
  for (let i = 0; i < arr.length; i++) {
    out[offset + i] = arr[i];
  }
}

function decodeMultiDiscrete(flatIndex: number, nvec: number[]): number[] {
  const result = new Array<number>(nvec.length);
  let rem = flatIndex;
  for (let i = nvec.length - 1; i >= 0; i--) {
    result[i] = rem % nvec[i];
    rem = Math.floor(rem / nvec[i]);
  }
  return result;
}

function getDiscreteActionCount(actionSpace: ActionSpace): number | null {
  if (actionSpace.type === 'discrete') return actionSpace.n;
  if (actionSpace.type === 'multidiscrete') {
    return actionSpace.nvec.reduce((acc, n) => acc * n, 1);
  }
  return null;
}

function toDiscreteActionIndex(action: number | number[], actionSpace: ActionSpace): number {
  if (actionSpace.type === 'discrete') {
    return typeof action === 'number' ? action : (action[0] ?? 0);
  }
  if (actionSpace.type === 'multidiscrete') {
    if (typeof action === 'number') return action;
    let idx = 0;
    for (let i = 0; i < actionSpace.nvec.length; i++) {
      idx = idx * actionSpace.nvec[i] + (action[i] ?? 0);
    }
    return idx;
  }
  return -1;
}

function readEnvFlag(env: TrainingEnv, canonical: 'terminated' | 'truncated' | 'done'): boolean {
  const rec = env as TrainingEnv & Record<string, unknown>;
  const alias = canonical === 'terminated' ? 'isTerminated' : canonical === 'truncated' ? 'isTruncated' : 'isDone';
  const fn = rec[canonical] ?? rec[alias];
  return typeof fn === 'function' ? Boolean((fn as () => unknown).call(env)) : false;
}

/**
 * Self-supervised TF.js trainer for Ignition JEPA (TD-MPC / JEPA+):
 * - Validates the topology before training
 * - Trains context encoder + action-conditioned residual predictor with multi-horizon MSE + VICReg
 * - Updates target encoder and target value head via EMA
 * - Trains costHead, hazardHead, TD(0) valueHead, and advantage-weighted policyHead on stop-gradient latents
 */
export class JepaTrainer {
  readonly topology: JepaTopologySpec;
  readonly model: JepaModelTFJS;
  readonly buffer: SequenceReplayBuffer;
  readonly validationReport: ValidationReport | null;

  private readonly jepaOptimizer: tf.Optimizer;
  private readonly headOptimizer: tf.Optimizer;
  private readonly batchSize: number;
  private readonly trainHorizon: number;
  private readonly rewardScale: number;
  private readonly valueGamma: number;
  private readonly hazardPosWeight: number;
  private stepCount = 0;

  constructor(topology: JepaTopologySpec, config: JepaTrainerConfig = {}) {
    this.topology = topology;

    if (!config.skipValidation) {
      this.validationReport = validateJepaArchitecture(topology, {
        runDryRun: true,
        seed: config.seed,
      });
      if (!this.validationReport.valid) {
        const msg = this.validationReport.errors.map((e) => `[${e.code}] ${e.message}`).join('; ');
        throw new Error(`[JepaTrainer] Topology validation failed: ${msg}`);
      }
    } else {
      this.validationReport = null;
    }

    this.model = new JepaModelTFJS(topology, config.seed);
    this.buffer = new SequenceReplayBuffer(config.bufferCapacity ?? 50_000, config.seed);
    this.jepaOptimizer = tf.train.adam(config.jepaLr ?? 3e-3);
    this.headOptimizer = tf.train.adam(config.headLr ?? 5e-3);
    this.batchSize = config.batchSize ?? 32;
    this.trainHorizon = config.trainHorizon ?? Math.min(topology.predictor.horizon, 6);
    this.rewardScale = config.rewardScale ?? 1.0;
    this.valueGamma = config.valueGamma ?? 0.99;
    this.hazardPosWeight = Math.max(1, config.hazardPosWeight ?? 1);
  }

  /**
   * Appends a batch of transitions into the replay buffer, splitting episodes on
   * `terminated || truncated` flags and flushing the trailing episode.
   */
  addTransitions(exps: Experience[]): void {
    for (const exp of exps) {
      this.buffer.add(exp);
    }
    this.buffer.flushCurrentEpisode();
  }

  /**
   * Phase 1 helper: collects trajectories into SequenceReplayBuffer using either a custom
   * policy (e.g. reference driver or human demos) or smooth action-chunked exploration.
   */
  collectOffline(env: TrainingEnv, options: OfflineCollectOptions): number {
    const rng = createRng(options.seed ?? this.topology.planner.seed);
    const maxSteps = options.maxStepsPerEpisode ?? 500;
    const stickyProb = options.actionStickyProb ?? 0.75;
    const actionCount = typeof env.actions === 'number' ? env.actions : env.actions.length;
    let collected = 0;

    for (let ep = 0; ep < options.episodes; ep++) {
      env.reset();
      let state = env.observe();
      let lastAction: number | number[] = Math.floor(rng() * actionCount);
      const transitions: Experience[] = [];

      for (let t = 0; t < maxSteps; t++) {
        let action: number | number[];
        if (options.policy) {
          action = options.policy(state, t);
        } else {
          if (rng() > stickyProb) {
            lastAction = Math.floor(rng() * actionCount);
          }
          action = lastAction;
        }

        env.step(action);
        const nextState = env.observe();
        const reward = env.reward();
        const truncated = readEnvFlag(env, 'truncated');
        const terminated = readEnvFlag(env, 'terminated') || (readEnvFlag(env, 'done') && !truncated);

        transitions.push({ state, action, reward, nextState, terminated, truncated });
        collected++;
        state = nextState;

        if (terminated || truncated) break;
      }

      this.buffer.addEpisode(transitions);
    }

    return collected;
  }

  /**
   * Executes one JEPA gradient step (multi-horizon prediction + VICReg) + one stop-gradient
   * head step (cost + hazard) + EMA target encoder update.
   */
  trainStep(batchSize = this.batchSize): JepaTrainMetrics {
    const seqs = this.buffer.sampleSequences(batchSize, this.trainHorizon);
    const obsDim = this.topology.encoder.obsDim;
    const actionDim = this.topology.predictor.actionDim;
    const actionSpace = this.topology.predictor.actionSpace;
    const reg = this.topology.regularization;

    // Pack step-0 observations and target observations o_{t+1..t+H}
    const obs0Data = new Float32Array(batchSize * obsDim);
    const futureObsData: Float32Array[] = [];
    const actionStepData: Float32Array[] = [];
    const maskStepData: Float32Array[] = [];

    for (let k = 0; k < this.trainHorizon; k++) {
      futureObsData.push(new Float32Array(batchSize * obsDim));
      actionStepData.push(new Float32Array(batchSize * actionDim));
      maskStepData.push(new Float32Array(batchSize));
    }

    for (let b = 0; b < batchSize; b++) {
      const seq = seqs[b];
      for (let d = 0; d < obsDim; d++) {
        obs0Data[b * obsDim + d] = seq.observations[0][d];
      }
      for (let k = 0; k < this.trainHorizon; k++) {
        const nextObs = seq.observations[k + 1];
        for (let d = 0; d < obsDim; d++) {
          futureObsData[k][b * obsDim + d] = nextObs[d];
        }
        encodeActionToArray(seq.actions[k], actionSpace, actionStepData[k], b * actionDim);
        maskStepData[k][b] = seq.mask[k];
      }
    }

    // 1. JEPA world model update (context encoder + predictor)
    let predLossVal = 0;
    let vicregLossVal = 0;
    let latentStdVal = 0;

    tf.tidy(() => {
      const obs0T = tf.tensor2d(obs0Data, [batchSize, obsDim]);
      const futureObsT = futureObsData.map((arr) => tf.tensor2d(arr, [batchSize, obsDim]));
      const actionT = actionStepData.map((arr) => tf.tensor2d(arr, [batchSize, actionDim]));
      const maskT = maskStepData.map((arr) => tf.tensor2d(arr, [batchSize, 1]));

      const targetLatents = futureObsT.map((obsT) => this.model.encodeTarget(obsT));
      const jepaVars = this.model.getJepaTrainableVars();

      const { grads } = tf.variableGrads(() => {
        const z0 = this.model.encodeContext(obs0T);

        // Compute latent std for telemetry
        const meanZ = tf.mean(z0, 0, true);
        const stdZ = tf.sqrt(tf.add(tf.mean(tf.square(tf.sub(z0, meanZ)), 0), 1e-8));
        latentStdVal = tf.mean(stdZ).dataSync()[0];

        let zPred = z0;
        let totalPredLoss: tf.Scalar = tf.scalar(0);
        let weightSum = 0;

        for (let k = 0; k < this.trainHorizon; k++) {
          zPred = this.model.predictNext(zPred, actionT[k]);
          const diffSq = tf.mean(tf.square(tf.sub(zPred, targetLatents[k])), 1, true);
          const masked = tf.mul(diffSq, maskT[k]);
          const denom = tf.maximum(tf.sum(maskT[k]), 1);
          const stepLoss = tf.div(tf.sum(masked), denom) as tf.Scalar;
          const stepWeight = Math.pow(0.9, k);
          totalPredLoss = tf.add(totalPredLoss, tf.mul(stepWeight, stepLoss)) as tf.Scalar;
          weightSum += stepWeight;
        }

        const avgPredLoss = tf.div(totalPredLoss, weightSum) as tf.Scalar;
        const vicreg = computeVicregLoss(
          z0,
          reg.vicregVarTarget,
          reg.vicregVarWeight,
          reg.vicregCovWeight,
        );

        predLossVal = avgPredLoss.dataSync()[0];
        vicregLossVal = vicreg.dataSync()[0];
        return tf.add(avgPredLoss, vicreg) as tf.Scalar;
      }, jepaVars);

      this.jepaOptimizer.applyGradients(grads);
    });

    // 2. Stop-gradient head updates on hazard-balanced transitions:
    //    - costHead (MSE on normalized -reward / rewardScale)
    //    - hazardHead (BCE on terminated && reward < 0)
    //    - valueHead (TD(0) MSE on normReward + (1 - done) * gamma * targetValue(encodeTarget(nextState)))
    //    - policyHead (advantage-weighted cross-entropy with w = exp(clamp((y_V - V(z)) / 0.5, -2, 2)))
    const transitions = this.buffer.sampleTransitions(batchSize, 0.25);
    const hasValue = this.model.hasValueHead;
    const hasPolicy = this.model.hasPolicyHead;
    const numDiscreteActions = hasPolicy ? getDiscreteActionCount(actionSpace) : null;

    const stateData = new Float32Array(batchSize * obsDim);
    const nextStateData = new Float32Array(batchSize * obsDim);
    const rewardTargetData = new Float32Array(batchSize);
    const costTargetData = new Float32Array(batchSize);
    const hazardTargetData = new Float32Array(batchSize);
    const notDoneData = new Float32Array(batchSize);
    const actionOneHotData =
      hasPolicy && numDiscreteActions !== null
        ? new Float32Array(batchSize * numDiscreteActions)
        : null;

    for (let b = 0; b < batchSize; b++) {
      const tr = transitions[b];
      for (let d = 0; d < obsDim; d++) {
        stateData[b * obsDim + d] = tr.state[d];
        nextStateData[b * obsDim + d] = tr.nextState[d];
      }
      // Normalized reward / cost clamped for stability on large lap bonuses / penalties
      const normReward = Math.max(-5, Math.min(5, tr.reward / this.rewardScale));
      rewardTargetData[b] = normReward;
      costTargetData[b] = -normReward;
      hazardTargetData[b] = tr.terminated && tr.reward < 0 ? 1 : 0;
      notDoneData[b] = tr.terminated ? 0 : 1;

      if (actionOneHotData && numDiscreteActions !== null) {
        const idx = toDiscreteActionIndex(tr.action, actionSpace);
        if (idx >= 0 && idx < numDiscreteActions) {
          actionOneHotData[b * numDiscreteActions + idx] = 1;
        }
      }
    }

    let costLossVal = 0;
    let hazardLossVal = 0;
    let valueLossVal = 0;
    let policyLossVal = 0;

    tf.tidy(() => {
      const stateT = tf.tensor2d(stateData, [batchSize, obsDim]);
      const nextStateT = tf.tensor2d(nextStateData, [batchSize, obsDim]);
      const rewardTargetT = tf.tensor2d(rewardTargetData, [batchSize, 1]);
      const costTargetT = tf.tensor2d(costTargetData, [batchSize, 1]);
      const hazardTargetT = tf.tensor2d(hazardTargetData, [batchSize, 1]);
      const notDoneT = tf.tensor2d(notDoneData, [batchSize, 1]);
      const actionOneHotT =
        actionOneHotData && numDiscreteActions !== null
          ? tf.tensor2d(actionOneHotData, [batchSize, numDiscreteActions])
          : null;

      // Compute detached TD(0) target y_V and advantage weights outside variableGrads
      let yVT: tf.Tensor2D | null = null;
      let policyWeightsT: tf.Tensor1D | null = null;
      if (hasValue) {
        const zNextTarget = this.model.encodeTarget(nextStateT);
        const targetNextVal = this.model.predictTargetValue(zNextTarget);
        yVT = tf.add(
          rewardTargetT,
          tf.mul(notDoneT, tf.mul(this.valueGamma, targetNextVal)),
        ) as tf.Tensor2D;

        if (hasPolicy) {
          const zStateDetached = this.model.encodeContext(stateT);
          const vCurrentDetached = this.model.predictValue(zStateDetached);
          const advantage = tf.sub(yVT, vCurrentDetached);
          const rawWeights = tf.exp(tf.clipByValue(tf.div(advantage, 0.5), -2, 2));
          const meanWeight = tf.add(tf.mean(rawWeights), 1e-8);
          policyWeightsT = tf.squeeze(tf.div(rawWeights, meanWeight), [1]) as tf.Tensor1D;
        }
      }

      const headVars = this.model.getHeadTrainableVars();
      const { grads } = tf.variableGrads(() => {
        const zNext = this.model.encodeContext(nextStateT);
        const costPred = this.model.predictCost(zNext);
        const hazardLogit = this.model.predictHazardLogit(zNext);

        const costLoss = tf.mean(tf.square(tf.sub(costPred, costTargetT))) as tf.Scalar;
        const hazardWeights =
          this.hazardPosWeight > 1
            ? tf.add(1, tf.mul(hazardTargetT, this.hazardPosWeight - 1))
            : undefined;
        const hazardLoss = tf.mean(
          tf.losses.sigmoidCrossEntropy(hazardTargetT, hazardLogit, hazardWeights),
        ) as tf.Scalar;

        costLossVal = costLoss.dataSync()[0];
        hazardLossVal = hazardLoss.dataSync()[0];

        let totalLoss = tf.add(costLoss, hazardLoss) as tf.Scalar;

        if (hasValue || hasPolicy) {
          const zState = this.model.encodeContext(stateT);
          if (hasValue && yVT) {
            const valuePred = this.model.predictValue(zState);
            const valueLoss = tf.mean(tf.square(tf.sub(valuePred, yVT))) as tf.Scalar;
            valueLossVal = valueLoss.dataSync()[0];
            totalLoss = tf.add(totalLoss, valueLoss) as tf.Scalar;
          }
          if (hasPolicy && actionOneHotT) {
            const policyLogits = this.model.predictPolicyLogits(zState);
            const logProbs = tf.logSoftmax(policyLogits, -1);
            const cePerSample = tf.neg(tf.sum(tf.mul(actionOneHotT, logProbs), 1));
            const policyLoss = (
              policyWeightsT
                ? tf.mean(tf.mul(policyWeightsT, cePerSample))
                : tf.mean(cePerSample)
            ) as tf.Scalar;
            policyLossVal = policyLoss.dataSync()[0];
            totalLoss = tf.add(totalLoss, policyLoss) as tf.Scalar;
          }
        }

        return totalLoss;
      }, headVars);

      this.headOptimizer.applyGradients(grads);
    });

    // 3. EMA update on target encoder + target value head
    this.model.updateTargetEMA(reg.emaMomentum);
    this.stepCount++;

    return {
      step: this.stepCount,
      predLoss: predLossVal,
      vicregLoss: vicregLossVal,
      costLoss: costLossVal,
      hazardLoss: hazardLossVal,
      valueLoss: valueLossVal,
      policyLoss: policyLossVal,
      latentStd: latentStdVal,
    };
  }

  /**
   * Runs `steps` offline training updates over the SequenceReplayBuffer.
   */
  trainOffline(
    steps: number,
    onStep?: (metrics: JepaTrainMetrics) => void,
  ): JepaTrainMetrics[] {
    const history: JepaTrainMetrics[] = [];
    for (let i = 0; i < steps; i++) {
      const m = this.trainStep();
      history.push(m);
      onStep?.(m);
    }
    return history;
  }

  exportBundle(metadata?: Record<string, unknown>): JepaBundle {
    return this.model.exportBundle({
      trainSteps: this.stepCount,
      bufferTransitions: this.buffer.size(),
      ...metadata,
    });
  }

  dispose(): void {
    this.model.dispose();
    this.jepaOptimizer.dispose();
    this.headOptimizer.dispose();
  }
}
