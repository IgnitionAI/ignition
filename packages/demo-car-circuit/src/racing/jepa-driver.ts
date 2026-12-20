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
  type PlanResult,
} from "@ignitionai/jepa/runtime";
import { DRIVING_CONTRACT } from "./driving";
import { observeDriver } from "./observations";
import type { RaceWorld } from "./race";
import { RacingJepaEnv, type RacingJepaEnvOptions } from "./jepa-env";

export type JepaTrainPhase =
  | "validating"
  | "collecting"
  | "training"
  | "online"
  | "exporting"
  | "done";

export interface JepaTrainProgress {
  phase: JepaTrainPhase;
  step: number;
  totalSteps: number;
  predLoss: number | null;
  latentStd: number | null;
  costLoss: number | null;
  hazardLoss: number | null;
  transitions: number;
  validationPassed: boolean;
  encoderMode: string;
  bundleSizeBytes?: number;
}

export interface TrainRacingJepaPilotOptions {
  envOptions?: RacingJepaEnvOptions;
  topologyOverrides?: JepaTopologyOverrides;
  agentConfig?: JepaAgentConfig;
  /** Number of clean reference-driver episodes in Phase 1 (default: 12) */
  referenceEpisodes?: number;
  /** Number of noisy reference-driver episodes in Phase 1 (default: 12) */
  noisyReferenceEpisodes?: number;
  /** Number of smooth-random exploration episodes in Phase 1 (default: 6) */
  randomExplorationEpisodes?: number;
  /** Max macro-steps per offline episode (default: 180) */
  maxStepsPerEpisode?: number;
  /** Offline gradient updates in Phase 1 (default: 220) */
  offlineTrainSteps?: number;
  /** Optional Phase 2 online MPC collection episodes (default: 2) */
  onlineEpisodes?: number;
  /** Max macro-steps per Phase 2 online episode (default: 90) */
  onlineMaxSteps?: number;
  /** Optional Phase 2 gradient updates after online MPC collection (default: 40) */
  onlineTrainSteps?: number;
  /** Deterministic RNG seed (default: 42) */
  seed?: number;
  /** Optional progress callback for live browser UI updates */
  onProgress?: (progress: JepaTrainProgress) => void;
  /** Optional AbortSignal to cancel training cleanly between chunks */
  signal?: AbortSignal;
  /** Yield to the event loop every N training steps (default: 8 when onProgress is set, 0 otherwise) */
  yieldEverySteps?: number;
}

/** Lightweight preset tuned for responsive interactive training inside the browser. */
export const BROWSER_JEPA_PRESET: Readonly<TrainRacingJepaPilotOptions> = Object.freeze({
  referenceEpisodes: 6,
  noisyReferenceEpisodes: 6,
  randomExplorationEpisodes: 4,
  maxStepsPerEpisode: 120,
  offlineTrainSteps: 96,
  onlineEpisodes: 1,
  onlineMaxSteps: 60,
  onlineTrainSteps: 24,
  yieldEverySteps: 6,
});

export interface RacingJepaPilotMetrics {
  history: JepaTrainMetrics[];
  initialPredLoss: number;
  finalPredLoss: number;
  finalVicregLoss: number;
  finalCostLoss: number;
  finalHazardLoss: number;
  finalLatentStd: number;
  totalTransitions: number;
  bundleSizeBytes: number;
}

export interface TrainRacingJepaPilotResult {
  bundle: JepaBundle;
  metrics: RacingJepaPilotMetrics;
  validationReport: ValidationReport;
}

export interface JepaDriverOptions {
  /** Override actionRepeat frame caching (defaults to bundle.topology.predictor.actionRepeat) */
  actionRepeat?: number;
  /** Optional deterministic planner seed */
  seed?: number;
  /** Optional planner horizon override */
  horizon?: number;
  /** Optional planner candidate count override */
  numCandidates?: number;
  /** Optional planner CEM iterations override */
  cemIterations?: number;
  /** Optional planner hazard weight override */
  hazardWeight?: number;
}

export interface JepaDriverTelemetry {
  planCalls: number;
  avgPlanMs: number;
  maxPlanMs: number;
  actionRepeat: number;
  encoderMode: string;
  lastPlan: PlanResult | null;
}

export interface JepaRaceDriver {
  /** Race-ready driver function: returns discrete action in [0, 8]. */
  action(race: RaceWorld, id: number): number;
  /** Planning latency and call count telemetry. */
  getTelemetry(): JepaDriverTelemetry;
  /** Reset cached action and planner warm-start state between races. */
  reset(): void;
  /** Release planner state. */
  dispose(): void;
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
}

