import type { ActionSpace, TrainingEnv } from '@ignitionai/core';
import { validateTrainingEnv } from '@ignitionai/core';
import type { JepaTopologySpec } from './spec.js';

export interface JepaTopologyOverrides {
  latentDim?: number;
  encoderHiddenDims?: number[];
  predictorHiddenDims?: number[];
  horizon?: number;
  emaMomentum?: number;
  numCandidates?: number;
  cemIterations?: number;
  hazardWeight?: number;
  valueWeight?: number;
  policyPriorFraction?: number;
  inferenceBudgetMs?: number;
  seed?: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function roundToMultiple(v: number, step: number): number {
  return Math.max(step, Math.round(v / step) * step);
}

export function inferActionSpace(env: TrainingEnv): ActionSpace {
  if (env.worldSpec?.actionSpace) {
    return env.worldSpec.actionSpace;
  }
  const n = typeof env.actions === 'number' ? env.actions : env.actions.length;
  return { type: 'discrete', n };
}

export function getActionDim(actionSpace: ActionSpace): number {
  switch (actionSpace.type) {
    case 'discrete':
      return actionSpace.n;
    case 'multidiscrete':
      return actionSpace.nvec.reduce((acc, n) => acc + n, 0);
    case 'box':
      return actionSpace.shape.reduce((acc, d) => acc * d, 1);
  }
}

/**
 * Automatically derives a JEPA architecture (encoder, latent space, EMA target encoder,
 * action-conditioned residual predictor, stop-gradient energy heads, and MPC planner)
 * from a TrainingEnv and its optional declarative worldSpec.
 */
export function generateJepaTopology(
  env: TrainingEnv,
  overrides: JepaTopologyOverrides = {},
): JepaTopologySpec {
  validateTrainingEnv(env);

  const sampleObs = env.observe();
  const obsDim = sampleObs.length;
  if (obsDim <= 0) {
    throw new Error('[IgnitionJEPA] env.observe() must return a non-empty number[]');
  }

  const world = env.worldSpec;
  const dt = world?.dt ?? 0.05;
  const actionRepeat = world?.actionRepeat ?? 1;
  const stochasticity = world?.stochasticity ?? 'deterministic';
  const inferenceBudgetMs = overrides.inferenceBudgetMs ?? world?.inferenceBudgetMs ?? 4;

  const actionSpace = inferActionSpace(env);
  const actionDim = getActionDim(actionSpace);

  // Determine encoder mode: use structured mode when entity_set groups are declared
  const hasEntitySet = Boolean(world?.observations?.some((g) => g.kind === 'entity_set'));
  const encoderMode = hasEntitySet ? 'structured' : 'mlp';

  // Latent dimension heuristic: compact enough for real-time MPC rollouts, rich enough to avoid collapse
  const maxAutoLatent = inferenceBudgetMs <= 5 ? 32 : 48;
  const autoLatentDim = roundToMultiple(clamp(obsDim * 2, 16, maxAutoLatent), 4);
  const latentDim = overrides.latentDim ?? autoLatentDim;

  const encoderWidth = roundToMultiple(clamp(Math.max(obsDim * 4, latentDim * 2), 32, 128), 8);
  const encoderHiddenDims = overrides.encoderHiddenDims ?? [encoderWidth, encoderWidth];

  const actionEmbedDim = clamp(roundToMultiple(actionDim * 2, 4), 8, 24);
  const predictorWidth = roundToMultiple(clamp(latentDim * 2, 24, 64), 8);
  const predictorHiddenDims = overrides.predictorHiddenDims ?? [predictorWidth];

  // Horizon derived from physical lookahead seconds / (dt * actionRepeat)
  const defaultHorizonSec = stochasticity === 'high' ? 0.5 : 0.6;
  const planningHorizonSec = world?.planningHorizonSec ?? defaultHorizonSec;
  const maxAutoHorizon = stochasticity === 'high' ? 8 : 10;
  const autoHorizon = clamp(Math.round(planningHorizonSec / (dt * actionRepeat)), 4, maxAutoHorizon);
  const horizon = overrides.horizon ?? autoHorizon;

  // EMA momentum: higher for stochastic or larger latent spaces
  const emaMomentum = overrides.emaMomentum ?? (stochasticity === 'high' ? 0.995 : 0.99);

  const headHiddenDim = clamp(roundToMultiple(latentDim, 8), 16, 48);

  // Budget-aware planner sizing (~300 MFLOP/s V8 Float32Array throughput)
  const estStepFlops =
    2 * actionDim * actionEmbedDim +
    2 * (latentDim + actionEmbedDim) * predictorHiddenDims[0] +
    2 * predictorHiddenDims[predictorHiddenDims.length - 1] * latentDim +
    4 * (latentDim * headHiddenDim + headHiddenDim);
  const maxTotalSteps = Math.max(
    48,
    Math.floor(((inferenceBudgetMs * 0.85) / 1000) * 300_000_000 / Math.max(1, estStepFlops)),
  );
  const cemIterations = overrides.cemIterations ?? 2;
  const autoCandidates = clamp(
    Math.floor(maxTotalSteps / (cemIterations * horizon)),
    12,
    48,
  );
  const numCandidates = overrides.numCandidates ?? autoCandidates;

  return {
    version: 'jepa-topology-v1',
    dt,
    stochasticity,
    inferenceBudgetMs,
    encoder: {
      mode: encoderMode,
      obsDim,
      hiddenDims: encoderHiddenDims,
      latentDim,
      activation: 'tanh',
      layerNorm: true,
      ...(world?.observations ? { groups: world.observations } : {}),
      ...(hasEntitySet ? { entityHiddenDim: 24 } : {}),
    },
    predictor: {
      actionSpace,
      actionDim,
      actionEmbedDim,
      hiddenDims: predictorHiddenDims,
      latentDim,
      activation: 'tanh',
      residual: true,
      horizon,
      actionRepeat,
    },
    heads: {
      costHiddenDim: headHiddenDim,
      hazardHiddenDim: headHiddenDim,
      valueHiddenDim: headHiddenDim,
      policyHiddenDim: headHiddenDim,
      stopGradient: true,
    },
    regularization: {
      emaMomentum,
      vicregVarWeight: 1.0,
      vicregCovWeight: 0.04,
      vicregVarTarget: 0.5,
    },
    planner: {
      horizon,
      numCandidates,
      cemIterations,
      eliteFraction: 0.25,
      discount: 0.95,
      hazardWeight: overrides.hazardWeight ?? 12.0,
      goalWeight: world?.goalObservation ? 1.0 : 0.0,
      valueWeight: overrides.valueWeight ?? 1.0,
      policyPriorFraction: overrides.policyPriorFraction ?? 0.4,
      warmStart: true,
      ...(overrides.seed !== undefined ? { seed: overrides.seed } : {}),
    },
  };
}
