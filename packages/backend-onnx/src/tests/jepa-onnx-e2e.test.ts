import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CompiledJepaRuntime,
  type DenseLayerWeights,
  type JepaBundle,
  type LayerNormWeights,
} from '@ignitionai/jepa';
import * as ort from 'onnxruntime-node';
import { exportJepaForOnnx } from '../jepa-exporter';
import { OnnxJepaAgent } from '../agents/onnx-jepa-agent';
import { createOnnxSession } from '../runtime-universal';

const SCRATCH_VENV_PYTHON =
  '/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/3552839c-6b2a-40e2-a42e-8ff121e8f0f6/scratch/onnx-venv/bin/python';

function detectOnnxPython(): string | null {
  const candidates = [
    process.env.JEPA_ONNX_PYTHON,
    'python3',
    SCRATCH_VENV_PYTHON,
  ].filter((c): c is string => Boolean(c));

  for (const bin of candidates) {
    try {
      execFileSync(bin, ['-c', 'import onnx, numpy'], { stdio: 'ignore' });
      return bin;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

const pythonBin = detectOnnxPython();

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function makeRandomDense(
  inDim: number,
  outDim: number,
  rng: () => number,
  scale = 0.35,
): DenseLayerWeights {
  const kernel = new Array<number>(inDim * outDim);
  for (let i = 0; i < kernel.length; i++) {
    kernel[i] = (rng() * 2 - 1) * scale;
  }
  const bias = new Array<number>(outDim);
  for (let i = 0; i < outDim; i++) {
    bias[i] = (rng() * 2 - 1) * 0.15;
  }
  return { inDim, outDim, kernel, bias };
}

function makeRandomLayerNorm(dim: number, rng: () => number): LayerNormWeights {
  const gamma = new Array<number>(dim);
  const beta = new Array<number>(dim);
  for (let i = 0; i < dim; i++) {
    gamma[i] = 0.75 + rng() * 0.5;
    beta[i] = (rng() * 2 - 1) * 0.2;
  }
  return { dim, gamma, beta, epsilon: 1e-5 };
}

/**
 * CircuitEnv-like 5D MLP JEPA bundle (gelu + LayerNorm + residual predictor).
 */
function createMlp5DBundle(seed = 101): JepaBundle {
  const rng = createSeededRng(seed);
  const obsDim = 5;
  const latentDim = 16;
  const actionDim = 3;
  const actionEmbedDim = 8;

  return {
    version: 'jepa-bundle-v1',
    topology: {
      version: 'jepa-topology-v1',
      dt: 0.05,
      stochasticity: 'low',
      inferenceBudgetMs: 10,
      encoder: {
        mode: 'mlp',
        obsDim,
        hiddenDims: [32, 32],
        latentDim,
        activation: 'gelu',
        layerNorm: true,
      },
      predictor: {
        actionSpace: { type: 'discrete', n: actionDim },
        actionDim,
        actionEmbedDim,
        hiddenDims: [32],
        latentDim,
        activation: 'gelu',
        residual: true,
        horizon: 6,
        actionRepeat: 1,
      },
      heads: {
        costHiddenDim: 16,
        hazardHiddenDim: 16,
        stopGradient: true,
      },
      regularization: {
        emaMomentum: 0.99,
        vicregVarWeight: 1,
        vicregCovWeight: 0.04,
        vicregVarTarget: 1,
      },
      planner: {
        horizon: 6,
        numCandidates: 24,
        cemIterations: 2,
        eliteFraction: 0.25,
        discount: 0.96,
        hazardWeight: 10,
        goalWeight: 0,
        warmStart: true,
        seed: 42,
      },
    },
    weights: {
      encoderLayers: [
        makeRandomDense(obsDim, 32, rng),
        makeRandomDense(32, 32, rng),
        makeRandomDense(32, latentDim, rng),
      ],
      encoderNorm: makeRandomLayerNorm(latentDim, rng),
      actionEmbed: makeRandomDense(actionDim, actionEmbedDim, rng),
      predictorLayers: [
        makeRandomDense(latentDim + actionEmbedDim, 32, rng),
        makeRandomDense(32, latentDim, rng),
      ],
      predictorNorm: makeRandomLayerNorm(latentDim, rng),
      costLayers: [makeRandomDense(latentDim, 16, rng), makeRandomDense(16, 1, rng)],
      hazardLayers: [makeRandomDense(latentDim, 16, rng), makeRandomDense(16, 1, rng)],
    },
  };
}

/**
 * Structured DeepSets 20D JEPA bundle:
 *   - ego continuous slice [0, 4]
 *   - obstacles entity_set slice [4, 16] (4 entities x 4 dims)
 */
function createDeepSets20DBundle(seed = 202): JepaBundle {
  const rng = createSeededRng(seed);
  const egoDim = 4;
  const entityDim = 4;
  const maxEntities = 4;
  const entityHiddenDim = 12;
  const obsDim = egoDim + entityDim * maxEntities; // 20
  const encoderInputDim = egoDim + entityHiddenDim; // 16
  const latentDim = 16;
  const actionDim = 4;
  const actionEmbedDim = 8;

  return {
    version: 'jepa-bundle-v1',
    topology: {
      version: 'jepa-topology-v1',
      dt: 0.05,
      stochasticity: 'low',
      inferenceBudgetMs: 10,
      encoder: {
        mode: 'structured',
        obsDim,
        hiddenDims: [24],
        latentDim,
        activation: 'relu',
        layerNorm: true,
        entityHiddenDim,
        groups: [
          { name: 'ego', slice: [0, egoDim], kind: 'continuous' },
          {
            name: 'obstacles',
            slice: [egoDim, entityDim * maxEntities],
            kind: 'entity_set',
            entityDim,
            maxEntities,
          },
        ],
      },
      predictor: {
        actionSpace: { type: 'discrete', n: actionDim },
        actionDim,
        actionEmbedDim,
        hiddenDims: [24],
        latentDim,
        activation: 'relu',
        residual: true,
        horizon: 6,
        actionRepeat: 1,
      },
      heads: {
        costHiddenDim: 16,
        hazardHiddenDim: 16,
        stopGradient: true,
      },
      regularization: {
        emaMomentum: 0.99,
        vicregVarWeight: 1,
        vicregCovWeight: 0.04,
        vicregVarTarget: 1,
      },
      planner: {
        horizon: 6,
        numCandidates: 24,
        cemIterations: 2,
        eliteFraction: 0.25,
        discount: 0.95,
        hazardWeight: 10,
        goalWeight: 0,
        warmStart: true,
        seed: 7,
      },
    },
    weights: {
      entityEncoders: [makeRandomDense(entityDim, entityHiddenDim, rng)],
      encoderLayers: [
        makeRandomDense(encoderInputDim, 24, rng),
        makeRandomDense(24, latentDim, rng),
      ],
      encoderNorm: makeRandomLayerNorm(latentDim, rng),
      actionEmbed: makeRandomDense(actionDim, actionEmbedDim, rng),
      predictorLayers: [
        makeRandomDense(latentDim + actionEmbedDim, 24, rng),
        makeRandomDense(24, latentDim, rng),
      ],
      predictorNorm: makeRandomLayerNorm(latentDim, rng),
      costLayers: [makeRandomDense(latentDim, 16, rng), makeRandomDense(16, 1, rng)],
      hazardLayers: [makeRandomDense(latentDim, 16, rng), makeRandomDense(16, 1, rng)],
    },
  };
}

function maxAbsDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  expect(a.length).toBe(b.length);
  let max = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > max) max = d;
  }
  return max;
}

