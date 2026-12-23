import { describe, it, expect } from 'vitest';
import * as tf from '@tensorflow/tfjs';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CircuitEnv } from '../../demo-car-circuit/src/circuit-env.js';
import {
  generateJepaTopology,
  JepaModelTFJS,
  encodeActionToArray,
} from '../src/index.js';
import {
  CompiledJepaRuntime,
  JepaMpcPlanner,
  serializeJepaBundle,
  deserializeJepaBundle,
} from '../src/runtime/index.js';

describe('Ignition JEPA — Zero-Dependency Runtime Parity & Speed', () => {
  it('matches TF.js forward pass numerically (< 1e-5) after JSON serialization', () => {
    const env = new CircuitEnv();
    const topology = generateJepaTopology(env, { seed: 29 });
    const model = new JepaModelTFJS(topology, 29);

    try {
      const json = serializeJepaBundle(model.exportBundle({ tag: 'parity-test' }));
      const restored = deserializeJepaBundle(json);
      const runtime = new CompiledJepaRuntime(restored);

      const obs = [0.25, -0.4, 0.375, 0.625, 0.12];
      const action = 2;

      // TF.js reference outputs
      const { tfZ, tfNextZ, tfCost, tfHazard } = tf.tidy(() => {
        const obsT = tf.tensor2d([obs]);
        const actArr = new Float32Array(topology.predictor.actionDim);
        encodeActionToArray(action, topology.predictor.actionSpace, actArr, 0);
        const actT = tf.tensor2d(actArr, [1, topology.predictor.actionDim]);

        const z = model.encodeContext(obsT);
        const nextZ = model.predictNext(z, actT);
        const cost = model.predictCost(nextZ);
        const hazard = tf.sigmoid(model.predictHazardLogit(nextZ));

        return {
          tfZ: Array.from(z.dataSync()),
          tfNextZ: Array.from(nextZ.dataSync()),
          tfCost: cost.dataSync()[0],
          tfHazard: hazard.dataSync()[0],
        };
      });

      // Zero-dependency Float32Array runtime outputs
      const rtZ = runtime.encode(obs);
      const rtNextZ = new Float32Array(topology.encoder.latentDim);
      runtime.predictNextInto(rtZ, action, rtNextZ);
      const rtCost = runtime.predictCost(rtNextZ);
      const rtHazard = runtime.predictHazard(rtNextZ);

      for (let i = 0; i < tfZ.length; i++) {
        expect(Math.abs(rtZ[i] - tfZ[i])).toBeLessThan(1e-5);
        expect(Math.abs(rtNextZ[i] - tfNextZ[i])).toBeLessThan(1e-5);
      }
      expect(Math.abs(rtCost - tfCost)).toBeLessThan(1e-5);
      expect(Math.abs(rtHazard - tfHazard)).toBeLessThan(1e-5);
    } finally {
      model.dispose();
    }
  });

  it('plans MPC actions under real-time budget (< 15ms/frame) with zero TF.js runtime imports', () => {
    const runtimeFiles = ['ops.ts', 'bundle.ts', 'planner.ts', 'index.ts'];
    for (const file of runtimeFiles) {
      const content = readFileSync(resolve(__dirname, '../src/runtime', file), 'utf-8');
      expect(content).not.toContain('@tensorflow/tfjs');
      expect(content).not.toContain("from 'zod'");
    }

    const env = new CircuitEnv();
    const topology = generateJepaTopology(env, { seed: 11 });
    const model = new JepaModelTFJS(topology, 11);
    const bundle = model.exportBundle();
    model.dispose();

    const planner = new JepaMpcPlanner(bundle);
    const obs = env.observe();

    // Warmup JIT
    for (let i = 0; i < 5; i++) {
      planner.plan(obs);
    }

    let totalMs = 0;
    const runs = 20;
    for (let i = 0; i < runs; i++) {
      const res = planner.plan(obs);
      expect(res.action).toBeGreaterThanOrEqual(0);
      expect(res.action).toBeLessThan(3);
      expect(Number.isFinite(res.bestEnergy)).toBe(true);
      totalMs += res.latencyMs;
    }

    const avgMs = totalMs / runs;
    expect(avgMs).toBeLessThan(15);
  });
});
