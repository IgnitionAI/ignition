import type { JepaBundle, JepaTopologySpec } from '../spec.js';
import {
  activateInPlace,
  compileDense,
  compileLayerNorm,
  denseForward,
  encodeActionInto,
  layerNormInPlace,
  resolveStructuredEncoderLayout,
  sigmoidScalar,
  type CompiledDense,
  type CompiledLayerNorm,
  type StructuredEncoderLayout,
} from './ops.js';
import { decodeQuantizedJepaBundle } from './quantize.js';

export function serializeJepaBundle(bundle: JepaBundle): string {
  return JSON.stringify(bundle);
}

export function deserializeJepaBundle(json: string): JepaBundle {
  const parsed = JSON.parse(json) as JepaBundle;
  if (!parsed || parsed.version !== 'jepa-bundle-v1' || !parsed.topology || !parsed.weights) {
    throw new Error('[IgnitionJEPA Runtime] Invalid JepaBundle format.');
  }
  return parsed;
}

/**
 * Zero-dependency, allocation-free Float32Array runtime for executing a trained mini-JEPA
 * (encoder, action-conditioned residual predictor, costHead, hazardHead) in browser or edge.
 */
export class CompiledJepaRuntime {
  readonly topology: JepaTopologySpec;
  readonly hasValueHead: boolean;
  readonly hasPolicyHead: boolean;
  readonly numPolicyActions: number;

  private readonly structuredLayout: StructuredEncoderLayout | null;
  private readonly entityEncoders: CompiledDense[];
  private readonly encoderLayers: CompiledDense[];
  private readonly encoderNorm?: CompiledLayerNorm;
  private readonly actionEmbed: CompiledDense;
  private readonly predictorLayers: CompiledDense[];
  private readonly predictorNorm?: CompiledLayerNorm;
  private readonly costLayers: CompiledDense[];
  private readonly hazardLayers: CompiledDense[];
  private readonly valueLayers?: CompiledDense[];
  private readonly policyLayers?: CompiledDense[];

  // Pre-allocated scratch buffers (zero GC pressure per frame)
  private readonly obsBuf: Float32Array;
  private readonly encInputBuf?: Float32Array;
  private readonly entityInBuf?: Float32Array;
  private readonly entityOutBuf?: Float32Array;
  private readonly encScratchA: Float32Array;
  private readonly encScratchB: Float32Array;
  private readonly actRawBuf: Float32Array;
  private readonly actEmbBuf: Float32Array;
  private readonly predInBuf: Float32Array;
  private readonly predScratchA: Float32Array;
  private readonly predScratchB: Float32Array;
  private readonly headScratch: Float32Array;
  private readonly headOut: Float32Array;
  private readonly policyLogitsBuf?: Float32Array;

  static fromBinary(bytes: Uint8Array): CompiledJepaRuntime {
    return new CompiledJepaRuntime(decodeQuantizedJepaBundle(bytes));
  }

