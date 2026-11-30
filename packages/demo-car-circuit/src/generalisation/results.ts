/**
 * RL 3 — reading the raw evaluation logs. Pure code, shared by the bench script
 * (summary.json) and the page (which recomputes every number from the JSONL logs).
 */

export const RL3_POLICIES = ['trained', 'untrained'] as const;
export type Rl3Policy = (typeof RL3_POLICIES)[number];
export const RL3_CIRCUITS = ['training', 'test'] as const;
export type Rl3Circuit = (typeof RL3_CIRCUITS)[number];
export const RL3_END_REASONS = ['success', 'off-track', 'time-limit'] as const;
export type Rl3EndReason = (typeof RL3_END_REASONS)[number];

/** One line of eval-episodes.jsonl: one frozen-policy episode of circuit-evaluation-v1. */
export interface EvalEpisodeRow {
  protocolId: string;
  /** Versioned id passed to evaluateCircuit; identical on both circuits for one seed and policy. */
  policyId: string;
  seed: number;
  policy: Rl3Policy;
  circuit: Rl3Circuit;
  start: number;
  endReason: Rl3EndReason;
  laps: number;
  transitions: number;
  lapTimesSeconds: number[];
  simulationSeconds: number;
}

export interface CircuitCounts {
  episodes: number;
  successes: number;
  offTrack: number;
  truncated: number;
  laps: number;
  maxLaps: number;
  transitions: number;
  /** Success share in [0, 1]. */
  successRate: number;
  /** Completed laps / (episodes × target laps), in [0, 1]. */
  lapRate: number;
}

export interface SeedResult {
  seed: number;
  training: CircuitCounts;
  test: CircuitCounts;
  /** training − test, success share (positive: worse on the unseen circuit). */
  successGap: number;
  /** training − test, completed-lap share. */
  lapGap: number;
  episodes: { training: EvalEpisodeRow[]; test: EvalEpisodeRow[] };
}

export interface PolicyResult {
  policy: Rl3Policy;
  seeds: SeedResult[];
  /** Mean over seeds (each seed weighs the same). */
  mean: {
    trainingSuccessRate: number;
    testSuccessRate: number;
    successGap: number;
    trainingLapRate: number;
    testLapRate: number;
    lapGap: number;
  };
  totals: { training: CircuitCounts; test: CircuitCounts };
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isInt = (v: unknown): v is number => Number.isInteger(v);

/** Returns null when the row has the expected shape, otherwise the problem. */
export function checkEvalRow(raw: unknown): string | null {
  const r = raw as Partial<EvalEpisodeRow> | null;
  if (!r || typeof r !== 'object') return 'row is not an object';
  if (typeof r.protocolId !== 'string') return 'protocolId missing';
  if (typeof r.policyId !== 'string' || !r.policyId.trim()) return 'policyId missing';
  if (!isInt(r.seed)) return 'seed missing';
  if (!RL3_POLICIES.includes(r.policy as Rl3Policy)) return 'policy is not trained/untrained';
  if (!RL3_CIRCUITS.includes(r.circuit as Rl3Circuit)) return 'circuit is not training/test';
  if (!isInt(r.start)) return 'start missing';
  if (!RL3_END_REASONS.includes(r.endReason as Rl3EndReason)) return 'endReason unknown';
  if (!isInt(r.laps) || !isInt(r.transitions)) return 'laps/transitions missing';
  if (!Array.isArray(r.lapTimesSeconds) || !r.lapTimesSeconds.every(isNum)) return 'lapTimesSeconds missing';
  if (!isNum(r.simulationSeconds)) return 'simulationSeconds missing';
  return null;
}

/** Strict JSONL parser: throws on the first malformed line (with its number). */
export function parseEvalLog(text: string): EvalEpisodeRow[] {
  if (text.trimStart().startsWith('<')) throw new Error('not a JSONL log');
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  if (lines.length === 0) throw new Error('empty log');
  return lines.map((line, i) => {
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      throw new Error(`line ${i + 1} is not JSON`);
    }
    const issue = checkEvalRow(row);
    if (issue) throw new Error(`line ${i + 1}: ${issue}`);
    return row as EvalEpisodeRow;
  });
}

