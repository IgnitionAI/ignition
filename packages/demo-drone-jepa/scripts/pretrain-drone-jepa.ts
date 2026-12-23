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
  const episodes = 500;
  const maxStepsPerEpisode = 68;
  const trainSteps = 2800;
  const batchSize = 48;

  const env = new DroneJepaEnv({ maxEpisodeSteps: maxStepsPerEpisode, seed });

  const topologyOverrides: JepaTopologyOverrides = {
    latentDim: 32,
    encoderHiddenDims: [56, 56],
    predictorHiddenDims: [48],
    horizon: 10,
    numCandidates: 20,
    cemIterations: 2,
    hazardWeight: 20,
    goalWeight: 0.55,
    valueWeight: 0.25,
    seed,
  };

  const agent = JepaAgent.fromEnv(env, topologyOverrides, {
    batchSize,
    trainHorizon: 5,
    rewardScale: 1.0,
    valueGamma: 0.85,
    hazardPosWeight: 16,
    bufferCapacity: 40_000,
    jepaLr: 1.8e-3,
    headLr: 3e-3,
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
    `[pretrain-drone-jepa] Validated ${agent.topology.encoder.mode} JEPA (obsDim=${agent.topology.encoder.obsDim}, latentDim=${agent.topology.encoder.latentDim}, horizon=${agent.topology.planner.horizon}, params=${validation.metrics.paramCount}, estPlan=${validation.metrics.estimatedLatencyMs.toFixed(2)}ms)`,
  );

  try {
    const scenarios: DroneTrainingScenario[] = [
      'open_3d',
      'storm_corridor',
      'poi_tour_storms',
      'vertical_3d',
      'all_hazards',
      'double_storm',
      'intruder_patrol',
      'all_hazards',
      'vertical_3d',
      'hover_hold',
    ];
    const rng = createRng(seed + 777);
    let totalTransitions = 0;
    let hazardEpisodes = 0;

    for (let ep = 0; ep < episodes; ep++) {
      const scenario = scenarios[ep % scenarios.length];
      env.reset(scenario);

      // Balanced behavioral mix:
      // - Safe 3D navigator with strong avoidance (clean detours & multi-POI captures)
      // - Moderate navigator (boundary transitions around storms)
      // - Deliberate reckless flyer (avoidanceWeight = 0) so hazardHead learns razor-sharp boundaries
      // - Exploratory sticky-random flyer covering all 11 symmetric actions
      const modeRoll = ep % 6;
      const isReckless = modeRoll === 2 || modeRoll === 4;
      const noiseProb = modeRoll === 5 ? 0.55 : 0.08;
      const avoidanceWeight =
        scenario === 'hover_hold' ? 1.5 : isReckless ? 0.0 : modeRoll === 3 ? 0.9 : 1.9;

      const transitions = [];
      let state = env.observe();
      let stickyAction: DroneActionIndex = 0;

      for (let t = 0; t < maxStepsPerEpisode; t++) {
        let action: DroneActionIndex;
        if (rng() < noiseProb) {
          if (rng() < 0.55) {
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

    // Targeted short hazard-probe episodes (50% exact 2-storm, 25% 1-storm, 25% all-3-hazards)
    // so hazardHead stays razor-sharp on storm-1 -> storm-2 transitions and when all 3 slots fire.
    const probeEpisodes = 90;
    let probeAdded = 0;
    for (let p = 0; p < probeEpisodes; p++) {
      env.reset('all_hazards');
      const countMode = p % 4;
      if (countMode === 0) {
        env.world.hazards[0].active = true;
        env.world.hazards[1].active = false;
        env.world.hazards[2].active = false;
      } else if (countMode === 1 || countMode === 2) {
        env.world.hazards[0].x = 0.0;
        env.world.hazards[0].y = 5.2;
        env.world.hazards[0].z = 0.5;
        env.world.hazards[0].radius = 3.4;
        env.world.hazards[0].active = true;
        env.world.hazards[1].x = -4.2;
        env.world.hazards[1].y = 5.8;
        env.world.hazards[1].z = -4.8;
        env.world.hazards[1].radius = 2.6;
        env.world.hazards[1].active = true;
        env.world.hazards[2].active = false;
      } else {
        env.world.hazards[0].active = true;
        env.world.hazards[1].active = true;
        env.world.hazards[2].active = true;
      }

      const activeHazards = env.world.hazards.filter((h) => h.active);
      const h = activeHazards[p % activeHazards.length];
      let ux = rng() * 2 - 1;
      let uy = (rng() * 2 - 1) * 0.55;
      let uz = rng() * 2 - 1;
      const uLen = Math.hypot(ux, uy, uz) || 1;
      ux /= uLen;
      uy /= uLen;
      uz /= uLen;

      const offset = h.radius + 0.65 + 2.0 + rng() * 3.0;
      const clampVal = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
      env.world.drone.x = clampVal(h.x + ux * offset, -15, 15);
      env.world.drone.y = clampVal(h.y + uy * offset, 1.8, 10.2);
      env.world.drone.z = clampVal(h.z + uz * offset, -15, 15);
      env.world.drone.vx = 0;
      env.world.drone.vy = 0;
      env.world.drone.vz = 0;
      env.world.setTarget(
        h.x - ux * (h.radius + 4.0),
        h.y - uy * (h.radius + 4.0),
        h.z - uz * (h.radius + 4.0),
        'Hazard Probe',
      );

      if (env.hazardFlag()) continue;

      const transitions = [];
      let state = env.observe();
      for (let t = 0; t < 18; t++) {
        const action = referenceDronePolicy(env.world, 0.0);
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

      if (transitions.length > 0) {
        agent.trainer.buffer.addEpisode(transitions);
        probeAdded += 1;
      }
    }

    console.log(
      `[pretrain-drone-jepa] Collected ${episodes + probeAdded} episodes (${episodes} main + ${probeAdded} hazard probes, ${totalTransitions} transitions, ${hazardEpisodes} hazard terminations). Training ${trainSteps} updates on TF.js CPU...`,
    );

    let lastMetrics: JepaTrainMetrics | null = null;
    for (let step = 1; step <= trainSteps; step++) {
      lastMetrics = agent.trainer.trainStep(batchSize);
      if (step === 1 || step % 400 === 0 || step === trainSteps) {
        console.log(
          `  step ${step}/${trainSteps} | pred=${lastMetrics.predLoss.toFixed(4)} | cost=${lastMetrics.costLoss.toFixed(4)} | hazard=${lastMetrics.hazardLoss.toFixed(4)} | val=${lastMetrics.valueLoss.toFixed(4)} | pol=${lastMetrics.policyLoss.toFixed(4)} | std=${lastMetrics.latentStd.toFixed(3)}`,
        );
      }
    }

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