  constructor(bundle: JepaBundle) {
    this.topology = bundle.topology;
    const { weights, topology } = bundle;

    this.structuredLayout = resolveStructuredEncoderLayout(topology.encoder);
    this.entityEncoders = weights.entityEncoders ? weights.entityEncoders.map(compileDense) : [];
    this.encoderLayers = weights.encoderLayers.map(compileDense);
    this.encoderNorm = weights.encoderNorm ? compileLayerNorm(weights.encoderNorm) : undefined;
    this.actionEmbed = compileDense(weights.actionEmbed);
    this.predictorLayers = weights.predictorLayers.map(compileDense);
    this.predictorNorm = weights.predictorNorm ? compileLayerNorm(weights.predictorNorm) : undefined;
    this.costLayers = weights.costLayers.map(compileDense);
    this.hazardLayers = weights.hazardLayers.map(compileDense);
    this.valueLayers =
      weights.valueLayers && weights.valueLayers.length >= 2
        ? weights.valueLayers.map(compileDense)
        : undefined;
    this.policyLayers =
      weights.policyLayers && weights.policyLayers.length >= 2
        ? weights.policyLayers.map(compileDense)
        : undefined;
    this.hasValueHead = Boolean(this.valueLayers);
    this.hasPolicyHead = Boolean(this.policyLayers);
    this.numPolicyActions = this.policyLayers
      ? this.policyLayers[this.policyLayers.length - 1].outDim
      : 0;

    if (this.structuredLayout) {
      if (this.entityEncoders.length !== this.structuredLayout.entityGroups.length) {
        throw new Error(
          `[IgnitionJEPA Runtime] Expected ${this.structuredLayout.entityGroups.length} entityEncoders, got ${this.entityEncoders.length}.`,
        );
      }
      const maxEntityDim = Math.max(...this.structuredLayout.entityGroups.map((g) => g.entityDim));
      const maxEntityHiddenDim = Math.max(
        ...this.structuredLayout.entityGroups.map((g) => g.entityHiddenDim),
      );
      this.encInputBuf = new Float32Array(this.structuredLayout.encoderInputDim);
      this.entityInBuf = new Float32Array(maxEntityDim);
      this.entityOutBuf = new Float32Array(maxEntityHiddenDim);
    }

    const maxEncDim = Math.max(
      topology.encoder.obsDim,
      this.structuredLayout ? this.structuredLayout.encoderInputDim : 0,
      topology.encoder.latentDim,
      ...topology.encoder.hiddenDims,
    );
    const maxPredDim = Math.max(
      topology.predictor.latentDim + topology.predictor.actionEmbedDim,
      topology.predictor.latentDim,
      ...topology.predictor.hiddenDims,
    );
    const maxHeadDim = Math.max(
      topology.heads.costHiddenDim,
      topology.heads.hazardHiddenDim,
      topology.heads.valueHiddenDim ?? 0,
      topology.heads.policyHiddenDim ?? 0,
      this.valueLayers ? this.valueLayers[0].outDim : 0,
      this.policyLayers ? this.policyLayers[0].outDim : 0,
      1,
    );

    this.obsBuf = new Float32Array(topology.encoder.obsDim);
    this.encScratchA = new Float32Array(maxEncDim);
    this.encScratchB = new Float32Array(maxEncDim);
    this.actRawBuf = new Float32Array(topology.predictor.actionDim);
    this.actEmbBuf = new Float32Array(topology.predictor.actionEmbedDim);
    this.predInBuf = new Float32Array(
      topology.predictor.latentDim + topology.predictor.actionEmbedDim,
    );
    this.predScratchA = new Float32Array(maxPredDim);
    this.predScratchB = new Float32Array(maxPredDim);
    this.headScratch = new Float32Array(maxHeadDim);
    this.headOut = new Float32Array(1);
    if (this.hasPolicyHead) {
      this.policyLogitsBuf = new Float32Array(this.numPolicyActions);
    }
  }

  /**
   * Encodes an observation into `outZ` (length = latentDim).
   */
  encodeInto(obs: ArrayLike<number>, outZ: Float32Array): void {
    const obsDim = this.topology.encoder.obsDim;
    for (let i = 0; i < obsDim; i++) {
      this.obsBuf[i] = obs[i];
    }

    const layers = this.encoderLayers;
    const act = this.topology.encoder.activation;
    let src = this.obsBuf;

    if (this.structuredLayout && this.encInputBuf && this.entityInBuf && this.entityOutBuf) {
      const outBuf = this.encInputBuf;
      let offset = 0;

      // 1. Copy non-entity groups (continuous / periodic_angle)
      for (let g = 0; g < this.structuredLayout.nonEntityGroups.length; g++) {
        const grp = this.structuredLayout.nonEntityGroups[g];
        for (let i = 0; i < grp.len; i++) {
          outBuf[offset++] = this.obsBuf[grp.start + i];
        }
      }

      // 2. Encode each entity_set slot with shared dense + activation, then mean-pool
      for (let g = 0; g < this.structuredLayout.entityGroups.length; g++) {
        const eg = this.structuredLayout.entityGroups[g];
        const entityLayer = this.entityEncoders[g];
        const hiddenDim = eg.entityHiddenDim;

        for (let d = 0; d < hiddenDim; d++) {
          outBuf[offset + d] = 0;
        }

        for (let e = 0; e < eg.maxEntities; e++) {
          const srcStart = eg.start + e * eg.entityDim;
          for (let k = 0; k < eg.entityDim; k++) {
            this.entityInBuf[k] = this.obsBuf[srcStart + k];
          }
          denseForward(this.entityInBuf, entityLayer, this.entityOutBuf);
          activateInPlace(this.entityOutBuf, hiddenDim, act);
          for (let d = 0; d < hiddenDim; d++) {
            outBuf[offset + d] += this.entityOutBuf[d];
          }
        }

        const invCount = 1 / eg.maxEntities;
        for (let d = 0; d < hiddenDim; d++) {
          outBuf[offset + d] *= invCount;
        }
        offset += hiddenDim;
      }

      src = outBuf;
    }

    let dst = this.encScratchA;

    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      const isLast = i === layers.length - 1;
      const target = isLast ? outZ : dst;
      denseForward(src, layer, target);
      if (!isLast) {
        activateInPlace(target, layer.outDim, act);
        src = target;
        dst = target === this.encScratchA ? this.encScratchB : this.encScratchA;
      }
    }

