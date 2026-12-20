import type { ActionSpace } from '@ignitionai/core';
import type {
  DenseLayerWeights,
  JepaActivation,
  JepaEncoderSpec,
  LayerNormWeights,
} from '../spec.js';

export interface NonEntitySliceSpec {
  start: number;
  len: number;
}

export interface EntitySetSliceSpec {
  start: number;
  len: number;
  entityDim: number;
  maxEntities: number;
  entityHiddenDim: number;
}

export interface StructuredEncoderLayout {
  nonEntityGroups: NonEntitySliceSpec[];
  entityGroups: EntitySetSliceSpec[];
  nonEntityDim: number;
  encoderInputDim: number;
}

export function resolveStructuredEncoderLayout(
  encoder: JepaEncoderSpec,
): StructuredEncoderLayout | null {
  if (encoder.mode !== 'structured' || !encoder.groups || encoder.groups.length === 0) {
    return null;
  }

  const nonEntityGroups: NonEntitySliceSpec[] = [];
  const entityGroups: EntitySetSliceSpec[] = [];
  let nonEntityDim = 0;
  const entityHiddenDim = encoder.entityHiddenDim ?? 24;

  for (const group of encoder.groups) {
    const [start, len] = group.slice;
    if (group.kind === 'entity_set') {
      if (!group.entityDim || !group.maxEntities) {
        throw new Error(
          `[IgnitionJEPA] entity_set group "${group.name}" requires entityDim and maxEntities.`,
        );
      }
      entityGroups.push({
        start,
        len,
        entityDim: group.entityDim,
        maxEntities: group.maxEntities,
        entityHiddenDim,
      });
    } else {
      nonEntityGroups.push({ start, len });
      nonEntityDim += len;
    }
  }

  if (entityGroups.length === 0) {
    return null;
  }

  return {
    nonEntityGroups,
    entityGroups,
    nonEntityDim,
    encoderInputDim: nonEntityDim + entityGroups.length * entityHiddenDim,
  };
}

export interface CompiledDense {
  inDim: number;
  outDim: number;
  kernel: Float32Array;
  bias: Float32Array;
}

export interface CompiledLayerNorm {
  dim: number;
  gamma: Float32Array;
  beta: Float32Array;
  epsilon: number;
}

export function compileDense(w: DenseLayerWeights): CompiledDense {
  return {
    inDim: w.inDim,
    outDim: w.outDim,
    kernel: Float32Array.from(w.kernel),
    bias: Float32Array.from(w.bias),
  };
}

export function compileLayerNorm(w: LayerNormWeights): CompiledLayerNorm {
  return {
    dim: w.dim,
    gamma: Float32Array.from(w.gamma),
    beta: Float32Array.from(w.beta),
    epsilon: w.epsilon,
  };
}

export function denseForward(
  input: Float32Array,
  layer: CompiledDense,
  out: Float32Array,
): void {
  const { inDim, outDim, kernel, bias } = layer;
  for (let j = 0; j < outDim; j++) {
    out[j] = bias[j];
  }
  for (let i = 0; i < inDim; i++) {
    const x = input[i];
    if (x === 0) continue;
    const rowOffset = i * outDim;
    for (let j = 0; j < outDim; j++) {
      out[j] += x * kernel[rowOffset + j];
    }
  }
}

export function activateInPlace(buf: Float32Array, len: number, activation: JepaActivation): void {
  if (activation === 'relu') {
    for (let i = 0; i < len; i++) {
      if (buf[i] < 0) buf[i] = 0;
    }
    return;
  }
  if (activation === 'tanh') {
    for (let i = 0; i < len; i++) {
      buf[i] = Math.tanh(buf[i]);
    }
    return;
  }
  // Fast tanh GELU approximation matching model-tfjs.ts
  const c = Math.sqrt(2 / Math.PI);
  for (let i = 0; i < len; i++) {
    const x = buf[i];
    buf[i] = 0.5 * x * (1 + Math.tanh(c * (x + 0.044715 * x * x * x)));
  }
}

export function layerNormInPlace(buf: Float32Array, norm: CompiledLayerNorm): void {
  const { dim, gamma, beta, epsilon } = norm;
  let mean = 0;
  for (let i = 0; i < dim; i++) mean += buf[i];
  mean /= dim;

  let variance = 0;
  for (let i = 0; i < dim; i++) {
    const d = buf[i] - mean;
    variance += d * d;
  }
  variance /= dim;

  const invStd = 1 / Math.sqrt(variance + epsilon);
  for (let i = 0; i < dim; i++) {
    buf[i] = (buf[i] - mean) * invStd * gamma[i] + beta[i];
  }
}

export function sigmoidScalar(x: number): number {
  if (x >= 0) {
    const e = Math.exp(-x);
    return 1 / (1 + e);
  }
  const e = Math.exp(x);
  return e / (1 + e);
}

export function encodeActionInto(
  action: number | number[],
  actionSpace: ActionSpace,
  out: Float32Array,
): void {
  out.fill(0);
  if (actionSpace.type === 'discrete') {
    const idx = typeof action === 'number' ? action : action[0];
    if (idx >= 0 && idx < actionSpace.n) out[idx] = 1;
    return;
  }
  if (actionSpace.type === 'multidiscrete') {
    const nvec = actionSpace.nvec;
    let arr: number[];
    if (Array.isArray(action)) {
      arr = action;
    } else {
      arr = new Array<number>(nvec.length);
      let rem = action;
      for (let i = nvec.length - 1; i >= 0; i--) {
        arr[i] = rem % nvec[i];
        rem = Math.floor(rem / nvec[i]);
      }
    }
    let cursor = 0;
    for (let i = 0; i < nvec.length; i++) {
      const n = nvec[i];
      const v = arr[i] ?? 0;
      if (v >= 0 && v < n) out[cursor + v] = 1;
      cursor += n;
    }
    return;
  }
  const arr = Array.isArray(action) ? action : [action];
  for (let i = 0; i < arr.length && i < out.length; i++) {
    out[i] = arr[i];
  }
}
