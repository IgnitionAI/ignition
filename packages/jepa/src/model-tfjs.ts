import * as tf from '@tensorflow/tfjs';
import type { ActionSpace } from '@ignitionai/core';
import {
  resolveStructuredEncoderLayout,
  type StructuredEncoderLayout,
} from './runtime/ops.js';
import type {
  DenseLayerWeights,
  JepaActivation,
  JepaBundle,
  JepaTopologySpec,
  JepaWeightsPayload,
  LayerNormWeights,
} from './spec.js';

function getDiscreteActionCount(actionSpace: ActionSpace): number | null {
  if (actionSpace.type === 'discrete') return actionSpace.n;
  if (actionSpace.type === 'multidiscrete') {
    return actionSpace.nvec.reduce((acc, n) => acc * n, 1);
  }
  return null;
}

interface DenseVars {
  inDim: number;
  outDim: number;
  kernel: tf.Variable;
  bias: tf.Variable;
}

interface LayerNormVars {
  dim: number;
  gamma: tf.Variable;
  beta: tf.Variable;
  epsilon: number;
}

function createRng(seed?: number): () => number {
  if (seed === undefined) return Math.random;
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function makeDenseVars(
  inDim: number,
  outDim: number,
  rng: () => number,
  name: string,
  scale = 1.0,
): DenseVars {
  const limit = Math.sqrt(6 / (inDim + outDim)) * scale;
  const kernelData = new Float32Array(inDim * outDim);
  for (let i = 0; i < kernelData.length; i++) {
    kernelData[i] = (rng() * 2 - 1) * limit;
  }
  const biasData = new Float32Array(outDim);
  const kernelInit = tf.tensor2d(kernelData, [inDim, outDim]);
  const biasInit = tf.tensor1d(biasData);
  const kernel = tf.variable(kernelInit, true, `${name}_kernel`);
  const bias = tf.variable(biasInit, true, `${name}_bias`);
  kernelInit.dispose();
  biasInit.dispose();
  return { inDim, outDim, kernel, bias };
}

function cloneDenseVars(src: DenseVars, name: string, trainable: boolean): DenseVars {
  const kClone = src.kernel.clone();
  const bClone = src.bias.clone();
  const kernel = tf.variable(kClone, trainable, `${name}_kernel`);
  const bias = tf.variable(bClone, trainable, `${name}_bias`);
  kClone.dispose();
  bClone.dispose();
  return { inDim: src.inDim, outDim: src.outDim, kernel, bias };
}

function makeLayerNormVars(dim: number, name: string, trainable = true): LayerNormVars {
  const gammaInit = tf.ones([dim]);
  const betaInit = tf.zeros([dim]);
  const gamma = tf.variable(gammaInit, trainable, `${name}_gamma`);
  const beta = tf.variable(betaInit, trainable, `${name}_beta`);
  gammaInit.dispose();
  betaInit.dispose();
  return { dim, gamma, beta, epsilon: 1e-5 };
}

function cloneLayerNormVars(src: LayerNormVars, name: string, trainable: boolean): LayerNormVars {
  const gClone = src.gamma.clone();
  const bClone = src.beta.clone();
  const gamma = tf.variable(gClone, trainable, `${name}_gamma`);
  const beta = tf.variable(bClone, trainable, `${name}_beta`);
  gClone.dispose();
  bClone.dispose();
  return { dim: src.dim, gamma, beta, epsilon: src.epsilon };
}

function applyActivation(x: tf.Tensor2D, activation: JepaActivation): tf.Tensor2D {
  switch (activation) {
    case 'relu':
      return tf.relu(x);
    case 'tanh':
      return tf.tanh(x);
    case 'gelu': {
      // Fast tanh GELU approximation matching the zero-dep runtime
      const c = Math.sqrt(2 / Math.PI);
      const x3 = tf.mul(tf.mul(x, x), x);
      const inner = tf.mul(c, tf.add(x, tf.mul(0.044715, x3)));
      return tf.mul(tf.mul(0.5, x), tf.add(1.0, tf.tanh(inner)));
    }
  }
}

function applyDense(x: tf.Tensor2D, layer: DenseVars): tf.Tensor2D {
  return tf.add(tf.matMul(x, layer.kernel), layer.bias) as tf.Tensor2D;
}

function applyLayerNorm(x: tf.Tensor2D, norm: LayerNormVars): tf.Tensor2D {
  const mean = tf.mean(x, 1, true);
  const diff = tf.sub(x, mean);
  const variance = tf.mean(tf.square(diff), 1, true);
  const invStd = tf.rsqrt(tf.add(variance, norm.epsilon));
  const normalized = tf.mul(diff, invStd);
  return tf.add(tf.mul(normalized, norm.gamma), norm.beta) as tf.Tensor2D;
}

function applyMlp(
  x: tf.Tensor2D,
  layers: DenseVars[],
  activation: JepaActivation,
): tf.Tensor2D {
  let h = x;
  for (let i = 0; i < layers.length; i++) {
    h = applyDense(h, layers[i]);
    if (i < layers.length - 1) {
      h = applyActivation(h, activation);
    }
  }
  return h;
}

/**
 * On-device stop-gradient op for TensorFlow.js using tf.customGrad.
 * Forward pass is identity; backward pass emits strictly zeros.
 */
const stopGradOp = tf.customGrad((...inputs) => {
  const x = inputs[0] as tf.Tensor;
  return {
    value: x.clone(),
    gradFunc: (dy: tf.Tensor) => tf.zerosLike(dy),
  };
});

function stopGrad<T extends tf.Tensor>(x: T): T {
  return stopGradOp(x) as T;
}

function exportDense(layer: DenseVars): DenseLayerWeights {
  return {
    inDim: layer.inDim,
    outDim: layer.outDim,
    kernel: Array.from(layer.kernel.dataSync()),
    bias: Array.from(layer.bias.dataSync()),
  };
}

function exportLayerNorm(norm: LayerNormVars): LayerNormWeights {
  return {
    dim: norm.dim,
    gamma: Array.from(norm.gamma.dataSync()),
    beta: Array.from(norm.beta.dataSync()),
    epsilon: norm.epsilon,
  };
}

function disposeDense(layer: DenseVars): void {
  layer.kernel.dispose();
  layer.bias.dispose();
}

function disposeLayerNorm(norm?: LayerNormVars): void {
  if (!norm) return;
  norm.gamma.dispose();
  norm.beta.dispose();
}

/**
 * Raw-variable TensorFlow.js implementation of a JEPA world model:
 * - Context encoder f_θ(o) → z
 * - EMA target encoder f_θ̄(o') → z̄ (never receives gradients)
 * - Action-conditioned residual predictor g_φ(z, e(a)) → ẑ'
 * - Stop-gradient cost & hazard energy heads on z
 */
let nextJepaInstanceId = 1;

export class JepaModelTFJS {
  readonly topology: JepaTopologySpec;

  private readonly structuredLayout: StructuredEncoderLayout | null;
  private readonly entityEncoders: DenseVars[] = [];
  private readonly encoderLayers: DenseVars[] = [];
  private readonly encoderNorm?: LayerNormVars;

  private readonly targetEntityEncoders: DenseVars[] = [];
  private readonly targetEncoderLayers: DenseVars[] = [];
  private readonly targetEncoderNorm?: LayerNormVars;

  private readonly actionEmbed: DenseVars;
  private readonly predictorLayers: DenseVars[] = [];
  private readonly predictorNorm?: LayerNormVars;

  private readonly costLayers: DenseVars[] = [];
  private readonly hazardLayers: DenseVars[] = [];
  private readonly valueLayers: DenseVars[] = [];
  private readonly targetValueLayers: DenseVars[] = [];
  private readonly policyLayers: DenseVars[] = [];

  private disposed = false;

  constructor(topology: JepaTopologySpec, seed?: number) {
    this.topology = topology;
    const prefix = `jepa_${nextJepaInstanceId++}`;
    const rng = createRng(seed ?? topology.planner.seed);
    const { encoder, predictor, heads } = topology;

    this.structuredLayout = resolveStructuredEncoderLayout(encoder);
    if (this.structuredLayout) {
      for (let i = 0; i < this.structuredLayout.entityGroups.length; i++) {
        const eg = this.structuredLayout.entityGroups[i];
        this.entityEncoders.push(
          makeDenseVars(eg.entityDim, eg.entityHiddenDim, rng, `${prefix}_ent_enc_${i}`),
        );
      }
    }

    // Context encoder MLP
    const encoderInputDim = this.structuredLayout
      ? this.structuredLayout.encoderInputDim
      : encoder.obsDim;
    const encDims = [encoderInputDim, ...encoder.hiddenDims, encoder.latentDim];
    for (let i = 0; i < encDims.length - 1; i++) {
      this.encoderLayers.push(makeDenseVars(encDims[i], encDims[i + 1], rng, `${prefix}_enc_${i}`));
    }
    if (encoder.layerNorm) {
      this.encoderNorm = makeLayerNormVars(encoder.latentDim, `${prefix}_enc_ln`, true);
    }

    // Target encoder (exact EMA copy, non-trainable)
    for (let i = 0; i < this.entityEncoders.length; i++) {
      this.targetEntityEncoders.push(
        cloneDenseVars(this.entityEncoders[i], `${prefix}_target_ent_enc_${i}`, false),
      );
    }
    for (let i = 0; i < this.encoderLayers.length; i++) {
      this.targetEncoderLayers.push(
        cloneDenseVars(this.encoderLayers[i], `${prefix}_target_enc_${i}`, false),
      );
    }
    if (this.encoderNorm) {
      this.targetEncoderNorm = cloneLayerNormVars(this.encoderNorm, `${prefix}_target_enc_ln`, false);
    }

    // Action embedding + residual predictor
    this.actionEmbed = makeDenseVars(
      predictor.actionDim,
      predictor.actionEmbedDim,
      rng,
      `${prefix}_action_embed`,
    );
    const predDims = [
      predictor.latentDim + predictor.actionEmbedDim,
      ...predictor.hiddenDims,
      predictor.latentDim,
    ];
    for (let i = 0; i < predDims.length - 1; i++) {
      // Smaller output init for residual delta stability
      const scale = i === predDims.length - 2 && predictor.residual ? 0.25 : 1.0;
      this.predictorLayers.push(
        makeDenseVars(predDims[i], predDims[i + 1], rng, `${prefix}_pred_${i}`, scale),
      );
    }
    if (encoder.layerNorm) {
      this.predictorNorm = makeLayerNormVars(predictor.latentDim, `${prefix}_pred_ln`, true);
    }

    // Cost head: latentDim → costHiddenDim → 1
    this.costLayers.push(
      makeDenseVars(encoder.latentDim, heads.costHiddenDim, rng, `${prefix}_cost_0`),
      makeDenseVars(heads.costHiddenDim, 1, rng, `${prefix}_cost_1`),
    );

    // Hazard head: latentDim → hazardHiddenDim → 1 (logit)
    this.hazardLayers.push(
      makeDenseVars(encoder.latentDim, heads.hazardHiddenDim, rng, `${prefix}_hazard_0`),
      makeDenseVars(heads.hazardHiddenDim, 1, rng, `${prefix}_hazard_1`),
    );

    // Terminal Value head V(z) + EMA target V̄(z): latentDim → valueHiddenDim → 1
    if (heads.valueHiddenDim && heads.valueHiddenDim > 0) {
      this.valueLayers.push(
        makeDenseVars(encoder.latentDim, heads.valueHiddenDim, rng, `${prefix}_value_0`),
        makeDenseVars(heads.valueHiddenDim, 1, rng, `${prefix}_value_1`),
      );
      for (let i = 0; i < this.valueLayers.length; i++) {
        this.targetValueLayers.push(
          cloneDenseVars(this.valueLayers[i], `${prefix}_target_value_${i}`, false),
        );
      }
    }

    // Policy prior head π(a | z): latentDim → policyHiddenDim → numDiscreteActions
    if (heads.policyHiddenDim && heads.policyHiddenDim > 0) {
      const numDiscreteActions = getDiscreteActionCount(predictor.actionSpace);
      if (numDiscreteActions !== null) {
        this.policyLayers.push(
          makeDenseVars(encoder.latentDim, heads.policyHiddenDim, rng, `${prefix}_policy_0`),
          makeDenseVars(heads.policyHiddenDim, numDiscreteActions, rng, `${prefix}_policy_1`),
        );
      }
    }
  }

  get hasValueHead(): boolean {
    return this.valueLayers.length > 0;
  }

  get hasPolicyHead(): boolean {
    return this.policyLayers.length > 0;
  }

  private encodeStructuredInput(obs: tf.Tensor2D, entityEncoders: DenseVars[]): tf.Tensor2D {
    if (!this.structuredLayout) {
      return obs;
    }

    const batchSize = obs.shape[0];
    const act = this.topology.encoder.activation;
    const parts: tf.Tensor2D[] = [];

    for (const grp of this.structuredLayout.nonEntityGroups) {
      parts.push(tf.slice(obs, [0, grp.start], [batchSize, grp.len]) as tf.Tensor2D);
    }

    for (let i = 0; i < this.structuredLayout.entityGroups.length; i++) {
      const eg = this.structuredLayout.entityGroups[i];
      const groupSlice = tf.slice(obs, [0, eg.start], [batchSize, eg.len]);
      const flatEntities = tf.reshape(
        groupSlice,
        [batchSize * eg.maxEntities, eg.entityDim],
      ) as tf.Tensor2D;
      const encoded = applyActivation(applyDense(flatEntities, entityEncoders[i]), act);
      const reshaped = tf.reshape(encoded, [batchSize, eg.maxEntities, eg.entityHiddenDim]);
      const pooled = tf.mean(reshaped, 1) as tf.Tensor2D;
      parts.push(pooled);
    }

    return parts.length === 1 ? parts[0] : (tf.concat(parts, 1) as tf.Tensor2D);
  }

  encodeContext(obs: tf.Tensor2D): tf.Tensor2D {
    return tf.tidy(() => {
      const encIn = this.encodeStructuredInput(obs, this.entityEncoders);
      let z = applyMlp(encIn, this.encoderLayers, this.topology.encoder.activation);
      if (this.encoderNorm) {
        z = applyLayerNorm(z, this.encoderNorm);
      }
      return z;
    });
  }

  encodeTarget(obs: tf.Tensor2D): tf.Tensor2D {
    return tf.tidy(() => {
      const encIn = this.encodeStructuredInput(obs, this.targetEntityEncoders);
      let z = applyMlp(encIn, this.targetEncoderLayers, this.topology.encoder.activation);
      if (this.targetEncoderNorm) {
        z = applyLayerNorm(z, this.targetEncoderNorm);
      }
      return stopGrad(z) as tf.Tensor2D;
    });
  }

  predictNext(z: tf.Tensor2D, actionEncoded: tf.Tensor2D): tf.Tensor2D {
    const aEmb = applyActivation(
      applyDense(actionEncoded, this.actionEmbed),
      this.topology.predictor.activation,
    );
    const combined = tf.concat([z, aEmb], 1) as tf.Tensor2D;
    const delta = applyMlp(combined, this.predictorLayers, this.topology.predictor.activation);
    let next = this.topology.predictor.residual ? (tf.add(z, delta) as tf.Tensor2D) : delta;
    if (this.predictorNorm) {
      next = applyLayerNorm(next, this.predictorNorm);
    }
    return next;
  }

  predictCost(z: tf.Tensor2D): tf.Tensor2D {
    const input = this.topology.heads.stopGradient ? (stopGrad(z) as tf.Tensor2D) : z;
    return applyMlp(input, this.costLayers, this.topology.encoder.activation);
  }

  predictHazardLogit(z: tf.Tensor2D): tf.Tensor2D {
    const input = this.topology.heads.stopGradient ? (stopGrad(z) as tf.Tensor2D) : z;
    return applyMlp(input, this.hazardLayers, this.topology.encoder.activation);
  }

  predictValue(z: tf.Tensor2D): tf.Tensor2D {
    if (this.valueLayers.length === 0) {
      throw new Error('[JepaModelTFJS] Value head is not enabled in topology.heads.valueHiddenDim.');
    }
    const input = this.topology.heads.stopGradient ? (stopGrad(z) as tf.Tensor2D) : z;
    return applyMlp(input, this.valueLayers, this.topology.encoder.activation);
  }

  predictTargetValue(z: tf.Tensor2D): tf.Tensor2D {
    if (this.targetValueLayers.length === 0) {
      throw new Error(
        '[JepaModelTFJS] Target value head is not enabled in topology.heads.valueHiddenDim.',
      );
    }
    return tf.tidy(() => {
      const out = applyMlp(z, this.targetValueLayers, this.topology.encoder.activation);
      return stopGrad(out) as tf.Tensor2D;
    });
  }

  predictPolicyLogits(z: tf.Tensor2D): tf.Tensor2D {
    if (this.policyLayers.length === 0) {
      throw new Error('[JepaModelTFJS] Policy head is not enabled in topology.heads.policyHiddenDim.');
    }
    const input = this.topology.heads.stopGradient ? (stopGrad(z) as tf.Tensor2D) : z;
    return applyMlp(input, this.policyLayers, this.topology.encoder.activation);
  }

  getContextEncoderVars(): tf.Variable[] {
    const vars: tf.Variable[] = [];
    for (const l of this.entityEncoders) {
      vars.push(l.kernel, l.bias);
    }
    for (const l of this.encoderLayers) {
      vars.push(l.kernel, l.bias);
    }
    if (this.encoderNorm) {
      vars.push(this.encoderNorm.gamma, this.encoderNorm.beta);
    }
    return vars;
  }

  getPredictorVars(): tf.Variable[] {
    const vars: tf.Variable[] = [this.actionEmbed.kernel, this.actionEmbed.bias];
    for (const l of this.predictorLayers) {
      vars.push(l.kernel, l.bias);
    }
    if (this.predictorNorm) {
      vars.push(this.predictorNorm.gamma, this.predictorNorm.beta);
    }
    return vars;
  }

  getJepaTrainableVars(): tf.Variable[] {
    return [...this.getContextEncoderVars(), ...this.getPredictorVars()];
  }

  getHeadTrainableVars(): tf.Variable[] {
    const vars: tf.Variable[] = [];
    for (const l of this.costLayers) {
      vars.push(l.kernel, l.bias);
    }
    for (const l of this.hazardLayers) {
      vars.push(l.kernel, l.bias);
    }
    for (const l of this.valueLayers) {
      vars.push(l.kernel, l.bias);
    }
    for (const l of this.policyLayers) {
      vars.push(l.kernel, l.bias);
    }
    return vars;
  }

  getTargetEncoderVars(): tf.Variable[] {
    const vars: tf.Variable[] = [];
    for (const l of this.targetEntityEncoders) {
      vars.push(l.kernel, l.bias);
    }
    for (const l of this.targetEncoderLayers) {
      vars.push(l.kernel, l.bias);
    }
    if (this.targetEncoderNorm) {
      vars.push(this.targetEncoderNorm.gamma, this.targetEncoderNorm.beta);
    }
    return vars;
  }

  /**
   * Exponential Moving Average update: θ̄ ← τ·θ̄ + (1 - τ)·θ
   * Updates both target encoder and target value head.
   */
  updateTargetEMA(tau = this.topology.regularization.emaMomentum): void {
    const oneMinusTau = 1 - tau;
    tf.tidy(() => {
      for (let i = 0; i < this.entityEncoders.length; i++) {
        const src = this.entityEncoders[i];
        const dst = this.targetEntityEncoders[i];
        dst.kernel.assign(tf.add(tf.mul(dst.kernel, tau), tf.mul(src.kernel, oneMinusTau)));
        dst.bias.assign(tf.add(tf.mul(dst.bias, tau), tf.mul(src.bias, oneMinusTau)));
      }
      for (let i = 0; i < this.encoderLayers.length; i++) {
        const src = this.encoderLayers[i];
        const dst = this.targetEncoderLayers[i];
        dst.kernel.assign(tf.add(tf.mul(dst.kernel, tau), tf.mul(src.kernel, oneMinusTau)));
        dst.bias.assign(tf.add(tf.mul(dst.bias, tau), tf.mul(src.bias, oneMinusTau)));
      }
      if (this.encoderNorm && this.targetEncoderNorm) {
        this.targetEncoderNorm.gamma.assign(
          tf.add(tf.mul(this.targetEncoderNorm.gamma, tau), tf.mul(this.encoderNorm.gamma, oneMinusTau)),
        );
        this.targetEncoderNorm.beta.assign(
          tf.add(tf.mul(this.targetEncoderNorm.beta, tau), tf.mul(this.encoderNorm.beta, oneMinusTau)),
        );
      }
      for (let i = 0; i < this.valueLayers.length; i++) {
        const src = this.valueLayers[i];
        const dst = this.targetValueLayers[i];
        dst.kernel.assign(tf.add(tf.mul(dst.kernel, tau), tf.mul(src.kernel, oneMinusTau)));
        dst.bias.assign(tf.add(tf.mul(dst.bias, tau), tf.mul(src.bias, oneMinusTau)));
      }
    });
  }

  exportBundle(metadata?: Record<string, unknown>): JepaBundle {
    const weights: JepaWeightsPayload = {
      ...(this.entityEncoders.length > 0
        ? { entityEncoders: this.entityEncoders.map(exportDense) }
        : {}),
      encoderLayers: this.encoderLayers.map(exportDense),
      ...(this.encoderNorm ? { encoderNorm: exportLayerNorm(this.encoderNorm) } : {}),
      actionEmbed: exportDense(this.actionEmbed),
      predictorLayers: this.predictorLayers.map(exportDense),
      ...(this.predictorNorm ? { predictorNorm: exportLayerNorm(this.predictorNorm) } : {}),
      costLayers: this.costLayers.map(exportDense),
      hazardLayers: this.hazardLayers.map(exportDense),
      ...(this.valueLayers.length > 0 ? { valueLayers: this.valueLayers.map(exportDense) } : {}),
      ...(this.policyLayers.length > 0 ? { policyLayers: this.policyLayers.map(exportDense) } : {}),
    };

    return {
      version: 'jepa-bundle-v1',
      topology: this.topology,
      weights,
      ...(metadata ? { metadata } : {}),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const l of this.entityEncoders) disposeDense(l);
    for (const l of this.encoderLayers) disposeDense(l);
    disposeLayerNorm(this.encoderNorm);
    for (const l of this.targetEntityEncoders) disposeDense(l);
    for (const l of this.targetEncoderLayers) disposeDense(l);
    disposeLayerNorm(this.targetEncoderNorm);
    disposeDense(this.actionEmbed);
    for (const l of this.predictorLayers) disposeDense(l);
    disposeLayerNorm(this.predictorNorm);
    for (const l of this.costLayers) disposeDense(l);
    for (const l of this.hazardLayers) disposeDense(l);
    for (const l of this.valueLayers) disposeDense(l);
    for (const l of this.targetValueLayers) disposeDense(l);
    for (const l of this.policyLayers) disposeDense(l);
  }
}

/**
 * VICReg variance + covariance anti-collapse regularization on a latent batch Z [B, D].
 */
export function computeVicregLoss(
  z: tf.Tensor2D,
  varTarget: number,
  varWeight: number,
  covWeight: number,
): tf.Scalar {
  return tf.tidy(() => {
    const [batchSize, latentDim] = z.shape;
    if (batchSize <= 1 || latentDim <= 1) {
      return tf.scalar(0);
    }

    const mean = tf.mean(z, 0, true);
    const centered = tf.sub(z, mean);

    // Variance hinge loss: encourage std(z_d) >= varTarget
    const variance = tf.mean(tf.square(centered), 0);
    const std = tf.sqrt(tf.add(variance, 1e-4));
    const varLoss = tf.mean(tf.relu(tf.sub(varTarget, std)));

    // Off-diagonal covariance penalty
    const cov = tf.div(tf.matMul(centered, centered, true, false), batchSize - 1);
    const eye = tf.eye(latentDim);
    const offDiag = tf.mul(cov, tf.sub(1, eye));
    const covLoss = tf.div(tf.sum(tf.square(offDiag)), latentDim);

    return tf.add(tf.mul(varWeight, varLoss), tf.mul(covWeight, covLoss)) as tf.Scalar;
  });
}