    if (this.encoderNorm) {
      layerNormInPlace(outZ, this.encoderNorm);
    }
  }

  encode(obs: ArrayLike<number>): Float32Array {
    const z = new Float32Array(this.topology.encoder.latentDim);
    this.encodeInto(obs, z);
    return z;
  }

  /**
   * Predicts the next latent state `outNextZ` from `z` and `action`.
   * Safe when `outNextZ` is a distinct buffer from `z`.
   */
  predictNextInto(z: Float32Array, action: number | number[], outNextZ: Float32Array): void {
    const { predictor } = this.topology;
    const latentDim = predictor.latentDim;

    encodeActionInto(action, predictor.actionSpace, this.actRawBuf);
    denseForward(this.actRawBuf, this.actionEmbed, this.actEmbBuf);
    activateInPlace(this.actEmbBuf, predictor.actionEmbedDim, predictor.activation);

    this.predInBuf.set(z, 0);
    this.predInBuf.set(this.actEmbBuf, latentDim);

    const layers = this.predictorLayers;
    let src = this.predInBuf;
    let dst = this.predScratchA;

    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      const isLast = i === layers.length - 1;
      const target = isLast ? outNextZ : dst;
      denseForward(src, layer, target);
      if (!isLast) {
        activateInPlace(target, layer.outDim, predictor.activation);
        src = target;
        dst = target === this.predScratchA ? this.predScratchB : this.predScratchA;
      }
    }

    if (predictor.residual) {
      for (let i = 0; i < latentDim; i++) {
        outNextZ[i] += z[i];
      }
    }

    if (this.predictorNorm) {
      layerNormInPlace(outNextZ, this.predictorNorm);
    }
  }

  predictCost(z: Float32Array): number {
    const act = this.topology.encoder.activation;
    denseForward(z, this.costLayers[0], this.headScratch);
    activateInPlace(this.headScratch, this.costLayers[0].outDim, act);
    denseForward(this.headScratch, this.costLayers[1], this.headOut);
    return this.headOut[0];
  }

  predictHazard(z: Float32Array): number {
    const act = this.topology.encoder.activation;
    denseForward(z, this.hazardLayers[0], this.headScratch);
    activateInPlace(this.headScratch, this.hazardLayers[0].outDim, act);
    denseForward(this.headScratch, this.hazardLayers[1], this.headOut);
    return sigmoidScalar(this.headOut[0]);
  }

  predictValue(z: Float32Array): number {
    if (!this.valueLayers) {
      throw new Error('[IgnitionJEPA Runtime] Value head is not present in this bundle.');
    }
    const act = this.topology.encoder.activation;
    denseForward(z, this.valueLayers[0], this.headScratch);
    activateInPlace(this.headScratch, this.valueLayers[0].outDim, act);
    denseForward(this.headScratch, this.valueLayers[1], this.headOut);
    return this.headOut[0];
  }

  predictPolicyProbs(z: Float32Array, outProbs: Float32Array): void {
    if (!this.policyLayers || !this.policyLogitsBuf) {
      throw new Error('[IgnitionJEPA Runtime] Policy head is not present in this bundle.');
    }
    const act = this.topology.encoder.activation;
    denseForward(z, this.policyLayers[0], this.headScratch);
    activateInPlace(this.headScratch, this.policyLayers[0].outDim, act);
    const logits = this.policyLogitsBuf;
    denseForward(this.headScratch, this.policyLayers[1], logits);

    const n = logits.length;
    let maxLogit = -Infinity;
    for (let i = 0; i < n; i++) {
      if (logits[i] > maxLogit) maxLogit = logits[i];
    }
    let sumExp = 0;
    for (let i = 0; i < n; i++) {
      const e = Math.exp(logits[i] - maxLogit);
      outProbs[i] = e;
      sumExp += e;
    }
    const invSum = 1 / sumExp;
    for (let i = 0; i < n; i++) {
      outProbs[i] *= invSum;
    }
  }
}
