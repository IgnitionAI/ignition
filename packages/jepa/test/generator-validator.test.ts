import { describe, it, expect } from 'vitest';
import type { TrainingEnv } from '@ignitionai/core';
import { CircuitEnv } from '../../demo-car-circuit/src/circuit-env.js';
import {
  generateJepaTopology,
  validateJepaArchitecture,
  type JepaTopologySpec,
} from '../src/index.js';

function makeMinimalEnv(obsDim = 4, actionCount = 2): TrainingEnv {
  return {
    actions: actionCount,
    observe: () => new Array<number>(obsDim).fill(0.1),
    step: () => {},
    reward: () => 0,
    done: () => false,
    reset: () => {},
  };
}

describe('Ignition JEPA — Generator & Validator', () => {
  it('auto-generates and validates a JEPA topology from CircuitEnv worldSpec', () => {
    const env = new CircuitEnv();
    const topology = generateJepaTopology(env);

    expect(topology.encoder.obsDim).toBe(5);
    expect(topology.encoder.mode).toBe('mlp');
    expect(topology.encoder.latentDim).toBeGreaterThanOrEqual(16);
    expect(topology.predictor.actionDim).toBe(3);
    expect(topology.predictor.residual).toBe(true);
    expect(topology.heads.stopGradient).toBe(true);
    expect(topology.dt).toBe(0.05);

    const report = validateJepaArchitecture(topology, { env, runDryRun: true, seed: 11 });
    expect(report.valid).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.metrics.dryRunRan).toBe(true);
    expect(report.metrics.tensorLeakCount).toBe(0);
    expect(report.metrics.initialLatentStd).toBeGreaterThan(0.05);
    expect(report.metrics.paramCount).toBeGreaterThan(0);
  });

  it('falls back cleanly on a minimal TrainingEnv without worldSpec', () => {
    const env = makeMinimalEnv(6, 4);
    const topology = generateJepaTopology(env);

    expect(topology.encoder.obsDim).toBe(6);
    expect(topology.predictor.actionDim).toBe(4);
    expect(topology.encoder.mode).toBe('mlp');

    const report = validateJepaArchitecture(topology, { env, runDryRun: true, seed: 7 });
    expect(report.valid).toBe(true);
    expect(report.metrics.tensorLeakCount).toBe(0);
  });

  it('detects structured entity_set mode from worldSpec', () => {
    const env: TrainingEnv = {
      ...makeMinimalEnv(20, 9),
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

    const topology = generateJepaTopology(env);
    expect(topology.encoder.mode).toBe('structured');
    expect(topology.predictor.actionDim).toBe(6); // 3 + 3 one-hot
    expect(topology.predictor.horizon).toBeLessThanOrEqual(10);

    const report = validateJepaArchitecture(topology, { env, runDryRun: true, seed: 13 });
    expect(report.valid).toBe(true);
  });

  it('rejects broken topologies with clear error codes', () => {
    const env = new CircuitEnv();
    const base = generateJepaTopology(env);

    // 1. Latent dim mismatch
    const badLatent: JepaTopologySpec = {
      ...base,
      predictor: { ...base.predictor, latentDim: base.encoder.latentDim + 4 },
    };
    const r1 = validateJepaArchitecture(badLatent, { runDryRun: false });
    expect(r1.valid).toBe(false);
    expect(r1.errors.some((e) => e.code === 'LATENT_DIM_MISMATCH')).toBe(true);

    // 2. Overlapping observation slices
    const badSlice: JepaTopologySpec = {
      ...base,
      encoder: {
        ...base.encoder,
        groups: [
          { name: 'a', slice: [0, 3], kind: 'continuous' },
          { name: 'b', slice: [2, 3], kind: 'continuous' },
        ],
      },
    };
    const r2 = validateJepaArchitecture(badSlice, { runDryRun: false });
    expect(r2.valid).toBe(false);
    expect(r2.errors.some((e) => e.code === 'OBS_SLICE_OVERLAP')).toBe(true);

    // 3. Entity set size mismatch
    const badEntity: JepaTopologySpec = {
      ...base,
      encoder: {
        ...base.encoder,
        groups: [
          { name: 'bad_ent', slice: [0, 5], kind: 'entity_set', entityDim: 2, maxEntities: 3 },
        ],
      },
    };
    const r3 = validateJepaArchitecture(badEntity, { runDryRun: false });
    expect(r3.valid).toBe(false);
    expect(r3.errors.some((e) => e.code === 'ENTITY_SET_SIZE_MISMATCH')).toBe(true);
  });
});
