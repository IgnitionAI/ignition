import { describe, it, expect } from 'vitest';
import * as tf from '@tensorflow/tfjs';
import type { TrainingEnv } from '@ignitionai/core';
import {
  generateJepaTopology,
  validateJepaArchitecture,
  JepaModelTFJS,
  encodeActionToArray,
} from '../src/index.js';
import {
  CompiledJepaRuntime,
  serializeJepaBundle,
  deserializeJepaBundle,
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

describe('Ignition JEPA — Structured DeepSets (entity_set) Encoder', () => {
  it('matches TF.js forward pass numerically (< 1e-5) after JSON serialization', () => {
    const env = makeStructuredRacingEnv();
    const topology = generateJepaTopology(env, { seed: 37 });
    expect(topology.encoder.mode).toBe('structured');
    expect(topology.encoder.entityHiddenDim).toBe(24);

    const model = new JepaModelTFJS(topology, 37);
    try {
      const bundle = model.exportBundle({ tag: 'deepsets-parity' });
      expect(bundle.weights.entityEncoders).toBeDefined();
      expect(bundle.weights.entityEncoders).toHaveLength(1);
      expect(bundle.weights.entityEncoders![0].inDim).toBe(4);
      expect(bundle.weights.entityEncoders![0].outDim).toBe(24);
      // encoderLayers[0].inDim = ego(4) + lookahead(4) + pooled opponents(24) = 32
      expect(bundle.weights.encoderLayers[0].inDim).toBe(32);

      const json = serializeJepaBundle(bundle);
      const restored = deserializeJepaBundle(json);
      const runtime = new CompiledJepaRuntime(restored);

      const obsCases: number[][] = [
        // 3 active opponents
        [
          0.3, -0.2, 0.75, 0.1, // ego
          0.15, -0.05, 0.4, -0.25, // lookahead
          0.5, 0.2, -0.1, 0.3, // opp 0
          -0.4, 0.8, 0.2, -0.5, // opp 1
          0.1, -0.6, 0.7, 0.4, // opp 2
        ],
        // Zero-padded entities (all opponents zero)
        [
          0.3, -0.2, 0.75, 0.1,
          0.15, -0.05, 0.4, -0.25,
          0, 0, 0, 0,
          0, 0, 0, 0,
          0, 0, 0, 0,
        ],
      ];

      const action = [2, 1];

      for (const obs of obsCases) {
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

        const rtZ = runtime.encode(obs);
        const rtNextZ = new Float32Array(topology.encoder.latentDim);
        runtime.predictNextInto(rtZ, action, rtNextZ);
        const rtCost = runtime.predictCost(rtNextZ);
        const rtHazard = runtime.predictHazard(rtNextZ);

        for (let i = 0; i < tfZ.length; i++) {
          expect(Number.isFinite(rtZ[i])).toBe(true);
          expect(Math.abs(rtZ[i] - tfZ[i])).toBeLessThan(1e-5);
          expect(Math.abs(rtNextZ[i] - tfNextZ[i])).toBeLessThan(1e-5);
        }
        expect(Math.abs(rtCost - tfCost)).toBeLessThan(1e-5);
        expect(Math.abs(rtHazard - tfHazard)).toBeLessThan(1e-5);
      }
    } finally {
      model.dispose();
    }
  });

  it('is strictly permutation-invariant (< 1e-5) across reordered opponent entity slices', () => {
    const env = makeStructuredRacingEnv();
    const topology = generateJepaTopology(env, { seed: 53 });
    const model = new JepaModelTFJS(topology, 53);

    try {
      const runtime = new CompiledJepaRuntime(
        deserializeJepaBundle(serializeJepaBundle(model.exportBundle())),
      );

      const nonEntity = [
        0.22, -0.35, 0.81, -0.12, // ego
        -0.08, 0.44, 0.19, -0.31, // lookahead
      ];
      const oppA = [0.55, -0.25, 0.12, 0.41];
      const oppB = [-0.62, 0.38, -0.45, 0.19];
      const oppC = [0.09, 0.74, 0.33, -0.58];
      const zeroOpp = [0, 0, 0, 0];

      const perms = [
        [...nonEntity, ...oppA, ...oppB, ...oppC],
        [...nonEntity, ...oppC, ...oppA, ...oppB],
        [...nonEntity, ...oppB, ...oppC, ...oppA],
      ];

      const baseRtZ = runtime.encode(perms[0]);
      const baseTfZ = tf.tidy(() => Array.from(model.encodeContext(tf.tensor2d([perms[0]])).dataSync()));

      for (let p = 1; p < perms.length; p++) {
        const permRtZ = runtime.encode(perms[p]);
        const permTfZ = tf.tidy(() =>
          Array.from(model.encodeContext(tf.tensor2d([perms[p]])).dataSync()),
        );
        for (let i = 0; i < baseRtZ.length; i++) {
          expect(Math.abs(permRtZ[i] - baseRtZ[i])).toBeLessThan(1e-5);
          expect(Math.abs(permTfZ[i] - baseTfZ[i])).toBeLessThan(1e-5);
        }
      }

      // Also verify permutation invariance with zero-padded opponent slots
      const padded1 = [...nonEntity, ...oppA, ...zeroOpp, ...zeroOpp];
      const padded2 = [...nonEntity, ...zeroOpp, ...zeroOpp, ...oppA];
      const zPad1 = runtime.encode(padded1);
      const zPad2 = runtime.encode(padded2);
      for (let i = 0; i < zPad1.length; i++) {
        expect(Math.abs(zPad1[i] - zPad2[i])).toBeLessThan(1e-5);
      }
    } finally {
      model.dispose();
    }
  });

  it('passes validateJepaArchitecture with tensorLeakCount === 0 and updates entityEncoders via EMA', () => {
    const env = makeStructuredRacingEnv();
    const topology = generateJepaTopology(env, { seed: 71 });

    const report = validateJepaArchitecture(topology, { env, runDryRun: true, seed: 71 });
    expect(report.valid).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.metrics.dryRunRan).toBe(true);
    expect(report.metrics.tensorLeakCount).toBe(0);
    expect(report.metrics.initialLatentStd).toBeGreaterThan(1e-3);

    // Verify entity encoder vars are included in context/target vars and updated by EMA
    const tensorsBefore = tf.memory().numTensors;
    const model = new JepaModelTFJS(topology, 71);
    try {
      const ctxVars = model.getContextEncoderVars();
      const tgtVars = model.getTargetEncoderVars();
      expect(ctxVars.some((v) => v.name.includes('_ent_enc_0_kernel'))).toBe(true);
      expect(tgtVars.some((v) => v.name.includes('_target_ent_enc_0_kernel'))).toBe(true);

      // Mutate context entity encoder kernel and verify EMA pulls target toward it
      const ctxEntKernel = ctxVars.find((v) => v.name.includes('_ent_enc_0_kernel'))!;
      const tgtEntKernel = tgtVars.find((v) => v.name.includes('_target_ent_enc_0_kernel'))!;
      const beforeTgt = Array.from(tgtEntKernel.dataSync());

      tf.tidy(() => {
        ctxEntKernel.assign(tf.add(ctxEntKernel, 1.0));
      });
      model.updateTargetEMA(0.5);

      const afterTgt = Array.from(tgtEntKernel.dataSync());
      for (let i = 0; i < beforeTgt.length; i++) {
        expect(Math.abs(afterTgt[i] - (beforeTgt[i] + 0.5))).toBeLessThan(1e-5);
      }
    } finally {
      model.dispose();
    }
    expect(tf.memory().numTensors - tensorsBefore).toBe(0);
  });
});