export function countCircuit(rows: EvalEpisodeRow[], targetLaps: number): CircuitCounts {
  const episodes = rows.length;
  const successes = rows.filter((r) => r.endReason === 'success').length;
  const laps = rows.reduce((s, r) => s + r.laps, 0);
  const maxLaps = episodes * targetLaps;
  return {
    episodes,
    successes,
    offTrack: rows.filter((r) => r.endReason === 'off-track').length,
    truncated: rows.filter((r) => r.endReason === 'time-limit').length,
    laps,
    maxLaps,
    transitions: rows.reduce((s, r) => s + r.transitions, 0),
    successRate: episodes ? successes / episodes : 0,
    lapRate: maxLaps ? laps / maxLaps : 0,
  };
}

const mean = (values: number[]) => values.reduce((s, v) => s + v, 0) / values.length;

/**
 * Summarises one policy. Fails if a seed lacks episodes on a circuit, if the
 * protocol id is not the expected one, or if starts differ from the protocol.
 */
export function summarizePolicy(
  rows: EvalEpisodeRow[],
  options: { policy: Rl3Policy; seeds: number[]; protocolId: string; starts: readonly number[]; targetLaps: number },
): PolicyResult {
  const own = rows.filter((r) => r.policy === options.policy);
  for (const r of own) {
    if (r.protocolId !== options.protocolId) throw new Error(`row uses protocol ${r.protocolId}, expected ${options.protocolId}`);
  }
  const seeds = options.seeds.map((seed): SeedResult => {
    const pick = (circuit: Rl3Circuit) => {
      const list = own
        .filter((r) => r.seed === seed && r.circuit === circuit)
        .sort((a, b) => options.starts.indexOf(a.start) - options.starts.indexOf(b.start));
      const starts = list.map((r) => r.start);
      if (JSON.stringify(starts) !== JSON.stringify([...options.starts])) {
        throw new Error(`seed ${seed}, ${options.policy}, ${circuit}: starts ${JSON.stringify(starts)} differ from the protocol`);
      }
      return list;
    };
    const training = pick('training');
    const test = pick('test');
    const ids = new Set([...training, ...test].map((r) => r.policyId));
    if (ids.size !== 1) throw new Error(`seed ${seed}, ${options.policy}: not the same policyId on both circuits`);
    const t = countCircuit(training, options.targetLaps);
    const u = countCircuit(test, options.targetLaps);
    return {
      seed, training: t, test: u,
      successGap: t.successRate - u.successRate,
      lapGap: t.lapRate - u.lapRate,
      episodes: { training, test },
    };
  });
  return {
    policy: options.policy,
    seeds,
    mean: {
      trainingSuccessRate: mean(seeds.map((s) => s.training.successRate)),
      testSuccessRate: mean(seeds.map((s) => s.test.successRate)),
      successGap: mean(seeds.map((s) => s.successGap)),
      trainingLapRate: mean(seeds.map((s) => s.training.lapRate)),
      testLapRate: mean(seeds.map((s) => s.test.lapRate)),
      lapGap: mean(seeds.map((s) => s.lapGap)),
    },
    totals: {
      training: countCircuit(own.filter((r) => r.circuit === 'training'), options.targetLaps),
      test: countCircuit(own.filter((r) => r.circuit === 'test'), options.targetLaps),
    },
  };
}

/** The versioned summary.json: same numbers as the page, without the episode lists. */
export function summaryFile(results: PolicyResult[]) {
  return Object.fromEntries(
    results.map((r) => [
      r.policy,
      {
        mean: r.mean,
        totals: r.totals,
        seeds: r.seeds.map(({ episodes: _e, ...rest }) => rest),
      },
    ]),
  );
}

export type Rl3ReadingKey = 'noGap' | 'gapAllSeeds' | 'gapSomeSeeds' | 'testBetter' | 'neverSolved';

/**
 * Which sentence the logs support, decided on the lap share (finer than the
 * success share with 3 episodes per circuit). Never says "generalises" by itself;
 * the page always prints the numbers next to the sentence.
 */
export function chooseReading(trained: PolicyResult): Rl3ReadingKey {
  const seeds = trained.seeds;
  if (seeds.every((s) => s.training.laps === 0)) return 'neverSolved';
  if (seeds.every((s) => s.lapGap === 0)) return 'noGap';
  if (seeds.every((s) => s.lapGap > 0)) return 'gapAllSeeds';
  if (seeds.some((s) => s.lapGap > 0)) return 'gapSomeSeeds';
  return 'testBetter';
}
