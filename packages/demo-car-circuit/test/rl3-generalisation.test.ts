import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import * as tf from '@tensorflow/tfjs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { IgnitionEnv } from '@ignitionai/core';
import { DQNAgent } from '@ignitionai/backend-tfjs';
import { CIRCUIT_PROTOCOL, evaluateCircuit } from '../src/evaluation';
import { CircuitEnv } from '../src/circuit-env';
import { buildAgentConfig, runTraining, TrainingCircuit, type Rl3Experiment } from '../src/generalisation/training';
import { parseEvalLog, summarizePolicy, summaryFile, type EvalEpisodeRow } from '../src/generalisation/results';
import { loadRl3, type Rl3LoadResult } from '../src/generalisation/data';
import { getLanguage, keysOf, LOCALES, setLanguage } from '../src/generalisation/i18n';
import Rl3App, { balancedBandOffset, lapBandPx, lapBands, lapStyle, lapVisibleLengths, SeedTable, tableModel } from '../src/generalisation/Rl3App';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, '..');
const experiment = JSON.parse(readFileSync(join(pkg, 'rl3-generalisation-experiment.json'), 'utf8')) as Rl3Experiment;
const outRoot = join(pkg, 'src/public/rl3-generalisation');
const hasArtifacts = existsSync(join(outRoot, 'manifest.json'));

const weightsHash = (model: tf.LayersModel) => {
  const h = createHash('sha256');
  for (const w of model.getWeights()) h.update(Buffer.from((w.dataSync() as Float32Array).buffer));
  return h.digest('hex');
};

describe('RL 3: declared experiment', () => {
  it('uses circuit-evaluation-v1 unchanged, the RL 1/RL 2 seeds and one DQN config', () => {
    expect(experiment.protocolId).toBe(CIRCUIT_PROTOCOL.id);
    expect(CIRCUIT_PROTOCOL).toEqual({
      id: 'circuit-evaluation-v1',
      circuits: { training: { straightLength: 10, radius: 4, halfWidth: 2 }, test: { straightLength: 6, radius: 6, halfWidth: 2 } },
      startWaypoints: [0, 16, 32], maxSteps: 1500, targetLaps: 3, stepSeconds: 0.05,
    });
    expect(experiment.seeds).toEqual([11, 29, 47]);
    expect(experiment.training.circuit).toBe('training');
    expect(Number.isInteger(experiment.budget.envStepsPerRun)).toBe(true);
    const configs = experiment.seeds.map((s) => buildAgentConfig(experiment, s));
    for (const c of configs) {
      const { seed: _s, ...rest } = c;
      const { seed: _f, ...first } = configs[0];
      expect(rest).toEqual(first);
    }
  });

  it('only ever builds the training circuit while training', () => {
    const env = new TrainingCircuit(experiment, 11);
    const starts = new Set<number>();
    for (let episode = 0; episode < 40; episode++) {
      expect(env.world.track.straightLength).toBe(CIRCUIT_PROTOCOL.circuits.training.straightLength);
      expect(env.world.track.curveRadius).toBe(CIRCUIT_PROTOCOL.circuits.training.radius);
      starts.add(env.startWaypoint);
      while (!env.done()) env.step(0);
      env.reset();
    }
    expect(starts.size).toBeGreaterThan(5);
    for (const s of starts) expect(s >= 0 && s <= 63).toBe(true);
  });
});

