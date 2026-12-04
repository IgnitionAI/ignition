/**
 * RL 3 — generalisation bench: same frozen policy, training circuit vs unseen circuit.
 *
 * Reads the declared budget in packages/demo-car-circuit/rl3-generalisation-experiment.json
 * (committed before any training run) and writes everything under
 * packages/demo-car-circuit/src/public/rl3-generalisation/ (served by the page).
 *
 *   pnpm --filter demo-car-circuit rl3:train [--seed 11]   # DQN on the training circuit only
 *   pnpm --filter demo-car-circuit rl3:eval  [--seed 11]   # new process: frozen weights, circuit-evaluation-v1
 *   pnpm --filter demo-car-circuit rl3:manifest            # summary.json, experiment.json, manifest.json (sha256)
 *
 * Probe (not an artifact): rl3:train --seed 1 --steps 5000 --out /tmp/rl3-probe
 *
 * gitSha is `git rev-parse HEAD` at train time (same rule as RL 1 and RL 2).
 */
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as tf from '@tensorflow/tfjs';
import { DQNAgent } from '@ignitionai/backend-tfjs';
import { fileSystemModelProvider } from '../../backend-tfjs/scripts/fs-provider.mjs';
import { CircuitEnv } from '../src/circuit-env';
import { CIRCUIT_PROTOCOL, evaluateCircuit, type CircuitEvaluationReport } from '../src/evaluation';
import { buildAgentConfig, runTraining, type Rl3Experiment } from '../src/generalisation/training';
import {
  parseEvalLog, RL3_CIRCUITS, RL3_POLICIES, summarizePolicy, summaryFile,
  type EvalEpisodeRow, type Rl3Circuit, type Rl3Policy,
} from '../src/generalisation/results';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(here, '..');
const repoRoot = join(pkgRoot, '../..');
const DECLARED = 'packages/demo-car-circuit/rl3-generalisation-experiment.json';
const OUT_DIR = 'packages/demo-car-circuit/src/public/rl3-generalisation';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { seed: { type: 'string' }, steps: { type: 'string' }, out: { type: 'string' } },
});
const command = positionals[0];
// `pnpm run x -- --seed 11` would turn the options into positionals: refuse instead of running every seed.
if (positionals.length > 1) throw new Error(`unexpected arguments: ${positionals.slice(1).join(' ')} (pass options without --)`);
const experiment = JSON.parse(readFileSync(join(repoRoot, DECLARED), 'utf8')) as Rl3Experiment;
const outRoot = values.out ?? join(repoRoot, OUT_DIR);
const steps = values.steps ? Number(values.steps) : undefined;
if (steps !== undefined && !values.out) throw new Error('--steps overrides the declared budget: pass --out to a scratch directory');
const seeds = values.seed ? [Number(values.seed)] : experiment.seeds;
if (!values.out) {
  for (const seed of seeds) if (!experiment.seeds.includes(seed)) throw new Error(`seed ${seed} is not declared`);
}
if (experiment.protocolId !== CIRCUIT_PROTOCOL.id) {
  throw new Error(`experiment declares ${experiment.protocolId}, code is ${CIRCUIT_PROTOCOL.id}`);
}

await tf.setBackend(experiment.agent.backend);
await tf.ready();

const git = (cmd: string) => execSync(cmd, { cwd: repoRoot, encoding: 'utf8' }).trim();
const runtime = () => ({
  gitSha: git('git rev-parse HEAD'),
  gitDirtyAtRunTime: git('git status --porcelain') !== '',
  nodeVersion: process.version,
  platform: `${process.platform}-${process.arch}`,
  tfjsVersion: tf.version.tfjs,
  tfjsBackend: tf.getBackend(),
});
const seedDir = (seed: number) => join(outRoot, `seed-${seed}`);
const writeJson = (path: string, value: unknown) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

/** sha256 over every weight tensor of a model, in layer order. */
function weightsHash(model: tf.LayersModel): string {
  const hash = createHash('sha256');
  for (const w of model.getWeights()) hash.update(Buffer.from((w.dataSync() as Float32Array).buffer));
  return hash.digest('hex');
}

