import {
  JepaAgent,
  type JepaAgentConfig,
  type JepaBundle,
  type JepaTopologyOverrides,
  type JepaTrainMetrics,
  type ValidationReport,
} from "@ignitionai/jepa";
import {
  JepaMpcPlanner,
  encodeQuantizedJepaBundle,
  serializeJepaBundle,
} from "@ignitionai/jepa/runtime";
import { DRIVING_CONTRACT } from "./driving";
import { RacingJepaEnv, type RacingJepaEnvOptions } from "./jepa-env";
import { LearnedDriver, type DriverCheckpoint } from "./learned-driver";
import { observeDriver } from "./observations";
import { Q_PROTOCOL } from "./q-protocol";
import { RACE_PROTOCOL, RaceWorld } from "./race";
import { referenceAction } from "./reference";
import { seededRandom } from "./training";

export type BenchmarkTrackId = "alpine-park-v1" | "harbour-test-v1";

/** Uniform policy interface evaluated under identical RaceWorld rules. */
export interface BenchmarkPolicy {
  readonly name: string;
  /** Number of 60 Hz physics frames each decision is held. */
  readonly actionRepeat: number;
  /** Compute discrete action in [0, 8] for `race.drivers[id]`. */
  action(race: RaceWorld, id: number): number;
  /** Optional reset between races (e.g. MPC warm-start buffer). */
  reset?(): void;
  /** Optional resource cleanup. */
  dispose?(): void;
}

export interface PolicyRaceMetrics {
  seed: number;
  track: BenchmarkTrackId;
  test: boolean;
  traffic: boolean;
  completed: boolean;
  success: boolean;
  laps: number;
  gates: number;
  /** Fraction of the 3-lap race completed, in [0, 1]. */
  progress: number;
  finishSeconds: number | null;
  penaltySeconds: number;
  rescues: number;
  contacts: number;
  avgPlanMs: number;
  planCalls: number;
}

export interface PolicyBucketSummary {
  track: BenchmarkTrackId;
  test: boolean;
  traffic: boolean;
  races: number;
  completed: number;
  successes: number;
  meanLaps: number;
  meanProgress: number;
  meanFinishSeconds: number | null;
  meanPenaltySeconds: number;
  meanRescues: number;
  meanContacts: number;
  meanPlanMs: number;
}

export interface PolicySuiteReport {
  policyName: string;
  actionRepeat: number;
  races: PolicyRaceMetrics[];
  buckets: PolicyBucketSummary[];
}

export interface HeadToHeadCarResult {
  slot: number;
  name: string;
  actionRepeat: number;
  rank: number;
  completed: boolean;
  success: boolean;
  laps: number;
  gates: number;
  progress: number;
  finishSeconds: number | null;
  penaltySeconds: number;
  rescues: number;
  contacts: number;
  avgPlanMs: number;
  planCalls: number;
}

export interface HeadToHeadRaceReport {
  track: BenchmarkTrackId;
  test: boolean;
  seed: number | null;
  ghost: boolean;
  elapsedSeconds: number;
  standings: HeadToHeadCarResult[];
}

export interface JepaBundleSizeReport {
  rawJsonBytes: number;
  float16Bytes: number;
  int8Bytes: number;
}