describe('RL 3: the frozen evaluation cannot train', () => {
  it('leaves a real DQN unchanged: no train(), no remember(), same weights', async () => {
    await tf.setBackend('cpu');
    const agent = new DQNAgent({ ...buildAgentConfig(experiment, 11), memorySize: 100, batchSize: 4 });
    try {
      // A few training steps so that train() would change the weights if it were called.
      await runTraining({ experiment, seed: 11, agent, envSteps: 40 });
      const train = vi.spyOn(agent, 'train');
      const remember = vi.spyOn(agent, 'remember');
      const before = weightsHash(agent.getModel());
      for (const circuit of ['training', 'test'] as const) {
        const report = await evaluateCircuit(agent, { policyId: `probe-${circuit}`, circuit });
        expect(report.protocolId).toBe('circuit-evaluation-v1');
        expect(report.episodes.map((e) => e.startWaypoint)).toEqual([0, 16, 32]);
      }
      expect(train).not.toHaveBeenCalled();
      expect(remember).not.toHaveBeenCalled();
      expect(weightsHash(agent.getModel())).toBe(before);
    } finally {
      agent.dispose();
    }
  }, 120_000);

  it('the evaluation loop agent refuses remember() and train()', async () => {
    // evaluateCircuit installs its own loop agent; a training step on that loop must throw.
    const seen: IgnitionEnv[] = [];
    const original = IgnitionEnv.prototype.inferStep;
    const spy = vi.spyOn(IgnitionEnv.prototype, 'inferStep').mockImplementation(function (this: IgnitionEnv) {
      seen.push(this);
      return original.call(this);
    });
    try {
      await evaluateCircuit({ getAction: async () => 0 }, { policyId: 'left-only', circuit: 'test' });
    } finally {
      spy.mockRestore();
    }
    expect(seen.length).toBeGreaterThan(0);
    const loopAgent = seen[0].agent!;
    expect(() => loopAgent.remember({ state: [0], action: 0, reward: 0, nextState: [0], terminated: false, truncated: false })).toThrow('cannot record');
    await expect(loopAgent.train()).rejects.toThrow('cannot train');
  });
});

describe('RL 3: short training run', () => {
  it('replays the same episodes with the same seed and logs one line per episode', async () => {
    await tf.setBackend('cpu');
    const run = async () => {
      const agent = new DQNAgent(buildAgentConfig(experiment, 29));
      try {
        const r = await runTraining({ experiment, seed: 29, agent, envSteps: 300 });
        return { r, w: weightsHash(agent.getModel()) };
      } finally {
        agent.dispose();
      }
    };
    const a = await run();
    const b = await run();
    expect(a.r.episodes).toEqual(b.r.episodes);
    expect(a.w).toBe(b.w);
    expect(a.r.episodes.length).toBeGreaterThan(0);
    for (const e of a.r.episodes) {
      expect(e).toMatchObject({ seed: 29, phase: 'train', circuit: 'training' });
      expect(['success', 'off-track', 'time-limit']).toContain(e.endReason);
    }
    const logged = a.r.episodes.reduce((s, e) => s + e.transitions, 0) + a.r.partialEpisodeAtBudget.transitions;
    expect(logged).toBe(300);
  }, 120_000);
});

describe('RL 3: reading the logs', () => {
  const row = (over: Partial<EvalEpisodeRow>): EvalEpisodeRow => ({
    protocolId: 'circuit-evaluation-v1', policyId: 'p', seed: 11, policy: 'trained', circuit: 'training', start: 0,
    endReason: 'success', laps: 3, transitions: 900, lapTimesSeconds: [15, 15, 15], simulationSeconds: 45, ...over,
  });
  const opts = { policy: 'trained' as const, seeds: [11], protocolId: 'circuit-evaluation-v1', starts: [0, 16, 32], targetLaps: 3 };

  it('counts successes, laps, off-track exits and truncations per circuit', () => {
    const rows = [
      row({}), row({ start: 16 }), row({ start: 32, endReason: 'off-track', laps: 1, transitions: 400 }),
      row({ circuit: 'test', endReason: 'off-track', laps: 0, transitions: 41 }),
      row({ circuit: 'test', start: 16, endReason: 'time-limit', laps: 2, transitions: 1500 }),
      row({ circuit: 'test', start: 32 }),
    ];
    const r = summarizePolicy(rows, opts);
    expect(r.seeds[0].training).toMatchObject({ successes: 2, laps: 7, offTrack: 1, truncated: 0, maxLaps: 9 });
    expect(r.seeds[0].test).toMatchObject({ successes: 1, laps: 5, offTrack: 1, truncated: 1 });
    expect(r.seeds[0].successGap).toBeCloseTo(1 / 3);
    expect(r.seeds[0].lapGap).toBeCloseTo(2 / 9);
  });

  it('refuses another protocol, missing starts and two policies for one seed', () => {
    const ok = [0, 16, 32].flatMap((start) => [row({ start }), row({ start, circuit: 'test' })]);
    expect(() => summarizePolicy(ok.map((r) => ({ ...r, protocolId: 'circuit-evaluation-v2' })), opts)).toThrow('protocol');
    expect(() => summarizePolicy(ok.slice(1), opts)).toThrow('starts');
    expect(() => summarizePolicy(ok.map((r) => (r.circuit === 'test' ? { ...r, policyId: 'other' } : r)), opts)).toThrow('same policyId');
    expect(() => parseEvalLog('{"seed":1}\n')).toThrow('line 1');
  });

  it('has the same keys in French and English', () => {
    expect(keysOf(LOCALES.en).sort()).toEqual(keysOf(LOCALES.fr).sort());
    const all = JSON.stringify(LOCALES).toLowerCase();
    expect(all).not.toMatch(/généralise|generalizes|generalises|meilleur|\bbest\b/);
  });
});