/**
 * Trains a multi-car JEPA racing pilot end-to-end:
 * 1. Auto-generates & validates the structured JEPA topology via JepaAgent.fromEnv(env).
 * 2. Collects Phase 1 offline trajectories mixing clean reference driving, noisy reference
 *    driving, and smooth exploration so both racing lines and off-track/collision hazards
 *    are well-represented.
 * 3. Runs offline world-model + stop-gradient energy head training.
 * 4. Optionally runs a brief Phase 2 online MPC collection + refinement pass.
 * 5. Exports a zero-dependency JepaBundle and disposes TF.js training resources.
 */
export async function trainRacingJepaPilot(
  options: TrainRacingJepaPilotOptions = {},
): Promise<TrainRacingJepaPilotResult> {
  const seed = options.seed ?? 42;
  const rng = createRng(seed + 1337);
  const { onProgress, signal } = options;
  const yieldEvery =
    options.yieldEverySteps ?? (onProgress ? 8 : 0);

  throwIfAborted(signal);

  const env = new RacingJepaEnv({
    carCount: 4,
    actionRepeat: 3,
    maxSteps: options.maxStepsPerEpisode ?? 180,
    terminateOnHazard: true,
    randomizeStart: true,
    seed,
    ...options.envOptions,
  });

  const agent = JepaAgent.fromEnv(
    env,
    {
      hazardWeight: 8.0,
      seed,
      ...options.topologyOverrides,
    },
    {
      batchSize: 32,
      jepaLr: 3e-3,
      headLr: 8e-3,
      rewardScale: 3.0,
      explorationNoise: 0.12,
      seed,
      ...options.agentConfig,
    },
  );

  try {
    const validationReport = agent.trainer.validationReport;
    if (!validationReport) {
      throw new Error("[trainRacingJepaPilot] Expected topology validationReport from JepaAgent");
    }

    const maxSteps = options.maxStepsPerEpisode ?? 180;
    const referenceEpisodes = options.referenceEpisodes ?? 12;
    const noisyReferenceEpisodes = options.noisyReferenceEpisodes ?? 12;
    const randomExplorationEpisodes = options.randomExplorationEpisodes ?? 6;
    const offlineTrainSteps = options.offlineTrainSteps ?? 220;
    const onlineEpisodes = options.onlineEpisodes ?? 2;
    const onlineMaxSteps = options.onlineMaxSteps ?? 90;
    const onlineTrainSteps = options.onlineTrainSteps ?? 40;
    const totalSteps =
      offlineTrainSteps + (onlineEpisodes > 0 ? onlineTrainSteps : 0);
    const encoderMode = agent.topology.encoder.mode;

    const emit = (
      phase: JepaTrainPhase,
      step: number,
      latest?: JepaTrainMetrics,
      bundleSizeBytes?: number,
    ) => {
      onProgress?.({
        phase,
        step,
        totalSteps,
        predLoss: latest?.predLoss ?? null,
        latentStd: latest?.latentStd ?? null,
        costLoss: latest?.costLoss ?? null,
        hazardLoss: latest?.hazardLoss ?? null,
        transitions: agent.trainer.buffer.size(),
        validationPassed: validationReport.valid,
        encoderMode,
        ...(bundleSizeBytes !== undefined ? { bundleSizeBytes } : {}),
      });
    };

    emit("validating", 0);
    if (yieldEvery > 0) await yieldToEventLoop();
    throwIfAborted(signal);

    // Phase 1a: clean reference trajectories (good cornering, speed, traffic)
    if (referenceEpisodes > 0) {
      agent.trainer.collectOffline(env, {
        episodes: referenceEpisodes,
        maxStepsPerEpisode: maxSteps,
        seed: seed + 1,
        policy: () => env.getReferenceAction(),
      });
      emit("collecting", 0);
      if (yieldEvery > 0) await yieldToEventLoop();
      throwIfAborted(signal);
    }

    // Phase 1b: noisy reference trajectories (near-boundary recoveries + barrier/off-track hazards)
    if (noisyReferenceEpisodes > 0) {
      let stickyNoiseAction = 4;
      let noiseHoldLeft = 0;
      agent.trainer.collectOffline(env, {
        episodes: noisyReferenceEpisodes,
        maxStepsPerEpisode: maxSteps,
        seed: seed + 2,
        policy: (_obs: number[], step: number) => {
          if (step === 0) noiseHoldLeft = 0;
          if (noiseHoldLeft > 0) {
            noiseHoldLeft--;
            return stickyNoiseAction;
          }
          if (rng() < 0.28) {
            stickyNoiseAction = Math.floor(rng() * DRIVING_CONTRACT.actionCount);
            noiseHoldLeft = 1 + Math.floor(rng() * 3);
            return stickyNoiseAction;
          }
          return env.getReferenceAction();
        },
      });
      emit("collecting", 0);
      if (yieldEvery > 0) await yieldToEventLoop();
      throwIfAborted(signal);
    }

    // Phase 1c: smooth random exploration (broad state-action coverage + collisions)
    if (randomExplorationEpisodes > 0) {
      agent.trainer.collectOffline(env, {
        episodes: randomExplorationEpisodes,
        maxStepsPerEpisode: maxSteps,
        actionStickyProb: 0.75,
        seed: seed + 3,
      });
      emit("collecting", 0);
      if (yieldEvery > 0) await yieldToEventLoop();
      throwIfAborted(signal);
    }

    const history: JepaTrainMetrics[] = [];
    const runTrainChunks = async (
      steps: number,
      phase: JepaTrainPhase,
    ) => {
      if (steps <= 0) return;
      const chunk = yieldEvery > 0 ? yieldEvery : steps;
      let done = 0;
      while (done < steps) {
        throwIfAborted(signal);
        const batch = Math.min(chunk, steps - done);
        const chunkHistory = agent.trainer.trainOffline(batch);
        history.push(...chunkHistory);
        done += batch;
        emit(phase, history.length, history[history.length - 1]);
        if (yieldEvery > 0) await yieldToEventLoop();
      }
    };

    await runTrainChunks(offlineTrainSteps, "training");
    agent.syncPlanner();

    // Phase 2: brief online MPC-guided collection + refinement
    if (onlineEpisodes > 0) {
      for (let ep = 0; ep < onlineEpisodes; ep++) {
        throwIfAborted(signal);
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
        emit("online", history.length, history[history.length - 1]);
        if (yieldEvery > 0) await yieldToEventLoop();
      }
      if (onlineTrainSteps > 0) {
        await runTrainChunks(onlineTrainSteps, "online");
      }
    }

    throwIfAborted(signal);
    emit("exporting", history.length, history[history.length - 1]);

    const first = history[0];
    const last = history[history.length - 1];
    const bundle = agent.exportBundle({
      pilot: "demo-car-circuit-jepa-v1",
      seed,
    });
    const bundleSizeBytes = new TextEncoder().encode(JSON.stringify(bundle)).byteLength;

    emit("done", history.length, last, bundleSizeBytes);

    return {
      bundle,
      validationReport,
      metrics: {
        history,
        initialPredLoss: first?.predLoss ?? 0,
        finalPredLoss: last?.predLoss ?? 0,
        finalVicregLoss: last?.vicregLoss ?? 0,
        finalCostLoss: last?.costLoss ?? 0,
        finalHazardLoss: last?.hazardLoss ?? 0,
        finalLatentStd: last?.latentStd ?? 0,
        totalTransitions: agent.trainer.buffer.size(),
        bundleSizeBytes,
      },
    };
  } finally {
    agent.dispose();
  }
}

