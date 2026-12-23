import {
  CompiledJepaRuntime,
  decodeQuantizedJepaBundle,
  JepaMpcPlanner,
  type PlanResult,
} from '@ignitionai/jepa/runtime';
import {
  DRONE_ACTION_REPEAT,
  DRONE_DT,
  DRONE_NUM_ACTIONS,
  stepDroneKinematics,
  type DroneActionIndex,
  type DroneState,
  type Vec3,
} from '../sim/drone-world.js';
import {
  buildDroneGoalObservation,
  encodeDroneObservation,
  type DroneWorldLike,
} from './drone-jepa-env.js';

export type DroneFlightProfile = 'prudent' | 'express';

export interface DroneProfileParams {
  hazardWeight: number;
  goalWeight: number;
  valueWeight: number;
  policyPriorWeight: number;
}

export const DRONE_PROFILES: Record<DroneFlightProfile, DroneProfileParams> = {
  prudent: {
    hazardWeight: 28,
    goalWeight: 0.5,
    valueWeight: 0.75,
    policyPriorWeight: 0.9,
  },
  express: {
    hazardWeight: 2,
    goalWeight: 0.7,
    valueWeight: 0.85,
    policyPriorWeight: 1.0,
  },
};

export interface RejectedArc3D {
  points: Vec3[];
  hazardScore: number;
  energy: number;
}

export interface DronePlanDecision {
  action: DroneActionIndex;
  plannedArc: Vec3[];
  rejectedArcs: RejectedArc3D[];
  hazardProb: number;
  bestEnergy: number;
  planMs: number;
  bundleBytes: number;
}

export interface DroneJepaTelemetry {
  encoderMode: 'structured' | 'mlp';
  profile: DroneFlightProfile;
  hazardWeight: number;
  goalWeight: number;
  avgPlanMs: number;
  lastPlanMs: number;
  decisionsCount: number;
  retrainedCount: number;
  bundleBytes: number;
  bundleKb: number;
  paramCount: number;
  horizon: number;
}

export interface DroneJepaPilotOptions {
  initialProfile?: DroneFlightProfile;
  hazardWeight?: number;
  seed?: number;
}