describe('RL 3: laps drawn in alternating vertical bands', () => {
  it('bands are 8 px wide from 720 px of viewport, 6 px below', () => {
    expect(lapBandPx(1280)).toBe(8);
    expect(lapBandPx(720)).toBe(8);
    expect(lapBandPx(719)).toBe(6);
    expect(lapBandPx(390)).toBe(6);
  });

  it('lap k gets the bands of index ≡ k − 1 (mod 3), which tile the viewBox width without overlap', () => {
    for (const [renderedPx, bandPx, offsetPx] of [[594, 8, 0], [594, 8, 13], [153, 6, 0], [153, 6, 17], [300, 8, 23]] as const) {
      const bands = lapBands(renderedPx, bandPx, offsetPx);
      expect(bands).toHaveLength(3);
      const unitsPerPx = 24 / renderedPx;
      bands.forEach((laps, k) => {
        expect(laps.length).toBeGreaterThan(0);
        for (const b of laps) {
          expect(b.index % 3).toBe(k);
          // Band i starts i·bandPx − offsetPx screen pixels from the left edge (cut at the edge).
          expect(b.x).toBeCloseTo(Math.max(-12, -12 + (b.index * bandPx - offsetPx) * unitsPerPx), 9);
          expect(b.width).toBeLessThanOrEqual(bandPx * unitsPerPx + 1e-9);
        }
      });
      const all = bands.flat().sort((a, b) => a.index - b.index);
      for (let i = 1; i < all.length; i++) {
        expect(all[i].index).toBe(all[i - 1].index + 1);
        expect(all[i].x).toBeCloseTo(all[i - 1].x + all[i - 1].width, 9);
      }
      expect(all[0].x).toBe(-12);
      expect(all.at(-1)!.x + all.at(-1)!.width).toBeCloseTo(12, 9);
      // Every band but the two cut at the edges is bandPx wide on screen.
      for (const b of all.slice(1, -1)) expect(b.width / unitsPerPx).toBeCloseTo(bandPx, 9);
    }
  });

  it('chooses the band origin that evens out what each lap shows, the dashed lap keeping 6 px of ink out of 9', () => {
    // Three nearly identical laps of an oval (straights 10, radius 4), as in the logs.
    const lap = (shift: number) => {
      const pts: [number, number][] = [];
      for (let i = 0; i <= 400; i++) {
        const s = (i / 400) * (20 + 8 * Math.PI);
        let p: [number, number];
        if (s < 10) p = [-5 + s, 4];
        else if (s < 10 + 4 * Math.PI) { const a = Math.PI / 2 - (s - 10) / 4; p = [5 + 4 * Math.cos(a), 4 * Math.sin(a)]; }
        else if (s < 20 + 4 * Math.PI) p = [5 - (s - 10 - 4 * Math.PI), -4];
        else { const a = -Math.PI / 2 - (s - 20 - 4 * Math.PI) / 4; p = [-5 + 4 * Math.cos(a), 4 * Math.sin(a)]; }
        pts.push([p[0] + shift, p[1]]);
      }
      return pts;
    };
    const laps = [lap(0), lap(0.02), lap(-0.02)];
    for (const [renderedPx, bandPx] of [[594, 8], [153, 6]] as const) {
      const offset = balancedBandOffset(laps, renderedPx, bandPx);
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset).toBeLessThan(3 * bandPx);
      const share = (o: number) => { const l = lapVisibleLengths(laps, renderedPx, bandPx, o); const t = l[0] + l[1] + l[2]; return l.map((x) => x / t); };
      const chosen = share(offset);
      for (let o = 0; o < 3 * bandPx; o++) expect(Math.min(...chosen)).toBeGreaterThanOrEqual(Math.min(...share(o)) - 1e-12);
      for (const x of chosen) expect(x).toBeGreaterThan(0.25);
    }
    // A single lap needs no balancing.
    expect(balancedBandOffset([lap(0)], 594, 8)).toBe(0);
  });

  it('keeps one style per lap: solid, 0.55, dashes 6 3', () => {
    expect(lapStyle(0)).toEqual({ opacity: 1 });
    expect(lapStyle(1)).toEqual({ opacity: 0.55 });
    expect(lapStyle(2)).toEqual({ opacity: 1, dash: '6 3' });
  });
});

