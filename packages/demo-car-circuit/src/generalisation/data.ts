/**
 * RL 3 page — loads and checks the versioned logs. Every number the page shows is
 * recomputed here from seed-<n>/eval-episodes.jsonl; eval-reports.json (the raw
 * evaluateCircuit output) must agree with it, or the page shows a format error.
 */
import { CIRCUIT_PROTOCOL } from '../evaluation';
import {
  countCircuit, parseEvalLog, RL3_CIRCUITS, summarizePolicy,
  type EvalEpisodeRow, type PolicyResult, type Rl3Circuit, type Rl3EndReason,
} from './results';

export const RL3_DIR = 'rl3-generalisation';

export interface Rl3Manifest {
  gitSha: string;
  protocolId: string;
  algorithm: string;
  seeds: number[];
  budget: { envStepsPerRun: number };
}

export interface Rl3ExperimentFile {
  protocol: typeof CIRCUIT_PROTOCOL;
  budget: { envStepsPerRun: number };
  algorithm: string;
  training: { circuit: string; maxStepsPerEpisode: number; targetLaps: number };
  agent: { hiddenLayers: number[]; lr: number; gamma: number; batchSize: number; doubleQ: boolean };
}

export interface Trajectory {
  policyId: string;
  transitions: number;
  completedLaps: number;
  endReason: Rl3EndReason;
  lapEndSteps: number[];
  everySteps: number;
  points: [number, number][];
}

export interface Rl3Problem {
  url: string;
  status?: number;
  format?: string;
}

export interface ReplayMismatch {
  seed: number;
  circuit: Rl3Circuit;
  start: number;
  field: string;
  replay: string;
  report: string;
}

export interface Rl3Data {
  manifest: Rl3Manifest;
  experiment: Rl3ExperimentFile;
  trained: PolicyResult;
  /** Trained-policy trajectories by `${seed}/${circuit}/${start}`, or the problem that hides block B. */
  trajectories:
    | { ok: true; bySeed: Record<string, Trajectory> }
    | { ok: false; missing: Rl3Problem[] }
    | { ok: false; mismatch: ReplayMismatch };
}

export type Rl3LoadResult =
  | { kind: 'loaded'; data: Rl3Data }
  | { kind: 'missing'; problems: Rl3Problem[] }
  | { kind: 'format'; problems: Rl3Problem[] }
  | { kind: 'protocol'; protocolId: string }
  | { kind: 'policy'; seed: number };

export class Rl3MissingError extends Error {
  constructor(readonly url: string, readonly status?: number) {
    super(`missing: ${url}`);
  }
}

export function rl3ManifestUrl(base: string = import.meta.env.BASE_URL ?? '/'): string {
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return `${prefix}${RL3_DIR}/manifest.json`;
}

/** Optional same-origin `?manifest=` override (to check the error states on a test folder). */
export function manifestOverride(search: string, href: string): string | null {
  const raw = new URLSearchParams(search).get('manifest');
  if (!raw) return null;
  try {
    const url = new URL(raw, href);
    if (url.origin !== new URL(href).origin) return null;
    return url.pathname + url.search;
  } catch {
    return null;
  }
}

const dirOf = (manifestUrl: string) => {
  const path = manifestUrl.split('?')[0];
  return path.slice(0, path.lastIndexOf('/') + 1);
};

async function fetchText(url: string, fetchImpl: typeof fetch): Promise<string> {
  let response: Response;
  try {
    response = await fetchImpl(url);
  } catch {
    throw new Rl3MissingError(url);
  }
  const text = response.ok ? await response.text() : '';
  if (!response.ok) throw new Rl3MissingError(url, response.status);
  // A static host may answer 200 with its HTML fallback page: the log is still missing.
  if (text.trimStart().startsWith('<')) throw new Rl3MissingError(url);
  return text;
}

async function fetchJson<T>(url: string, fetchImpl: typeof fetch): Promise<T> {
  const text = await fetchText(url, fetchImpl);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new FormatError(url, 'not JSON');
  }
}

class FormatError extends Error {
  constructor(readonly url: string, readonly detail: string) {
    super(detail);
  }
}

const problemOf = (cause: unknown, url: string): Rl3Problem =>
  cause instanceof Rl3MissingError ? { url: cause.url, status: cause.status } : { url, format: cause instanceof Error ? cause.message : String(cause) };

/** Same protocol values as the code that defines circuit-evaluation-v1. */
export function sameProtocol(protocol: unknown): boolean {
  return JSON.stringify(protocol) === JSON.stringify(CIRCUIT_PROTOCOL);
}