export interface DroneJepaPilot {
  plan(world: DroneWorldLike): DronePlanDecision;
  setProfile(profile: DroneFlightProfile): void;
  getProfile(): DroneFlightProfile;
  setHazardWeight(hazardWeight: number): void;
  getHazardWeight(): number;
  getTelemetry(): DroneJepaTelemetry;
  reset(): void;
  dispose(): void;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Pure 3D kinematic rollout for rendering candidate MPC trajectories in Three.js.
 */
export function rolloutDroneArc3D(
  startState: DroneState,
  sequence: number[],
  wind: { x: number; z: number },
  dt = DRONE_DT,
  actionRepeat = DRONE_ACTION_REPEAT,
): Vec3[] {
  const points: Vec3[] = [{ x: startState.x, y: startState.y, z: startState.z }];
  let state = startState;

  for (let t = 0; t < sequence.length; t++) {
    const action = sequence[t] as DroneActionIndex;
    for (let r = 0; r < actionRepeat; r++) {
      state = stepDroneKinematics(state, action, wind, dt).next;
    }
    points.push({ x: state.x, y: state.y, z: state.z });
  }

  return points;
}

/**
 * Generates the greedy latent policy rollout using JEPA's learned policyHead + predictor.
 */
function rolloutLatentPolicySequence(
  runtime: CompiledJepaRuntime,
  z0: Float32Array,
  horizon: number,
  zCurr: Float32Array,
  zNext: Float32Array,
  probsBuf: Float32Array,
): number[] {
  const seq = new Array<number>(horizon);
  zCurr.set(z0);

  for (let t = 0; t < horizon; t++) {
    runtime.predictPolicyProbs(zCurr, probsBuf);
    let bestA = 0;
    let bestP = probsBuf[0];
    for (let a = 1; a < DRONE_NUM_ACTIONS; a++) {
      if (probsBuf[a] > bestP) {
        bestP = probsBuf[a];
        bestA = a;
      }
    }
    seq[t] = bestA;
    if (t < horizon - 1) {
      runtime.predictNextInto(zCurr, bestA, zNext);
      zCurr.set(zNext);
    }
  }

  return seq;
}

/**
 * Evaluates a candidate action sequence purely in JEPA latent space using the
 * frozen Float32Array CompiledJepaRuntime (costHead + hazardHead + valueHead +
 * KL policy prior + latent goal distance — zero @tensorflow/tfjs!).
 */
function scoreSequenceInLatent(
  runtime: CompiledJepaRuntime,
  z0: Float32Array,
  goalZ: Float32Array,
  seq: number[],
  hazardWeight: number,
  goalWeight: number,
  valueWeight: number,
  policyPriorWeight: number,
  discount: number,
  zCurr: Float32Array,
  zNext: Float32Array,
  probsBuf: Float32Array,
): { energy: number; maxHazard: number; meanHazard: number } {
  zCurr.set(z0);
  let totalEnergy = 0;
  let gamma = 1;
  let survival = 1;
  let maxHazard = 0;
  let sumHazard = 0;
  const hasPolicy = runtime.hasPolicyHead && policyPriorWeight > 0;

  for (let t = 0; t < seq.length; t++) {
    const act = seq[t];
    let priorPenalty = 0;
    if (hasPolicy) {
      runtime.predictPolicyProbs(zCurr, probsBuf);
      const p = Math.max(1e-3, probsBuf[act] ?? 1e-3);
      priorPenalty = -policyPriorWeight * Math.log(p);
    }

    runtime.predictNextInto(zCurr, act, zNext);
    const cost = runtime.predictCost(zNext);
    const hazard = runtime.predictHazard(zNext);
    if (hazard > maxHazard) maxHazard = hazard;
    sumHazard += hazard;

    totalEnergy += gamma * (survival * (cost + priorPenalty) + hazardWeight * hazard);
    survival *= Math.max(0, 1 - hazard);
    gamma *= discount;
    zCurr.set(zNext);
  }

  if (valueWeight > 0 && runtime.hasValueHead) {
    totalEnergy += -valueWeight * gamma * survival * runtime.predictValue(zCurr);
  }

  if (goalWeight > 0) {
    let distSq = 0;
    const dim = zCurr.length;
    for (let i = 0; i < dim; i++) {
      const d = zCurr[i] - goalZ[i];
      distSq += d * d;
    }
    totalEnergy += goalWeight * (distSq / dim);
  }

  return {
    energy: totalEnergy,
    maxHazard,
    meanHazard: seq.length > 0 ? sumHazard / seq.length : 0,
  };
}

/**
 * Builds a structured pool of 3D candidate sequences combining:
 * 1) Greedy latent policy rollout (JEPA policyHead + predictor)
 * 2) JepaMpcPlanner's CEM winning sequence
 * 3) All 9 constant-action trajectories
 * 4) Two-segment 3D evasive / detour arcs (climb/descend/lateral then cruise)
 */
function buildCandidateSequences(
  policySeq: number[] | null,
  mpcBestSeq: number[],
  horizon: number,
): number[][] {
  const seqs: number[][] = [];
  const seen = new Set<string>();

  const pushUnique = (seq: number[]) => {
    const key = seq.join(',');
    if (!seen.has(key)) {
      seen.add(key);
      seqs.push(seq);
    }
  };

  if (policySeq) pushUnique(policySeq);
  pushUnique(mpcBestSeq);

  // All 9 constant-action baselines
  for (let a = 0; a < DRONE_NUM_ACTIONS; a++) {
    pushUnique(new Array<number>(horizon).fill(a));
  }

  // Two-segment 3D evasive maneuver arcs (climb/descend/sidestep around storms & intruders)
  const split = Math.max(1, Math.floor(horizon / 2));
  const pairs: Array<[number, number]> = [
    [5, 1],
    [5, 2],
    [5, 3],
    [5, 4],
    [6, 1],
    [6, 2],
    [3, 1],
    [4, 1],
    [3, 2],
    [4, 2],
    [1, 5],
    [2, 5],
    [7, 5],
    [8, 5],
    [5, 7],
    [5, 8],
  ];

  for (const [a1, a2] of pairs) {
    const seq = new Array<number>(horizon);
    for (let t = 0; t < horizon; t++) {
      seq[t] = t < split ? a1 : a2;
    }
    pushUnique(seq);
  }

  return seqs;
}

/**
 * Creates a zero-TF.js 3D JEPA drone pilot directly from a pre-trained quantized
 * Float16 (or Int8/Float32) binary `.jepa` bundle (`@ignitionai/jepa/runtime` only!).
 *
 * Supports dynamic 3D waypoints, live `'prudent' | 'express'` profile switching,
 * and continuous `setHazardWeight(w)` adjustment at inference with ZERO retraining.
 */
export function createDroneJepaPilotFromBinary(
  bytes: Uint8Array,
  options: DroneJepaPilotOptions = {},
): DroneJepaPilot {
  const bundle = decodeQuantizedJepaBundle(bytes);
  const bundleBytes = bytes.byteLength;
  const bundleKb = Number((bundleBytes / 1024).toFixed(1));

  let profile: DroneFlightProfile = options.initialProfile ?? 'prudent';
  let hazardWeight =
    options.hazardWeight ?? DRONE_PROFILES[profile].hazardWeight;
  let goalWeight = DRONE_PROFILES[profile].goalWeight;
  let valueWeight = DRONE_PROFILES[profile].valueWeight;
  let policyPriorWeight = DRONE_PROFILES[profile].policyPriorWeight;

  const seed = options.seed ?? bundle.topology.planner.seed ?? 42;
  const horizon = bundle.topology.planner.horizon;
  const discount = bundle.topology.planner.discount;
  const latentDim = bundle.topology.encoder.latentDim;
  const paramCount =
    typeof bundle.metadata?.paramCount === 'number' ? bundle.metadata.paramCount : 0;

  let planner = new JepaMpcPlanner(bundle, {
    hazardWeight,
    goalWeight,
    valueWeight,
    seed,
  });

  // Pre-allocated scratch buffers (zero per-frame allocations)
  const z0 = new Float32Array(latentDim);
  const goalZ = new Float32Array(latentDim);
  const zCurr = new Float32Array(latentDim);
  const zNext = new Float32Array(latentDim);
  const probsBuf = new Float32Array(DRONE_NUM_ACTIONS);

  let decisionsCount = 0;
  let totalPlanMs = 0;
  let lastPlanMs = 0;

  function rebuildPlanner(): void {
    planner.dispose();
    planner = new JepaMpcPlanner(bundle, {
      hazardWeight,
      goalWeight,
      valueWeight,
      seed,
    });
  }

  return {
    plan(world: DroneWorldLike): DronePlanDecision {
      const t0 = performance.now();

      const obs = encodeDroneObservation(world);
      const goalObs = buildDroneGoalObservation(world);

      // 1. Run frozen Float32Array CEM/MPC planner in JEPA latent space
      const planResult: PlanResult = planner.plan(obs, goalObs);

      // 2. Encode current & goal observations into latent space
      planner.runtime.encodeInto(obs, z0);
      planner.runtime.encodeInto(goalObs, goalZ);

      // 3. Roll out JEPA's latent policy prior + CEM winner + 3D detour arcs
      const policySeq = planner.runtime.hasPolicyHead
        ? rolloutLatentPolicySequence(planner.runtime, z0, horizon, zCurr, zNext, probsBuf)
        : null;
      const candidateSeqs = buildCandidateSequences(policySeq, planResult.bestSequence, horizon);

      const scored = candidateSeqs.map((seq) => {
        const res = scoreSequenceInLatent(
          planner.runtime,
          z0,
          goalZ,
          seq,
          hazardWeight,
          goalWeight,
          valueWeight,
          policyPriorWeight,
          discount,
          zCurr,
          zNext,
          probsBuf,
        );
        return {
          seq,
          energy: res.energy,
          maxHazard: res.maxHazard,
          meanHazard: res.meanHazard,
        };
      });

      scored.sort((a, b) => a.energy - b.energy);

      const best = scored[0];
      const effWind = world.wind.enabled
        ? { x: world.wind.x, z: world.wind.z }
        : { x: 0, z: 0 };

      const plannedArc = rolloutDroneArc3D(
        world.drone,
        best.seq,
        effWind,
        DRONE_DT,
        DRONE_ACTION_REPEAT,
      );

      // Select up to 5 distinct rejected candidate arcs (prioritizing highest hazard/energy diversity)
      const rejectedArcs: RejectedArc3D[] = [];
      const seenFirstActions = new Set<number>([best.seq[0]]);

      const alternatives = scored.slice(1).sort((a, b) => {
        const hazDiff = b.maxHazard - a.maxHazard;
        if (Math.abs(hazDiff) > 0.04) return hazDiff;
        return b.energy - a.energy;
      });

      for (const alt of alternatives) {
        if (rejectedArcs.length >= 5) break;
        if (seenFirstActions.has(alt.seq[0])) continue;
        seenFirstActions.add(alt.seq[0]);
        rejectedArcs.push({
          points: rolloutDroneArc3D(
            world.drone,
            alt.seq,
            effWind,
            DRONE_DT,
            DRONE_ACTION_REPEAT,
          ),
          hazardScore: alt.maxHazard,
          energy: alt.energy,
        });
      }

      const planMs = performance.now() - t0;
      lastPlanMs = planMs;
      totalPlanMs += planMs;
      decisionsCount += 1;

      return {
        action: best.seq[0] as DroneActionIndex,
        plannedArc,
        rejectedArcs,
        hazardProb: best.maxHazard,
        bestEnergy: best.energy,
        planMs,
        bundleBytes,
      };
    },

    setProfile(nextProfile: DroneFlightProfile): void {
      profile = nextProfile;
      const params = DRONE_PROFILES[nextProfile];
      hazardWeight = params.hazardWeight;
      goalWeight = params.goalWeight;
      valueWeight = params.valueWeight;
      policyPriorWeight = params.policyPriorWeight;
      rebuildPlanner();
    },

    getProfile(): DroneFlightProfile {
      return profile;
    },

    setHazardWeight(nextWeight: number): void {
      const clamped = clamp(nextWeight, 0, 50);
      if (Math.abs(clamped - hazardWeight) < 1e-6) return;
      hazardWeight = clamped;
      profile = clamped >= 14 ? 'prudent' : 'express';
      rebuildPlanner();
    },

    getHazardWeight(): number {
      return hazardWeight;
    },

    getTelemetry(): DroneJepaTelemetry {
      return {
        encoderMode: bundle.topology.encoder.mode,
        profile,
        hazardWeight,
        goalWeight,
        avgPlanMs: decisionsCount > 0 ? Number((totalPlanMs / decisionsCount).toFixed(2)) : 0,
        lastPlanMs: Number(lastPlanMs.toFixed(2)),
        decisionsCount,
        retrainedCount: 0,
        bundleBytes,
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
