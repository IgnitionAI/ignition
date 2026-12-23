import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { TrainingEnv } from '@ignitionai/core';
import { CircuitEnv } from '../../demo-car-circuit/src/circuit-env.js';
import {
  generateJepaTopology,
  JepaModelTFJS,
  type JepaBundle,
} from '../src/index.js';
import {
  CompiledJepaRuntime,
  serializeJepaBundle,
  encodeQuantizedJepaBundle,
  decodeQuantizedJepaBundle,
  float32ToFloat16,
  float16ToFloat32,
  quantizeInt8Symmetric,
  dequantizeInt8Symmetric,
  type QuantizationDtype,
} from '../src/runtime/index.js';

function makeStructuredRacingEnv(): TrainingEnv {
  return {
    actions: 9,
    observe: () => new Array<number>(20).fill(0),
    step: () => {},
    reward: () => 0,
    done: () => false,
    reset: () => {},
    worldSpec: {
      dt: 1 / 60,
      actionRepeat: 3,
      planningHorizonSec: 0.6,
      actionSpace: { type: 'multidiscrete', nvec: [3, 3] },
      observations: [
        { name: 'ego', slice: [0, 4], kind: 'continuous' },
        { name: 'lookahead', slice: [4, 4], kind: 'continuous' },
        { name: 'opponents', slice: [8, 12], kind: 'entity_set', entityDim: 4, maxEntities: 3 },
      ],
      stochasticity: 'high',
    },
  };
}

interface ParityMetrics {
  maxZErr: number;
  maxNextZErr: number;
  costErr: number;
  hazardErr: number;
}

function measureRuntimeParity(
  ref: CompiledJepaRuntime,
  quantized: CompiledJepaRuntime,
  obs: number[],
  action: number | number[],
): ParityMetrics {
  const latentDim = ref.topology.encoder.latentDim;

  const refZ = ref.encode(obs);
  const qZ = quantized.encode(obs);

  const refNextZ = new Float32Array(latentDim);
  const qNextZ = new Float32Array(latentDim);
  ref.predictNextInto(refZ, action, refNextZ);
  quantized.predictNextInto(qZ, action, qNextZ);

  const refCost = ref.predictCost(refNextZ);
  const qCost = quantized.predictCost(qNextZ);

  const refHazard = ref.predictHazard(refNextZ);
  const qHazard = quantized.predictHazard(qNextZ);

  let maxZErr = 0;
  let maxNextZErr = 0;
  for (let i = 0; i < latentDim; i++) {
    expect(Number.isFinite(qZ[i])).toBe(true);
    expect(Number.isFinite(qNextZ[i])).toBe(true);
    maxZErr = Math.max(maxZErr, Math.abs(qZ[i] - refZ[i]));
    maxNextZErr = Math.max(maxNextZErr, Math.abs(qNextZ[i] - refNextZ[i]));
  }
  expect(Number.isFinite(qCost)).toBe(true);
  expect(Number.isFinite(qHazard)).toBe(true);

  return {
    maxZErr,
    maxNextZErr,
    costErr: Math.abs(qCost - refCost),
    hazardErr: Math.abs(qHazard - refHazard),
  };
}

function runBundleQuantizationSuite(
  label: string,
  bundle: JepaBundle,
  obs: number[],
  action: number | number[],
): void {
  const jsonBytes = new TextEncoder().encode(serializeJepaBundle(bundle)).byteLength;
  const refRuntime = new CompiledJepaRuntime(bundle);

  const tolerances: Record<QuantizationDtype, number> = {
    float32: 1e-6,
    float16: 5e-3,
    int8: 5e-2,
  };

  const dtypes: QuantizationDtype[] = ['float32', 'float16', 'int8'];
  for (const dtype of dtypes) {
    const encoded = encodeQuantizedJepaBundle(bundle, dtype);

    // Check wire prefix
    expect(encoded[0]).toBe(0x4a); // 'J'
    expect(encoded[1]).toBe(0x45); // 'E'
    expect(encoded[2]).toBe(0x50); // 'P'
    expect(encoded[3]).toBe(0x41); // 'A'
    expect(encoded[4]).toBe(1); // format version 1
    expect(encoded[5]).toBe(dtype === 'float32' ? 0 : dtype === 'float16' ? 1 : 2);
    expect(encoded[6]).toBe(0);
    expect(encoded[7]).toBe(0);

    // Verify metadata round-trip
    const decoded = decodeQuantizedJepaBundle(encoded);
    expect(decoded.version).toBe('jepa-bundle-v1');
    expect(decoded.metadata).toEqual(bundle.metadata);

    // Verify CompiledJepaRuntime.fromBinary works directly (also with non-zero byteOffset slice)
    const padded = new Uint8Array(encoded.byteLength + 7);
    padded.set(encoded, 5);
    const sliced = padded.subarray(5, 5 + encoded.byteLength);
    const qRuntime = CompiledJepaRuntime.fromBinary(sliced);

    const metrics = measureRuntimeParity(refRuntime, qRuntime, obs, action);
    const ratio = encoded.byteLength / jsonBytes;
    const tol = tolerances[dtype];

    console.log(
      `[Quantization ${label} | ${dtype}] JSON=${jsonBytes}B, BIN=${encoded.byteLength}B (${(ratio * 100).toFixed(1)}%) | maxZ=${metrics.maxZErr.toExponential(2)}, maxNextZ=${metrics.maxNextZErr.toExponential(2)}, cost=${metrics.costErr.toExponential(2)}, hazard=${metrics.hazardErr.toExponential(2)}`,
    );

    expect(metrics.maxZErr).toBeLessThan(tol);
    expect(metrics.maxNextZErr).toBeLessThan(tol);
    expect(metrics.costErr).toBeLessThan(tol);
    expect(metrics.hazardErr).toBeLessThan(tol);

    if (dtype === 'float16') {
      expect(ratio).toBeLessThan(0.35);
    } else if (dtype === 'int8') {
      expect(ratio).toBeLessThan(0.20);
    }
  }
}

