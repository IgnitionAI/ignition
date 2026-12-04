import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { OvalTrack } from '../track';
import { CIRCUIT_PROTOCOL } from '../evaluation';
import { getLanguage, setLanguage, subscribe, t, type Language } from './i18n';
import {
  loadRl3, manifestOverride, rl3ManifestUrl,
  type Rl3Data, type Rl3LoadResult, type Rl3Problem, type Trajectory,
} from './data';
import { RL3_CIRCUITS, type CircuitCounts, type EvalEpisodeRow, type PolicyResult, type Rl3Circuit, type Rl3EndReason } from './results';

// Condition hues at equal relative luminance (0.389 / 0.391), same weight everywhere.
export const HUE: Record<Rl3Circuit, string> = { training: '#5eadf5', test: '#e8954a' };
const TEXT = '#e2e8f0';
const MUTED = '#94a3b8';
const BORDER = '#334155';
const EDGE = '#64748b';
const ACTIVE = '#4f46e5';
const NARROW = 720;
const STEPS_PER_FRAME = 4;
/** Tutorial URL; the link is shown only once the tutorial is published. */
export const RL3_TUTORIAL_URL: string | null = null;

// ── hooks ────────────────────────────────────────────────────────────────────

function useLanguage(): Language {
  return useSyncExternalStore(subscribe, getLanguage, getLanguage);
}

function subscribeResize(listener: () => void) {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}

