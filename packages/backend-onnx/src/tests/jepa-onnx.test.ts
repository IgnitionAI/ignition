import { describe, it, expect, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DenseLayerWeights, JepaBundle, LayerNormWeights } from '@ignitionai/jepa';
import {
  exportJepaForOnnx,
  generateJepaOnnxBuildScript,
} from '../jepa-exporter';
import {
  OnnxJepaAgent,
  type JepaOnnxSessionAdapter,
} from '../agents/onnx-jepa-agent';

function makeDense(inDim: number, outDim: number, fill = 0.05): DenseLayerWeights {
  return {
    inDim,
    outDim,
    kernel: new Array<number>(inDim * outDim).fill(fill),
    bias: new Array<number>(outDim).fill(0),
  };
}

function makeLayerNorm(dim: number): LayerNormWeights {
  return {
    dim,
    gamma: new Array<number>(dim).fill(1),
    beta: new Array<number>(dim).fill(0),
    epsilon: 1e-5,
  };
}

function createMlpBundle(): JepaBundle {
  const obsDim = 6;
  const latentDim = 8;
  const actionDim = 3;
  const actionEmbedDim = 4;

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
        hiddenDims: [12],
        latentDim,
        activation: 'gelu',
        layerNorm: true,
      },
      predictor: {
        actionSpace: { type: 'discrete', n: actionDim },
        actionDim,
        actionEmbedDim,
        hiddenDims: [12],
        latentDim,
        activation: 'gelu',
        residual: true,
        horizon: 6,
        actionRepeat: 1,
      },
      heads: {
        costHiddenDim: 8,
        hazardHiddenDim: 8,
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
        seed: 42,
      },
    },
    weights: {
      encoderLayers: [makeDense(obsDim, 12), makeDense(12, latentDim)],
      encoderNorm: makeLayerNorm(latentDim),
      actionEmbed: makeDense(actionDim, actionEmbedDim),
      predictorLayers: [makeDense(latentDim + actionEmbedDim, 12), makeDense(12, latentDim)],
      predictorNorm: makeLayerNorm(latentDim),
      costLayers: [makeDense(latentDim, 8), makeDense(8, 1)],
      hazardLayers: [makeDense(latentDim, 8), makeDense(8, 1)],
    },
  };
}

function createDeepSetsBundle(): JepaBundle {
  const egoDim = 4;
  const entityDim = 3;
  const maxEntities = 4;
  const entityHiddenDim = 6;
  const obsDim = egoDim + entityDim * maxEntities; // 16
  const encoderInputDim = egoDim + entityHiddenDim; // 10
  const latentDim = 8;
  const actionDim = 3;
  const actionEmbedDim = 4;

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
        hiddenDims: [12],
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
        hiddenDims: [12],
        latentDim,
        activation: 'relu',
        residual: true,
        horizon: 6,
        actionRepeat: 1,
      },
      heads: {
        costHiddenDim: 8,
        hazardHiddenDim: 8,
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
      entityEncoders: [makeDense(entityDim, entityHiddenDim)],
      encoderLayers: [makeDense(encoderInputDim, 12), makeDense(12, latentDim)],
      encoderNorm: makeLayerNorm(latentDim),
      actionEmbed: makeDense(actionDim, actionEmbedDim),
      predictorLayers: [makeDense(latentDim + actionEmbedDim, 12), makeDense(12, latentDim)],
      predictorNorm: makeLayerNorm(latentDim),
      costLayers: [makeDense(latentDim, 8), makeDense(8, 1)],
      hazardLayers: [makeDense(latentDim, 8), makeDense(8, 1)],
    },
  };
}

