import * as tf from '@tensorflow/tfjs';
import type { TrainingEnv } from '@ignitionai/core';
import { getActionDim } from './generator.js';
import { computeVicregLoss, JepaModelTFJS } from './model-tfjs.js';
import { resolveStructuredEncoderLayout } from './runtime/ops.js';
import { JepaTopologySpecSchema, type JepaTopologySpec } from './spec.js';

export interface ValidationIssue {
  code: string;
  severity: 'error' | 'warning';
  message: string;
}

export interface TopologyMetrics {
  paramCount: number;
  encoderFlops: number;
  predictorStepFlops: number;
  estimatedRolloutFlops: number;
  estimatedLatencyMs: number;
  dryRunRan: boolean;
  initialLatentStd?: number;
  tensorLeakCount?: number;
}

export interface ValidationReport {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  metrics: TopologyMetrics;
}

export interface ValidateJepaOptions {
  /** Run a synthetic TF.js forward/backward dry-run (default: true) */
  runDryRun?: boolean;
  /** Optional environment to verify observation/action dimensions against */
  env?: TrainingEnv;
  /** Seed for deterministic dry-run */
  seed?: number;
}

function mlpParamsAndFlops(dims: number[]): { params: number; flops: number } {
  let params = 0;
  let flops = 0;
  for (let i = 0; i < dims.length - 1; i++) {
    params += dims[i] * dims[i + 1] + dims[i + 1];
    flops += 2 * dims[i] * dims[i + 1];
  }
  return { params, flops };
}

export function estimateTopologyMetrics(topology: JepaTopologySpec): TopologyMetrics {
  const { encoder, predictor, heads, planner } = topology;
  const structuredLayout = resolveStructuredEncoderLayout(encoder);
  let entityParams = 0;
  let entityFlops = 0;
  if (structuredLayout) {
    for (const eg of structuredLayout.entityGroups) {
      entityParams += eg.entityDim * eg.entityHiddenDim + eg.entityHiddenDim;
      entityFlops += eg.maxEntities * 2 * eg.entityDim * eg.entityHiddenDim;
    }
  }
  const encoderInputDim = structuredLayout ? structuredLayout.encoderInputDim : encoder.obsDim;
  const enc = mlpParamsAndFlops([encoderInputDim, ...encoder.hiddenDims, encoder.latentDim]);
  const act = mlpParamsAndFlops([predictor.actionDim, predictor.actionEmbedDim]);
  const pred = mlpParamsAndFlops([
    predictor.latentDim + predictor.actionEmbedDim,
    ...predictor.hiddenDims,
    predictor.latentDim,
  ]);
  const cost = mlpParamsAndFlops([encoder.latentDim, heads.costHiddenDim, 1]);
  const hazard = mlpParamsAndFlops([encoder.latentDim, heads.hazardHiddenDim, 1]);
  const value =
    heads.valueHiddenDim && heads.valueHiddenDim > 0
      ? mlpParamsAndFlops([encoder.latentDim, heads.valueHiddenDim, 1])
      : { params: 0, flops: 0 };
  const numDiscreteActions =
    predictor.actionSpace.type === 'discrete'
      ? predictor.actionSpace.n
      : predictor.actionSpace.type === 'multidiscrete'
        ? predictor.actionSpace.nvec.reduce((acc, n) => acc * n, 1)
        : 0;
  const policy =
    heads.policyHiddenDim && heads.policyHiddenDim > 0 && numDiscreteActions > 0
      ? mlpParamsAndFlops([encoder.latentDim, heads.policyHiddenDim, numDiscreteActions])
      : { params: 0, flops: 0 };

  const lnParams = encoder.layerNorm ? encoder.latentDim * 4 : 0;
  const paramCount =
    entityParams +
    enc.params +
    act.params +
    pred.params +
    cost.params +
    hazard.params +
    value.params +
    policy.params +
    lnParams;

  const encoderFlops = entityFlops + enc.flops;
  const predictorStepFlops = act.flops + pred.flops + cost.flops + hazard.flops;
  const totalRolloutSteps = planner.cemIterations * planner.numCandidates * planner.horizon;
  const terminalValueFlops =
    (planner.valueWeight ?? 1.0) > 0 && value.flops > 0
      ? planner.cemIterations * planner.numCandidates * value.flops
      : 0;
  const policyPriorCandidates =
    policy.flops > 0 && (planner.policyPriorFraction ?? 0.4) > 0
      ? Math.min(
          planner.numCandidates,
          Math.max(1, Math.floor(planner.numCandidates * (planner.policyPriorFraction ?? 0.4))),
        )
      : 0;
  const policyPriorFlops = policyPriorCandidates * planner.horizon * (policy.flops + act.flops + pred.flops);
  const estimatedRolloutFlops =
    encoderFlops + totalRolloutSteps * predictorStepFlops + terminalValueFlops + policyPriorFlops;

  // Calibrated pure-JS Float32Array throughput estimate (~300 MFLOP/s single-threaded V8)
  const estimatedLatencyMs = Number(((estimatedRolloutFlops / 300_000_000) * 1000).toFixed(3));

  return {
    paramCount,
    encoderFlops,
    predictorStepFlops,
    estimatedRolloutFlops,
    estimatedLatencyMs,
    dryRunRan: false,
  };
}