function useWidth(): number {
  return useSyncExternalStore(subscribeResize, () => window.innerWidth, () => 1280);
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// ── formatting ───────────────────────────────────────────────────────────────

export function formatDecimal(value: number, lang: Language, digits = 2): string {
  const text = value.toFixed(digits);
  return lang === 'fr' ? text.replace('.', ',') : text;
}

export function formatInt(value: number, lang: Language): string {
  // fr-FR groups with a narrow no-break space.
  return value.toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-US');
}

/** Signed integer with a true minus sign: "+2", "−3", "0". */
export function formatSignedInt(value: number): string {
  if (value > 0) return `+${value}`;
  if (value < 0) return `−${Math.abs(value)}`;
  return '0';
}

export function formatSignedDecimal(value: number, lang: Language, digits = 2): string {
  const rounded = Number(value.toFixed(digits));
  const body = formatDecimal(Math.abs(rounded), lang, digits);
  if (rounded > 0) return `+${body}`;
  if (rounded < 0) return `−${body}`;
  return body;
}

const endText = (end: Rl3EndReason) =>
  end === 'success' ? t('rl3.end.success') : end === 'off-track' ? t('rl3.end.offTrack') : t('rl3.end.timeLimit', { maxSteps: formatInt(CIRCUIT_PROTOCOL.maxSteps, getLanguage()) });

const endSymbol = (end: Rl3EndReason) => (end === 'success' ? '●' : end === 'off-track' ? '×' : '□');

// ── page ─────────────────────────────────────────────────────────────────────

type State = { status: 'loading' } | { status: 'done'; result: Rl3LoadResult };

export default function Rl3App({ initial }: { initial?: Rl3LoadResult }) {
  const lang = useLanguage();
  const width = useWidth();
  const narrow = width < NARROW;
  const [state, setState] = useState<State>(initial ? { status: 'done', result: initial } : { status: 'loading' });

  useEffect(() => {
    if (initial) return;
    let cancelled = false;
    const url = manifestOverride(window.location.search, window.location.href) ?? rl3ManifestUrl();
    loadRl3(url)
      .then((result) => { if (!cancelled) setState({ status: 'done', result }); })
      .catch((cause) => {
        if (!cancelled) setState({ status: 'done', result: { kind: 'format', problems: [{ url, format: String(cause) }] } });
      });
    return () => { cancelled = true; };
  }, [initial]);

  const result = state.status === 'done' ? state.result : null;
  const data = result?.kind === 'loaded' ? result.data : null;

  return (
    <div style={page} data-testid="rl3-page">
      <header style={headerStyle}>
        <div style={{ minWidth: 0 }}>
          <h1 style={{ margin: 0, fontSize: narrow ? 28 : 32, fontWeight: 700 }}>{t('rl3.heading')}</h1>
          {data && (
            <p data-testid="rl3-subtitle" style={{ color: MUTED, margin: '8px 0 0' }}>
              {t('rl3.subtitle', { sha: data.manifest.gitSha.slice(0, 12), protocolId: data.manifest.protocolId, seeds: data.manifest.seeds.join(', ') })}
            </p>
          )}
        </div>
        <LanguageSwitcher lang={lang} />
      </header>

      {state.status === 'loading' && <p data-testid="rl3-loading" style={{ marginTop: 16 }}>{t('rl3.loading')}</p>}
      {result && result.kind !== 'loaded' && <GlobalError result={result} />}
      {data && <Loaded data={data} narrow={narrow} width={width} lang={lang} />}
    </div>
  );
}

function problemText(p: Rl3Problem): string {
  if (p.format) return t('rl3.error.format', { url: p.url });
  return p.status === undefined ? t('rl3.error.missing', { url: p.url }) : t('rl3.error.missingStatus', { url: p.url, status: p.status });
}

function ProblemList({ problems }: { problems: Rl3Problem[] }) {
  return (
    <ul style={{ margin: '8px 0', paddingLeft: 20, wordBreak: 'break-all' }}>
      {problems.map((p) => <li key={p.url} data-detail={p.format}>{problemText(p)}</li>)}
    </ul>
  );
}

function GlobalError({ result }: { result: Exclude<Rl3LoadResult, { kind: 'loaded' }> }) {
  const testId = { missing: 'rl3-error', format: 'rl3-format-error', protocol: 'rl3-protocol-error', policy: 'rl3-policy-error' }[result.kind];
  return (
    <section data-testid={testId} role="alert" style={{ ...alertBox, marginTop: 16 }}>
      {(result.kind === 'missing' || result.kind === 'format') && <ProblemList problems={result.problems} />}
      {result.kind === 'protocol' && <p style={{ margin: 0 }}>{t('rl3.error.protocol', { protocolId: CIRCUIT_PROTOCOL.id })} ({result.protocolId})</p>}
      {result.kind === 'policy' && <p style={{ margin: 0 }}>{t('rl3.error.policy', { seed: result.seed })}</p>}
      <p style={{ margin: '8px 0 0' }}>{t('rl3.error.noSimulation')}</p>
    </section>
  );
}

function Loaded({ data, narrow, width, lang }: { data: Rl3Data; narrow: boolean; width: number; lang: Language }) {
  const seeds = data.manifest.seeds;
  const [seed, setSeed] = useState(seeds[0]);
  const [start, setStart] = useState<number>(CIRCUIT_PROTOCOL.startWaypoints[0]);
  const select = (s: number, st: number) => { setSeed(s); setStart(st); };
  return (
    <>
      <ProtocolBlock data={data} lang={lang} />
      <SideBySide data={data} seed={seed} start={start} select={select} narrow={narrow} width={width} lang={lang} />
      <Matrix trained={data.trained} seed={seed} start={start} select={select} narrow={narrow} lang={lang} />
      <SeedTable trained={data.trained} narrow={narrow} lang={lang} />
      <Reading trained={data.trained} />
    </>
  );
}

// ── A. protocol ──────────────────────────────────────────────────────────────

function ProtocolBlock({ data, lang }: { data: Rl3Data; lang: Language }) {
  const p = data.experiment.protocol;
  const c = p.circuits;
  return (
    <section data-testid="rl3-protocol" style={{ ...block, marginTop: 16 }}>
      <h2 style={h2}>{t('rl3.protocol.title')}</h2>
      <p style={{ margin: 0 }}>
        {t('rl3.protocol.line', { maxSteps: formatInt(p.maxSteps, lang), laps: p.targetLaps, starts: p.startWaypoints.join(', ') })}
      </p>
      <p style={{ margin: '8px 0 0' }}>{t('rl3.protocol.samePolicy')}</p>
      <p style={{ margin: '8px 0 0', color: MUTED }}>
        {t('rl3.protocol.circuits', {
          trainingStraight: c.training.straightLength, trainingRadius: c.training.radius, trainingHalf: c.training.halfWidth,
          testStraight: c.test.straightLength, testRadius: c.test.radius, testHalf: c.test.halfWidth,
        })}
      </p>
      <p data-testid="rl3-training" style={{ margin: '8px 0 0', color: MUTED }}>
        {t('rl3.protocol.training', {
          algorithm: data.experiment.algorithm.toUpperCase(),
          layers: `[${data.experiment.agent.hiddenLayers.join(', ')}]`,
          steps: formatInt(data.experiment.budget.envStepsPerRun, lang),
        })}
      </p>
    </section>
  );
}

// ── B. side-by-side top view ─────────────────────────────────────────────────

const tracks: Record<Rl3Circuit, OvalTrack> = {
  training: new OvalTrack(CIRCUIT_PROTOCOL.circuits.training.straightLength, CIRCUIT_PROTOCOL.circuits.training.radius, CIRCUIT_PROTOCOL.circuits.training.halfWidth),
  test: new OvalTrack(CIRCUIT_PROTOCOL.circuits.test.straightLength, CIRCUIT_PROTOCOL.circuits.test.radius, CIRCUIT_PROTOCOL.circuits.test.halfWidth),
};

/** Right-hand unit normal at waypoint i (signedDistance > 0 side in track.ts). */
function normalAt(track: OvalTrack, i: number): [number, number] {
  const w = track.waypoints;
  const a = w[i];
  const b = w[(i + 1) % w.length];
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  return [Math.sin(angle), -Math.cos(angle)];
}

function edges(track: OvalTrack) {
  const left: [number, number][] = [];
  const right: [number, number][] = [];
  track.waypoints.forEach((p, i) => {
    const [nx, ny] = normalAt(track, i);
    right.push([p.x + nx * track.halfWidth, p.y + ny * track.halfWidth]);
    left.push([p.x - nx * track.halfWidth, p.y - ny * track.halfWidth]);
  });
  return { left, right };
}

// SVG y points down; the world y points up.
const sv = ([x, y]: [number, number]) => `${x.toFixed(3)},${(-y).toFixed(3)}`;
const pathOf = (pts: [number, number][], close = false) => `M${pts.map(sv).join('L')}${close ? 'Z' : ''}`;

function splitLaps(traj: Trajectory, upTo: number): [number, number][][] {
  const bounds = [0, ...traj.lapEndSteps, traj.points.length - 1];
  const parts: [number, number][][] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const from = bounds[i];
    const to = Math.min(bounds[i + 1], upTo);
    if (to > from) parts.push(traj.points.slice(from, to + 1));
  }
  return parts;
}

export const lapStyle = (lap: number): { opacity: number; dash?: string } =>
  // Lap 1 solid, lap 2 faded, lap 3 dashed (index 0 = lap 1).
  lap === 1 ? { opacity: 0.55 } : lap === 2 ? { opacity: 1, dash: '6 3' } : { opacity: 1 };

// The three laps follow almost the same path: each one is drawn only inside its own
// vertical bands (3 phases), so that none of them hides another.
const VIEW_X = -12;
const VIEW_Y = -10;
const VIEW_W = 24;
const VIEW_H = 20;
export const LAP_PHASES = 3;

/** Band width in screen pixels: 8 px from 720 px of viewport, 6 px below. */
export const lapBandPx = (viewportWidth: number) => (viewportWidth >= NARROW ? 8 : 6);