describe('RL 3: min–max card on narrow screens', () => {
  const row = (over: Partial<EvalEpisodeRow>): EvalEpisodeRow => ({
    protocolId: 'circuit-evaluation-v1', policyId: 'p', seed: 11, policy: 'trained', circuit: 'training', start: 0,
    endReason: 'success', laps: 3, transitions: 900, lapTimesSeconds: [15, 15, 15], simulationSeconds: 45, ...over,
  });
  const seeds = [11, 29, 47];
  const rows = seeds.flatMap((seed) => [0, 16, 32].flatMap((start) => [
    row({ seed, start, policyId: `p${seed}` }),
    // Seed 29 leaves the track once on the unseen circuit, seed 47 hits the step limit once.
    seed === 29 && start === 16 ? row({ seed, start, circuit: 'test', policyId: `p${seed}`, endReason: 'off-track', laps: 1, transitions: 300 })
      : seed === 47 && start === 32 ? row({ seed, start, circuit: 'test', policyId: `p${seed}`, endReason: 'time-limit', laps: 2, transitions: 1500 })
        : row({ seed, start, circuit: 'test', policyId: `p${seed}` }),
  ]));
  const trained = summarizePolicy(rows, { policy: 'trained', seeds, protocolId: 'circuit-evaluation-v1', starts: [0, 16, 32], targetLaps: 3 });
  const cardRows = (html: string) => {
    const card = html.split('data-testid="rl3-card-range"')[1].split('data-testid="rl3-card-total"')[0];
    return Object.fromEntries(['successes', 'laps', 'offTrack', 'truncated'].map((m) => {
      const cells = card.split(`data-testid="rl3-range-${m}"`)[1].split('</div>')[0].match(/<span[^>]*>([^<]*)<\/span>/g)!;
      return [m, cells.map((c) => c.replace(/<[^>]+>/g, ''))];
    }));
  };

  it('shows min–max over the 3 seeds, known then unseen, in French and English', () => {
    const before = getLanguage();
    try {
      setLanguage('fr');
      const fr = renderToStaticMarkup(createElement(SeedTable, { trained, narrow: true, lang: 'fr' }));
      expect(fr).toContain('min–max sur 3 graines');
      expect(fr.indexOf('rl3-card-47')).toBeLessThan(fr.indexOf('rl3-card-range'));
      expect(fr.indexOf('rl3-card-range')).toBeLessThan(fr.indexOf('rl3-card-total'));
      expect(cardRows(fr)).toEqual({
        successes: ['Épisodes à 3 tours', '3–3', '2–3', ''],
        laps: ['Tours finis', '9–9', '7–9', ''],
        offTrack: ['Sorties de piste', '0–0', '0–1', ''],
        truncated: ['Troncatures', '0–0', '0–1', ''],
      });
      setLanguage('en');
      const en = renderToStaticMarkup(createElement(SeedTable, { trained, narrow: true, lang: 'en' }));
      expect(en).toContain('min–max over 3 seeds');
      expect(cardRows(en).laps).toEqual(['Completed laps', '9–9', '7–9', '']);
      // Same numbers as the wide table.
      const model = tableModel(trained);
      expect(model.range.test.laps).toEqual([7, 9]);
      const wide = renderToStaticMarkup(createElement(SeedTable, { trained, narrow: false, lang: 'en' }));
      expect(wide.split('data-testid="rl3-row-range-test"')[1].split('</tr>')[0]).toContain('7–9');
      expect(wide).not.toContain('rl3-card-range');
    } finally {
      setLanguage(before);
    }
  });
});