function encodeOneHot(actionIdx: number, actionDim: number): Float32Array {
  const out = new Float32Array(actionDim);
  out[actionIdx] = 1;
  return out;
}

describe.skipIf(!pythonBin)('JEPA ONNX real end-to-end export & onnxruntime-node inference', () => {
  async function runE2EParitySuite(
    name: string,
    bundle: JepaBundle,
    testObsBatch: number[][],
    opset = 17,
  ) {
    const tmpDir = mkdtempSync(join(tmpdir(), `ignition-jepa-e2e-${name}-`));
    try {
      // 1. Export bundle + build_jepa_onnx.py
      const exported = await exportJepaForOnnx(bundle, tmpDir, { opset });

      // 2. Run real Python onnx builder (validates each model via onnx.checker.check_model)
      execFileSync(
        pythonBin!,
        [
          exported.pythonScriptPath,
          '--bundle',
          exported.bundlePath,
          '--output-dir',
          exported.outputDir,
          '--opset',
          String(opset),
        ],
        { stdio: 'pipe' },
      );

      for (const modelPath of [
        exported.onnxPaths.encoder,
        exported.onnxPaths.predictor,
        exported.onnxPaths.heads,
      ]) {
        expect(existsSync(modelPath)).toBe(true);
        expect(statSync(modelPath).size).toBeGreaterThan(0);
      }

      // 3. Load real .onnx sessions via onnxruntime-node
      const [encSession, predSession, headsSession] = await Promise.all([
        createOnnxSession(exported.onnxPaths.encoder, ['cpu']),
        createOnnxSession(exported.onnxPaths.predictor, ['cpu']),
        createOnnxSession(exported.onnxPaths.heads, ['cpu']),
      ]);

      const runtime = new CompiledJepaRuntime(bundle);
      const obsDim = bundle.topology.encoder.obsDim;
      const latentDim = bundle.topology.encoder.latentDim;
      const actionDim = bundle.topology.predictor.actionDim;
      const batchSize = testObsBatch.length;

      // 4a. Batched encoder parity: ONNX vs CompiledJepaRuntime
      const flatObs = new Float32Array(batchSize * obsDim);
      const refZBatch = new Float32Array(batchSize * latentDim);
      for (let b = 0; b < batchSize; b++) {
        flatObs.set(testObsBatch[b], b * obsDim);
        const refZ = runtime.encode(testObsBatch[b]);
        refZBatch.set(refZ, b * latentDim);
      }

      const encOut = await encSession.run({
        obs: new ort.Tensor('float32', flatObs, [batchSize, obsDim]),
      });
      const ortZBatch = encOut.z.data as Float32Array;
      const encMaxDiff = maxAbsDiff(ortZBatch, refZBatch);
      expect(encMaxDiff).toBeLessThan(1e-4);

      // 4b. Batched predictor parity: ONNX vs CompiledJepaRuntime
      const flatActions = new Float32Array(batchSize * actionDim);
      const refZNextBatch = new Float32Array(batchSize * latentDim);
      const zNextTmp = new Float32Array(latentDim);
      for (let b = 0; b < batchSize; b++) {
        const actionIdx = b % actionDim;
        flatActions.set(encodeOneHot(actionIdx, actionDim), b * actionDim);
        const zSlice = refZBatch.subarray(b * latentDim, (b + 1) * latentDim);
        runtime.predictNextInto(zSlice, actionIdx, zNextTmp);
        refZNextBatch.set(zNextTmp, b * latentDim);
      }

      const predOut = await predSession.run({
        z: new ort.Tensor('float32', ortZBatch, [batchSize, latentDim]),
        action: new ort.Tensor('float32', flatActions, [batchSize, actionDim]),
      });
      const ortZNextBatch = predOut.z_next.data as Float32Array;
      const predMaxDiff = maxAbsDiff(ortZNextBatch, refZNextBatch);
      expect(predMaxDiff).toBeLessThan(1e-4);

      // 4c. Batched heads parity (cost + hazard_prob): ONNX vs CompiledJepaRuntime
      const refCosts = new Float32Array(batchSize);
      const refHazards = new Float32Array(batchSize);
      for (let b = 0; b < batchSize; b++) {
        const zNextSlice = refZNextBatch.subarray(b * latentDim, (b + 1) * latentDim);
        refCosts[b] = runtime.predictCost(zNextSlice);
        refHazards[b] = runtime.predictHazard(zNextSlice);
      }

      const headsOut = await headsSession.run({
        z: new ort.Tensor('float32', ortZNextBatch, [batchSize, latentDim]),
      });
      const ortCosts = headsOut.cost.data as Float32Array;
      const ortHazards = headsOut.hazard_prob.data as Float32Array;

      const costMaxDiff = maxAbsDiff(ortCosts, refCosts);
      const hazardMaxDiff = maxAbsDiff(ortHazards, refHazards);
      expect(costMaxDiff).toBeLessThan(1e-4);
      expect(hazardMaxDiff).toBeLessThan(1e-4);

      for (let b = 0; b < batchSize; b++) {
        expect(ortHazards[b]).toBeGreaterThanOrEqual(0);
        expect(ortHazards[b]).toBeLessThanOrEqual(1);
      }

      // 5. Full OnnxJepaAgent end-to-end planning & getAction on real .onnx files
      const agent = new OnnxJepaAgent({
        encoderModel: exported.onnxPaths.encoder,
        predictorModel: exported.onnxPaths.predictor,
        headsModel: exported.onnxPaths.heads,
        topology: bundle.topology,
      });

      await agent.load();

      const plan = await agent.plan(testObsBatch[0]);
      expect(Number.isInteger(plan.action)).toBe(true);
      expect(plan.action).toBeGreaterThanOrEqual(0);
      expect(plan.action).toBeLessThan(actionDim);
      expect(Number.isFinite(plan.bestEnergy)).toBe(true);
      expect(plan.bestSequence).toHaveLength(bundle.topology.planner.horizon);
      expect(plan.latencyMs).toBeGreaterThanOrEqual(0);

      const action = await agent.getAction(testObsBatch[1]);
      expect(Number.isInteger(action)).toBe(true);
      expect(action).toBeGreaterThanOrEqual(0);
      expect(action).toBeLessThan(actionDim);

      // Goal-conditioned planning sanity check
      const goalAgent = new OnnxJepaAgent({
        encoderModel: exported.onnxPaths.encoder,
        predictorModel: exported.onnxPaths.predictor,
        headsModel: exported.onnxPaths.heads,
        topology: bundle.topology,
        planner: { goalWeight: 2.0 },
      });
      await goalAgent.load();
      const goalPlan = await goalAgent.plan(testObsBatch[0], testObsBatch[2]);
      expect(Number.isFinite(goalPlan.bestEnergy)).toBe(true);
      expect(goalPlan.action).toBeGreaterThanOrEqual(0);
      expect(goalPlan.action).toBeLessThan(actionDim);

      agent.dispose();
      goalAgent.dispose();

      return {
        encMaxDiff,
        predMaxDiff,
        costMaxDiff,
        hazardMaxDiff,
        sizes: {
          encoder: statSync(exported.onnxPaths.encoder).size,
          predictor: statSync(exported.onnxPaths.predictor).size,
          heads: statSync(exported.onnxPaths.heads).size,
        },
        encSession,
      };
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  it('builds real ONNX models for MLP 5D (CircuitEnv) and matches CompiledJepaRuntime (< 1e-4)', async () => {
    const bundle = createMlp5DBundle(101);
    const obsBatch = [
      [0.12, -0.45, 0.8, 0.05, -0.3],
      [-0.7, 0.25, 0.4, -0.6, 0.9],
      [0.0, 0.0, 1.0, 0.2, -0.1],
      [0.55, 0.85, -0.2, 0.33, -0.77],
    ];

    const stats = await runE2EParitySuite('mlp5d', bundle, obsBatch, 17);
    expect(stats.encMaxDiff).toBeLessThan(1e-4);
    expect(stats.predMaxDiff).toBeLessThan(1e-4);
    expect(stats.costMaxDiff).toBeLessThan(1e-4);
    expect(stats.hazardMaxDiff).toBeLessThan(1e-4);
    console.info(
      `[ONNX E2E MLP-5D opset17] maxDiff enc=${stats.encMaxDiff.toExponential(2)} pred=${stats.predMaxDiff.toExponential(2)} cost=${stats.costMaxDiff.toExponential(2)} hazard=${stats.hazardMaxDiff.toExponential(2)} | sizes(B) enc=${stats.sizes.encoder} pred=${stats.sizes.predictor} heads=${stats.sizes.heads}`,
    );
  });

  it('builds real ONNX models for structured DeepSets 20D (opset 17) and matches CompiledJepaRuntime (< 1e-4) with permutation invariance', async () => {
    const bundle = createDeepSets20DBundle(202);
    const ego0 = [0.3, -0.2, 0.7, 0.1];
    const entA = [1.0, -0.5, 0.2, 0.8];
    const entB = [-0.4, 0.9, -0.1, 0.3];
    const entC = [0.2, 0.1, -0.8, -0.6];
    const entD = [-0.9, -0.3, 0.5, 0.4];

    const obsOriginal = [...ego0, ...entA, ...entB, ...entC, ...entD];
    // Same observation with entity slots permuted (D, B, A, C)
    const obsPermuted = [...ego0, ...entD, ...entB, ...entA, ...entC];

    const obsBatch = [
      obsOriginal,
      obsPermuted,
      [
        -0.5, 0.4, 0.1, -0.8,
        0.2, 0.3, 0.4, 0.5,
        -0.2, -0.3, -0.4, -0.5,
        0.7, -0.1, 0.2, -0.9,
        0.0, 0.0, 0.0, 0.0,
      ],
      [
        0.9, 0.1, -0.6, 0.2,
        -0.8, 0.6, -0.4, 0.2,
        0.1, 0.2, 0.3, 0.4,
        -0.5, 0.5, -0.5, 0.5,
        0.3, -0.7, 0.1, -0.2,
      ],
    ];

    const stats = await runE2EParitySuite('deepsets20d', bundle, obsBatch, 17);
    expect(stats.encMaxDiff).toBeLessThan(1e-4);
    expect(stats.predMaxDiff).toBeLessThan(1e-4);
    expect(stats.costMaxDiff).toBeLessThan(1e-4);
    expect(stats.hazardMaxDiff).toBeLessThan(1e-4);

    // Verify permutation invariance on the real ONNX encoder
    const permOut = await stats.encSession.run({
      obs: new ort.Tensor('float32', Float32Array.from([...obsOriginal, ...obsPermuted]), [2, 20]),
    });
    const zData = permOut.z.data as Float32Array;
    const zOrig = zData.subarray(0, 16);
    const zPerm = zData.subarray(16, 32);
    const permDiff = maxAbsDiff(zOrig, zPerm);
    expect(permDiff).toBeLessThan(1e-5);
    console.info(
      `[ONNX E2E DeepSets-20D opset17] maxDiff enc=${stats.encMaxDiff.toExponential(2)} pred=${stats.predMaxDiff.toExponential(2)} cost=${stats.costMaxDiff.toExponential(2)} hazard=${stats.hazardMaxDiff.toExponential(2)} perm=${permDiff.toExponential(2)} | sizes(B) enc=${stats.sizes.encoder} pred=${stats.sizes.predictor} heads=${stats.sizes.heads}`,
    );
  });

  it('builds real ONNX models for structured DeepSets 20D with opset 18 (ReduceMean axes input)', async () => {
    const bundle = createDeepSets20DBundle(303);
    const obsBatch = [
      [
        0.1, 0.2, -0.3, 0.4,
        0.5, -0.6, 0.7, -0.8,
        -0.1, 0.2, -0.3, 0.4,
        0.9, -0.2, 0.1, 0.3,
        -0.4, 0.5, -0.6, 0.7,
      ],
      [
        -0.2, 0.5, 0.1, -0.7,
        0.3, 0.1, -0.5, 0.2,
        0.6, -0.4, 0.2, -0.1,
        -0.8, 0.3, 0.4, -0.2,
        0.0, 0.1, -0.1, 0.2,
      ],
    ];

    const stats = await runE2EParitySuite('deepsets20d-opset18', bundle, obsBatch, 18);
    expect(stats.encMaxDiff).toBeLessThan(1e-4);
    expect(stats.predMaxDiff).toBeLessThan(1e-4);
    expect(stats.costMaxDiff).toBeLessThan(1e-4);
    expect(stats.hazardMaxDiff).toBeLessThan(1e-4);
  });
});