/**
 * Vertical bands of the viewBox for each lap (index 0 = lap 1), in viewBox units.
 * Band i spans the screen pixels [i·bandPx − offsetPx, (i+1)·bandPx − offsetPx] from the left
 * edge of the SVG (cut to the viewBox), and belongs to lap (i mod 3) + 1.
 */
export function lapBands(renderedPx: number, bandPx: number, offsetPx = 0): { x: number; width: number; index: number }[][] {
  const unitsPerPx = VIEW_W / Math.max(1, renderedPx);
  const bands: { x: number; width: number; index: number }[][] = Array.from({ length: LAP_PHASES }, () => []);
  for (let i = 0; (i * bandPx - offsetPx) * unitsPerPx < VIEW_W - 1e-9; i++) {
    const from = Math.max(VIEW_X, VIEW_X + (i * bandPx - offsetPx) * unitsPerPx);
    const to = Math.min(VIEW_X + VIEW_W, VIEW_X + ((i + 1) * bandPx - offsetPx) * unitsPerPx);
    if (to - from > 1e-9) bands[i % LAP_PHASES].push({ x: from, width: to - from, index: i });
  }
  return bands;
}

/** Share of ink kept by each lap style: the 6 3 dashes keep 6 px out of 9. */
export const LAP_INK = [1, 1, 6 / 9];

/**
 * Length of each lap drawn inside its own bands, weighted by the ink of its style
 * (index 0 = lap 1), for a band origin shifted by offsetPx.
 */
export function lapVisibleLengths(laps: [number, number][][], renderedPx: number, bandPx: number, offsetPx: number): number[] {
  const pxPerUnit = Math.max(1, renderedPx) / VIEW_W;
  return laps.slice(0, LAP_PHASES).map((pts, lap) => {
    let length = 0;
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      const pieces = 4;
      const piece = Math.hypot(x1 - x0, y1 - y0) / pieces;
      for (let j = 0; j < pieces; j++) {
        const x = x0 + ((j + 0.5) / pieces) * (x1 - x0);
        const band = Math.floor(((x - VIEW_X) * pxPerUnit + offsetPx) / bandPx);
        if (((band % LAP_PHASES) + LAP_PHASES) % LAP_PHASES === lap) length += piece;
      }
    }
    return length * LAP_INK[lap];
  });
}

/**
 * Band origin (0 … 3·bandPx − 1 screen pixels) that gives the laps the most even visible
 * share: the laps follow almost the same path, so which phase falls on the long straights
 * and on the vertical ends of the curves matters, and the dashed lap keeps less ink.
 */
export function balancedBandOffset(laps: [number, number][][], renderedPx: number, bandPx: number): number {
  const present = Math.min(laps.length, LAP_PHASES);
  if (present < 2) return 0;
  let best = 0;
  let bestScore = -Infinity;
  for (let offset = 0; offset < LAP_PHASES * bandPx; offset++) {
    const lengths = lapVisibleLengths(laps, renderedPx, bandPx, offset).slice(0, present);
    const total = lengths.reduce((a, b) => a + b, 0);
    const score = total > 0 ? Math.min(...lengths) / total : 0;
    if (score > bestScore + 1e-12) { best = offset; bestScore = score; }
  }
  return best;
}

/** Rendered width of the SVG in CSS pixels (estimate until the first layout). */
function useRenderedWidth(ref: { current: SVGSVGElement | null }, estimate: number): number {
  const [measured, setMeasured] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => { const w = el.getBoundingClientRect().width; if (w > 0) setMeasured(w); };
    read();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', read);
      return () => window.removeEventListener('resize', read);
    }
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return measured ?? estimate;
}