// ── train ────────────────────────────────────────────────────────────────────
async function train(seed: number) {
  const dir = seedDir(seed);
  mkdirSync(dir, { recursive: true });
  const logPath = join(dir, 'train-episodes.jsonl');
  rmSync(logPath, { force: true });
  const agent = new DQNAgent({ ...buildAgentConfig(experiment, seed), storageProvider: fileSystemModelProvider(dir) });
  const startedAt = new Date().toISOString();
  const t0 = process.hrtime.bigint();
  try {
    await agent.saveModel('untrained', { seed, stage: 'untrained' });
    const untrainedHash = weightsHash(agent.getModel());
    let last = Date.now();
    const result = await runTraining({
      experiment, seed, agent, envSteps: steps,
      onEpisode: (row) => {
        appendFileSync(logPath, `${JSON.stringify(row)}\n`);
        if (Date.now() - last > 30_000) {
          last = Date.now();
          console.error(JSON.stringify({ seed, envSteps: row.envStepsEnd, episode: row.episode, endReason: row.endReason, laps: row.laps }));
        }
      },
    });
    const durationMs = Number(process.hrtime.bigint() - t0) / 1e6;
    await agent.saveModel('trained', { seed, stage: 'trained', envSteps: result.envSteps });
    const trainedHash = weightsHash(agent.getModel());
    const eps = result.episodes;
    const tail = eps.slice(-100);
    const run = {
      seed,
      algorithm: experiment.algorithm,
      agentConfig: buildAgentConfig(experiment, seed),
      envSteps: result.envSteps,
      declaredEnvSteps: experiment.budget.envStepsPerRun,
      episodes: eps.length,
      partialEpisodeAtBudget: result.partialEpisodeAtBudget,
      trainingEndReasons: {
        success: eps.filter((e) => e.endReason === 'success').length,
        offTrack: eps.filter((e) => e.endReason === 'off-track').length,
        timeLimit: eps.filter((e) => e.endReason === 'time-limit').length,
      },
      last100: {
        episodes: tail.length,
        success: tail.filter((e) => e.endReason === 'success').length,
        meanLaps: tail.reduce((s, e) => s + e.laps, 0) / Math.max(1, tail.length),
      },
      weightsSha256: { untrained: untrainedHash, trained: trainedHash },
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs,
      msPerEnvStep: durationMs / result.envSteps,
      ...runtime(),
    };
    writeJson(join(dir, 'run.json'), run);
    console.log(JSON.stringify({ seed, durationMs: Math.round(durationMs), msPerEnvStep: run.msPerEnvStep, episodes: run.episodes, endReasons: run.trainingEndReasons, last100: run.last100 }));
  } finally {
    agent.dispose();
  }
}

// ── eval (new process, frozen weights) ───────────────────────────────────────
function greedyPolicy(model: tf.LayersModel) {
  // Only getAction: evaluateCircuit cannot reach remember() or train() through it.
  return {
    async getAction(observation: number[]): Promise<number> {
      return tf.tidy(() => (model.predict(tf.tensor2d([observation])) as tf.Tensor).argMax(1).dataSync()[0]);
    },
  };
}

/** Re-drives one episode outside the protocol to record x/y, and checks it matches the protocol episode. */
async function replay(policy: ReturnType<typeof greedyPolicy>, circuit: Rl3Circuit, start: number) {
  const t = CIRCUIT_PROTOCOL.circuits[circuit];
  const world = new CircuitEnv(t.straightLength, t.radius, t.halfWidth, {
    startWaypoint: start, maxSteps: CIRCUIT_PROTOCOL.maxSteps, targetLaps: CIRCUIT_PROTOCOL.targetLaps,
  });
  // points[k] = car position after k steps (points[0] = start), one point per step.
  const points: [number, number][] = [[round(world.carX), round(world.carY)]];
  const lapEndSteps: number[] = [];
  while (!world.done()) {
    const laps = world.laps;
    world.step(await policy.getAction(world.observe()));
    points.push([round(world.carX), round(world.carY)]);
    if (world.laps > laps) lapEndSteps.push(world.stepCount);
  }
  world.reset();
  return { episode: world.lastEpisode!, points, lapEndSteps };
}
const round = (v: number) => Math.round(v * 1000) / 1000;