interface ReportFile {
  [key: string]: {
    protocolId: string;
    policyId: string;
    circuit: string;
    episodes: { startWaypoint: number; endReason: string; completedLaps: number; transitions: number }[];
    totalTransitions: number;
    completedLaps: number;
    successfulEpisodes: number;
    offTrackEpisodes: number;
    truncatedEpisodes: number;
  };
}

/** Checks the raw evaluateCircuit reports against the JSONL rows. Returns the problem or null. */
export function checkReports(reports: ReportFile, rows: EvalEpisodeRow[], seed: number): string | null {
  for (const circuit of RL3_CIRCUITS) {
    const report = reports[`trained-${circuit}`];
    if (!report || !Array.isArray(report.episodes)) return `trained-${circuit} report missing`;
    const own = rows.filter((r) => r.seed === seed && r.policy === 'trained' && r.circuit === circuit);
    if (report.protocolId !== CIRCUIT_PROTOCOL.id) return `trained-${circuit}: protocol ${report.protocolId}`;
    if (own.some((r) => r.policyId !== report.policyId)) return `trained-${circuit}: policyId differs from the log`;
    const recount = countCircuit(own, CIRCUIT_PROTOCOL.targetLaps);
    const e = report.episodes;
    const agg = {
      totalTransitions: e.reduce((s, x) => s + x.transitions, 0),
      completedLaps: e.reduce((s, x) => s + x.completedLaps, 0),
      successfulEpisodes: e.filter((x) => x.endReason === 'success').length,
      offTrackEpisodes: e.filter((x) => x.endReason === 'off-track').length,
      truncatedEpisodes: e.filter((x) => x.endReason === 'time-limit').length,
    };
    for (const [key, value] of Object.entries(agg)) {
      if (report[key as keyof typeof agg] !== value) return `trained-${circuit}: ${key} differs from episodes[]`;
    }
    if (agg.totalTransitions !== recount.transitions || agg.completedLaps !== recount.laps ||
        agg.successfulEpisodes !== recount.successes || agg.offTrackEpisodes !== recount.offTrack ||
        agg.truncatedEpisodes !== recount.truncated) {
      return `trained-${circuit}: report differs from eval-episodes.jsonl`;
    }
  }
  return null;
}

function checkTrajectory(raw: unknown): raw is Trajectory {
  const t = raw as Partial<Trajectory> | null;
  return !!t && Array.isArray(t.points) && t.points.length > 0 && Array.isArray(t.lapEndSteps) &&
    t.points.every((p) => Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === 'number' && Number.isFinite(v)));
}