function TrackSvg({ circuit, traj, step, start, px, seed, bandPx }: { circuit: Rl3Circuit; traj: Trajectory | null; step: number; start: number; px: number; seed: number; bandPx: number }) {
  const track = tracks[circuit];
  const { left, right } = useMemo(() => edges(track), [track]);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const renderedPx = useRenderedWidth(svgRef, px);
  // Computed on the whole episode, so the bands do not move while the cars are playing.
  const offsetPx = useMemo(() => (traj ? balancedBandOffset(splitLaps(traj, Infinity), renderedPx, bandPx) : 0), [traj, renderedPx, bandPx]);
  const bands = useMemo(() => lapBands(renderedPx, bandPx, offsetPx), [renderedPx, bandPx, offsetPx]);
  const unit = 24 / px; // world units per screen pixel (viewBox is 24 wide)
  const hue = HUE[circuit];
  const shown = traj ? Math.min(step, traj.points.length - 1) : 0;
  const finished = traj ? shown >= traj.points.length - 1 : false;
  const end = traj?.points[shown];
  const mark = 5 * unit;
  const centre = track.waypoints.map((p) => [p.x, p.y] as [number, number]);
  const top = track.waypoints[8];
  return (
    <svg
      ref={svgRef}
      data-testid={`rl3-svg-${circuit}`}
      viewBox={`${VIEW_X} ${VIEW_Y} ${VIEW_W} ${VIEW_H}`}
      width="100%"
      style={{ display: 'block', maxWidth: 612, aspectRatio: '6 / 5' }}
      role="img"
      aria-label={t('rl3.svgLabel', { circuit: t(`rl3.circuit.${circuit}`), seed, start })}
    >
      <defs>
        {bands.map((laps, lap) => (
          <clipPath
            key={lap} id={`rl3-clip-${circuit}-lap-${lap + 1}`} data-testid={`rl3-clip-${circuit}-lap-${lap + 1}`}
            data-band-px={bandPx} data-offset-px={offsetPx} clipPathUnits="userSpaceOnUse"
          >
            {laps.map((b) => <rect key={b.index} data-band={b.index} x={b.x.toFixed(4)} y={VIEW_Y} width={b.width.toFixed(4)} height={VIEW_H} />)}
          </clipPath>
        ))}
      </defs>
      <path d={`${pathOf(right, true)}${pathOf(left, true)}`} fill="#1e2937" fillRule="evenodd" />
      <path d={pathOf(right, true)} fill="none" stroke={EDGE} strokeWidth={1} vectorEffect="non-scaling-stroke" />
      <path d={pathOf(left, true)} fill="none" stroke={EDGE} strokeWidth={1} vectorEffect="non-scaling-stroke" />
      <path d={pathOf(centre, true)} fill="none" stroke={BORDER} strokeWidth={1} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
      {/* Direction of travel (clockwise seen from above): along +x on the top straight. */}
      <path
        d={`M${top.x - 0.6},${-top.y - 0.35}L${top.x + 0.6},${-top.y}L${top.x - 0.6},${-top.y + 0.35}Z`}
        fill={MUTED}
      />
      {CIRCUIT_PROTOCOL.startWaypoints.map((wp) => {
        const p = track.waypoints[wp];
        const [nx, ny] = normalAt(track, wp);
        const a: [number, number] = [p.x + nx * track.halfWidth, p.y + ny * track.halfWidth];
        const b: [number, number] = [p.x - nx * track.halfWidth, p.y - ny * track.halfWidth];
        const outer = Math.hypot(...a) > Math.hypot(...b) ? 1 : -1;
        const label: [number, number] = [p.x + outer * nx * (track.halfWidth + 0.8), p.y + outer * ny * (track.halfWidth + 0.8)];
        const selected = wp === start;
        return (
          <g key={wp} data-testid={`rl3-start-${circuit}-${wp}`}>
            <path d={`M${sv(a)}L${sv(b)}`} stroke={TEXT} strokeWidth={2} vectorEffect="non-scaling-stroke" />
            <text
              x={label[0]} y={-label[1]} textAnchor="middle" dominantBaseline="middle"
              fontSize={(selected ? 14 : px < 300 ? 10 : 12) * unit} fill={selected ? TEXT : MUTED}
            >
              {wp}
            </text>
          </g>
        );
      })}
      {traj && splitLaps(traj, shown).map((pts, lap) => {
        const s = lapStyle(lap);
        return (
          <path
            key={lap}
            data-testid={`rl3-traj-${circuit}-lap-${lap + 1}`}
            d={pathOf(pts)}
            fill="none"
            stroke={hue}
            strokeOpacity={s.opacity}
            strokeDasharray={s.dash}
            strokeWidth={2}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            clipPath={`url(#rl3-clip-${circuit}-lap-${lap + 1})`}
          />
        );
      })}
      {traj && end && finished && (
        <g data-testid={`rl3-end-${circuit}`} data-end={traj.endReason}>
          {traj.endReason === 'success' && <circle cx={end[0]} cy={-end[1]} r={mark} fill={hue} />}
          {traj.endReason === 'off-track' && (
            <path
              d={`M${end[0] - mark},${-end[1] - mark}L${end[0] + mark},${-end[1] + mark}M${end[0] - mark},${-end[1] + mark}L${end[0] + mark},${-end[1] - mark}`}
              stroke={hue} strokeWidth={2.5} vectorEffect="non-scaling-stroke"
            />
          )}
          {traj.endReason === 'time-limit' && (
            <rect x={end[0] - mark} y={-end[1] - mark} width={2 * mark} height={2 * mark} fill="none" stroke={hue} strokeWidth={2} vectorEffect="non-scaling-stroke" />
          )}
        </g>
      )}
      {traj && end && !finished && (
        <circle data-testid={`rl3-car-${circuit}`} cx={end[0]} cy={-end[1]} r={4 * unit} fill={TEXT} stroke={hue} strokeWidth={2} vectorEffect="non-scaling-stroke" />
      )}
    </svg>
  );
}

function StatusLine({ circuit, traj, row, step, playing, lang, showPolicy }: { circuit: Rl3Circuit; traj: Trajectory; row: EvalEpisodeRow; step: number; playing: boolean; lang: Language; showPolicy: boolean }) {
  const shown = Math.min(step, row.transitions);
  const lapsSoFar = traj.lapEndSteps.filter((s) => s <= shown).length;
  const finished = shown >= row.transitions;
  const times = row.lapTimesSeconds.map((s) => formatDecimal(s, lang, 2)).join(' · ');
  return (
    <div data-testid={`rl3-status-${circuit}`} style={{ color: MUTED, fontSize: 14, marginTop: 8, lineHeight: 1.5 }}>
      <div>
        <span data-testid={`rl3-status-${circuit}-step`}>{t('rl3.state.step', { step: formatInt(shown, lang), total: formatInt(row.transitions, lang) })}</span>
        {' · '}
        <span data-testid={`rl3-status-${circuit}-laps`}>{t('rl3.state.laps', { laps: lapsSoFar })}</span>
      </div>
      <div data-testid={`rl3-status-${circuit}-end`} data-end={row.endReason}>
        {finished ? `${endSymbol(row.endReason)} ${endText(row.endReason)}` : '…'}
        {finished && playing ? ` · ${t('rl3.state.doneAt', { step: formatInt(row.transitions, lang) })}` : ''}
      </div>
      <div>{t('rl3.state.simTime', { seconds: formatDecimal(row.simulationSeconds, lang, 2) })}</div>
      {row.lapTimesSeconds.length > 0 && <div>{t('rl3.state.lapTimes', { times })}</div>}
      {showPolicy && <div style={{ wordBreak: 'break-all' }}>{t('rl3.state.policy', { policyId: row.policyId })}</div>}
    </div>
  );
}

