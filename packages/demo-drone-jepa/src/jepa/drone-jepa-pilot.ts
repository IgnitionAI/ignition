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
    hazardWeight: 20,
    goalWeight: 0.55,
    valueWeight: 0.25,
    policyPriorWeight: 0.65,
  },
  express: {
    hazardWeight: 2,
    goalWeight: 0.65,
    valueWeight: 0.28,
    policyPriorWeight: 0.75,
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

const INTERNAL_SWITCH_PENALTY = 0.008;
const FIRST_STEP_SWITCH_PENALTY = 0.014;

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
 * KL policy prior + action-switch smoothness + latent goal distance — zero @tensorflow/tfjs!).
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
  lastExecutedAction: number | null,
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
  let prevAction = lastExecutedAction;
  const hasPolicy = runtime.hasPolicyHead && policyPriorWeight > 0;

  for (let t = 0; t < seq.length; t++) {
    const act = seq[t];
    let priorPenalty = 0;
    if (hasPolicy) {
      runtime.predictPolicyProbs(zCurr, probsBuf);
      const p = Math.max(1e-3, probsBuf[act] ?? 1e-3);
      priorPenalty = -policyPriorWeight * Math.log(p);
    }

    let switchPenalty = 0;
    if (prevAction !== null && act !== prevAction) {
      switchPenalty = t === 0 ? FIRST_STEP_SWITCH_PENALTY : INTERNAL_SWITCH_PENALTY;
    }
    prevAction = act;

    runtime.predictNextInto(zCurr, act, zNext);
    const cost = runtime.predictCost(zNext);
    const hazard = runtime.predictHazard(zNext);
    if (hazard > maxHazard) maxHazard = hazard;
    sumHazard += hazard;

    totalEnergy +=
      gamma * (survival * (cost + priorPenalty + switchPenalty) + hazardWeight * hazard);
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
 * Builds a compact, symmetric 3D candidate pool (~45–55 sequences) combining:
 * 1) Shifted temporal MPC warm-start from the previous winning sequence
 * 2) Greedy latent policy rollout (JEPA policyHead + predictor)
 * 3) JepaMpcPlanner's CEM winning sequence
 * 4) All 11 constant-action trajectories
 * 5) Symmetric 2-segment 3D detour maneuvers (every compass direction paired with
 *    climb, descend, +90° / -90° sidestep, and hover braking)
 */
function buildCandidateSequences(
  warmStartSeq: number[] | null,
  policySeq: number[] | null,
  mpcBestSeq: number[],
  horizon: number,
): number[][] {
  const seqs: number[][] = [];
  const seen = new Set<string>();

  const pushUnique = (seq: number[]) => {
    if (seq.length !== horizon) return;
    const key = seq.join(',');
    if (!seen.has(key)) {
      seen.add(key);
      seqs.push(seq);
    }
  };

  if (warmStartSeq) pushUnique(warmStartSeq);
  if (policySeq) pushUnique(policySeq);
  pushUnique(mpcBestSeq);

  // All 11 constant-action baselines
  for (let a = 0; a < DRONE_NUM_ACTIONS; a++) {
    pushUnique(new Array<number>(horizon).fill(a));
  }

  // Symmetric 2-segment 3D evasive / cruising arcs
  const split = Math.max(1, Math.floor(horizon * 0.45));
  const addTwoSeg = (a1: number, a2: number, segSplit = split) => {
    const seq = new Array<number>(horizon);
    for (let t = 0; t < horizon; t++) {
      seq[t] = t < segSplit ? a1 : a2;
    }
    pushUnique(seq);
  };

  // Determine the dominant compass direction suggested by policy/CEM for focused detours
  const compassLead = (policySeq && policySeq[0] >= 1 && policySeq[0] <= 8)
    ? policySeq[0]
    : (mpcBestSeq[0] >= 1 && mpcBestSeq[0] <= 8 ? mpcBestSeq[0] : 4);

  // Focused 3D maneuvers around the leading compass direction (climb/descend/±45°/±90°/brake)
  const left45 = ((compassLead - 1 + 7) % 8) + 1;
  const right45 = ((compassLead - 1 + 1) % 8) + 1;
  const left90 = ((compassLead - 1 + 6) % 8) + 1;
  const right90 = ((compassLead - 1 + 2) % 8) + 1;

  addTwoSeg(9, compassLead);
  addTwoSeg(compassLead, 9);
  addTwoSeg(10, compassLead);
  addTwoSeg(compassLead, 10);
  addTwoSeg(left45, compassLead);
  addTwoSeg(right45, compassLead);
  addTwoSeg(left90, compassLead);
  addTwoSeg(right90, compassLead);
  addTwoSeg(compassLead, left45);
  addTwoSeg(compassLead, right45);
  addTwoSeg(compassLead, 0, Math.max(1, Math.floor(horizon * 0.55)));
  addTwoSeg(9, left45);
  addTwoSeg(9, right45);
  addTwoSeg(10, left45);
  addTwoSeg(10, right45);

  // Symmetric cardinal/diagonal climb & sidestep pairs so MPC always sees full 360° detours
  for (const d of [1, 2, 3, 4, 5, 6, 7, 8]) {
    addTwoSeg(9, d);
    addTwoSeg(d, 9);
  }
  addTwoSeg(10, 1);
  addTwoSeg(10, 3);
  addTwoSeg(10, 5);
  addTwoSeg(10, 7);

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

  let prevBestSeq: number[] | null = null;
  let lastExecutedAction: number | null = null;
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

      // 3. Build shifted temporal warm-start from prior winning sequence
      const warmStartSeq =
        prevBestSeq && prevBestSeq.length === horizon
          ? [...prevBestSeq.slice(1), prevBestSeq[prevBestSeq.length - 1]]
          : null;

      // 4. Roll out JEPA's latent policy prior + warm-start + CEM winner + symmetric 3D arcs
      const policySeq = planner.runtime.hasPolicyHead
        ? rolloutLatentPolicySequence(planner.runtime, z0, horizon, zCurr, zNext, probsBuf)
        : null;
      const candidateSeqs = buildCandidateSequences(
        warmStartSeq,
        policySeq,
        planResult.bestSequence,
        horizon,
      );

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
          lastExecutedAction,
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
      prevBestSeq = best.seq;
      lastExecutedAction = best.seq[0];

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
      prevBestSeq = null;
      lastExecutedAction = null;
      planner.reset();
    },

    dispose(): void {
      planner.dispose();
    },
  };
}