export async function loadRl3(manifestUrl: string, fetchImpl: typeof fetch = fetch): Promise<Rl3LoadResult> {
  let manifest: Rl3Manifest;
  try {
    manifest = await fetchJson<Rl3Manifest>(manifestUrl, fetchImpl);
  } catch (cause) {
    const p = problemOf(cause, manifestUrl);
    return p.format ? { kind: 'format', problems: [p] } : { kind: 'missing', problems: [p] };
  }
  if (!manifest || typeof manifest.gitSha !== 'string' || !Array.isArray(manifest.seeds) || manifest.seeds.length === 0) {
    return { kind: 'format', problems: [{ url: manifestUrl, format: 'manifest has no gitSha or seeds' }] };
  }
  if (manifest.protocolId !== CIRCUIT_PROTOCOL.id) return { kind: 'protocol', protocolId: String(manifest.protocolId) };

  const dir = dirOf(manifestUrl);
  const missing: Rl3Problem[] = [];
  const format: Rl3Problem[] = [];
  const traceMissing: Rl3Problem[] = [];
  let experiment: Rl3ExperimentFile | null = null;
  const logs: Record<number, string> = {};
  const reports: Record<number, ReportFile> = {};
  const traces: Record<number, Record<string, unknown>> = {};
  const sort = (cause: unknown, url: string, bucket: Rl3Problem[]) => {
    const p = problemOf(cause, url);
    (p.format ? format : bucket).push(p);
  };
  const tasks: Promise<void>[] = [
    fetchJson<Rl3ExperimentFile>(dir + 'experiment.json', fetchImpl).then((e) => void (experiment = e)).catch((c) => sort(c, dir + 'experiment.json', missing)),
  ];
  for (const seed of manifest.seeds) {
    const url = (f: string) => `${dir}seed-${seed}/${f}`;
    tasks.push(
      fetchText(url('eval-episodes.jsonl'), fetchImpl).then((t) => void (logs[seed] = t)).catch((c) => sort(c, url('eval-episodes.jsonl'), missing)),
      fetchJson<ReportFile>(url('eval-reports.json'), fetchImpl).then((r) => void (reports[seed] = r)).catch((c) => sort(c, url('eval-reports.json'), missing)),
      fetchJson<Record<string, unknown>>(url('trajectories.json'), fetchImpl).then((r) => void (traces[seed] = r)).catch((c) => sort(c, url('trajectories.json'), traceMissing)),
    );
  }
  await Promise.all(tasks);
  const byUrl = (a: Rl3Problem, b: Rl3Problem) => a.url.localeCompare(b.url);
  if (missing.length) return { kind: 'missing', problems: missing.sort(byUrl) };
  if (format.length) return { kind: 'format', problems: format.sort(byUrl) };
  const exp = experiment as Rl3ExperimentFile | null;
  if (!exp || !exp.protocol || !exp.budget) return { kind: 'format', problems: [{ url: dir + 'experiment.json', format: 'no protocol or budget' }] };
  if (!sameProtocol(exp.protocol)) return { kind: 'protocol', protocolId: String(exp.protocol.id) };

  const rows: EvalEpisodeRow[] = [];
  for (const seed of manifest.seeds) {
    const url = `${dir}seed-${seed}/eval-episodes.jsonl`;
    try {
      const parsed = parseEvalLog(logs[seed]);
      if (parsed.some((r) => r.seed !== seed)) throw new Error('seed field differs from the folder');
      rows.push(...parsed);
    } catch (cause) {
      format.push({ url, format: cause instanceof Error ? cause.message : String(cause) });
    }
  }
  if (format.length) return { kind: 'format', problems: format };
  const otherProtocol = rows.find((r) => r.protocolId !== CIRCUIT_PROTOCOL.id);
  if (otherProtocol) return { kind: 'protocol', protocolId: otherProtocol.protocolId };
  for (const seed of manifest.seeds) {
    const ids = new Set(rows.filter((r) => r.seed === seed && r.policy === 'trained').map((r) => r.policyId));
    if (ids.size !== 1) return { kind: 'policy', seed };
  }
  for (const seed of manifest.seeds) {
    const issue = checkReports(reports[seed], rows, seed);
    if (issue) format.push({ url: `${dir}seed-${seed}/eval-reports.json`, format: issue });
  }
  if (format.length) return { kind: 'format', problems: format };

  let trained: PolicyResult;
  try {
    trained = summarizePolicy(rows, {
      policy: 'trained', seeds: manifest.seeds, protocolId: CIRCUIT_PROTOCOL.id,
      starts: CIRCUIT_PROTOCOL.startWaypoints, targetLaps: CIRCUIT_PROTOCOL.targetLaps,
    });
  } catch (cause) {
    return { kind: 'format', problems: [{ url: dir, format: cause instanceof Error ? cause.message : String(cause) }] };
  }

  let trajectories: Rl3Data['trajectories'];
  if (traceMissing.length) {
    trajectories = { ok: false, missing: traceMissing.sort(byUrl) };
  } else {
    const bySeed: Record<string, Trajectory> = {};
    let mismatch: ReplayMismatch | null = null;
    outer: for (const s of trained.seeds) {
      for (const circuit of RL3_CIRCUITS) {
        for (const row of s.episodes[circuit]) {
          const raw = traces[s.seed][`trained/${circuit}/${row.start}`];
          const where = { seed: s.seed, circuit, start: row.start };
          if (!checkTrajectory(raw)) {
            mismatch = { ...where, field: 'points', replay: '—', report: String(row.transitions) };
            break outer;
          }
          const steps = (raw.points.length - 1) * raw.everySteps;
          const checks: [string, string | number, string | number][] = [
            ['transitions', steps, row.transitions],
            ['completedLaps', raw.lapEndSteps.length, row.laps],
            ['endReason', raw.endReason, row.endReason],
            ['policyId', raw.policyId, row.policyId],
          ];
          const bad = checks.find(([, a, b]) => a !== b);
          if (bad) {
            mismatch = { ...where, field: bad[0], replay: String(bad[1]), report: String(bad[2]) };
            break outer;
          }
          bySeed[`${s.seed}/${circuit}/${row.start}`] = raw;
        }
      }
    }
    trajectories = mismatch ? { ok: false, mismatch } : { ok: true, bySeed };
  }
  return { kind: 'loaded', data: { manifest, experiment: exp, trained, trajectories } };
}