function SideBySide({ data, seed, start, select, narrow, width, lang }: {
  data: Rl3Data; seed: number; start: number; select: (seed: number, start: number) => void; narrow: boolean; width: number; lang: Language;
}) {
  const [step, setStep] = useState<number>(Infinity);
  const [playing, setPlaying] = useState(false);
  const reduced = prefersReducedMotion();
  const frame = useRef<number | null>(null);
  const seedResult = data.trained.seeds.find((s) => s.seed === seed)!;
  const rows = {
    training: seedResult.episodes.training.find((r) => r.start === start)!,
    test: seedResult.episodes.test.find((r) => r.start === start)!,
  };
  const longest = Math.max(rows.training.transitions, rows.test.transitions);

  useEffect(() => {
    setPlaying(false);
    setStep(Infinity);
  }, [seed, start]);

  useEffect(() => {
    if (!playing) return;
    const tick = () => {
      setStep((s) => {
        const next = s + STEPS_PER_FRAME;
        if (next >= longest) {
          setPlaying(false);
          return longest;
        }
        return next;
      });
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
    return () => { if (frame.current !== null) cancelAnimationFrame(frame.current); };
  }, [playing, longest]);

  const panelPx = narrow ? Math.max(120, (width - 40 - 8) / 2) : Math.min(612, (width - 40 - 16) / 2);
  const traces = data.trajectories;

  return (
    <section data-testid="rl3-side-by-side" style={{ ...block, marginTop: 16 }}>
      <div style={{ ...rowStyle, marginBottom: 8 }} role="group" aria-label={t('rl3.control.seedGroup')}>
        {data.manifest.seeds.map((s) => (
          <button key={s} type="button" data-testid={`rl3-seed-${s}`} aria-pressed={s === seed} onClick={() => select(s, start)} style={s === seed ? activeBtn : btn}>
            {t('rl3.control.seed', { seed: s })}
          </button>
        ))}
      </div>
      <div style={{ ...rowStyle, marginBottom: 8 }} role="group" aria-label={t('rl3.control.startGroup')}>
        {CIRCUIT_PROTOCOL.startWaypoints.map((st) => (
          <button key={st} type="button" data-testid={`rl3-start-${st}`} aria-pressed={st === start} onClick={() => select(seed, st)} style={st === start ? activeBtn : btn}>
            {t('rl3.control.start', { start: st })}
          </button>
        ))}
      </div>
      {traces.ok ? (
        <>
          <div style={{ ...rowStyle, marginBottom: 8 }}>
            <button
              type="button" data-testid="rl3-play" disabled={reduced}
              onClick={() => { setStep(0); setPlaying(true); }}
              style={reduced ? { ...btn, ...disabledBtn } : btn}
            >
              {t('rl3.control.playBoth')}
            </button>
            <button type="button" data-testid="rl3-reset" onClick={() => { setPlaying(false); setStep(Infinity); }} style={btn}>
              {t('rl3.control.reset')}
            </button>
          </div>
          {reduced && <p style={{ color: MUTED, fontSize: 14, margin: '0 0 8px' }}>{t('rl3.reducedMotion')}</p>}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: narrow ? 8 : 16 }}>
            {RL3_CIRCUITS.map((circuit) => (
              <div key={circuit} data-testid={`rl3-panel-${circuit}`} style={{ ...panel, borderTop: `3px solid ${HUE[circuit]}` }}>
                <h3 style={{ ...h2, fontSize: narrow ? 14 : 16, minHeight: narrow ? '2.6em' : undefined }}>
                  <Swatch circuit={circuit} /> {t(`rl3.circuit.${circuit}`)}
                </h3>
                <TrackSvg
                  circuit={circuit} traj={traces.bySeed[`${seed}/${circuit}/${start}`]} step={step}
                  start={start} px={panelPx} seed={seed} bandPx={lapBandPx(width)}
                />
                <StatusLine
                  circuit={circuit} traj={traces.bySeed[`${seed}/${circuit}/${start}`]} row={rows[circuit]} step={step}
                  playing={playing || Number.isFinite(step)} lang={lang} showPolicy={!narrow}
                />
              </div>
            ))}
          </div>
          <LapLegend />
          <p data-testid="rl3-same-policy" style={{ color: MUTED, fontSize: 14, margin: '4px 0 0' }}>
            {narrow ? (
              <>
                {t('rl3.samePolicyNoteNarrow')}{' '}
                <span data-testid="rl3-same-policy-id" style={{ wordBreak: 'break-all' }}>{rows.training.policyId}</span>
              </>
            ) : t('rl3.samePolicyNote')}
          </p>
        </>
      ) : 'missing' in traces ? (
        <div data-testid="rl3-trace-error" role="alert" style={alertBox}>
          <p style={{ margin: 0 }}>{t('rl3.error.trace')}</p>
          <ProblemList problems={traces.missing} />
        </div>
      ) : (
        <div data-testid="rl3-replay-mismatch" role="alert" style={alertBox}>
          <p style={{ margin: 0 }}>
            {t('rl3.error.replayMismatch', { field: traces.mismatch.field, replay: traces.mismatch.replay, report: traces.mismatch.report })}
          </p>
          <p style={{ margin: '8px 0 0', color: MUTED }}>
            {t('rl3.control.seed', { seed: traces.mismatch.seed })} · {t(`rl3.circuit.${traces.mismatch.circuit}`)} · {t('rl3.control.start', { start: traces.mismatch.start })}
          </p>
        </div>
      )}
    </section>
  );
}

/** 16 px stroke sample in the style of a lap (neutral hue), drawn in front of its label. */
function LapSample({ lap }: { lap: number }) {
  const s = lapStyle(lap);
  return (
    <svg data-testid={`rl3-lap-sample-${lap + 1}`} width={16} height={8} viewBox="0 0 16 8" aria-hidden="true" style={{ verticalAlign: 'middle', marginRight: 4, overflow: 'visible' }}>
      <path d="M0,4L16,4" stroke={MUTED} strokeWidth={2} strokeOpacity={s.opacity} strokeDasharray={s.dash} fill="none" />
    </svg>
  );
}

