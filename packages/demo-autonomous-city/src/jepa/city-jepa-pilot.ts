import {
  JepaAgent,
  validateJepaArchitecture,
  type JepaBundle,
  type JepaTopologyOverrides,
  type JepaTrainMetrics,
  type ValidationReport,
} from '@ignitionai/jepa';
import {
  CompiledJepaRuntime,
  JepaMpcPlanner,
  serializeJepaBundle,
} from '@ignitionai/jepa/runtime';
import { isInsideAnyBuilding, projectToRoad } from '../city/map.js';
import {
  normalizeAngle,
  type CityActionIndex,
  type CitySimulation,
  type CitySnapshot,
} from '../city/simulation.js';
import {
  buildCityGoalObservation,
  CITY_ACTION_REPEAT,
  CITY_DT,
  CityJepaEnv,
  detectHazardAlert,
  encodeCityObservation,
  referenceCityPolicy,
  resolveActiveTarget,
  rolloutCandidateArcs,
  type ArcPoint,
  type CitySimLike,
  type TrainingScenario,
} from './city-jepa-env.js';

export type DrivingProfile = 'comfort' | 'dynamic';

export interface ProfileParams {
  hazardWeight: number;
  goalWeight: number;
  valueWeight: number;
  safetyMarginScale: number;
}

export const DRIVING_PROFILES: Record<DrivingProfile, ProfileParams> = {
  comfort: {
    hazardWeight: 28,
    goalWeight: 1.4,
    valueWeight: 1.0,
    safetyMarginScale: 1.25,
  },
  dynamic: {
    hazardWeight: 8,
    goalWeight: 2.0,
    valueWeight: 1.2,
    safetyMarginScale: 0.9,
  },
};

export interface CityJepaTrainProgress {
  phase: 'validating' | 'collecting' | 'training' | 'exporting' | 'done';
  progress: number; // 0..1
  step: number;
  totalSteps: number;
  message: string;
  metrics?: JepaTrainMetrics;
}

export interface TrainCityJepaOptions {
  /** Number of offline episodes to collect across all 8 urban & Auto-Park scenarios (default: 24) */
  episodes?: number;
  /** Max macro-steps per episode during collection (default: 40) */
  maxStepsPerEpisode?: number;
  /** Number of JEPA gradient updates (default: 56) */
  trainSteps?: number;
  /** Batch size for TF.js training (default: 24) */
  batchSize?: number;
  /** Deterministic PRNG seed (default: 42) */
  seed?: number;
  /** Optional topology overrides */
  topologyOverrides?: JepaTopologyOverrides;
  /** Progress callback for non-blocking UI boot overlay */
  onProgress?: (progress: CityJepaTrainProgress) => void;
  /** AbortSignal to cancel in-browser training cleanly */
  signal?: AbortSignal;
}

export interface TrainCityJepaResult {
  bundle: JepaBundle;
  metrics: JepaTrainMetrics;
  history: JepaTrainMetrics[];
  validationReport: ValidationReport;
  bundleBytes: number;
}

export interface CityPlanDecision {
  action: CityActionIndex;
  bestEnergy: number;
  selectedArc: ArcPoint[];
  rejectedArcs: ArcPoint[][];
  latencyMs: number;
  hazardAlert: string | null;
}

export interface CityJepaTelemetry {
  encoderMode: 'structured' | 'mlp';
  profile: DrivingProfile;
  hazardWeight: number;
  avgPlanMs: number;
  lastPlanMs: number;
  decisionsCount: number;
  retrainedCount: number;
  bundleKb: number;
  paramCount: number;
  horizon: number;
}

export interface CityJepaDriverOptions {
  initialProfile?: DrivingProfile;
  seed?: number;
}

export interface CityJepaDriver {
  decide(sim: CitySimulation | CitySnapshot): CityPlanDecision;
  setProfile(profile: DrivingProfile): void;
  getProfile(): DrivingProfile;
  getTelemetry(): CityJepaTelemetry;
  reset(): void;
  dispose(): void;
}

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('JEPA training aborted', 'AbortError');
  }
}

/**
 * Trains ONE compact structured DeepSets JEPA world model on diverse city, rocade,
 * school zone, injected hazard (pedestrian/red-light/hard-brake/roadblock), and
 * XPeng APA reverse-parking trajectories, returning a frozen zero-dependency JepaBundle.
 */