describe('Ignition JEPA — Binary Float16 & Int8 Quantization', () => {
  it('converts IEEE 754 float32 <-> float16 accurately across edge cases', () => {
    expect(float16ToFloat32(float32ToFloat16(0))).toBe(0);
    expect(Object.is(float16ToFloat32(float32ToFloat16(-0)), -0)).toBe(true);
    expect(float16ToFloat32(float32ToFloat16(1))).toBe(1);
    expect(float16ToFloat32(float32ToFloat16(-2.5))).toBe(-2.5);
    expect(float16ToFloat32(float32ToFloat16(65504))).toBe(65504);
    expect(float16ToFloat32(float32ToFloat16(100000))).toBe(Infinity);
    expect(float16ToFloat32(float32ToFloat16(-100000))).toBe(-Infinity);
    expect(Number.isNaN(float16ToFloat32(float32ToFloat16(NaN)))).toBe(true);

    // Smallest positive subnormal 2^-24
    const subnormal = Math.pow(2, -24);
    expect(float16ToFloat32(float32ToFloat16(subnormal))).toBe(subnormal);

    // Typical weight precision
    const vals = [-0.7314, -0.00125, 0.0421, 0.9987, 3.14159];
    for (const v of vals) {
      const rt = float16ToFloat32(float32ToFloat16(v));
      expect(Math.abs(rt - v)).toBeLessThan(Math.abs(v) * 1e-3 + 1e-6);
    }
  });

  it('quantizes and dequantizes symmetric Int8 tensors including all-zeros', () => {
    const zeros = quantizeInt8Symmetric([0, 0, 0, 0]);
    expect(zeros.scale).toBe(0);
    expect(dequantizeInt8Symmetric(zeros.data, zeros.scale)).toEqual([0, 0, 0, 0]);

    const vals = [-1.27, -0.5, 0, 0.25, 1.27];
    const q = quantizeInt8Symmetric(vals);
    expect(q.scale).toBeCloseTo(0.01, 5);
    const restored = dequantizeInt8Symmetric(q.data, q.scale);
    for (let i = 0; i < vals.length; i++) {
      expect(Math.abs(restored[i] - vals[i])).toBeLessThan(0.01);
    }
  });

  it('quantizes mode="mlp" (5D CircuitEnv) bundle with float32, float16, and int8 parity & compression', () => {
    const env = new CircuitEnv();
    const topology = generateJepaTopology(env, { seed: 41 });
    expect(topology.encoder.mode).toBe('mlp');

    const model = new JepaModelTFJS(topology, 41);
    try {
      const bundle = model.exportBundle({ tag: 'quant-mlp-circuit', env: 'CircuitEnv' });
      const obs = [0.25, -0.4, 0.375, 0.625, 0.12];
      const action = 2;
      runBundleQuantizationSuite('mlp-5d', bundle, obs, action);
    } finally {
      model.dispose();
    }
  });

  it('quantizes mode="structured" (20D entity_set DeepSets) bundle with float32, float16, and int8 parity & compression', () => {
    const env = makeStructuredRacingEnv();
    const topology = generateJepaTopology(env, { seed: 59 });
    expect(topology.encoder.mode).toBe('structured');

    const model = new JepaModelTFJS(topology, 59);
    try {
      const bundle = model.exportBundle({ tag: 'quant-structured-deepsets' });
      const obs = [
        0.3, -0.2, 0.75, 0.1,
        0.15, -0.05, 0.4, -0.25,
        0.5, 0.2, -0.1, 0.3,
        -0.4, 0.8, 0.2, -0.5,
        0.1, -0.6, 0.7, 0.4,
      ];
      const action = [2, 1];
      runBundleQuantizationSuite('structured-20d', bundle, obs, action);
    } finally {
      model.dispose();
    }
  });

  it('rejects malformed or truncated binary JEPA buffers', () => {
    expect(() => decodeQuantizedJepaBundle(new Uint8Array(4))).toThrow(/truncated/);

    const badMagic = new Uint8Array(16);
    badMagic.set([0x00, 0x00, 0x00, 0x00, 1, 1, 0, 0]);
    expect(() => decodeQuantizedJepaBundle(badMagic)).toThrow(/magic/);

    const badVer = new Uint8Array(16);
    badVer.set([0x4a, 0x45, 0x50, 0x41, 99, 1, 0, 0]);
    expect(() => decodeQuantizedJepaBundle(badVer)).toThrow(/version/);

    const badDtype = new Uint8Array(16);
    badDtype.set([0x4a, 0x45, 0x50, 0x41, 1, 7, 0, 0]);
    expect(() => decodeQuantizedJepaBundle(badDtype)).toThrow(/dtype/);

    const env = new CircuitEnv();
    const topology = generateJepaTopology(env, { seed: 7 });
    const model = new JepaModelTFJS(topology, 7);
    try {
      const full = encodeQuantizedJepaBundle(model.exportBundle(), 'float16');
      expect(() => decodeQuantizedJepaBundle(full.subarray(0, full.byteLength - 4))).toThrow(
        /truncated/,
      );
    } finally {
      model.dispose();
    }
  });

  it('has ZERO runtime imports from @tensorflow/tfjs or zod in runtime/quantize.ts', () => {
    const content = readFileSync(resolve(__dirname, '../src/runtime/quantize.ts'), 'utf-8');
    expect(content).not.toContain('@tensorflow/tfjs');
    expect(content).not.toContain("from 'zod'");
    expect(content).not.toContain('from "zod"');
  });
});
