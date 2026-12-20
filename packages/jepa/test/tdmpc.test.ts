import { describe, it, expect } from 'vitest';
import * as tf from '@tensorflow/tfjs';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Experience } from '@ignitionai/core';
import { CircuitEnv } from '../../demo-car-circuit/src/circuit-env.js';
import {
  generateJepaTopology,
  validateJepaArchitecture,
  JepaModelTFJS,
  JepaTrainer,
  type JepaBundle,
} from '../src/index.js';
import {
  CompiledJepaRuntime,
  JepaMpcPlanner,
  serializeJepaBundle,
  deserializeJepaBundle,
  encodeQuantizedJepaBundle,
  decodeQuantizedJepaBundle,
} from '../src/runtime/index.js';

describe('Ignition JEPA — TD-MPC / JEPA+ (Value Head + Policy Prior)', () => {
  it('matches TF.js forward pass (< 1e-5) for predictValue and predictPolicyProbs', () => {
    const env = new CircuitEnv();
    const topology = generateJepaTopology(env, { seed: 42 });
    expect(topology.heads.valueHiddenDim).toBeGreaterThan(0);
    expect(topology.heads.policyHiddenDim).toBeGreaterThan(0);
    expect(topology.planner.valueWeight).toBe(1.0);
    expect(topology.planner.policyPriorFraction).toBe(0.4);

    const model = new JepaModelTFJS(topology, 42);
    try {
      const json = serializeJepaBundle(model.exportBundle({ tag: 'tdmpc-parity' }));
      const restored = deserializeJepaBundle(json);
      const runtime = new CompiledJepaRuntime(restored);

      expect(runtime.hasValueHead).toBe(true);
      expect(runtime.hasPolicyHead).toBe(true);
      expect(runtime.numPolicyActions).toBe(3);

      const obs = [0.15, -0.35, 0.5, 0.4, -0.2];

      const { tfVal, tfProbs } = tf.tidy(() => {
        const obsT = tf.tensor2d([obs]);
        const z = model.encodeContext(obsT);
        const val = model.predictValue(z);
        const logits = model.predictPolicyLogits(z);
        const probs = tf.softmax(logits, -1);
        return {
          tfVal: val.dataSync()[0],
          tfProbs: Array.from(probs.dataSync()),
        };
      });

      const rtZ = runtime.encode(obs);
      const rtVal = runtime.predictValue(rtZ);
      const rtProbs = new Float32Array(3);
      runtime.predictPolicyProbs(rtZ, rtProbs);

      expect(Math.abs(rtVal - tfVal)).toBeLessThan(1e-5);
      let probSum = 0;
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(rtProbs[i] - tfProbs[i])).toBeLessThan(1e-5);
        probSum += rtProbs[i];
      }
      expect(Math.abs(probSum - 1)).toBeLessThan(1e-5);
    } finally {
      model.dispose();
    }
  });

  it('round-trips valueLayers and policyLayers cleanly through Float32, Float16, and Int8 binary bundles', () => {
    const env = new CircuitEnv();
    const topology = generateJepaTopology(env, { seed: 77 });
    const model = new JepaModelTFJS(topology, 77);
    const bundle = model.exportBundle({ tag: 'tdmpc-quant' });
    model.dispose();

    const refRuntime = new CompiledJepaRuntime(bundle);
    const obs = [0.22, -0.18, 0.41, 0.55, 0.08];
    const refZ = refRuntime.encode(obs);
    const refVal = refRuntime.predictValue(refZ);
    const refProbs = new Float32Array(3);
    refRuntime.predictPolicyProbs(refZ, refProbs);

    // Float32 binary round-trip: exact parity
    const f32Bytes = encodeQuantizedJepaBundle(bundle, 'float32');
    const f32Rt = CompiledJepaRuntime.fromBinary(f32Bytes);
    expect(f32Rt.hasValueHead).toBe(true);
    expect(f32Rt.hasPolicyHead).toBe(true);
    const f32Z = f32Rt.encode(obs);
    const f32Probs = new Float32Array(3);
    f32Rt.predictPolicyProbs(f32Z, f32Probs);
    expect(Math.abs(f32Rt.predictValue(f32Z) - refVal)).toBeLessThan(1e-6);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(f32Probs[i] - refProbs[i])).toBeLessThan(1e-6);
    }

    // Float16 binary round-trip
    const f16Bytes = encodeQuantizedJepaBundle(bundle, 'float16');
    expect(f16Bytes.byteLength).toBeLessThan(f32Bytes.byteLength);
    const f16Rt = CompiledJepaRuntime.fromBinary(f16Bytes);
    expect(f16Rt.hasValueHead).toBe(true);
    expect(f16Rt.hasPolicyHead).toBe(true);
    const f16Z = f16Rt.encode(obs);
    const f16Probs = new Float32Array(3);
    f16Rt.predictPolicyProbs(f16Z, f16Probs);
    expect(Math.abs(f16Rt.predictValue(f16Z) - refVal)).toBeLessThan(1e-2);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(f16Probs[i] - refProbs[i])).toBeLessThan(1e-2);
    }

    // Int8 binary round-trip
    const i8Bytes = encodeQuantizedJepaBundle(bundle, 'int8');
    expect(i8Bytes.byteLength).toBeLessThan(f16Bytes.byteLength);
    const i8Rt = CompiledJepaRuntime.fromBinary(i8Bytes);
    expect(i8Rt.hasValueHead).toBe(true);
    expect(i8Rt.hasPolicyHead).toBe(true);
    const i8Z = i8Rt.encode(obs);
    const i8Probs = new Float32Array(3);
    i8Rt.predictPolicyProbs(i8Z, i8Probs);
    expect(Number.isFinite(i8Rt.predictValue(i8Z))).toBe(true);
    expect(Math.abs(i8Rt.predictValue(i8Z) - refVal)).toBeLessThan(0.1);
    let i8ProbSum = 0;
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(i8Probs[i] - refProbs[i])).toBeLessThan(0.1);
      i8ProbSum += i8Probs[i];
    }
    expect(Math.abs(i8ProbSum - 1)).toBeLessThan(1e-5);
  });

  it('remains 100% backwards-compatible with legacy bundles omitting valueLayers and policyLayers', () => {
    const env = new CircuitEnv();
    const topology = generateJepaTopology(env, { seed: 19 });
    const model = new JepaModelTFJS(topology, 19);
    const fullBundle = model.exportBundle();
    model.dispose();

    const legacyWeights = { ...fullBundle.weights };
    delete legacyWeights.valueLayers;
    delete legacyWeights.policyLayers;
    const legacyBundle: JepaBundle = {
      ...fullBundle,
      weights: legacyWeights,
    };

    const encoded = encodeQuantizedJepaBundle(legacyBundle, 'float16');
    const decoded = decodeQuantizedJepaBundle(encoded);
    expect(decoded.weights.valueLayers).toBeUndefined();
    expect(decoded.weights.policyLayers).toBeUndefined();

    const rt = new CompiledJepaRuntime(decoded);
    expect(rt.hasValueHead).toBe(false);
    expect(rt.hasPolicyHead).toBe(false);

    const planner = new JepaMpcPlanner(decoded);
    const plan = planner.plan(env.observe());
    expect(plan.action).toBeGreaterThanOrEqual(0);
    expect(plan.action).toBeLessThan(3);
    expect(Number.isFinite(plan.bestEnergy)).toBe(true);
  });

  it('trains TD(0) value head and advantage-weighted policy head with zero tensor leaks', () => {
    const env = new CircuitEnv();
    const topology = generateJepaTopology(env, { seed: 31 });

    // 1. Validator dry-run checks finite grads, stop-grad isolation, and 0 tensor leaks
    const report = validateJepaArchitecture(topology, { env, runDryRun: true, seed: 31 });
    expect(report.valid).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.metrics.tensorLeakCount).toBe(0);

    // 2. Trainer multi-step training + disposal leaks 0 tensors
    const tensorsBefore = tf.memory().numTensors;
    const trainer = new JepaTrainer(topology, {
      batchSize: 16,
      trainHorizon: 4,
      seed: 31,
      skipValidation: true,
    });

    try {
      // Test addTransitions helper
      const manualExps: Experience[] = [];
      env.reset();
      let state = env.observe();
      for (let i = 0; i < 40; i++) {
        const action = i % 3;
        env.step(action);
        const nextState = env.observe();
        const reward = env.reward();
        const terminated = env.terminated();
        const truncated = env.truncated();
        manualExps.push({ state, action, reward, nextState, terminated, truncated });
        state = nextState;
        if (terminated || truncated) {
          env.reset();
          state = env.observe();
        }
      }
      trainer.addTransitions(manualExps);
      expect(trainer.buffer.size()).toBe(40);

      // Train several steps and verify finite valueLoss & policyLoss
      for (let s = 0; s < 5; s++) {
        const m = trainer.trainStep();
        expect(Number.isFinite(m.predLoss)).toBe(true);
        expect(Number.isFinite(m.costLoss)).toBe(true);
        expect(Number.isFinite(m.hazardLoss)).toBe(true);
        expect(Number.isFinite(m.valueLoss)).toBe(true);
        expect(Number.isFinite(m.policyLoss)).toBe(true);
        expect(m.valueLoss).toBeGreaterThanOrEqual(0);
        expect(m.policyLoss).toBeGreaterThanOrEqual(0);
      }

      // Verify planner uses terminal value and policy prior + O(1) getPolicyAction
      const bundle = trainer.exportBundle();
      const plannerWithValue = new JepaMpcPlanner(bundle, { seed: 5, valueWeight: 1.0 });
      const plannerNoValue = new JepaMpcPlanner(bundle, { seed: 5, valueWeight: 0.0 });
      const obs = env.observe();
      const resWith = plannerWithValue.plan(obs);
      const resWithout = plannerNoValue.plan(obs);
      expect(Number.isFinite(resWith.bestEnergy)).toBe(true);
      expect(Number.isFinite(resWithout.bestEnergy)).toBe(true);
      expect(resWith.bestEnergy).not.toBe(resWithout.bestEnergy);

      const policyAction = plannerWithValue.getPolicyAction(obs);
      expect(policyAction).toBeGreaterThanOrEqual(0);
      expect(policyAction).toBeLessThan(3);
    } finally {
      trainer.dispose();
    }

    const tensorsAfter = tf.memory().numTensors;
    expect(tensorsAfter - tensorsBefore).toBe(0);
  });

  it('keeps zero @tensorflow/tfjs or zod imports in packages/jepa/src/runtime/*', () => {
    const runtimeFiles = ['ops.ts', 'bundle.ts', 'quantize.ts', 'planner.ts', 'index.ts'];
    for (const file of runtimeFiles) {
      const content = readFileSync(resolve(__dirname, '../src/runtime', file), 'utf-8');
      expect(content).not.toContain('@tensorflow/tfjs');
      expect(content).not.toContain("from 'zod'");
      expect(content).not.toContain('from "zod"');
    }
  });
});