export interface BenchmarkJepaTrainOptions {
  seed?: number;
  /** Action repeat matching DQN's contract (default: Q_PROTOCOL.actionRepeat = 6). */
  actionRepeat?: number;
  /** Max macro-steps per training episode (default: 240). */
  maxStepsPerEpisode?: number;
  /** Solo clean reference episodes on Alpine Park (default: 18). */
  soloReferenceEpisodes?: number;
  /** Solo noisy reference episodes on Alpine Park (default: 18). */
  soloNoisyEpisodes?: number;
  /** Solo smooth-random exploration episodes on Alpine Park (default: 8). */
  soloRandomEpisodes?: number;
  /** Traffic (4-car) clean reference episodes on Alpine Park (default: 18). */
  trafficReferenceEpisodes?: number;
  /** Traffic (4-car) noisy reference episodes on Alpine Park (default: 18). */
  trafficNoisyEpisodes?: number;
  /** Traffic (4-car) smooth-random exploration episodes on Alpine Park (default: 8). */
  trafficRandomEpisodes?: number;
  /** Offline gradient updates before online MPC refinement (default: 1600). */
  offlineTrainSteps?: number;
  /** Online MPC collection episodes (split solo + traffic, default: 12). */
  onlineEpisodes?: number;
  /** Max macro-steps per online episode (default: 180). */
  onlineMaxSteps?: number;
  /** Online refinement gradient updates (default: 400). */
  onlineTrainSteps?: number;
  /** Optional extra overrides for RacingJepaEnv. */
  envOptions?: Partial<RacingJepaEnvOptions>;
  /** Optional topology overrides for JepaAgent.fromEnv. */
  topologyOverrides?: JepaTopologyOverrides;
  /** Optional agent/trainer config overrides for JepaAgent.fromEnv. */
  agentConfig?: JepaAgentConfig;
  /** Optional progress log callback. */
  onLog?: (message: string) => void;
}

export interface BenchmarkJepaTrainResult {
  bundle: JepaBundle;
  validationReport: ValidationReport;
  bundleSizes: JepaBundleSizeReport;
  totalTransitions: number;
  totalUpdates: number;
  trainingSeconds: number;
  initialMetrics: JepaTrainMetrics | null;
  finalMetrics: JepaTrainMetrics | null;
}

/** Fast preset for CI unit tests (< 5s). */
export const FAST_BENCHMARK_JEPA_PRESET: Readonly<BenchmarkJepaTrainOptions> = Object.freeze({
  seed: 42,
  actionRepeat: Q_PROTOCOL.actionRepeat,
  maxStepsPerEpisode: 40,
  soloReferenceEpisodes: 2,
  soloNoisyEpisodes: 1,
  soloRandomEpisodes: 1,
  trafficReferenceEpisodes: 2,
  trafficNoisyEpisodes: 1,
  trafficRandomEpisodes: 0,
  offlineTrainSteps: 16,
  onlineEpisodes: 1,
  onlineMaxSteps: 20,
  onlineTrainSteps: 4,
});

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function trackIdFor(test: boolean): BenchmarkTrackId {
  return test ? "harbour-test-v1" : "alpine-park-v1";
}