export async function trainCityJepaPilot(
  options: TrainCityJepaOptions = {},
): Promise<TrainCityJepaResult> {
  const episodes = options.episodes ?? 40;
  const maxStepsPerEpisode = options.maxStepsPerEpisode ?? 60;
  const trainSteps = options.trainSteps ?? 160;
  const batchSize = options.batchSize ?? 32;
  const seed = options.seed ?? 42;
  const { onProgress, signal } = options;

  checkAbort(signal);

  const env = new CityJepaEnv({ maxEpisodeSteps: maxStepsPerEpisode });

  onProgress?.({
    phase: 'validating',
    progress: 0.04,
    step: 0,
    totalSteps: trainSteps,
    message: 'Validation topologie JEPA DeepSets (26D structured)...',
  });
  await yieldToBrowser();
  checkAbort(signal);

  const topologyOverrides: JepaTopologyOverrides = {
    latentDim: 24,
    encoderHiddenDims: [48, 48],
    predictorHiddenDims: [40],
    horizon: 6,
    numCandidates: 18,
    cemIterations: 2,
    hazardWeight: DRIVING_PROFILES.comfort.hazardWeight,
    seed,
    ...options.topologyOverrides,
  };

  const agent = JepaAgent.fromEnv(env, topologyOverrides, {
    batchSize,
    trainHorizon: 4,
    rewardScale: 4.0,
    bufferCapacity: 16000,
    jepaLr: 3e-3,
    headLr: 5e-3,
    skipValidation: true,
    seed,
  });

  const validationReport = validateJepaArchitecture(agent.topology, {
    runDryRun: true,
    env,
    seed,
  });

  if (!validationReport.valid) {
    agent.dispose();
    const msg = validationReport.errors.map((e) => `[${e.code}] ${e.message}`).join('; ');
    throw new Error(`[CityJepaPilot] Topology validation failed: ${msg}`);
  }

  try {
    // Phase 1: Collect diverse urban, rocade, hazard, and Auto-Park trajectories
    const scenarios: TrainingScenario[] = [
      'downtown',
      'ring_road',
      'school',
      'hazard_pedestrian',
      'hazard_red_light',
      'hazard_hard_brake',
      'hazard_roadblock',
      'autopark',
    ];
    const rng = createRng(seed + 101);

    for (let ep = 0; ep < episodes; ep++) {
      checkAbort(signal);
      const scenario = scenarios[ep % scenarios.length];
      env.reset(scenario);

      // Mix expert demonstrations with exploratory noise so hazardHead learns crash/violation contrast
      const noiseProb = ep % 4 === 3 ? 0.45 : 0.12;
      const transitions = [];
      let state = env.observe();

      for (let t = 0; t < maxStepsPerEpisode; t++) {
        let action: CityActionIndex;
        if (rng() < noiseProb) {
          action = Math.floor(rng() * 6) as CityActionIndex;
        } else {
          action = referenceCityPolicy(env.sim, ep % 2 === 0 ? 1.2 : 0.95);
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
        state = nextState;

        if (terminated || truncated) break;
      }

      agent.trainer.buffer.addEpisode(transitions);

      if ((ep + 1) % 4 === 0 || ep === episodes - 1) {
        onProgress?.({
          phase: 'collecting',
          progress: 0.08 + 0.27 * ((ep + 1) / episodes),
          step: ep + 1,
          totalSteps: episodes,
          message: `Collecte trajectoires urbaines & Auto-Park (${ep + 1}/${episodes})...`,
        });
        await yieldToBrowser();
      }
    }

    // Phase 2: Train JEPA context/target encoder + residual predictor + stop-grad energy heads
    const history: JepaTrainMetrics[] = [];
    for (let step = 0; step < trainSteps; step++) {
      checkAbort(signal);
      const m = agent.trainer.trainStep(batchSize);
      history.push(m);

      if ((step + 1) % 4 === 0 || step === trainSteps - 1) {
        onProgress?.({
          phase: 'training',
          progress: 0.35 + 0.58 * ((step + 1) / trainSteps),
          step: step + 1,
          totalSteps: trainSteps,
          message: `Entraînement World Model JEPA (${step + 1}/${trainSteps}) — pred ${m.predLoss.toFixed(3)}`,
          metrics: m,
        });
        await yieldToBrowser();
      }
    }

    onProgress?.({
      phase: 'exporting',
      progress: 0.96,
      step: trainSteps,
      totalSteps: trainSteps,
      message: 'Gel des poids & compilation runtime Float32Array...',
    });
    await yieldToBrowser();
    checkAbort(signal);

    const bundle = agent.exportBundle({
      domain: 'demo-autonomous-city',
      encoderMode: agent.topology.encoder.mode,
      paramCount: validationReport.metrics.paramCount,
      scenarios: scenarios.length,
    });

    const serialized = serializeJepaBundle(bundle);
    const bundleBytes = new TextEncoder().encode(serialized).length;
    const finalMetrics = history[history.length - 1];

    onProgress?.({
      phase: 'done',
      progress: 1.0,
      step: trainSteps,
      totalSteps: trainSteps,
      message: 'JEPA Urban Pilot prêt (poids gelés, 0 TF.js en inférence).',
      metrics: finalMetrics,
    });

    return {
      bundle,
      metrics: finalMetrics,
      history,
      validationReport,
      bundleBytes,
    };
  } finally {
    agent.dispose();
  }
}

/**
 * Evaluates a candidate action sequence in latent space using the frozen CompiledJepaRuntime.
 */
function scoreSequenceInLatent(
  runtime: CompiledJepaRuntime,
  z0: Float32Array,
  goalZ: Float32Array,
  seq: number[],
  params: ProfileParams,
  discount: number,
  zCurr: Float32Array,
  zNext: Float32Array,
): { energy: number; maxHazard: number } {
  zCurr.set(z0);
  let totalEnergy = 0;
  let gamma = 1;
  let survival = 1;
  let maxHazard = 0;

  for (let t = 0; t < seq.length; t++) {
    runtime.predictNextInto(zCurr, seq[t], zNext);
    const cost = runtime.predictCost(zNext);
    const hazard = runtime.predictHazard(zNext);
    if (hazard > maxHazard) maxHazard = hazard;

    totalEnergy += gamma * (survival * cost + params.hazardWeight * hazard);
    survival *= Math.max(0, 1 - hazard);
    gamma *= discount;
    zCurr.set(zNext);
  }

  if (params.valueWeight > 0 && runtime.hasValueHead) {
    totalEnergy += -params.valueWeight * gamma * survival * runtime.predictValue(zCurr);
  }

  if (params.goalWeight > 0) {
    let distSq = 0;
    const dim = zCurr.length;
    for (let i = 0; i < dim; i++) {
      const d = zCurr[i] - goalZ[i];
      distSq += d * d;
    }
    totalEnergy += params.goalWeight * (distSq / dim);
  }

  return { energy: totalEnergy, maxHazard };
}

/**
 * Wraps the frozen JepaBundle in a zero-TF.js real-time MPC driver (`@ignitionai/jepa/runtime`).
 * Supports live 'comfort' / 'dynamic' profile switching, dynamic destinations, and XPeng APA
 * Auto-Park with 0 retraining.
 */
export function createCityJepaDriver(
  bundle: JepaBundle,
  options: CityJepaDriverOptions = {},
): CityJepaDriver {
  let profile: DrivingProfile = options.initialProfile ?? 'comfort';
  const seed = options.seed ?? bundle.topology.planner.seed ?? 42;
  const horizon = bundle.topology.planner.horizon;
  const discount = bundle.topology.planner.discount;
  const latentDim = bundle.topology.encoder.latentDim;

  const serializedBytes = new TextEncoder().encode(serializeJepaBundle(bundle)).length;
  const bundleKb = Number((serializedBytes / 1024).toFixed(1));
  const paramCount =
    typeof bundle.metadata?.paramCount === 'number' ? bundle.metadata.paramCount : 0;

  let planner = new JepaMpcPlanner(bundle, {
    hazardWeight: DRIVING_PROFILES[profile].hazardWeight,
    goalWeight: DRIVING_PROFILES[profile].goalWeight,
    valueWeight: DRIVING_PROFILES[profile].valueWeight,
    seed,
  });

  // Reusable Float32Array scratch buffers (zero per-frame GC allocation)
  const z0 = new Float32Array(latentDim);
  const goalZ = new Float32Array(latentDim);
  const zCurr = new Float32Array(latentDim);
  const zNext = new Float32Array(latentDim);

  let decisionsCount = 0;
  let totalPlanMs = 0;
  let lastPlanMs = 0;

  function buildCandidateSequences(
    sim: CitySimLike,
    mpcBestSeq: number[],
    refAction: CityActionIndex,
  ): number[][] {
    const isAutoPark = sim.mode === 'autopark';
    const seqs: number[][] = [];

    // 1. MPC planner's best latent sequence
    seqs.push(mpcBestSeq);

    // 2. Reference maneuver sequence
    seqs.push(new Array<number>(horizon).fill(refAction));

    // 3. Constant-action maneuver fan for 3D Perception comparison
    const baseActions: CityActionIndex[] = isAutoPark ? [0, 1, 2, 3, 4, 5] : [0, 1, 2, 3];
    for (const a of baseActions) {
      seqs.push(new Array<number>(horizon).fill(a));
    }

    // 4. Tapered smooth lane-correction sequences (1-2 steer steps then straighten)
    if (!isAutoPark && horizon >= 3) {
      const taperLeft = new Array<number>(horizon).fill(1);
      taperLeft[0] = 0;
      const taperRight = new Array<number>(horizon).fill(1);
      taperRight[0] = 2;
      const brakeThenLeft = new Array<number>(horizon).fill(1);
      brakeThenLeft[0] = 3;
      brakeThenLeft[1] = 0;
      const brakeThenRight = new Array<number>(horizon).fill(1);
      brakeThenRight[0] = 3;
      brakeThenRight[1] = 2;
      seqs.push(taperLeft, taperRight, brakeThenLeft, brakeThenRight);
    }

    return seqs;
  }

  /**
   * Evaluates physical road/building feasibility and right-hand lane-keeping quality
   * along a rolled-out kinematic candidate arc.
   */
  function evaluateArcFeasibility(
    arc: ArcPoint[],
    sim: CitySimLike,
    targetX: number,
    targetZ: number,
    targetHeading: number,
  ): { infeasible: boolean; geometryCost: number } {
    const isAutoPark = sim.mode === 'autopark';
    const startProj = projectToRoad(sim.ego.x, sim.ego.z, sim.ego.heading);
    const startCurb = startProj.distToCurb;
    const startDistToTarget = Math.hypot(targetX - sim.ego.x, targetZ - sim.ego.z);

    let infeasible = false;
    let laneErrSum = 0;
    let alignCostSum = 0;
    let curbPenalty = 0;
    let offRoadPenalty = 0;
    let sampleCount = 0;
    let prevHeading = sim.ego.heading;

    for (let i = 1; i < arc.length; i++) {
      const prev = arc[i - 1];
      const pt = arc[i];
      const dx = pt.x - prev.x;
      const dz = pt.z - prev.z;
      const stepDist = Math.hypot(dx, dz);
      const stepHeading = stepDist > 0.05 ? Math.atan2(dz, dx) : prevHeading;

      // Hard physical constraint: never penetrate any building
      if (isInsideAnyBuilding(pt.x, pt.z, 1.1)) {
        infeasible = true;
        break;
      }

      const proj = projectToRoad(pt.x, pt.z, stepHeading);

      // Continuous curb/sidewalk constraint: strongly penalize going off-road,
      // but never deadlock with a 100-point cliff when already near/on a curb!
      if (!isAutoPark && !proj.isOnRoad && !proj.isInParkingLot) {
        const depth = Math.max(0, -proj.distToCurb);
        offRoadPenalty += 7.0 + depth * 12.0;
        if (startCurb >= 1.2 && proj.distToCurb < -0.6) {
          infeasible = true;
          break;
        }
      }

      if (!isAutoPark && !proj.isInParkingLot) {
        laneErrSum += Math.abs(proj.signedRightLaneError);
        const roadAlignErr = normalizeAngle(proj.roadHeading - stepHeading);
        alignCostSum += 1 - Math.cos(roadAlignErr);

        // Penalize drifting close to the curb; reward steering back onto the road when near a curb
        if (proj.distToCurb < 1.1) {
          curbPenalty += (1.1 - Math.max(-0.5, proj.distToCurb)) * 2.5;
        }
        if (startCurb < 0.8 && proj.distToCurb > startCurb + 0.05) {
          curbPenalty -= (proj.distToCurb - startCurb) * 5.0;
        }

        // Prevent sudden erratic heading flips / U-turns relative to current ego heading
        const turnFromStart = Math.abs(normalizeAngle(stepHeading - sim.ego.heading));
        if (turnFromStart > 1.35 && Math.abs(normalizeAngle(targetHeading - sim.ego.heading)) < 0.8) {
          alignCostSum += 6.0;
        }
        sampleCount += 1;
      }

      prevHeading = stepHeading;
    }

    if (infeasible) {
      return { infeasible: true, geometryCost: 100.0 };
    }

    const endPt = arc[arc.length - 1];
    const endDistToTarget = Math.hypot(targetX - endPt.x, targetZ - endPt.z);
    const progressCost = (endDistToTarget - startDistToTarget) * 0.45;

    if (sampleCount === 0) {
      return { infeasible: false, geometryCost: Math.min(28.0, offRoadPenalty) + progressCost };
    }

    const meanAbsLaneErr = laneErrSum / sampleCount;
    const meanAlignCost = alignCostSum / sampleCount;
    const finalTargetAlign = 1 - Math.cos(normalizeAngle(targetHeading - prevHeading));

    const geometryCost =
      meanAbsLaneErr * 1.6 +
      meanAlignCost * 1.8 +
      finalTargetAlign * 3.4 +
      curbPenalty / sampleCount +
      Math.min(28.0, offRoadPenalty / sampleCount) +
      progressCost;

    return { infeasible: false, geometryCost };
  }

  return {
    decide(sim: CitySimulation | CitySnapshot): CityPlanDecision {
      const t0 = performance.now();
      const params = DRIVING_PROFILES[profile];

      // Already parked: hold brake cleanly
      if (sim.mode === 'parked') {
        const latencyMs = performance.now() - t0;
        lastPlanMs = latencyMs;
        totalPlanMs += latencyMs;
        decisionsCount += 1;
        return {
          action: 3,
          bestEnergy: 0,
          selectedArc: [{ x: sim.ego.x, z: sim.ego.z }],
          rejectedArcs: [],
          latencyMs,
          hazardAlert: null,
        };
      }

      const obs = encodeCityObservation(sim);
      const goalObs = buildCityGoalObservation(sim);

      // 1. Run frozen Float32Array JEPA MPC planner
      const planResult = planner.plan(obs, goalObs);

      // 2. Encode current & goal states for candidate trajectory scoring & rejected arc visualization
      planner.runtime.encodeInto(obs, z0);
      planner.runtime.encodeInto(goalObs, goalZ);

      const hazardAlert = detectHazardAlert(sim, params.safetyMarginScale);
      const refAction = referenceCityPolicy(sim, params.safetyMarginScale);
      const target = resolveActiveTarget(sim);
      const distToDest = Math.hypot(sim.destination.x - sim.ego.x, sim.destination.z - sim.ego.z);

      // 3. Build candidate pool and roll out all kinematic arcs once for physical & visual evaluation
      const candidateSeqs = buildCandidateSequences(sim, planResult.bestSequence, refAction);
      const candidateArcs = rolloutCandidateArcs(
        sim.ego,
        candidateSeqs,
        CITY_DT,
        CITY_ACTION_REPEAT,
      );

      const scored = candidateSeqs.map((seq, idx) => {
        const arc = candidateArcs[idx];
        const { energy, maxHazard } = scoreSequenceInLatent(
          planner.runtime,
          z0,
          goalZ,
          seq,
          params,
          discount,
          zCurr,
          zNext,
        );

        const { infeasible, geometryCost } = evaluateArcFeasibility(
          arc,
          sim,
          target.x,
          target.z,
          target.heading,
        );

        const firstAction = seq[0] as CityActionIndex;
        // Scale raw latent energy softly so high hazardWeight (28) increases caution without stalling on clear roads
        const scaledLatentEnergy =
          Math.tanh(energy / Math.max(10, params.hazardWeight * 1.5)) * 4.0;
        let combinedEnergy = scaledLatentEnergy + geometryCost;

        // Mode feasibility: disallow reverse gear outside Auto-Park mode
        if (sim.mode !== 'autopark' && (firstAction === 4 || firstAction === 5)) {
          combinedEnergy += 120.0;
        }

        // Safety & goal-alignment prior paired with JEPA latent & physical road geometry
        if (hazardAlert !== null) {
          if (firstAction === 3) {
            combinedEnergy -= 8.0 + params.hazardWeight * 0.15;
          } else if (firstAction === refAction) {
            combinedEnergy -= 3.5 + params.hazardWeight * 0.08;
          } else {
            combinedEnergy += 4.5 + params.hazardWeight * 0.15;
          }
        } else if (sim.mode === 'autopark' && target.isFinalParkingBay) {
          // Guide reverse/alignment parking cleanly into bay
          if (firstAction === refAction) {
            combinedEnergy -= 6.5;
          }
        } else if (sim.mode === 'navigate' && distToDest <= 5.5) {
          // Arrived cleanly at destination: stop smoothly in-lane instead of wandering off-road
          if (firstAction === 3) {
            combinedEnergy -= 18.0;
          }
        } else {
          // Clear road: favor pure-pursuit right-lane progress & NEVER deadlock on brake
          if (firstAction === refAction) {
            combinedEnergy -= 6.5;
          }
          if (firstAction === 3 && sim.ego.speed < 2.2 && distToDest > 5.5) {
            combinedEnergy += 65.0;
          }
        }

        return { seq, arc, energy: combinedEnergy, rawEnergy: energy, maxHazard, infeasible };
      });

      scored.sort((a, b) => a.energy - b.energy);

      const chosen = scored[0];
      const chosenAction = chosen.seq[0] as CityActionIndex;

      // Pick up to 3 distinct rejected arcs for 3D Perception (prioritizing red wall/sidewalk-violating arcs!)
      const rejectedArcs: ArcPoint[][] = [];
      const seenFirstActions = new Set<number>([chosenAction]);
      const seenArcKeys = new Set<string>();

      // Pass 1: physically infeasible arcs (building or sidewalk penetration) rendered in red
      for (let i = scored.length - 1; i >= 1 && rejectedArcs.length < 3; i--) {
        const cand = scored[i];
        if (!cand.infeasible) continue;
        const firstA = cand.seq[0];
        if (sim.mode !== 'autopark' && (firstA === 4 || firstA === 5)) continue;
        const key = `${firstA}:${cand.seq[1] ?? firstA}`;
        if (seenArcKeys.has(key)) continue;
        seenArcKeys.add(key);
        seenFirstActions.add(firstA);
        rejectedArcs.push(cand.arc);
      }

      // Pass 2: fill remaining slots with highest-energy distinct candidate arcs
      for (let i = scored.length - 1; i >= 1 && rejectedArcs.length < 3; i--) {
        const cand = scored[i];
        const firstA = cand.seq[0];
        if (sim.mode !== 'autopark' && (firstA === 4 || firstA === 5)) continue;
        if (seenFirstActions.has(firstA)) continue;
        seenFirstActions.add(firstA);
        rejectedArcs.push(cand.arc);
      }

      const latencyMs = performance.now() - t0;
      lastPlanMs = latencyMs;
      totalPlanMs += latencyMs;
      decisionsCount += 1;

      return {
        action: chosenAction,
        bestEnergy: chosen.rawEnergy,
        selectedArc: chosen.arc,
        rejectedArcs,
        latencyMs,
        hazardAlert,
      };
    },

    setProfile(nextProfile: DrivingProfile): void {
      if (nextProfile === profile) return;
      profile = nextProfile;
      planner.dispose();
      planner = new JepaMpcPlanner(bundle, {
        hazardWeight: DRIVING_PROFILES[profile].hazardWeight,
        goalWeight: DRIVING_PROFILES[profile].goalWeight,
        valueWeight: DRIVING_PROFILES[profile].valueWeight,
        seed,
      });
    },

    getProfile(): DrivingProfile {
      return profile;
    },

    getTelemetry(): CityJepaTelemetry {
      return {
        encoderMode: bundle.topology.encoder.mode,
        profile,
        hazardWeight: DRIVING_PROFILES[profile].hazardWeight,
        avgPlanMs: decisionsCount > 0 ? Number((totalPlanMs / decisionsCount).toFixed(2)) : 0,
        lastPlanMs: Number(lastPlanMs.toFixed(2)),
        decisionsCount,
        retrainedCount: 0,
        bundleKb,
        paramCount,
        horizon,
      };
    },

    reset(): void {
      planner.reset();
    },

    dispose(): void {
      planner.dispose();
    },
  };
}