/** Serves src/public over a fake fetch, with optional per-URL overrides. */
function fakeFetch(overrides: Record<string, string | null> = {}): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    const rel = url.replace(/^\//, '');
    if (rel in overrides) {
      const body = overrides[rel];
      return body === null ? new Response('', { status: 404 }) : new Response(body, { status: 200 });
    }
    const path = join(pkg, 'src/public', rel);
    if (!existsSync(path)) return new Response('', { status: 404 });
    return new Response(readFileSync(path), { status: 200 });
  }) as typeof fetch;
}

describe.skipIf(!hasArtifacts)('RL 3: versioned artifacts', () => {
  const manifest = hasArtifacts ? JSON.parse(readFileSync(join(outRoot, 'manifest.json'), 'utf8')) : null;
  const read = (rel: string) => readFileSync(join(outRoot, rel));

  it('every artifact matches its sha256 and byte count in the manifest', () => {
    const entries = [manifest.experiment, manifest.summary, ...Object.values(manifest.runs).flatMap((r) => Object.values(r as object))];
    for (const a of entries as { path: string; bytes: number; sha256: string }[]) {
      const buf = read(a.path);
      expect(buf.byteLength, a.path).toBe(a.bytes);
      expect(createHash('sha256').update(buf).digest('hex'), a.path).toBe(a.sha256);
    }
  });

  it('used the declared budget, seeds and agent, and evaluated unchanged weights', () => {
    const pub = JSON.parse(read('experiment.json').toString());
    for (const key of ['experiment', 'protocolId', 'seeds', 'algorithm', 'training', 'budget', 'agent'] as const) {
      expect(pub[key], key).toEqual(experiment[key]);
    }
    expect(pub.protocol).toEqual(JSON.parse(JSON.stringify(CIRCUIT_PROTOCOL)));
    for (const r of pub.runs) {
      expect(r.envSteps).toBe(experiment.budget.envStepsPerRun);
      for (const policy of ['trained', 'untrained']) {
        expect(r.frozenWeights[policy].unchanged).toBe(true);
        expect(r.frozenWeights[policy].matchesTrainProcess).toBe(true);
      }
    }
  });

  it('train-episodes.jsonl covers the whole budget, one line per episode', () => {
    for (const seed of experiment.seeds) {
      const run = JSON.parse(read(`seed-${seed}/run.json`).toString());
      const lines = read(`seed-${seed}/train-episodes.jsonl`).toString().trim().split('\n').map((l) => JSON.parse(l));
      expect(lines).toHaveLength(run.episodes);
      const steps = lines.reduce((s: number, e: { transitions: number }) => s + e.transitions, 0) + run.partialEpisodeAtBudget.transitions;
      expect(steps).toBe(experiment.budget.envStepsPerRun);
      expect(lines.every((e: { circuit: string; seed: number }) => e.circuit === 'training' && e.seed === seed)).toBe(true);
    }
  });

  it('summary.json is exactly what the logs give', () => {
    const rows = experiment.seeds.flatMap((seed) => parseEvalLog(read(`seed-${seed}/eval-episodes.jsonl`).toString()));
    expect(rows).toHaveLength(experiment.seeds.length * 2 * 2 * 3);
    const options = { seeds: experiment.seeds, protocolId: CIRCUIT_PROTOCOL.id, starts: CIRCUIT_PROTOCOL.startWaypoints, targetLaps: 3 };
    const recomputed = summaryFile((['trained', 'untrained'] as const).map((policy) => summarizePolicy(rows, { ...options, policy })));
    const summary = JSON.parse(read('summary.json').toString());
    expect(summary.trained).toEqual(JSON.parse(JSON.stringify(recomputed.trained)));
    expect(summary.untrained).toEqual(JSON.parse(JSON.stringify(recomputed.untrained)));
  });

  it('trajectories replay the logged episodes and an off-track end is off the track', () => {
    for (const seed of experiment.seeds) {
      const rows = parseEvalLog(read(`seed-${seed}/eval-episodes.jsonl`).toString());
      const traj = JSON.parse(read(`seed-${seed}/trajectories.json`).toString());
      for (const r of rows) {
        const tr = traj[`${r.policy}/${r.circuit}/${r.start}`];
        expect(tr.points.length - 1).toBe(r.transitions);
        expect(tr.lapEndSteps).toHaveLength(r.laps);
        expect(tr.endReason).toBe(r.endReason);
        const c = CIRCUIT_PROTOCOL.circuits[r.circuit];
        const env = new CircuitEnv(c.straightLength, c.radius, c.halfWidth);
        const [x, y] = tr.points.at(-1);
        // Positions are rounded to 1e-3; allow that much at the edge.
        if (r.endReason === 'off-track') expect(Math.abs(env.track.nearestPoint(x, y).signedDistance)).toBeGreaterThan(c.halfWidth - 2e-3);
        else expect(Math.abs(env.track.nearestPoint(x, y).signedDistance)).toBeLessThanOrEqual(c.halfWidth + 2e-3);
      }
    }
  });

  it('the page shows the numbers of the logs (FR)', async () => {
    const result = await loadRl3('/rl3-generalisation/manifest.json', fakeFetch());
    expect(result.kind).toBe('loaded');
    if (result.kind !== 'loaded') return;
    const summary = JSON.parse(read('summary.json').toString());
    expect(result.data.trained.totals).toEqual(summary.trained.totals);
    expect(result.data.trajectories.ok).toBe(true);
    const html = renderToStaticMarkup(createElement(Rl3App, { initial: result }));
    const tr = summary.trained.totals.training;
    const te = summary.trained.totals.test;
    expect(html).toContain(`Sur le circuit d&#x27;entraînement, ${tr.successes} épisodes sur ${tr.episodes} bouclent 3 tours ; sur le circuit inédit, ${te.successes} sur ${te.episodes}.`);
    expect(html).toContain(`Tours finis : ${tr.laps} sur ${tr.maxLaps}`);
    const model = tableModel(result.data.trained);
    for (const p of model.per) {
      for (const circuit of ['training', 'test'] as const) {
        const s = summary.trained.seeds.find((x: { seed: number }) => x.seed === p.seed)[circuit];
        const rowHtml = html.split(`data-testid="rl3-row-${p.seed}-${circuit}"`)[1].split('</tr>')[0];
        expect(rowHtml).toContain(`${s.successes} / 3`);
        expect(rowHtml).toContain(`${s.laps} / 9`);
        expect(rowHtml).toContain(`${s.offTrack} / 3`);
        expect(rowHtml).toContain(`${s.truncated} / 3`);
      }
    }
    // 18 cells, each with its end reason from the log.
    const cells = html.match(/data-testid="rl3-cell-\d+-(training|test)-\d+" data-end="[a-z-]+"/g) ?? [];
    expect(cells).toHaveLength(18);
    const rows = experiment.seeds.flatMap((seed) => parseEvalLog(read(`seed-${seed}/eval-episodes.jsonl`).toString())).filter((r) => r.policy === 'trained');
    for (const r of rows) expect(html).toContain(`data-testid="rl3-cell-${r.seed}-${r.circuit}-${r.start}" data-end="${r.endReason}"`);
    expect(html).not.toMatch(/généralise|generali[sz]es/i);
    // Each lap is clipped to its own bands; the viewBox is unchanged.
    expect(html.match(/viewBox="-12 -10 24 20"/g)).toHaveLength(2);
    for (const circuit of ['training', 'test']) {
      for (const lap of [1, 2, 3]) {
        const clip = html.split(`<clipPath id="rl3-clip-${circuit}-lap-${lap}"`)[1].split('</clipPath>')[0];
        const indices = [...clip.matchAll(/data-band="(\d+)"/g)].map((m) => Number(m[1]));
        expect(indices.length).toBeGreaterThan(5);
        for (const i of indices) expect(i % 3).toBe(lap - 1);
        const path = html.split(`data-testid="rl3-traj-${circuit}-lap-${lap}"`)[1].split('/>')[0];
        expect(path).toContain(`clip-path="url(#rl3-clip-${circuit}-lap-${lap})"`);
      }
    }
    // Lap legend: a 16 px sample in each lap's style in front of each label.
    const legend = html.split('data-testid="rl3-lap-legend"')[1].split('</p>')[0];
    for (const lap of [1, 2, 3]) {
      expect(legend).toMatch(new RegExp(`data-testid="rl3-lap-sample-${lap}" width="16"[^]*?</svg>tour ${lap}`));
    }
    expect(legend).toContain('stroke-dasharray="6 3"');
    expect(legend).toContain('stroke-opacity="0.55"');
    // Wide layout: policyId in each panel.
    expect(html.match(/rl3-status-(training|test)"[^]*?politique rl3-dqn-seed-11/g)).toHaveLength(2);
  });

  it('shows no comparison when a log is missing, the protocol differs or the policy differs', async () => {
    const expectState = async (overrides: Record<string, string | null>, kind: Rl3LoadResult['kind']) => {
      const result = await loadRl3('/rl3-generalisation/manifest.json', fakeFetch(overrides));
      expect(result.kind).toBe(kind);
      const html = renderToStaticMarkup(createElement(Rl3App, { initial: result }));
      expect(html).not.toContain('rl3-matrix');
      expect(html).not.toContain('rl3-table');
      expect(html).not.toContain('rl3-side-by-side');
      return html;
    };
    const missing = await expectState({ 'rl3-generalisation/seed-29/eval-episodes.jsonl': null, 'rl3-generalisation/seed-47/eval-reports.json': null }, 'missing');
    expect(missing).toContain('seed-29/eval-episodes.jsonl');
    expect(missing).toContain('seed-47/eval-reports.json');
    const m = read('manifest.json').toString();
    await expectState({ 'rl3-generalisation/manifest.json': m.replace('"circuit-evaluation-v1"', '"circuit-evaluation-v2"') }, 'protocol');
    const log = read('seed-11/eval-episodes.jsonl').toString();
    const changed = log.split('\n').map((l) => (l.includes('"circuit":"test"') && l.includes('"policy":"trained"') ? l.replace(/"policyId":"[^"]+"/, '"policyId":"other"') : l)).join('\n');
    await expectState({ 'rl3-generalisation/seed-11/eval-episodes.jsonl': changed }, 'policy');
    // Trajectories missing: only the top view is hidden.
    const result = await loadRl3('/rl3-generalisation/manifest.json', fakeFetch({ 'rl3-generalisation/seed-47/trajectories.json': null }));
    expect(result.kind).toBe('loaded');
    const html = renderToStaticMarkup(createElement(Rl3App, { initial: result }));
    expect(html).toContain('rl3-trace-error');
    expect(html).toContain('rl3-matrix');
  });
});