/**
 * Validates a JEPA topology statically (schema, dimension consistency, slice coverage,
 * FLOPs/latency budget) and dynamically via a 1-step TF.js dry-run (NaN check, gradient
 * flow, stop-gradient isolation on heads & EMA target encoder, tensor leak check, initial z std).
 */
export function validateJepaArchitecture(
  topology: JepaTopologySpec,
  options: ValidateJepaOptions = {},
): ValidationReport {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  const parsed = JepaTopologySpecSchema.safeParse(topology);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push({
        code: 'SCHEMA_INVALID',
        severity: 'error',
        message: `${issue.path.join('.')}: ${issue.message}`,
      });
    }
    return {
      valid: false,
      errors,
      warnings,
      metrics: {
        paramCount: 0,
        encoderFlops: 0,
        predictorStepFlops: 0,
        estimatedRolloutFlops: 0,
        estimatedLatencyMs: 0,
        dryRunRan: false,
      },
    };
  }

  const { encoder, predictor, heads, regularization, planner } = topology;

  // 1. Cross-module dimension consistency
  if (encoder.latentDim !== predictor.latentDim) {
    errors.push({
      code: 'LATENT_DIM_MISMATCH',
      severity: 'error',
      message: `Encoder latentDim (${encoder.latentDim}) !== predictor latentDim (${predictor.latentDim}).`,
    });
  }

  const expectedActionDim = getActionDim(predictor.actionSpace);
  if (predictor.actionDim !== expectedActionDim) {
    errors.push({
      code: 'ACTION_DIM_MISMATCH',
      severity: 'error',
      message: `Predictor actionDim (${predictor.actionDim}) does not match actionSpace (${expectedActionDim}).`,
    });
  }

  if (planner.horizon > predictor.horizon * 2) {
    warnings.push({
      code: 'PLANNER_HORIZON_EXCEEDS_TRAINING',
      severity: 'warning',
      message: `Planner horizon (${planner.horizon}) is more than 2x predictor training horizon (${predictor.horizon}); rollout drift may accumulate.`,
    });
  }

  // 2. Environment compatibility check (when env is supplied)
  if (options.env) {
    const obsLen = options.env.observe().length;
    if (obsLen !== encoder.obsDim) {
      errors.push({
        code: 'ENV_OBS_DIM_MISMATCH',
        severity: 'error',
        message: `Environment observe().length (${obsLen}) !== encoder.obsDim (${encoder.obsDim}).`,
      });
    }
  }

  // 3. Observation group slice coverage & entity_set consistency
  if (encoder.groups && encoder.groups.length > 0) {
    const covered = new Uint8Array(encoder.obsDim);
    for (const group of encoder.groups) {
      const [start, len] = group.slice;
      if (start + len > encoder.obsDim) {
        errors.push({
          code: 'OBS_SLICE_OUT_OF_BOUNDS',
          severity: 'error',
          message: `Observation group "${group.name}" slice [${start}, ${start + len}) exceeds obsDim (${encoder.obsDim}).`,
        });
        continue;
      }
      for (let i = start; i < start + len; i++) {
        if (covered[i] === 1) {
          errors.push({
            code: 'OBS_SLICE_OVERLAP',
            severity: 'error',
            message: `Observation group "${group.name}" overlaps at index ${i}.`,
          });
          break;
        }
        covered[i] = 1;
      }
      if (group.kind === 'entity_set') {
        if (!group.entityDim || !group.maxEntities) {
          errors.push({
            code: 'ENTITY_SET_INCOMPLETE',
            severity: 'error',
            message: `Observation group "${group.name}" (entity_set) must specify entityDim and maxEntities.`,
          });
        } else if (group.entityDim * group.maxEntities !== len) {
          errors.push({
            code: 'ENTITY_SET_SIZE_MISMATCH',
            severity: 'error',
            message: `Observation group "${group.name}": entityDim (${group.entityDim}) * maxEntities (${group.maxEntities}) !== slice length (${len}).`,
          });
        }
      }
    }
    const uncovered = covered.reduce((acc, v) => acc + (v === 0 ? 1 : 0), 0);
    if (uncovered > 0) {
      warnings.push({
        code: 'OBS_SLICE_PARTIAL_COVERAGE',
        severity: 'warning',
        message: `${uncovered} observation dimension(s) are not covered by any ObservationGroupSpec.`,
      });
    }
  }

  // 4. Anti-collapse & capacity sanity warnings
  if (!encoder.layerNorm && regularization.vicregVarWeight === 0) {
    warnings.push({
      code: 'COLLAPSE_RISK',
      severity: 'warning',
      message: 'Both LayerNorm and VICReg variance regularization are disabled; high risk of representation collapse.',
    });
  }
  if (encoder.latentDim < 8) {
    warnings.push({
      code: 'TINY_LATENT_DIM',
      severity: 'warning',
      message: `latentDim (${encoder.latentDim}) is very small and may lose state observability.`,
    });
  }
  if (!heads.stopGradient) {
    warnings.push({
      code: 'HEADS_NOT_ISOLATED',
      severity: 'warning',
      message: 'heads.stopGradient is false; task cost gradients will shape the JEPA encoder.',
    });
  }

  // 5. Parameter & latency budget estimation
  const metrics = estimateTopologyMetrics(topology);
  if (metrics.estimatedLatencyMs > topology.inferenceBudgetMs * 4) {
    errors.push({
      code: 'LATENCY_BUDGET_EXCEEDED',
      severity: 'error',
      message: `Estimated rollout latency (${metrics.estimatedLatencyMs} ms) far exceeds inferenceBudgetMs (${topology.inferenceBudgetMs} ms). Reduce hiddenDims, numCandidates, or horizon.`,
    });
  } else if (metrics.estimatedLatencyMs > topology.inferenceBudgetMs) {
    warnings.push({
      code: 'LATENCY_BUDGET_TIGHT',
      severity: 'warning',
      message: `Estimated rollout latency (${metrics.estimatedLatencyMs} ms) is above inferenceBudgetMs (${topology.inferenceBudgetMs} ms).`,
    });
  }

  // Skip dynamic dry-run if static errors already exist or caller disabled it
  if (errors.length > 0 || options.runDryRun === false) {
    return { valid: errors.length === 0, errors, warnings, metrics };
  }

  // 6. Dynamic dry-run in TF.js
  const tensorsBefore = tf.memory().numTensors;
  let model: JepaModelTFJS | null = null;
  try {
    model = new JepaModelTFJS(topology, options.seed ?? 42);
    const batchSize = 4;

    const obsData = new Float32Array(batchSize * encoder.obsDim);
    const nextObsData = new Float32Array(batchSize * encoder.obsDim);
    const actData = new Float32Array(batchSize * predictor.actionDim);
    const costTargetData = new Float32Array(batchSize);
    const hazardTargetData = new Float32Array(batchSize);

    for (let b = 0; b < batchSize; b++) {
      for (let d = 0; d < encoder.obsDim; d++) {
        obsData[b * encoder.obsDim + d] = Math.sin((b + 1) * (d + 1) * 0.7);
        nextObsData[b * encoder.obsDim + d] = Math.cos((b + 1) * (d + 1) * 0.7);
      }
      actData[b * predictor.actionDim + (b % predictor.actionDim)] = 1;
      costTargetData[b] = b * 0.25 - 0.5;
      hazardTargetData[b] = b % 2;
    }

    const obsT = tf.tensor2d(obsData, [batchSize, encoder.obsDim]);
    const nextObsT = tf.tensor2d(nextObsData, [batchSize, encoder.obsDim]);
    const actT = tf.tensor2d(actData, [batchSize, predictor.actionDim]);
    const costTargetT = tf.tensor2d(costTargetData, [batchSize, 1]);
    const hazardTargetT = tf.tensor2d(hazardTargetData, [batchSize, 1]);

    // Check initial latent std
    const initialLatentStd = tf.tidy(() => {
      const z0 = model!.encodeContext(obsT);
      const mean = tf.mean(z0, 0, true);
      const std = tf.sqrt(tf.add(tf.mean(tf.square(tf.sub(z0, mean)), 0), 1e-8));
      return tf.mean(std).dataSync()[0];
    });
    metrics.initialLatentStd = Number(initialLatentStd.toFixed(4));
    if (!Number.isFinite(initialLatentStd) || initialLatentStd < 1e-3) {
      errors.push({
        code: 'DRY_RUN_COLLAPSED_INIT',
        severity: 'error',
        message: `Initial latent std is collapsed or invalid (${initialLatentStd}).`,
      });
    }

    // Check JEPA forward + backward gradients
    const jepaVars = model.getJepaTrainableVars();
    const { value: jepaLossT, grads: jepaGrads } = tf.variableGrads(() => {
      const z = model!.encodeContext(obsT);
      const targetZ = model!.encodeTarget(nextObsT);
      const predZ = model!.predictNext(z, actT);
      const predLoss = tf.mean(tf.square(tf.sub(predZ, targetZ)));
      const vicreg = computeVicregLoss(
        z,
        regularization.vicregVarTarget,
        regularization.vicregVarWeight,
        regularization.vicregCovWeight,
      );
      return tf.add(predLoss, vicreg) as tf.Scalar;
    }, jepaVars);

    const jepaLossVal = jepaLossT.dataSync()[0];
    if (!Number.isFinite(jepaLossVal)) {
      errors.push({
        code: 'DRY_RUN_NAN_LOSS',
        severity: 'error',
        message: `JEPA dry-run produced non-finite loss (${jepaLossVal}).`,
      });
    }

    let jepaGradNorm = 0;
    for (const v of jepaVars) {
      const g = jepaGrads[v.name];
      if (!g) continue;
      const gVals = g.dataSync();
      for (let i = 0; i < gVals.length; i++) {
        if (!Number.isFinite(gVals[i])) {
          errors.push({
            code: 'DRY_RUN_NAN_GRAD',
            severity: 'error',
            message: `Non-finite gradient in JEPA variable "${v.name}".`,
          });
          break;
        }
        jepaGradNorm += Math.abs(gVals[i]);
      }
      g.dispose();
    }
    jepaLossT.dispose();

    if (jepaGradNorm === 0) {
      errors.push({
        code: 'DRY_RUN_ZERO_GRAD',
        severity: 'error',
        message: 'JEPA encoder/predictor received identically zero gradients during dry-run.',
      });
    }

    // Verify stop-gradient isolation & finite gradients of costHead, hazardHead, valueHead & policyHead
    const encVars = model.getContextEncoderVars();
    const headVars = model.getHeadTrainableVars();

    const numDiscreteActions =
      predictor.actionSpace.type === 'discrete'
        ? predictor.actionSpace.n
        : predictor.actionSpace.type === 'multidiscrete'
          ? predictor.actionSpace.nvec.reduce((acc, n) => acc * n, 1)
          : 0;

    let policyTargetT: tf.Tensor2D | null = null;
    if (model.hasPolicyHead && numDiscreteActions > 0) {
      const policyTargetData = new Float32Array(batchSize * numDiscreteActions);
      for (let b = 0; b < batchSize; b++) {
        policyTargetData[b * numDiscreteActions + (b % numDiscreteActions)] = 1;
      }
      policyTargetT = tf.tensor2d(policyTargetData, [batchSize, numDiscreteActions]);
    }

    const { value: headLossT, grads: headGrads } = tf.variableGrads(() => {
      const z = model!.encodeContext(obsT);
      const costPred = model!.predictCost(z);
      const hazardLogit = model!.predictHazardLogit(z);
      const costLoss = tf.mean(tf.square(tf.sub(costPred, costTargetT)));
      const hazardLoss = tf.mean(tf.losses.sigmoidCrossEntropy(hazardTargetT, hazardLogit));
      let totalLoss = tf.add(costLoss, hazardLoss) as tf.Scalar;

      if (model!.hasValueHead) {
        const zNextTarget = model!.encodeTarget(nextObsT);
        const targetVal = model!.predictTargetValue(zNextTarget);
        const valuePred = model!.predictValue(z);
        const valueTarget = tf.add(costTargetT, tf.mul(0.99, targetVal));
        const valueLoss = tf.mean(tf.square(tf.sub(valuePred, valueTarget)));
        totalLoss = tf.add(totalLoss, valueLoss) as tf.Scalar;
      }

      if (model!.hasPolicyHead && policyTargetT) {
        const policyLogits = model!.predictPolicyLogits(z);
        const logProbs = tf.logSoftmax(policyLogits, -1);
        const policyLoss = tf.mean(tf.neg(tf.sum(tf.mul(policyTargetT, logProbs), 1)));
        totalLoss = tf.add(totalLoss, policyLoss) as tf.Scalar;
      }

      return totalLoss;
    }, [...encVars, ...headVars]);

    const headLossVal = headLossT.dataSync()[0];
    if (!Number.isFinite(headLossVal)) {
      errors.push({
        code: 'DRY_RUN_NAN_HEAD_LOSS',
        severity: 'error',
        message: `Energy heads dry-run produced non-finite loss (${headLossVal}).`,
      });
    }

    if (heads.stopGradient) {
      let leakedEncGrad = 0;
      for (const v of encVars) {
        const g = headGrads[v.name];
        if (!g) continue;
        const gVals = g.dataSync();
        for (let i = 0; i < gVals.length; i++) {
          leakedEncGrad += Math.abs(gVals[i]);
        }
      }
      if (leakedEncGrad > 1e-9) {
        errors.push({
          code: 'DRY_RUN_STOP_GRAD_VIOLATION',
          severity: 'error',
          message: `Context encoder received non-zero gradient (${leakedEncGrad}) from heads despite stopGradient=true.`,
        });
      }
    }

    let headGradNorm = 0;
    for (const v of headVars) {
      const g = headGrads[v.name];
      if (!g) continue;
      const gVals = g.dataSync();
      for (let i = 0; i < gVals.length; i++) {
        if (!Number.isFinite(gVals[i])) {
          errors.push({
            code: 'DRY_RUN_NAN_HEAD_GRAD',
            severity: 'error',
            message: `Non-finite gradient in head variable "${v.name}".`,
          });
          break;
        }
        headGradNorm += Math.abs(gVals[i]);
      }
    }
    if (headGradNorm === 0) {
      errors.push({
        code: 'DRY_RUN_ZERO_HEAD_GRAD',
        severity: 'error',
        message: 'Energy heads received zero gradients during dry-run.',
      });
    }

    for (const g of Object.values(headGrads)) {
      g.dispose();
    }
    headLossT.dispose();
    policyTargetT?.dispose();

    // Verify EMA update runs cleanly (target encoder + target value head)
    model.updateTargetEMA();

    obsT.dispose();
    nextObsT.dispose();
    actT.dispose();
    costTargetT.dispose();
    hazardTargetT.dispose();

    metrics.dryRunRan = true;
  } catch (err) {
    errors.push({
      code: 'DRY_RUN_EXCEPTION',
      severity: 'error',
      message: `Dry-run threw an exception: ${err instanceof Error ? err.message : String(err)}`,
    });
  } finally {
    model?.dispose();
  }

  const tensorsAfter = tf.memory().numTensors;
  const leaked = tensorsAfter - tensorsBefore;
  metrics.tensorLeakCount = leaked;
  if (leaked > 0) {
    errors.push({
      code: 'DRY_RUN_TENSOR_LEAK',
      severity: 'error',
      message: `Dry-run leaked ${leaked} TF.js tensor(s).`,
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    metrics,
  };
}