function computeRaceProgress(completed: boolean, gates: number): number {
  if (completed) return 1;
  const totalGates = RACE_PROTOCOL.laps * RACE_PROTOCOL.checkpoints;
  return Math.max(0, Math.min(1, gates / totalGates));
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** Wraps a trained DQN / Double-DQN / Imitation checkpoint as a BenchmarkPolicy. */
export function createLearnedBenchmarkPolicy(
  name: string,
  checkpoint: DriverCheckpoint,
): BenchmarkPolicy {
  const driver = LearnedDriver.fromCheckpoint(checkpoint);
  return {
    name,
    actionRepeat: driver.decisionInterval,
    action(race: RaceWorld, id: number): number {
      return driver.action(observeDriver(race, id));
    },
    dispose(): void {
      driver.dispose();
    },
  };
}

/** Wraps a serialized JepaBundle in JepaMpcPlanner as a BenchmarkPolicy. */
export function createJepaBenchmarkPolicy(
  name: string,
  bundle: JepaBundle,
  options: {
    actionRepeat?: number;
    seed?: number;
    horizon?: number;
    numCandidates?: number;
    cemIterations?: number;
    hazardWeight?: number;
    valueWeight?: number;
    policyPriorFraction?: number;
  } = {},
): BenchmarkPolicy {
  const actionRepeat = Math.max(
    1,
    options.actionRepeat ?? bundle.topology.predictor.actionRepeat ?? Q_PROTOCOL.actionRepeat,
  );
  const planner = new JepaMpcPlanner(bundle, options);
  return {
    name,
    actionRepeat,
    action(race: RaceWorld, id: number): number {
      return planner.plan(observeDriver(race, id)).action;
    },
    reset(): void {
      planner.reset();
    },
    dispose(): void {
      planner.dispose();
    },
  };
}

/** Wraps the rule-based reference controller as a BenchmarkPolicy. */
export function createReferenceBenchmarkPolicy(name = "Reference"): BenchmarkPolicy {
  return {
    name,
    actionRepeat: 1,
    action(race: RaceWorld, id: number): number {
      return referenceAction(race.drivers[id].world);
    },
  };
}

/** Measures raw JSON, Float16, and Int8 serialized sizes of a JepaBundle. */
export function measureJepaBundleSizes(bundle: JepaBundle): JepaBundleSizeReport {
  const encoder = new TextEncoder();
  const rawJsonBytes = encoder.encode(serializeJepaBundle(bundle)).byteLength;
  const float16Bytes = encodeQuantizedJepaBundle(bundle, "float16").byteLength;
  const int8Bytes = encodeQuantizedJepaBundle(bundle, "int8").byteLength;
  return { rawJsonBytes, float16Bytes, int8Bytes };
}

/**
 * Evaluates a single policy in a standard RaceWorld (3 laps, solo or 4-car traffic)
 * under the exact same rules and perturbation seed as `evaluateDriver`.
 */
export function evaluatePolicyRace(
  policy: BenchmarkPolicy,
  options: {
    seed: number;
    test?: boolean;
    traffic?: boolean;
    maxTicks?: number;
  },
): PolicyRaceMetrics {
  const test = options.test ?? false;
  const traffic = options.traffic ?? false;
  const maxTicks = options.maxTicks ?? RACE_PROTOCOL.maxTicks;

  policy.reset?.();
  const race = new RaceWorld({ count: traffic ? 4 : 1, test, countdown: 0, ghost: false });
  const random = seededRandom(options.seed);
  race.drivers[0].world.car.angle += (random() - 0.5) * 0.06;

  let ticks = 0;
  let cachedAction = 4;
  let planCalls = 0;
  let totalPlanMs = 0;

  while (!race.finished && race.drivers[0].finishSeconds === null && ticks < maxTicks) {
    if (ticks % policy.actionRepeat === 0) {
      const t0 = nowMs();
      cachedAction = policy.action(race, 0);
      totalPlanMs += nowMs() - t0;
      planCalls++;
    }
    const actions = race.drivers.map((d, i) =>
      i === 0 ? cachedAction : referenceAction(d.world),
    );
    race.step(actions);
    ticks++;
  }

  const d = race.drivers[0];
  const completed = d.finishSeconds !== null;
  return {
    seed: options.seed,
    track: trackIdFor(test),
    test,
    traffic,
    completed,
    success: completed && d.rescues === 0 && d.penaltySeconds <= 10,
    laps: d.laps,
    gates: d.gates,
    progress: computeRaceProgress(completed, d.gates),
    finishSeconds: d.finishSeconds,
    penaltySeconds: d.penaltySeconds,
    rescues: d.rescues,
    contacts: d.collisions,
    avgPlanMs: planCalls > 0 ? totalPlanMs / planCalls : 0,
    planCalls,
  };
}

/**
 * Evaluates a policy across `seeds x 2 tracks (Alpine Park & Harbour) x 2 modes (solo & traffic)`.
 */
export function evaluatePolicySuite(
  policy: BenchmarkPolicy,
  options: {
    seeds?: readonly number[];
    maxTicks?: number;
  } = {},
): PolicySuiteReport {
  const seeds = options.seeds ?? Q_PROTOCOL.evaluationSeeds;
  const races: PolicyRaceMetrics[] = [];
  const buckets: PolicyBucketSummary[] = [];

  const configs: Array<{ test: boolean; traffic: boolean }> = [
    { test: false, traffic: false },
    { test: false, traffic: true },
    { test: true, traffic: false },
    { test: true, traffic: true },
  ];

  for (const cfg of configs) {
    const bucketRaces: PolicyRaceMetrics[] = [];
    for (const seed of seeds) {
      const m = evaluatePolicyRace(policy, {
        seed,
        test: cfg.test,
        traffic: cfg.traffic,
        maxTicks: options.maxTicks,
      });
      races.push(m);
      bucketRaces.push(m);
    }

    const n = bucketRaces.length;
    const finished = bucketRaces.filter((r) => r.finishSeconds !== null);
    buckets.push({
      track: trackIdFor(cfg.test),
      test: cfg.test,
      traffic: cfg.traffic,
      races: n,
      completed: finished.length,
      successes: bucketRaces.filter((r) => r.success).length,
      meanLaps: n > 0 ? bucketRaces.reduce((s, r) => s + r.laps, 0) / n : 0,
      meanProgress: n > 0 ? bucketRaces.reduce((s, r) => s + r.progress, 0) / n : 0,
      meanFinishSeconds:
        finished.length > 0
          ? finished.reduce((s, r) => s + (r.finishSeconds ?? 0), 0) / finished.length
          : null,
      meanPenaltySeconds: n > 0 ? bucketRaces.reduce((s, r) => s + r.penaltySeconds, 0) / n : 0,
      meanRescues: n > 0 ? bucketRaces.reduce((s, r) => s + r.rescues, 0) / n : 0,
      meanContacts: n > 0 ? bucketRaces.reduce((s, r) => s + r.contacts, 0) / n : 0,
      meanPlanMs: n > 0 ? bucketRaces.reduce((s, r) => s + r.avgPlanMs, 0) / n : 0,
    });
  }

  return {
    policyName: policy.name,
    actionRepeat: policy.actionRepeat,
    races,
    buckets,
  };
}

/**
 * Direct 4-car head-to-head race on the exact same RaceWorld clock.
 * Car 0..3 are driven simultaneously by `policies[0..3]` respecting each policy's `actionRepeat`.
 */
export function runHeadToHeadRace(
  policies: readonly BenchmarkPolicy[],
  options: {
    test?: boolean;
    seed?: number | null;
    ghost?: boolean;
    maxTicks?: number;
  } = {},
): HeadToHeadRaceReport {
  if (policies.length < 2 || policies.length > 4) {
    throw new Error("Head-to-head race requires 2–4 policies");
  }
  const test = options.test ?? false;
  const ghost = options.ghost ?? false;
  const maxTicks = options.maxTicks ?? RACE_PROTOCOL.maxTicks;
  const seed = options.seed ?? null;

  for (const p of policies) {
    p.reset?.();
  }

  const race = new RaceWorld({ count: policies.length, test, countdown: 0, ghost });
  if (seed !== null) {
    const random = seededRandom(seed);
    for (const d of race.drivers) {
      d.world.car.angle += (random() - 0.5) * 0.06;
    }
  }

  const cachedActions = policies.map(() => 4);
  const planCalls = policies.map(() => 0);
  const totalPlanMs = policies.map(() => 0);

  let ticks = 0;
  while (!race.finished && ticks < maxTicks) {
    for (let i = 0; i < policies.length; i++) {
      if (race.drivers[i].finishSeconds !== null) continue;
      const p = policies[i];
      if (ticks % p.actionRepeat === 0) {
        const t0 = nowMs();
        cachedActions[i] = p.action(race, i);
        totalPlanMs[i] += nowMs() - t0;
        planCalls[i]++;
      }
    }
    race.step(cachedActions);
    ticks++;
  }

  const standings: HeadToHeadCarResult[] = race.standings.map((d, idx) => {
    const slot = d.id;
    const completed = d.finishSeconds !== null;
    return {
      slot,
      name: policies[slot].name,
      actionRepeat: policies[slot].actionRepeat,
      rank: idx + 1,
      completed,
      success: completed && d.rescues === 0 && d.penaltySeconds <= 10,
      laps: d.laps,
      gates: d.gates,
      progress: computeRaceProgress(completed, d.gates),
      finishSeconds: d.finishSeconds,
      penaltySeconds: d.penaltySeconds,
      rescues: d.rescues,
      contacts: d.collisions,
      avgPlanMs: planCalls[slot] > 0 ? totalPlanMs[slot] / planCalls[slot] : 0,
      planCalls: planCalls[slot],
    };
  });

  return {
    track: trackIdFor(test),
    test,
    seed,
    ghost,
    elapsedSeconds: race.elapsedTicks * DRIVING_CONTRACT.dt,
    standings,
  };
}

/**
 * Trains Ignition JEPA+ (TD-MPC) on Alpine Park (`testTrack: false`) across a solo + traffic
 * curriculum matching DQN's `actionRepeat: 6`, using reference + noisy exploration + online MPC
 * refinement. Never trains on the held-out Harbour test track.
 */
export async function trainBenchmarkJepaPilot(
  options: BenchmarkJepaTrainOptions = {},
): Promise<BenchmarkJepaTrainResult> {
  const tStart = nowMs();
  const seed = options.seed ?? 42;
  const rng = createRng(seed + 9001);
  const actionRepeat = options.actionRepeat ?? Q_PROTOCOL.actionRepeat;
  const maxSteps = options.maxStepsPerEpisode ?? 240;

  const soloRef = options.soloReferenceEpisodes ?? 18;
  const soloNoisy = options.soloNoisyEpisodes ?? 18;
  const soloRand = options.soloRandomEpisodes ?? 8;
  const trafficRef = options.trafficReferenceEpisodes ?? 18;
  const trafficNoisy = options.trafficNoisyEpisodes ?? 18;
  const trafficRand = options.trafficRandomEpisodes ?? 8;
  const offlineTrainSteps = options.offlineTrainSteps ?? 1600;
  const onlineEpisodes = options.onlineEpisodes ?? 12;
  const onlineMaxSteps = options.onlineMaxSteps ?? 180;
  const onlineTrainSteps = options.onlineTrainSteps ?? 400;

  const soloEnv = new RacingJepaEnv({
    carCount: 1,
    testTrack: false,
    actionRepeat,
    maxSteps,
    terminateOnHazard: true,
    randomizeStart: true,
    seed,
    ...options.envOptions,
  });

  const trafficEnv = new RacingJepaEnv({
    carCount: 4,
    testTrack: false,
    actionRepeat,
    maxSteps,
    terminateOnHazard: true,
    randomizeStart: true,
    seed: seed + 100,
    ...options.envOptions,
  });

  const agent = JepaAgent.fromEnv(
    trafficEnv,
    {
      hazardWeight: 8.0,
      seed,
      ...options.topologyOverrides,
    },
    {
      batchSize: 64,
      bufferCapacity: 30000,
      jepaLr: 2e-3,
      headLr: 5e-3,
      rewardScale: 3.0,
      explorationNoise: 0.12,
      seed,
      ...options.agentConfig,
    },
  );

  try {
    const validationReport = agent.trainer.validationReport;
    if (!validationReport) {
      throw new Error("[trainBenchmarkJepaPilot] Missing topology validationReport");
    }

    const collectNoisy = (env: RacingJepaEnv, episodes: number, epSeed: number) => {
      if (episodes <= 0) return;
      let stickyAction = 4;
      let holdLeft = 0;
      agent.trainer.collectOffline(env, {
        episodes,
        maxStepsPerEpisode: maxSteps,
        seed: epSeed,
        policy: (_obs: number[], step: number) => {
          if (step === 0) holdLeft = 0;
          if (holdLeft > 0) {
            holdLeft--;
            return stickyAction;
          }
          if (rng() < 0.25) {
            stickyAction = Math.floor(rng() * DRIVING_CONTRACT.actionCount);
            holdLeft = 1 + Math.floor(rng() * 2);
            return stickyAction;
          }
          return env.getReferenceAction();
        },
      });
    };

    // Phase 1: Solo curriculum on Alpine Park
    if (soloRef > 0) {
      agent.trainer.collectOffline(soloEnv, {
        episodes: soloRef,
        maxStepsPerEpisode: maxSteps,
        seed: seed + 1,
        policy: () => soloEnv.getReferenceAction(),
      });
    }
    collectNoisy(soloEnv, soloNoisy, seed + 2);
    if (soloRand > 0) {
      agent.trainer.collectOffline(soloEnv, {
        episodes: soloRand,
        maxStepsPerEpisode: maxSteps,
        actionStickyProb: 0.7,
        seed: seed + 3,
      });
    }

    // Phase 2: 4-car Traffic curriculum on Alpine Park
    if (trafficRef > 0) {
      agent.trainer.collectOffline(trafficEnv, {
        episodes: trafficRef,
        maxStepsPerEpisode: maxSteps,
        seed: seed + 4,
        policy: () => trafficEnv.getReferenceAction(),
      });
    }
    collectNoisy(trafficEnv, trafficNoisy, seed + 5);
    if (trafficRand > 0) {
      agent.trainer.collectOffline(trafficEnv, {
        episodes: trafficRand,
        maxStepsPerEpisode: maxSteps,
        actionStickyProb: 0.7,
        seed: seed + 6,
      });
    }

    options.onLog?.(
      `[JEPA+] Collected ${agent.trainer.buffer.size()} offline transitions (solo + traffic). Training ${offlineTrainSteps} steps...`,
    );

    const history: JepaTrainMetrics[] = [];
    if (offlineTrainSteps > 0) {
      const chunk = 200;
      for (let done = 0; done < offlineTrainSteps; done += chunk) {
        const batch = Math.min(chunk, offlineTrainSteps - done);
        const h = agent.trainer.trainOffline(batch);
        history.push(...h);
        const last = h[h.length - 1];
        options.onLog?.(
          `[JEPA+] Offline step ${history.length}/${offlineTrainSteps}: pred=${last?.predLoss.toFixed(4)} cost=${last?.costLoss.toFixed(4)} hazard=${last?.hazardLoss.toFixed(4)} val=${last?.valueLoss.toFixed(4)} pi=${last?.policyLoss.toFixed(4)} std=${last?.latentStd.toFixed(3)}`,
        );
      }
    }

    agent.syncPlanner();

    // Phase 3: Online MPC-guided collection + refinement (alternating solo & traffic)
    if (onlineEpisodes > 0) {
      for (let ep = 0; ep < onlineEpisodes; ep++) {
        const env = ep % 2 === 0 ? soloEnv : trafficEnv;
        env.reset();
        agent.reset();
        let state = env.observe();
        for (let t = 0; t < onlineMaxSteps; t++) {
          const action = await agent.getAction(state, false);
          env.step(action);
          const nextState = env.observe();
          const reward = env.reward();
          const terminated = env.terminated();
          const truncated = env.truncated();
          agent.remember({ state, action, reward, nextState, terminated, truncated });
          state = nextState;
          if (terminated || truncated) break;
        }
      }
      if (onlineTrainSteps > 0) {
        const h = agent.trainer.trainOffline(onlineTrainSteps);
        history.push(...h);
        const last = h[h.length - 1];
        options.onLog?.(
          `[JEPA+] Online refinement (${onlineTrainSteps} steps, buf=${agent.trainer.buffer.size()}): pred=${last?.predLoss.toFixed(4)} cost=${last?.costLoss.toFixed(4)} hazard=${last?.hazardLoss.toFixed(4)} val=${last?.valueLoss.toFixed(4)} pi=${last?.policyLoss.toFixed(4)} std=${last?.latentStd.toFixed(3)}`,
        );
      }
    }

    const bundle = agent.exportBundle({
      pilot: "demo-car-circuit-jepa-tdmpc-bench-v1",
      seed,
      actionRepeat,
    });
    const bundleSizes = measureJepaBundleSizes(bundle);
    const trainingSeconds = (nowMs() - tStart) / 1000;

    return {
      bundle,
      validationReport,
      bundleSizes,
      totalTransitions: agent.trainer.buffer.size(),
      totalUpdates: history.length,
      trainingSeconds,
      initialMetrics: history[0] ?? null,
      finalMetrics: history[history.length - 1] ?? null,
    };
  } finally {
    agent.dispose();
  }
}