/**
 * Wraps a serialized JepaBundle in a zero-dependency JepaMpcPlanner (@ignitionai/jepa/runtime)
 * with actionRepeat caching, returning a race-ready driver `(race, id) => action` + telemetry.
 */
export function createJepaRaceDriver(
  bundle: JepaBundle,
  options: JepaDriverOptions = {},
): JepaRaceDriver {
  const actionRepeat = Math.max(
    1,
    options.actionRepeat ?? bundle.topology.predictor.actionRepeat ?? 1,
  );
  const encoderMode = bundle.topology.encoder.mode;
  const planner = new JepaMpcPlanner(bundle, {
    ...(options.seed !== undefined ? { seed: options.seed } : {}),
    ...(options.horizon !== undefined ? { horizon: options.horizon } : {}),
    ...(options.numCandidates !== undefined ? { numCandidates: options.numCandidates } : {}),
    ...(options.cemIterations !== undefined ? { cemIterations: options.cemIterations } : {}),
    ...(options.hazardWeight !== undefined ? { hazardWeight: options.hazardWeight } : {}),
  });

  let callCount = 0;
  let cachedAction = 7; // accelerate straight fallback before first plan
  let planCalls = 0;
  let totalPlanMs = 0;
  let maxPlanMs = 0;
  let lastPlan: PlanResult | null = null;

  return {
    action(race: RaceWorld, id: number): number {
      if (callCount % actionRepeat === 0 || lastPlan === null) {
        const obs = observeDriver(race, id);
        const result = planner.plan(obs);
        cachedAction = result.action;
        lastPlan = result;
        planCalls++;
        totalPlanMs += result.latencyMs;
        if (result.latencyMs > maxPlanMs) {
          maxPlanMs = result.latencyMs;
        }
      }
      callCount++;
      return cachedAction;
    },

    getTelemetry(): JepaDriverTelemetry {
      return {
        planCalls,
        avgPlanMs: planCalls > 0 ? totalPlanMs / planCalls : 0,
        maxPlanMs,
        actionRepeat,
        encoderMode,
        lastPlan,
      };
    },

    reset(): void {
      callCount = 0;
      cachedAction = 7;
      planCalls = 0;
      totalPlanMs = 0;
      maxPlanMs = 0;
      lastPlan = null;
      planner.reset();
    },

    dispose(): void {
      planner.dispose();
    },
  };
}
