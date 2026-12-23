import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as tf from '@tensorflow/tfjs';
import {
  JepaAgent,
  validateJepaArchitecture,
  type JepaTopologyOverrides,
  type JepaTrainMetrics,
} from '@ignitionai/jepa';
import { encodeQuantizedJepaBundle, serializeJepaBundle } from '@ignitionai/jepa/runtime';
import { DRONE_NUM_ACTIONS, type DroneActionIndex } from '../src/sim/drone-world.js';
import {
  DroneJepaEnv,
  referenceDronePolicy,
  type DroneTrainingScenario,
} from '../src/jepa/drone-jepa-env.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const outPath = resolve(__dirname, '../public/models/drone-jepa.f16.jepa');

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

async function main() {
  await tf.setBackend('cpu');
  await tf.ready();

  const t0 = performance.now();
  const seed = 42;
  const episodes = 280;
  const maxStepsPerEpisode = 65;
  const trainSteps = 1200;
  const batchSize = 32;

  const env = new DroneJepaEnv({ maxEpisodeSteps: maxStepsPerEpisode, seed });

  const topologyOverrides: JepaTopologyOverrides = {
    latentDim: 24,
    encoderHiddenDims: [48, 48],
    predictorHiddenDims: [40],
    horizon: 6,
    numCandidates: 20,
    cemIterations: 2,
    hazardWeight: 28,
    goalWeight: 0.6,
    valueWeight: 1.0,
    seed,
  };

  const agent = JepaAgent.fromEnv(env, topologyOverrides, {
    batchSize,
    trainHorizon: 4,
    rewardScale: 2.0,
    valueGamma: 0.94,
    bufferCapacity: 28_000,
    jepaLr: 2e-3,
    headLr: 3.5e-3,
    skipValidation: true,
    seed,
  });

  const validation = validateJepaArchitecture(agent.topology, {
    runDryRun: true,
    env,
    seed,
  });

  if (!validation.valid) {
    const msg = validation.errors.map((e) => `[${e.code}] ${e.message}`).join('; ');
    agent.dispose();
    throw new Error(`[pretrain-drone-jepa] Validation failed: ${msg}`);
  }

  console.log(
    `[pretrain-drone-jepa] Validated ${agent.topology.encoder.mode} JEPA (obsDim=${agent.topology.encoder.obsDim}, latentDim=${agent.topology.encoder.latentDim}, params=${validation.metrics.paramCount}, estPlan=${validation.metrics.estimatedLatencyMs.toFixed(2)}ms)`,
  );

  try {
    // Phase 1: Collect rich 3D trajectories across open flight, direct storm hits, safe detours, intruder & wind
    const scenarios: DroneTrainingScenario[] = [
      'open_3d',
      'storm_corridor',
      'storm_corridor',
      'double_storm',
      'intruder_patrol',
      'wind_storm',
    ];
    const rng = createRng(seed + 777);
    let totalTransitions = 0;
    let hazardEpisodes = 0;

    for (let ep = 0; ep < episodes; ep++) {
      const scenario = scenarios[ep % scenarios.length];
      env.reset(scenario);

      // 3 distinct behavioral modes:
      // - Safe 3D navigator with strong avoidance (teaches clean detours & waypoint capture)
      // - Reckless direct flyer (avoidanceWeight = 0) that intentionally flies straight into corridor storms
      //   so hazardHead learns razor-sharp P(hazard | z) contrast!
      // - Exploratory random-chunked flyer covering all 9 actions in all directions
      const modeRoll = ep % 6;
      const isReckless = modeRoll === 2 || modeRoll === 4;
      const noiseProb = modeRoll === 5 ? 0.6 : isReckless ? 0.1 : 0.1;
      const avoidanceWeight = isReckless ? 0.0 : modeRoll === 3 ? 0.8 : 1.75;

      const transitions = [];
      let state = env.observe();
      let stickyAction: DroneActionIndex = 0;

      for (let t = 0; t < maxStepsPerEpisode; t++) {
        let action: DroneActionIndex;
        if (rng() < noiseProb) {
          if (rng() < 0.6) {
            stickyAction = Math.floor(rng() * DRONE_NUM_ACTIONS) as DroneActionIndex;
          }
          action = stickyAction;
        } else {
          action = referenceDronePolicy(env.world, avoidanceWeight);
        }

        env.step(action);
        const nextState = env.observe();
        const reward = env.reward();
        const terminated = env.terminated();
        const truncated = env.truncated();

        transitions.push({
          state,
          action,
          reward,
          nextState,
          terminated,
          truncated,
        });
        totalTransitions += 1;
        state = nextState;

        if (terminated) {
          hazardEpisodes += 1;
          break;
        }
        if (truncated) break;
      }

      agent.trainer.buffer.addEpisode(transitions);
    }

    console.log(
      `[pretrain-drone-jepa] Collected ${episodes} episodes (${totalTransitions} transitions, ${hazardEpisodes} hazard terminations). Training ${trainSteps} updates on TF.js CPU...`,
    );

    // Phase 2: Train JEPA world model + stop-gradient cost, hazard, value, policy heads
    let lastMetrics: JepaTrainMetrics | null = null;
    for (let step = 1; step <= trainSteps; step++) {
      lastMetrics = agent.trainer.trainStep(batchSize);
      if (step === 1 || step % 200 === 0 || step === trainSteps) {
        console.log(
          `  step ${step}/${trainSteps} | pred=${lastMetrics.predLoss.toFixed(4)} | cost=${lastMetrics.costLoss.toFixed(4)} | hazard=${lastMetrics.hazardLoss.toFixed(4)} | val=${lastMetrics.valueLoss.toFixed(4)} | pol=${lastMetrics.policyLoss.toFixed(4)} | std=${lastMetrics.latentStd.toFixed(3)}`,
        );
      }
    }

    // Phase 3: Export frozen bundle & quantize to Float16 binary (.jepa)
    const bundle = agent.exportBundle({
      domain: 'demo-drone-jepa',
      encoderMode: agent.topology.encoder.mode,
      paramCount: validation.metrics.paramCount,
      scenarios: scenarios.length,
      trainSteps,
      finalMetrics: lastMetrics,
    });

    const jsonBytes = new TextEncoder().encode(serializeJepaBundle(bundle)).length;
    const f16Bytes = encodeQuantizedJepaBundle(bundle, 'float16');

    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, f16Bytes);

    const elapsedSec = ((performance.now() - t0) / 1000).toFixed(1);
    console.log(
      `[pretrain-drone-jepa] Done in ${elapsedSec}s | JSON ${(jsonBytes / 1024).toFixed(1)} KB -> Float16 ${(f16Bytes.byteLength / 1024).toFixed(1)} KB | saved to ${outPath}`,
    );
  } finally {
    agent.dispose();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