describe('JEPA ONNX exporter', () => {
  it('delivers literal paths to build_jepa_onnx.py without shell expansion', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ignition-jepa-onnx-quote-'));
    try {
      const bundlePath = join(dir, "bundle ' quoted $(touch SHOULD_NOT_EXIST).json");
      const outputDir = join(dir, 'out " quoted dir');
      const trace = join(dir, 'trace.jsonl');
      const python = join(dir, 'python');
      writeFileSync(
        python,
        `#!${process.execPath}\nrequire('node:fs').appendFileSync(process.env.TRACE, JSON.stringify(process.argv.slice(2)) + '\\n');`,
        { mode: 0o755 },
      );

      const script = join(dir, 'build.sh');
      writeFileSync(script, generateJepaOnnxBuildScript(bundlePath, outputDir, 17));
      execFileSync('bash', ['-n', script]);
      execFileSync('bash', [script], {
        cwd: dir,
        env: { ...process.env, PYTHON: python, TRACE: trace },
      });

      expect(existsSync(join(dir, 'SHOULD_NOT_EXIST'))).toBe(false);
      const calls = readFileSync(trace, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as string[]);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toEqual([
        join(outputDir, 'build_jepa_onnx.py'),
        '--bundle',
        bundlePath,
        '--output-dir',
        outputDir,
        '--opset',
        '17',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([0, -1, 10, 1.5, NaN, Infinity])('rejects invalid opset %s', (opset) => {
    expect(() => generateJepaOnnxBuildScript('/a/jepa_bundle.json', '/b', opset)).toThrow(/opset/);
  });

  it('exports an MLP JepaBundle to jepa_bundle.json and a valid build_jepa_onnx.py', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ignition-jepa-mlp-'));
    try {
      const bundle = createMlpBundle();
      const result = await exportJepaForOnnx(bundle, dir, { opset: 17 });

      expect(result.outputDir).toBe(dir);
      expect(result.bundlePath).toBe(join(dir, 'jepa_bundle.json'));
      expect(result.pythonScriptPath).toBe(join(dir, 'build_jepa_onnx.py'));
      expect(result.onnxPaths).toEqual({
        encoder: join(dir, 'encoder.onnx'),
        predictor: join(dir, 'predictor.onnx'),
        heads: join(dir, 'heads.onnx'),
      });

      const savedBundle = JSON.parse(readFileSync(result.bundlePath, 'utf8')) as JepaBundle;
      expect(savedBundle.version).toBe('jepa-bundle-v1');
      expect(savedBundle.topology.encoder.mode).toBe('mlp');
      expect(savedBundle.weights.encoderLayers).toHaveLength(2);

      const pyText = readFileSync(result.pythonScriptPath, 'utf8');
      expect(pyText).toContain('onnx.checker.check_model');
      expect(pyText).toContain('build_encoder_model');
      expect(pyText).toContain('build_predictor_model');
      expect(pyText).toContain('build_heads_model');
      expect(pyText).toContain('Sigmoid');

      // Verify valid Python syntax and valid bash syntax
      execFileSync('python3', ['-m', 'py_compile', result.pythonScriptPath]);
      const bashPath = join(dir, 'convert.sh');
      writeFileSync(bashPath, result.conversionScript);
      execFileSync('bash', ['-n', bashPath]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exports a structured DeepSets JepaBundle with entityEncoders and LayerNorm', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ignition-jepa-deepsets-'));
    try {
      const bundle = createDeepSetsBundle();
      const result = await exportJepaForOnnx(bundle, dir, { opset: 18 });

      const savedBundle = JSON.parse(readFileSync(result.bundlePath, 'utf8')) as JepaBundle;
      expect(savedBundle.topology.encoder.mode).toBe('structured');
      expect(savedBundle.topology.encoder.groups).toHaveLength(2);
      expect(savedBundle.weights.entityEncoders).toHaveLength(1);
      expect(savedBundle.weights.encoderNorm).toBeDefined();
      expect(savedBundle.weights.predictorNorm).toBeDefined();

      const pyText = readFileSync(result.pythonScriptPath, 'utf8');
      expect(pyText).toContain('entityEncoders');
      expect(pyText).toContain('entity_set');
      expect(pyText).toContain('add_layer_norm');
      expect(result.conversionScript).toContain('--opset 18');

      execFileSync('python3', ['-m', 'py_compile', result.pythonScriptPath]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects invalid opset in exportJepaForOnnx', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ignition-jepa-bad-opset-'));
    try {
      await expect(exportJepaForOnnx(createMlpBundle(), dir, { opset: 10 })).rejects.toThrow(/opset/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('OnnxJepaAgent', () => {
  /**
   * Builds a deterministic mock ONNX session adapter over a 2D latent state:
   *   z[0] = track progress (higher is better / lower cost)
   *   z[1] = hazard exposure (higher triggers hazard_prob)
   *
   * Action 0: neutral (dz = [0, 0])
   * Action 1: reckless fast (dz = [+2.0, +1.0]) -> very low cost, but high hazard!
   * Action 2: safe steady   (dz = [+1.0,  0.0]) -> good cost, zero hazard
   */
  function createMockAdapter(options: { action1Hazard?: number } = {}): JepaOnnxSessionAdapter & {
    disposeSpy: ReturnType<typeof vi.fn>;
  } {
    const action1Hazard = options.action1Hazard ?? 0.9;
    const disposeSpy = vi.fn();

    return {
      disposeSpy,
      async encode(obs: Float32Array, batchSize: number): Promise<Float32Array> {
        const z = new Float32Array(batchSize * 2);
        for (let b = 0; b < batchSize; b++) {
          z[b * 2] = obs[b * 2] ?? 0;
          z[b * 2 + 1] = obs[b * 2 + 1] ?? 0;
        }
        return z;
      },
      async predict(
        z: Float32Array,
        action: Float32Array,
        batchSize: number,
        latentDim: number,
        actionDim: number,
      ): Promise<Float32Array> {
        const zNext = new Float32Array(batchSize * latentDim);
        for (let b = 0; b < batchSize; b++) {
          const z0 = z[b * latentDim];
          const z1 = z[b * latentDim + 1];
          const a0 = action[b * actionDim];
          const a1 = action[b * actionDim + 1];
          const a2 = action[b * actionDim + 2];

          let dz0 = 0;
          let dz1 = 0;
          if (a1 > 0.5) {
            dz0 = 2.0;
            dz1 = 1.0;
          } else if (a2 > 0.5) {
            dz0 = 1.0;
            dz1 = 0.0;
          } else if (a0 > 0.5) {
            dz0 = 0.0;
            dz1 = 0.0;
          }

          zNext[b * latentDim] = z0 + dz0;
          zNext[b * latentDim + 1] = z1 + dz1;
        }
        return zNext;
      },
      async heads(
        z: Float32Array,
        batchSize: number,
        latentDim: number,
      ): Promise<{ cost: Float32Array; hazardProb: Float32Array }> {
        const cost = new Float32Array(batchSize);
        const hazardProb = new Float32Array(batchSize);
        for (let b = 0; b < batchSize; b++) {
          const progress = z[b * latentDim];
          const hazardLevel = z[b * latentDim + 1];
          cost[b] = -progress;
          hazardProb[b] = hazardLevel > 0.5 ? action1Hazard : 0.0;
        }
        return { cost, hazardProb };
      },
      dispose: disposeSpy,
    };
  }

  it('throws if plan() or getAction() is called before load() without an injected adapter', async () => {
    const agent = new OnnxJepaAgent({
      encoderModel: '/fake/encoder.onnx',
      predictorModel: '/fake/predictor.onnx',
      headsModel: '/fake/heads.onnx',
      actionSize: 3,
    });

    await expect(agent.plan([0, 0])).rejects.toThrow(/call load\(\)/);
    await expect(agent.getAction([0, 0])).rejects.toThrow(/call load\(\)/);
  });

  it('selects the lowest-energy safe action sequence when hazardWeight penalizes risky actions', async () => {
    const adapter = createMockAdapter({ action1Hazard: 0.9 });
    const agent = new OnnxJepaAgent({
      sessionAdapter: adapter,
      actionSize: 3,
      obsDim: 2,
      latentDim: 2,
      planner: {
        horizon: 5,
        numCandidates: 24,
        cemIterations: 2,
        eliteFraction: 0.25,
        discount: 0.95,
        hazardWeight: 20,
        goalWeight: 0,
        warmStart: true,
        seed: 123,
      },
    });

    const plan = await agent.plan([0, 0]);
    // Action 1 has high hazard (0.9 * 20 = +18/step) so planner must pick safe Action 2
    expect(plan.action).toBe(2);
    expect(plan.bestSequence).toEqual([2, 2, 2, 2, 2]);
    expect(plan.latencyMs).toBeGreaterThanOrEqual(0);

    const action = await agent.getAction([0, 0]);
    expect(action).toBe(2);
  });

  it('selects the faster lower-cost action when hazardWeight is 0', async () => {
    const adapter = createMockAdapter({ action1Hazard: 0.0 });
    const agent = new OnnxJepaAgent({
      sessionAdapter: adapter,
      actionSize: 3,
      obsDim: 2,
      latentDim: 2,
      planner: {
        horizon: 5,
        numCandidates: 24,
        cemIterations: 2,
        eliteFraction: 0.25,
        discount: 0.95,
        hazardWeight: 0,
        goalWeight: 0,
        warmStart: false,
        seed: 123,
      },
    });

    const plan = await agent.plan([0, 0]);
    // With zero hazard, Action 1 (+2 progress/step) achieves lowest energy
    expect(plan.action).toBe(1);
    expect(plan.bestSequence).toEqual([1, 1, 1, 1, 1]);
  });

  it('supports goal-conditioned planning via goalObservation and goalWeight', async () => {
    // World where cost=0, hazard=0 everywhere, so ONLY goal distance drives the choice
    const goalAdapter: JepaOnnxSessionAdapter = {
      async encode(obs: Float32Array): Promise<Float32Array> {
        return Float32Array.from(obs);
      },
      async predict(z, action, batchSize, latentDim, actionDim): Promise<Float32Array> {
        const out = new Float32Array(batchSize * latentDim);
        for (let b = 0; b < batchSize; b++) {
          const delta = action[b * actionDim] > 0.5 ? -1 : action[b * actionDim + 1] > 0.5 ? 0 : 1;
          out[b] = z[b] + delta;
        }
        return out;
      },
      async heads(_z, batchSize): Promise<{ cost: Float32Array; hazardProb: Float32Array }> {
        return {
          cost: new Float32Array(batchSize),
          hazardProb: new Float32Array(batchSize),
        };
      },
    };

    const agent = new OnnxJepaAgent({
      sessionAdapter: goalAdapter,
      actionSize: 3,
      obsDim: 1,
      latentDim: 1,
      planner: {
        horizon: 4,
        numCandidates: 16,
        cemIterations: 2,
        eliteFraction: 0.25,
        discount: 0.99,
        hazardWeight: 0,
        goalWeight: 5,
        warmStart: false,
        seed: 9,
      },
    });

    // Target is -4 from 0 => Action 0 (-1 per step) for 4 steps hits goal exactly
    const planLeft = await agent.plan([0], [-4]);
    expect(planLeft.action).toBe(0);
    expect(planLeft.bestEnergy).toBeCloseTo(0, 5);

    // Target is +4 from 0 => Action 2 (+1 per step) for 4 steps hits goal exactly
    const planRight = await agent.plan([0], [4]);
    expect(planRight.action).toBe(2);
    expect(planRight.bestEnergy).toBeCloseTo(0, 5);
  });

  it('implements no-op remember()/train() and cleans up on dispose()', async () => {
    const adapter = createMockAdapter();
    const agent = new OnnxJepaAgent({
      sessionAdapter: adapter,
      topology: createMlpBundle().topology,
    });

    expect(() =>
      agent.remember({
        state: [0, 0],
        action: 0,
        reward: 1,
        nextState: [1, 0],
        terminated: false,
        truncated: false,
      }),
    ).not.toThrow();
    await expect(agent.train()).resolves.toBeUndefined();
    expect(() => agent.reset()).not.toThrow();

    agent.dispose();
    expect(adapter.disposeSpy).toHaveBeenCalledTimes(1);
    await expect(agent.plan([0, 0])).rejects.toThrow(/call load\(\)/);
  });
});
