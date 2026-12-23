import { z } from 'zod';
import type {
  ActionSpace,
  ObservationGroupSpec,
  WorldStochasticity,
} from '@ignitionai/core';

export type JepaActivation = 'relu' | 'gelu' | 'tanh';
export type JepaEncoderMode = 'mlp' | 'structured';

export interface JepaEncoderSpec {
  mode: JepaEncoderMode;
  obsDim: number;
  hiddenDims: number[];
  latentDim: number;
  activation: JepaActivation;
  layerNorm: boolean;
  groups?: ObservationGroupSpec[];
  entityHiddenDim?: number;
}

export interface JepaPredictorSpec {
  actionSpace: ActionSpace;
  /** Flat encoded action dimension fed into the predictor (one-hot for discrete/multidiscrete, raw dim for box) */
  actionDim: number;
  actionEmbedDim: number;
  hiddenDims: number[];
  latentDim: number;
  activation: JepaActivation;
  residual: boolean;
  horizon: number;
  actionRepeat: number;
}

export interface JepaHeadsSpec {
  costHiddenDim: number;
  hazardHiddenDim: number;
  valueHiddenDim?: number;
  policyHiddenDim?: number;
  stopGradient: boolean;
}

export interface JepaRegularizationSpec {
  emaMomentum: number;
  vicregVarWeight: number;
  vicregCovWeight: number;
  vicregVarTarget: number;
}

export interface JepaPlannerConfig {
  horizon: number;
  numCandidates: number;
  cemIterations: number;
  eliteFraction: number;
  discount: number;
  hazardWeight: number;
  goalWeight: number;
  valueWeight?: number;
  policyPriorFraction?: number;
  warmStart: boolean;
  seed?: number;
}

export interface JepaTopologySpec {
  version: 'jepa-topology-v1';
  dt: number;
  stochasticity: WorldStochasticity;
  inferenceBudgetMs: number;
  encoder: JepaEncoderSpec;
  predictor: JepaPredictorSpec;
  heads: JepaHeadsSpec;
  regularization: JepaRegularizationSpec;
  planner: JepaPlannerConfig;
}

// ─── Serializable runtime bundle (zero-dependency Float32 format) ────────────

export interface DenseLayerWeights {
  inDim: number;
  outDim: number;
  /** Row-major [inDim * outDim] */
  kernel: number[];
  /** [outDim] */
  bias: number[];
}

export interface LayerNormWeights {
  dim: number;
  gamma: number[];
  beta: number[];
  epsilon: number;
}

export interface JepaWeightsPayload {
  entityEncoders?: DenseLayerWeights[];
  encoderLayers: DenseLayerWeights[];
  encoderNorm?: LayerNormWeights;
  actionEmbed: DenseLayerWeights;
  predictorLayers: DenseLayerWeights[];
  predictorNorm?: LayerNormWeights;
  costLayers: DenseLayerWeights[];
  hazardLayers: DenseLayerWeights[];
  valueLayers?: DenseLayerWeights[];
  policyLayers?: DenseLayerWeights[];
}

export interface JepaBundle {
  version: 'jepa-bundle-v1';
  topology: JepaTopologySpec;
  weights: JepaWeightsPayload;
  metadata?: Record<string, unknown>;
}

// ─── Zod Schemas ─────────────────────────────────────────────────────────────

const DiscreteSpaceSchema = z.object({
  type: z.literal('discrete'),
  n: z.number().int().positive(),
});

const BoxSpaceSchema = z.object({
  type: z.literal('box'),
  low: z.array(z.number()),
  high: z.array(z.number()),
  shape: z.array(z.number().int().positive()),
});

const MultiDiscreteSpaceSchema = z.object({
  type: z.literal('multidiscrete'),
  nvec: z.array(z.number().int().positive()).min(1),
});

export const ActionSpaceSchema = z.union([
  DiscreteSpaceSchema,
  BoxSpaceSchema,
  MultiDiscreteSpaceSchema,
]);

export const ObservationGroupSpecSchema = z.object({
  name: z.string().min(1),
  slice: z.tuple([z.number().int().nonnegative(), z.number().int().positive()]),
  kind: z.enum(['continuous', 'periodic_angle', 'entity_set']),
  entityDim: z.number().int().positive().optional(),
  maxEntities: z.number().int().positive().optional(),
  bounds: z.tuple([z.number(), z.number()]).optional(),
});

export const JepaTopologySpecSchema = z.object({
  version: z.literal('jepa-topology-v1'),
  dt: z.number().positive(),
  stochasticity: z.enum(['deterministic', 'low', 'high']),
  inferenceBudgetMs: z.number().positive(),
  encoder: z.object({
    mode: z.enum(['mlp', 'structured']),
    obsDim: z.number().int().positive(),
    hiddenDims: z.array(z.number().int().positive()).min(1),
    latentDim: z.number().int().positive(),
    activation: z.enum(['relu', 'gelu', 'tanh']),
    layerNorm: z.boolean(),
    groups: z.array(ObservationGroupSpecSchema).optional(),
    entityHiddenDim: z.number().int().positive().optional(),
  }),
  predictor: z.object({
    actionSpace: ActionSpaceSchema,
    actionDim: z.number().int().positive(),
    actionEmbedDim: z.number().int().positive(),
    hiddenDims: z.array(z.number().int().positive()).min(1),
    latentDim: z.number().int().positive(),
    activation: z.enum(['relu', 'gelu', 'tanh']),
    residual: z.boolean(),
    horizon: z.number().int().positive(),
    actionRepeat: z.number().int().positive(),
  }),
  heads: z.object({
    costHiddenDim: z.number().int().positive(),
    hazardHiddenDim: z.number().int().positive(),
    valueHiddenDim: z.number().int().positive().optional(),
    policyHiddenDim: z.number().int().positive().optional(),
    stopGradient: z.boolean(),
  }),
  regularization: z.object({
    emaMomentum: z.number().min(0.9).max(0.9999),
    vicregVarWeight: z.number().nonnegative(),
    vicregCovWeight: z.number().nonnegative(),
    vicregVarTarget: z.number().positive(),
  }),
  planner: z.object({
    horizon: z.number().int().positive(),
    numCandidates: z.number().int().positive(),
    cemIterations: z.number().int().positive(),
    eliteFraction: z.number().gt(0).lte(1),
    discount: z.number().gt(0).lte(1),
    hazardWeight: z.number().nonnegative(),
    goalWeight: z.number().nonnegative(),
    valueWeight: z.number().nonnegative().optional(),
    policyPriorFraction: z.number().min(0).max(1).optional(),
    warmStart: z.boolean(),
    seed: z.number().int().optional(),
  }),
});