async function evaluate(seed: number) {
  const dir = seedDir(seed);
  const rows: EvalEpisodeRow[] = [];
  const reports: Record<string, CircuitEvaluationReport> = {};
  const trajectories: Record<string, unknown> = {};
  const frozen: Record<string, { before: string; after: string; unchanged: boolean; matchesTrainProcess: boolean }> = {};
  const run = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'));
  const t0 = process.hrtime.bigint();
  for (const policyName of RL3_POLICIES) {
    const model = await fileSystemModelProvider(dir).load(policyName) as tf.LayersModel;
    try {
      const before = weightsHash(model);
      const policy = greedyPolicy(model);
      for (const circuit of RL3_CIRCUITS) {
        const report = await evaluateCircuit(policy, { policyId: `rl3-dqn-seed-${seed}-${policyName}-w${before.slice(0, 12)}`, circuit });
        reports[`${policyName}-${circuit}`] = report;
        for (const e of report.episodes) {
          rows.push({
            protocolId: report.protocolId, policyId: report.policyId, seed, policy: policyName, circuit, start: e.startWaypoint,
            endReason: e.endReason, laps: e.completedLaps, transitions: e.transitions,
            lapTimesSeconds: e.lapTimesSeconds, simulationSeconds: e.simulationSeconds,
          });
          const r = await replay(policy, circuit, e.startWaypoint);
          const same = r.episode.endReason === e.endReason && r.episode.transitions === e.transitions && r.episode.completedLaps === e.completedLaps;
          if (!same) throw new Error(`replay differs from protocol episode: seed ${seed} ${policyName} ${circuit} start ${e.startWaypoint}`);
          trajectories[`${policyName}/${circuit}/${e.startWaypoint}`] = {
            policyId: report.policyId, transitions: e.transitions, completedLaps: e.completedLaps, endReason: e.endReason,
            lapEndSteps: r.lapEndSteps, everySteps: 1, points: r.points,
          };
        }
      }
      const after = weightsHash(model);
      frozen[policyName] = { before, after, unchanged: before === after, matchesTrainProcess: before === run.weightsSha256[policyName] };
      if (before !== after) throw new Error(`weights changed during evaluation (seed ${seed}, ${policyName})`);
      if (before !== run.weightsSha256[policyName]) throw new Error(`loaded weights differ from the training process (seed ${seed}, ${policyName})`);
    } finally {
      model.dispose();
    }
  }
  writeFileSync(join(dir, 'eval-episodes.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  writeJson(join(dir, 'eval-reports.json'), reports);
  writeJson(join(dir, 'trajectories.json'), trajectories);
  writeJson(join(dir, 'eval-run.json'), {
    process: 'rl3-bench eval (new process, weights loaded from disk)',
    seed, protocolId: CIRCUIT_PROTOCOL.id, frozenWeights: frozen,
    durationMs: Number(process.hrtime.bigint() - t0) / 1e6,
    finishedAt: new Date().toISOString(), ...runtime(),
  });
  console.log(JSON.stringify({ seed, rows: rows.map((r) => `${r.policy}/${r.circuit}/${r.start}:${r.endReason}:${r.laps}`) }));
}

// ── manifest ─────────────────────────────────────────────────────────────────
const RUN_FILES = [
  'train-episodes.jsonl', 'run.json', 'eval-episodes.jsonl', 'eval-reports.json', 'eval-run.json', 'trajectories.json',
  'untrained/model.json', 'untrained/weights.bin', 'trained/model.json', 'trained/weights.bin',
];
const GIT_SHA_RULE = `gitSha is git rev-parse HEAD at train time; after the artifacts are committed it is an ancestor of the commit that last modified ${OUT_DIR}/manifest.json`;

function manifest() {
  const missing: string[] = [];
  for (const seed of experiment.seeds) for (const f of RUN_FILES) if (!existsSync(join(seedDir(seed), f))) missing.push(`seed-${seed}/${f}`);
  if (missing.length) {
    console.error(JSON.stringify({ error: 'missing artifacts', missing }, null, 2));
    process.exit(1);
  }
  const runs = experiment.seeds.map((seed) => JSON.parse(readFileSync(join(seedDir(seed), 'run.json'), 'utf8')));
  const evalRuns = experiment.seeds.map((seed) => JSON.parse(readFileSync(join(seedDir(seed), 'eval-run.json'), 'utf8')));
  const budgets = new Set(runs.map((r) => r.envSteps));
  if (budgets.size !== 1 || !budgets.has(experiment.budget.envStepsPerRun)) throw new Error('runs do not all use the declared budget');
  const rows = experiment.seeds.flatMap((seed) => parseEvalLog(readFileSync(join(seedDir(seed), 'eval-episodes.jsonl'), 'utf8')));
  const options = { seeds: experiment.seeds, protocolId: CIRCUIT_PROTOCOL.id, starts: CIRCUIT_PROTOCOL.startWaypoints, targetLaps: CIRCUIT_PROTOCOL.targetLaps };
  const results = RL3_POLICIES.map((policy: Rl3Policy) => summarizePolicy(rows, { ...options, policy }));
  writeJson(join(outRoot, 'summary.json'), { protocolId: CIRCUIT_PROTOCOL.id, source: 'seed-<n>/eval-episodes.jsonl', ...summaryFile(results) });
  writeJson(join(outRoot, 'experiment.json'), {
    ...experiment,
    declaredPath: DECLARED,
    protocol: CIRCUIT_PROTOCOL,
    runtime: {
      gitSha: runs[0].gitSha,
      gitShaRule: GIT_SHA_RULE,
      allRunsSameGitSha: new Set(runs.map((r) => r.gitSha)).size === 1,
      nodeVersion: runs[0].nodeVersion,
      platform: runs[0].platform,
      tfjsVersion: runs[0].tfjsVersion,
      tfjsBackend: runs[0].tfjsBackend,
      trainingDurationMs: runs.reduce((s, r) => s + r.durationMs, 0),
      evaluationDurationMs: evalRuns.reduce((s, r) => s + r.durationMs, 0),
    },
    runs: runs.map((r, i) => ({
      seed: r.seed, envSteps: r.envSteps, episodes: r.episodes, trainingEndReasons: r.trainingEndReasons,
      partialEpisodeAtBudget: r.partialEpisodeAtBudget, startedAt: r.startedAt, finishedAt: r.finishedAt,
      durationMs: r.durationMs, msPerEnvStep: r.msPerEnvStep, gitSha: r.gitSha, gitDirtyAtRunTime: r.gitDirtyAtRunTime,
      evalGitSha: evalRuns[i].gitSha, frozenWeights: evalRuns[i].frozenWeights,
    })),
  });
  const artifact = (rel: string) => {
    const buf = readFileSync(join(outRoot, rel));
    return { path: rel, bytes: buf.byteLength, sha256: createHash('sha256').update(buf).digest('hex') };
  };
  writeJson(join(outRoot, 'manifest.json'), {
    gitSha: runs[0].gitSha,
    gitShaRule: GIT_SHA_RULE,
    protocolId: CIRCUIT_PROTOCOL.id,
    algorithm: experiment.algorithm,
    seeds: experiment.seeds,
    budget: experiment.budget,
    experiment: artifact('experiment.json'),
    summary: artifact('summary.json'),
    runs: Object.fromEntries(experiment.seeds.map((seed) => [
      String(seed), Object.fromEntries(RUN_FILES.map((f) => [f, artifact(`seed-${seed}/${f}`)])),
    ])),
  });
  console.log(JSON.stringify({ gitSha: runs[0].gitSha, artifacts: experiment.seeds.length * RUN_FILES.length + 2, out: relative(repoRoot, outRoot) }));
}

if (command === 'train') for (const seed of seeds) await train(seed);
else if (command === 'eval') for (const seed of seeds) await evaluate(seed);
else if (command === 'manifest') manifest();
else throw new Error('usage: rl3-bench.mts train|eval|manifest [--seed n] [--steps n --out dir]');
