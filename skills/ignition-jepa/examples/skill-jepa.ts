import type { TrainingEnv, WorldSpec } from '@ignitionai/core';
import {
  generateJepaTopology,
  JepaAgent,
  validateJepaArchitecture,
} from '@ignitionai/jepa';
import {
  CompiledJepaRuntime,
  decodeQuantizedJepaBundle,
  encodeQuantizedJepaBundle,
  JepaMpcPlanner,
  serializeJepaBundle,
} from '@ignitionai/jepa/runtime';

export const JEPA_SKILL_SEEDS = [11, 29, 47] as const;

export const JEPA_SKILL_BUDGET = {
  episodes: 4,
  maxStepsPerEpisode: 18,
  trainSteps: 4,
  batchSize: 8,
  trainHorizon: 3,
} as const;

interface Hazard {
  x: number;
  y: number;
  radius: number;
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/**
 * Minimal deterministic 2D waypoint-and-hazard environment exposing a
 * structured `WorldSpec` (`continuous` ego slice + `entity_set` DeepSets hazards).
 */
export function createWaypointEnv(seed: number): TrainingEnv {
  const rng = createRng(seed);
  let x = 0;
  let y = 0;
  let vx = 0;
  let vy = 0;
  let steps = 0;
  const goal = { x: 0.8, y: 0.8 };
  let hazards: Hazard[] = [
    { x: 0.35, y: 0.35, radius: 0.16 },
    { x: 0.55, y: 0.25, radius: 0.14 },
  ];

  const observe = (): number[] => [
    x,
    y,
    vx,
    vy,
    hazards[0].x,
    hazards[0].y,
    hazards[0].radius,
    hazards[1].x,
    hazards[1].y,
    hazards[1].radius,
  ];

  const inHazard = (): boolean =>
    hazards.some((h) => Math.hypot(x - h.x, y - h.y) < h.radius);

  const worldSpec: WorldSpec = {
    dt: 0.1,
    planningHorizonSec: 0.4,
    actionRepeat: 1,
    stochasticity: 'low',
    inferenceBudgetMs: 8,
    actionSpace: { type: 'discrete', n: 5 },
    observations: [
      { name: 'ego', slice: [0, 4], kind: 'continuous', bounds: [-1, 1] },
      { name: 'hazards', slice: [4, 6], kind: 'entity_set', entityDim: 3, maxEntities: 2 },
    ],
    goalObservation: () => [
      goal.x,
      goal.y,
      0,
      0,
      hazards[0].x,
      hazards[0].y,
      hazards[0].radius,
      hazards[1].x,
      hazards[1].y,
      hazards[1].radius,
    ],
  };

  return {
    actions: ['idle', 'pos_x', 'neg_x', 'pos_y', 'neg_y'],
    worldSpec,
    observe,
    step(action: number | number[]): void {
      const a = typeof action === 'number' ? action : (action[0] ?? 0);
      const accel = 0.08;
      if (a === 1) vx += accel;
      else if (a === 2) vx -= accel;
      else if (a === 3) vy += accel;
      else if (a === 4) vy -= accel;
      vx *= 0.85;
      vy *= 0.85;
      x = Math.max(-1, Math.min(1, x + vx));
      y = Math.max(-1, Math.min(1, y + vy));
      steps += 1;
    },
    reward(): number {
      const dist = Math.hypot(goal.x - x, goal.y - y);
      if (inHazard()) return -2.0;
      if (dist < 0.12) return 2.0;
      return -dist;
    },
    done(): boolean {
      return inHazard() || Math.hypot(goal.x - x, goal.y - y) < 0.12 || steps >= 32;
    },
    reset(): void {
      x = (rng() - 0.5) * 0.2;
      y = (rng() - 0.5) * 0.2;
      vx = 0;
      vy = 0;
      steps = 0;
      hazards = [
        { x: 0.35 + (rng() - 0.5) * 0.1, y: 0.35 + (rng() - 0.5) * 0.1, radius: 0.16 },
        { x: 0.55 + (rng() - 0.5) * 0.1, y: 0.25 + (rng() - 0.5) * 0.1, radius: 0.14 },
      ];
    },
  };
}

export interface JepaSeedResult {
  seed: number;
  encoderMode: 'mlp' | 'structured';
  valid: boolean;
  dryRunRan: boolean;
  tensorLeakCount: number;
  finalPredLoss: number;
  finalLatentStd: number;
  jsonBytes: number;
  float16Bytes: number;
  int8Bytes: number;
  f16Action: number;
  int8Action: number;
  f16LatencyMs: number;
  relaxedHazardEnergy: number;
  strictHazardEnergy: number;
  relaxedHazardAction: number;
  strictHazardAction: number;
  maxLatentDiffF16: number;
}

export function runJepaSkillSeed(seed: number): JepaSeedResult {
  const env = createWaypointEnv(seed);
  const topology = generateJepaTopology(env, {
    latentDim: 16,
    encoderHiddenDims: [24],
    predictorHiddenDims: [24],
    horizon: 4,
    numCandidates: 12,
    cemIterations: 2,
    seed,
  });

  const report = validateJepaArchitecture(topology, { env, runDryRun: true, seed });
  if (!report.valid) {
    throw new Error(
      `[skill-jepa] Validation failed for seed ${seed}: ${report.errors.map((e) => e.message).join('; ')}`,
    );
  }

  const agent = new JepaAgent(topology, {
    batchSize: JEPA_SKILL_BUDGET.batchSize,
    trainHorizon: JEPA_SKILL_BUDGET.trainHorizon,
    seed,
  });

  try {
    const history = agent.pretrainOffline(
      env,
      {
        episodes: JEPA_SKILL_BUDGET.episodes,
        maxStepsPerEpisode: JEPA_SKILL_BUDGET.maxStepsPerEpisode,
        seed,
      },
      JEPA_SKILL_BUDGET.trainSteps,
    );
    const last = history[history.length - 1];
    const bundle = agent.exportBundle({ seed, trainSteps: history.length });

    const jsonStr = serializeJepaBundle(bundle);
    const jsonBytes = new TextEncoder().encode(jsonStr).byteLength;
    const f16Bytes = encodeQuantizedJepaBundle(bundle, 'float16');
    const int8Bytes = encodeQuantizedJepaBundle(bundle, 'int8');

    const f16Bundle = decodeQuantizedJepaBundle(f16Bytes);
    const int8Bundle = decodeQuantizedJepaBundle(int8Bytes);

    env.reset();
    const obs = env.observe();
    const goalObs = env.worldSpec?.goalObservation?.();

    // Measure Float32 vs Float16 latent parity via zero-dependency CompiledJepaRuntime
    const rtF32 = new CompiledJepaRuntime(bundle);
    const rtF16 = CompiledJepaRuntime.fromBinary(f16Bytes);
    const zF32 = rtF32.encode(obs);
    const zF16 = rtF16.encode(obs);
    let maxLatentDiffF16 = 0;
    for (let i = 0; i < zF32.length; i++) {
      const diff = Math.abs(zF32[i] - zF16[i]);
      if (diff > maxLatentDiffF16) maxLatentDiffF16 = diff;
    }

    const f16Planner = new JepaMpcPlanner(f16Bundle, { seed, goalWeight: 1.5 });
    const int8Planner = new JepaMpcPlanner(int8Bundle, { seed, goalWeight: 1.5 });
    const f16Plan = f16Planner.plan(obs, goalObs);
    const int8Plan = int8Planner.plan(obs, goalObs);

    // Runtime hazardWeight override without retraining a single weight
    const relaxedPlanner = new JepaMpcPlanner(f16Bundle, { seed, goalWeight: 1.5, hazardWeight: 0 });
    const strictPlanner = new JepaMpcPlanner(f16Bundle, { seed, goalWeight: 1.5, hazardWeight: 50 });
    const relaxedPlan = relaxedPlanner.plan(obs, goalObs);
    const strictPlan = strictPlanner.plan(obs, goalObs);

    return {
      seed,
      encoderMode: topology.encoder.mode,
      valid: report.valid,
      dryRunRan: report.metrics.dryRunRan,
      tensorLeakCount: report.metrics.tensorLeakCount ?? -1,
      finalPredLoss: last.predLoss,
      finalLatentStd: last.latentStd,
      jsonBytes,
      float16Bytes: f16Bytes.byteLength,
      int8Bytes: int8Bytes.byteLength,
      f16Action: f16Plan.action,
      int8Action: int8Plan.action,
      f16LatencyMs: f16Plan.latencyMs,
      relaxedHazardEnergy: relaxedPlan.bestEnergy,
      strictHazardEnergy: strictPlan.bestEnergy,
      relaxedHazardAction: relaxedPlan.action,
      strictHazardAction: strictPlan.action,
      maxLatentDiffF16,
    };
  } finally {
    agent.dispose();
  }
}

export function runAllJepaSkillSeeds(): JepaSeedResult[] {
  return JEPA_SKILL_SEEDS.map((seed) => runJepaSkillSeed(seed));
}