function LapLegend() {
  return (
    <p data-testid="rl3-lap-legend" role="group" aria-label={t('rl3.lapLegendLabel')} style={{ color: MUTED, fontSize: 14, margin: '8px 0 0', display: 'flex', flexWrap: 'wrap', gap: '4px 16px' }}>
      {Array.from({ length: LAP_PHASES }, (_, lap) => (
        <span key={lap} style={{ whiteSpace: 'nowrap' }}><LapSample lap={lap} />{t('rl3.lapItem', { lap: lap + 1 })}</span>
      ))}
    </p>
  );
}

function Swatch({ circuit }: { circuit: Rl3Circuit }) {
  return <span aria-hidden="true" style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 4, background: HUE[circuit], marginRight: 4, verticalAlign: 'middle' }} />;
}

// ── C1. matrix of the 18 episodes ────────────────────────────────────────────

function Cell({ row, circuit, selected, onSelect, lang }: { row: EvalEpisodeRow; circuit: Rl3Circuit; selected: boolean; onSelect: () => void; lang: Language }) {
  return (
    <button
      type="button"
      data-testid={`rl3-cell-${row.seed}-${circuit}-${row.start}`}
      data-end={row.endReason}
      aria-pressed={selected}
      aria-label={t('rl3.matrix.cellLabel', { seed: row.seed, circuit: t(`rl3.circuit.${circuit}`), start: row.start, end: endText(row.endReason), laps: row.laps, steps: row.transitions })}
      onClick={onSelect}
      style={{ ...cell, outline: selected ? `2px solid ${ACTIVE}` : 'none', outlineOffset: -2 }}
    >
      <span style={{ color: HUE[circuit] }} aria-hidden="true">{endSymbol(row.endReason)}</span>{' '}
      <span>{t('rl3.matrix.lapsShort', { laps: row.laps })}</span>
      <br />
      <span style={{ color: MUTED }}>{t('rl3.matrix.stepsShort', { steps: formatInt(row.transitions, lang) })}</span>
    </button>
  );
}

function Matrix({ trained, seed, start, select, narrow, lang }: {
  trained: PolicyResult; seed: number; start: number; select: (seed: number, start: number) => void; narrow: boolean; lang: Language;
}) {
  const starts = CIRCUIT_PROTOCOL.startWaypoints;
  const cells = (s: PolicyResult['seeds'][number], circuit: Rl3Circuit) =>
    s.episodes[circuit].map((row) => (
      <Cell key={`${circuit}-${row.start}`} row={row} circuit={circuit} lang={lang} selected={s.seed === seed && row.start === start} onSelect={() => select(s.seed, row.start)} />
    ));
  return (
    <section data-testid="rl3-matrix" style={{ ...block, marginTop: 16 }}>
      <h2 style={h2}>{t('rl3.matrix.title')}</h2>
      {narrow ? (
        <div style={{ display: 'grid', gap: 8 }}>
          {trained.seeds.map((s) => (
            <div key={s.seed} style={{ ...panel, outline: s.seed === seed ? `2px solid ${ACTIVE}` : 'none' }}>
              <div style={{ marginBottom: 4 }}>{t('rl3.control.seed', { seed: s.seed })}</div>
              {RL3_CIRCUITS.map((circuit) => (
                <div key={circuit} style={{ marginBottom: 4 }}>
                  <div style={{ color: MUTED, fontSize: 14 }}><Swatch circuit={circuit} />{t(`rl3.circuit.${circuit}`)}</div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4 }}>{cells(s, circuit)}</div>
                </div>
              ))}
            </div>
          ))}
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: `auto repeat(${starts.length * 2}, 1fr)`, gap: 4, alignItems: 'stretch' }}>
          <div />
          {RL3_CIRCUITS.map((circuit) => (
            <div key={circuit} style={{ gridColumn: 'span 3', color: MUTED, fontSize: 14 }}><Swatch circuit={circuit} />{t(`rl3.circuit.${circuit}`)}</div>
          ))}
          <div />
          {RL3_CIRCUITS.flatMap((circuit) => starts.map((st) => (
            <div key={`${circuit}-${st}`} style={{ color: MUTED, fontSize: 14, padding: '0 4px', outline: st === start ? `2px solid ${ACTIVE}` : 'none', outlineOffset: -2 }}>
              {t('rl3.control.start', { start: st })}
            </div>
          )))}
          {trained.seeds.map((s) => (
            <MatrixRow key={s.seed} label={t('rl3.control.seed', { seed: s.seed })} selected={s.seed === seed}>
              {cells(s, 'training')}
              {cells(s, 'test')}
            </MatrixRow>
          ))}
        </div>
      )}
      <p style={{ color: MUTED, fontSize: 14, margin: '8px 0 0' }}>{t('rl3.matrix.legend')}</p>
    </section>
  );
}

function MatrixRow({ label, selected, children }: { label: string; selected: boolean; children: ReactNode }) {
  return (
    <>
      <div style={{ padding: '0 8px', display: 'flex', alignItems: 'center', outline: selected ? `2px solid ${ACTIVE}` : 'none', outlineOffset: -2 }}>{label}</div>
      {children}
    </>
  );
}

// ── C2. by seed and circuit ──────────────────────────────────────────────────

const METRICS = ['successes', 'laps', 'offTrack', 'truncated'] as const;
type Metric = (typeof METRICS)[number];
const METRIC_KEY: Record<Metric, string> = { successes: 'success', laps: 'laps', offTrack: 'offTrack', truncated: 'truncated' };
const maxOf = (c: CircuitCounts, m: Metric) => (m === 'laps' ? c.maxLaps : c.episodes);

/** Everything the table prints, computed from the parsed logs (exported for the tests). */
export function tableModel(trained: PolicyResult) {
  const per = trained.seeds.map((s) => ({
    seed: s.seed,
    training: s.training,
    test: s.test,
    gap: Object.fromEntries(METRICS.map((m) => [m, s.test[m] - s.training[m]])) as Record<Metric, number>,
  }));
  const range = (circuit: Rl3Circuit, m: Metric) => {
    const v = per.map((p) => p[circuit][m]);
    return [Math.min(...v), Math.max(...v)] as [number, number];
  };
  const gapValues = (m: Metric) => per.map((p) => p.gap[m]);
  return {
    per,
    range: Object.fromEntries(RL3_CIRCUITS.map((c) => [c, Object.fromEntries(METRICS.map((m) => [m, range(c, m)]))])) as Record<Rl3Circuit, Record<Metric, [number, number]>>,
    total: trained.totals,
    totalGap: Object.fromEntries(METRICS.map((m) => [m, trained.totals.test[m] - trained.totals.training[m]])) as Record<Metric, number>,
    meanGap: Object.fromEntries(METRICS.map((m) => [m, gapValues(m).reduce((a, b) => a + b, 0) / per.length])) as Record<Metric, number>,
    gapRange: Object.fromEntries(METRICS.map((m) => [m, [Math.min(...gapValues(m)), Math.max(...gapValues(m))]])) as Record<Metric, [number, number]>,
  };
}

function CardHeader({ gap = true }: { gap?: boolean }) {
  return (
    <div style={{ ...cardRow, color: MUTED }} aria-hidden="true">
      <span />
      <span style={cardNum}><Swatch circuit="training" /></span>
      <span style={cardNum}><Swatch circuit="test" /></span>
      <span style={cardNum}>{gap ? '±' : ''}</span>
    </div>
  );
}

export function SeedTable({ trained, narrow, lang }: { trained: PolicyResult; narrow: boolean; lang: Language }) {
  const model = tableModel(trained);
  const frac = (c: CircuitCounts, m: Metric) => `${c[m]} / ${maxOf(c, m)}`;
  const rng = ([a, b]: [number, number]) => `${a}–${b}`;
  const signedRange = ([a, b]: [number, number]) => `${formatSignedInt(a)} ; ${formatSignedInt(b)}`;
  const circuitCell = (circuit: Rl3Circuit) => <><Swatch circuit={circuit} />{t(`rl3.circuit.${circuit}`)}</>;

  if (narrow) {
    return (
      <section data-testid="rl3-table" style={{ ...block, marginTop: 16 }}>
        <h2 style={h2}>{t('rl3.table.title')}</h2>
        <div style={{ display: 'grid', gap: 8 }}>
          {model.per.map((p) => (
            <div key={p.seed} style={panel} data-testid={`rl3-card-${p.seed}`}>
              <div style={{ marginBottom: 4 }}>{t('rl3.control.seed', { seed: p.seed })}</div>
              <CardHeader />
              {METRICS.map((m) => (
                <div key={m} style={cardRow}>
                  <span style={{ color: MUTED }}>{t(`rl3.table.${METRIC_KEY[m]}`)}</span>
                  <span style={cardNum}>{frac(p.training, m)}</span>
                  <span style={cardNum}>{frac(p.test, m)}</span>
                  <span style={cardNum}>{formatSignedInt(p.gap[m])}</span>
                </div>
              ))}
            </div>
          ))}
          <div style={panel} data-testid="rl3-card-range">
            <div style={{ marginBottom: 4 }}>{t('rl3.table.range')}</div>
            <CardHeader gap={false} />
            {METRICS.map((m) => (
              <div key={m} style={cardRow} data-testid={`rl3-range-${m}`}>
                <span style={{ color: MUTED }}>{t(`rl3.table.${METRIC_KEY[m]}`)}</span>
                <span style={cardNum}>{rng(model.range.training[m])}</span>
                <span style={cardNum}>{rng(model.range.test[m])}</span>
                <span />
              </div>
            ))}
          </div>
          <div style={panel} data-testid="rl3-card-total">
            <div style={{ marginBottom: 4 }}>{t('rl3.table.total')}</div>
            <CardHeader />
            {METRICS.map((m) => (
              <div key={m} style={cardRow}>
                <span style={{ color: MUTED }}>{t(`rl3.table.${METRIC_KEY[m]}`)}</span>
                <span style={cardNum}>{frac(model.total.training, m)}</span>
                <span style={cardNum}>{frac(model.total.test, m)}</span>
                <span style={cardNum}>{formatSignedInt(model.totalGap[m])}</span>
              </div>
            ))}
          </div>
          <p style={{ color: MUTED, fontSize: 14, margin: 0 }}>
            <Swatch circuit="training" />{t('rl3.circuit.training')} · <Swatch circuit="test" />{t('rl3.circuit.test')} · ± {t('rl3.table.gap')}
          </p>
        </div>
      </section>
    );
  }

  return (
    <section data-testid="rl3-table" style={{ ...block, marginTop: 16 }}>
      <h2 style={h2}>{t('rl3.table.title')}</h2>
      <table style={{ borderCollapse: 'collapse', width: '100%' }}>
        <thead>
          <tr>
            <th style={th}>{t('rl3.table.seed')}</th>
            <th style={th}>{t('rl3.table.circuit')}</th>
            {METRICS.map((m) => <th key={m} style={{ ...th, textAlign: 'right' }}>{t(`rl3.table.${METRIC_KEY[m]}`)}</th>)}
          </tr>
        </thead>
        <tbody>
          {model.per.flatMap((p) => [
            ...RL3_CIRCUITS.map((circuit) => (
              <tr key={`${p.seed}-${circuit}`} data-testid={`rl3-row-${p.seed}-${circuit}`}>
                <td style={td}>{p.seed}</td>
                <td style={td}>{circuitCell(circuit)}</td>
                {METRICS.map((m) => <td key={m} style={tdNum}>{frac(p[circuit], m)}</td>)}
              </tr>
            )),
            <tr key={`${p.seed}-gap`} data-testid={`rl3-row-${p.seed}-gap`} style={{ borderBottom: `1px solid ${BORDER}` }}>
              <td style={td}>{p.seed}</td>
              <td style={{ ...td, color: MUTED }}>{t('rl3.table.gap')}</td>
              {METRICS.map((m) => <td key={m} style={tdNum}>{formatSignedInt(p.gap[m])}</td>)}
            </tr>,
          ])}
          {RL3_CIRCUITS.map((circuit) => (
            <tr key={`range-${circuit}`} data-testid={`rl3-row-range-${circuit}`}>
              <td style={{ ...td, color: MUTED }}>{t('rl3.table.range')}</td>
              <td style={td}>{circuitCell(circuit)}</td>
              {METRICS.map((m) => <td key={m} style={tdNum}>{rng(model.range[circuit][m])}</td>)}
            </tr>
          ))}
          {RL3_CIRCUITS.map((circuit) => (
            <tr key={`total-${circuit}`} data-testid={`rl3-row-total-${circuit}`}>
              <td style={{ ...td, color: MUTED }}>{t('rl3.table.total')}</td>
              <td style={td}>{circuitCell(circuit)}</td>
              {METRICS.map((m) => <td key={m} style={tdNum}>{frac(model.total[circuit], m)}</td>)}
            </tr>
          ))}
          <tr data-testid="rl3-row-total-gap">
            <td style={{ ...td, color: MUTED }}>{t('rl3.table.total')}</td>
            <td style={{ ...td, color: MUTED }}>{t('rl3.table.gap')}</td>
            {METRICS.map((m) => <td key={m} style={tdNum}>{formatSignedInt(model.totalGap[m])}</td>)}
          </tr>
          <tr data-testid="rl3-row-mean-gap">
            <td style={{ ...td, color: MUTED }} colSpan={2}>{t('rl3.table.gapMean')}</td>
            {METRICS.map((m) => (
              <td key={m} style={tdNum}>{formatSignedDecimal(model.meanGap[m], lang, 2)} ({signedRange(model.gapRange[m])})</td>
            ))}
          </tr>
        </tbody>
      </table>
    </section>
  );
}

// ── D. reading ───────────────────────────────────────────────────────────────

function Reading({ trained }: { trained: PolicyResult }) {
  const tr = trained.totals.training;
  const te = trained.totals.test;
  return (
    <section data-testid="rl3-reading" style={{ ...block, marginTop: 16 }}>
      <p style={{ margin: 0 }}>{t('rl3.reading', { a: tr.successes, b: te.successes, n: tr.episodes })}</p>
      <p style={{ margin: '8px 0 0' }}>{t('rl3.readingLaps', { la: tr.laps, lb: te.laps, ln: tr.maxLaps })}</p>
      <p style={{ margin: '8px 0 0', color: MUTED }}>{t('rl3.readingScope')}</p>
      {RL3_TUTORIAL_URL && <p style={{ margin: '8px 0 0' }}><a href={RL3_TUTORIAL_URL} style={linkStyle}>{t('rl3.tutorialLink')}</a></p>}
    </section>
  );
}

// ── language switcher ────────────────────────────────────────────────────────

function LanguageSwitcher({ lang }: { lang: Language }) {
  return (
    <div style={{ display: 'flex', gap: 4 }} role="group" aria-label={t('language.label')}>
      {(['fr', 'en'] as const).map((code) => (
        <button
          key={code} type="button" data-testid={`rl3-lang-${code}`}
          aria-label={`${t('language.label')} — ${code.toUpperCase()}`}
          aria-pressed={lang === code} onClick={() => setLanguage(code)}
          style={lang === code ? activeBtn : btn}
        >
          {t(`language.${code}`)}
        </button>
      ))}
    </div>
  );
}

// ── styles (RL 2 page values) ────────────────────────────────────────────────

const headerStyle: CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' };
const page: CSSProperties = {
  minHeight: '100vh', margin: 0, padding: 20, background: '#0a0a1a', color: TEXT,
  fontFamily: 'system-ui, sans-serif', fontSize: 16, overflowWrap: 'anywhere', boxSizing: 'border-box',
};
const block: CSSProperties = { minWidth: 0 };
const rowStyle: CSSProperties = { display: 'flex', gap: 8, flexWrap: 'wrap' };
const h2: CSSProperties = { fontSize: 16, color: TEXT, margin: '0 0 8px' };
const linkStyle: CSSProperties = { color: '#a5b4fc', minHeight: 44, display: 'inline-flex', alignItems: 'center' };
const panel: CSSProperties = { border: `1px solid ${BORDER}`, borderRadius: 8, padding: 8, minWidth: 0 };
const btn: CSSProperties = {
  padding: '8px 12px', minHeight: 44, background: 'transparent', color: TEXT,
  border: '1px solid #64748b', borderRadius: 6, cursor: 'pointer', font: 'inherit',
};
const activeBtn: CSSProperties = { ...btn, background: ACTIVE, borderColor: ACTIVE };
const disabledBtn: CSSProperties = { opacity: 0.5, cursor: 'not-allowed' };
const cell: CSSProperties = {
  minHeight: 44, minWidth: 44, padding: '4px 6px', background: 'transparent', color: TEXT,
  border: `1px solid ${BORDER}`, borderRadius: 6, cursor: 'pointer', font: 'inherit', fontSize: 14,
  textAlign: 'left', fontVariantNumeric: 'tabular-nums', lineHeight: 1.4,
};
const cardRow: CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 52px 52px 32px', gap: 8, fontSize: 14 };
const cardNum: CSSProperties = { textAlign: 'right', fontVariantNumeric: 'tabular-nums' };
const alertBox: CSSProperties = { border: '1px solid #64748b', borderRadius: 8, padding: 16, color: TEXT };
const th: CSSProperties = { textAlign: 'left', padding: '6px 8px', fontWeight: 400, color: MUTED, borderBottom: `1px solid ${BORDER}` };
const td: CSSProperties = { padding: '6px 8px', color: TEXT };
const tdNum: CSSProperties = { ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' };
