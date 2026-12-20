import {
  lazy,
  Suspense,
  Component,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useProgress } from "@react-three/drei";
import { RaceWorld } from "./race";
import { DrivingWorld, actionFromKeys } from "./driving";
import { RaceMap } from "./RaceMap";
import { RacingScene } from "./RacingScene";
import "./racing.css";
import {
  completeHumanRaceWithFrozenPolicy,
  type LearnedRace,
} from "./learned-race";
import type { DriverCheckpoint } from "./learned-driver";
import {
  createJepaRaceDriver,
  type JepaRaceDriver,
  type TrainRacingJepaPilotResult,
} from "./jepa-driver";
const RaceGarage = lazy(() => import("./RaceGarage"));
const TrainingPanel = lazy(() => import("./TrainingPanel"));
const AutonomousJepaPanel = lazy(() => import("./AutonomousJepaPanel"));

const copy = {
  fr: {
    garage: "Garage",
    drive: "Essais libres",
    training: "Entraîner",
    jepa: "Pilote JEPA",
    autonomous: "Autonomous JEPA",
    race: "Course",
    tag: "LE LABORATOIRE DES PILOTES",
    title: "Votre voiture.\nVotre trajectoire.",
    intro:
      "Prenez le volant sur Alpine Park. Familiarisez-vous avec le circuit avant d’entraîner votre premier pilote.",
    vehicle: "VÉHICULE",
    racecar: "Formule R",
    sedan: "Sport GT",
    equal: "Même physique. Deux caractères.",
    start: "Prendre le volant",
    pause: "Pause",
    resume: "Reprendre",
    reset: "Retour aux stands",
    controls: "COMMANDES",
    gas: "Accélérer",
    brake: "Freiner / maintenir pour reculer",
    steer: "Tourner",
    track: "ALPINE PARK",
    layout: "10 virages · Circuit école",
    mode: "ESSAIS LIBRES",
    hint: "Accélérez avec ↑ ou Z. Freinez avant le virage.",
    loading: "Préparation du véhicule…",
    error: "Le véhicule n’a pas pu être chargé.",
    retry: "Réessayer",
    coming: "Disponible après les essais",
    paused: "Session en pause",
    pausedHint: "Reprenez quand vous êtes prêt.",
    speed: "VITESSE",
    local: "LOCAL · NAVIGATEUR",
  },
  en: {
    garage: "Garage",
    drive: "Free practice",
    training: "Train",
    jepa: "JEPA Pilot",
    autonomous: "Autonomous JEPA",
    race: "Race",
    tag: "THE DRIVER LAB",
    title: "Your car.\nYour racing line.",
    intro:
      "Take the wheel at Alpine Park. Learn the circuit before training your first driver.",
    vehicle: "VEHICLE",
    racecar: "Formula R",
    sedan: "Sport GT",
    equal: "Same physics. Two characters.",
    start: "Start driving",
    pause: "Pause",
    resume: "Resume",
    reset: "Back to pits",
    controls: "CONTROLS",
    gas: "Accelerate",
    brake: "Brake / hold to reverse",
    steer: "Steer",
    track: "ALPINE PARK",
    layout: "10 corners · Training circuit",
    mode: "FREE PRACTICE",
    hint: "Accelerate with ↑ or W. Brake before the corner.",
    loading: "Preparing your vehicle…",
    error: "The vehicle could not be loaded.",
    retry: "Retry",
    coming: "Available after practice",
    paused: "Session paused",
    pausedHint: "Resume when you are ready.",
    speed: "SPEED",
    local: "LOCAL · BROWSER",
  },
};
class SceneBoundary extends Component<
  { children: ReactNode; message: string; retry: string },
  { error: boolean }
> {
  state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  render() {
    return this.state.error ? (
      <div className="race-error">
        <p>{this.props.message}</p>
        <button onClick={() => location.reload()}>{this.props.retry}</button>
      </div>
    ) : (
      this.props.children
    );
  }
}
function Loading({ label }: { label: string }) {
  const { active, progress } = useProgress();
  return active ? (
    <div className="race-loading" role="status">
      <span>{label}</span>
      <progress max={100} value={progress} />
    </div>
  ) : null;
}
export default function RacingApp() {
  const [lang, setLang] = useState<"fr" | "en">("fr"),
    t = copy[lang];
  const [world, setWorld] = useState(() => new DrivingWorld());
  const [race, setRace] = useState<RaceWorld>();
  const [reference, setReference] = useState(false);
  const [trainingMode, setTrainingMode] = useState(false);
  const [trainingInitialMode, setTrainingInitialMode] = useState<"classic" | "jepa">("classic");
  const [autonomousMode, setAutonomousMode] = useState(false);
  const [garageMode, setGarageMode] = useState(false);
  const [preferredDriver, setPreferredDriver] = useState<string>();
  const [learned, setLearned] = useState<LearnedRace>();
  const [jepaDriver, setJepaDriver] = useState<JepaRaceDriver>();
  const [jepaResult, setJepaResult] = useState<TrainRacingJepaPilotResult>();
  const [follow, setFollow] = useState(0);
  const displayedDriver = race?.drivers[learned ? follow : 0];
  useEffect(() => () => learned?.dispose(), [learned]);
  useEffect(() => () => jepaDriver?.dispose(), [jepaDriver]);
  const [, updateHUD] = useState(0);
  const resetSession = (competitive: boolean, references = false) => {
    setTrainingMode(false);
    setAutonomousMode(false);
    setGarageMode(false);
    setLearned(undefined);
    setJepaDriver(undefined);
    setFollow(0);
    const next = competitive
      ? new RaceWorld({ count: references ? 4 : 1, ghost: true })
      : undefined;
    setReference(references);
    setRace(next);
    setWorld(next ? next.drivers[0].world : new DrivingWorld());
    keys.clear();
    setSpeed(0);
    setPaused(true);
    setStarted(false);
  };
  const launchJepaRace = (result: TrainRacingJepaPilotResult) => {
    const nextRace = new RaceWorld({ count: 4, ghost: false, countdown: 3 });
    const driver = createJepaRaceDriver(result.bundle, { seed: 42 });
    setTrainingMode(false);
    setAutonomousMode(false);
    setGarageMode(false);
    setLearned(undefined);
    setReference(false);
    setJepaResult(result);
    setJepaDriver(driver);
    setRace(nextRace);
    setWorld(nextRace.drivers[0].world);
    setFollow(0);
    keys.clear();
    setSpeed(0);
    setStarted(true);
    setPaused(false);
  };
  const keys = useRef(new Set<string>()).current;
  const [started, setStarted] = useState(false),
    [paused, setPaused] = useState(true),
    [model, setModel] = useState("race"),
    [speed, setSpeed] = useState(0);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("e2e") !== "1") return;
    const api = {
      actionFromKeys,
      snapshot: () =>
        learned
          ? {
              finished: learned.race.finished,
              countdown: learned.race.countdown,
              elapsedTicks: learned.race.elapsedTicks,
              laps: learned.race.drivers.map((d) => d.laps),
              finishSeconds: learned.race.drivers.map((d) => d.finishSeconds),
              penaltySeconds: learned.race.drivers.map(
                (d) => d.penaltySeconds,
              ),
              competitorIds: learned.competitors.map((c) => c.id),
              rulesId: learned.race.rulesId,
              human: learned.human,
              keyCount: keys.size,
            }
          : null,
      hold(code: string) {
        keys.add(code);
      },
      release(code: string) {
        keys.delete(code);
      },
      completeWithFrozenCheckpoint(checkpoint: unknown) {
        if (!learned) throw new Error("No learned race");
        const result = completeHumanRaceWithFrozenPolicy(
          learned,
          checkpoint as DriverCheckpoint,
        );
        updateHUD((n) => n + 1);
        return result;
      },
    };
    window.__IGNITION_E2E__ = api;
    return () => {
      if (window.__IGNITION_E2E__ === api) delete window.__IGNITION_E2E__;
    };
  }, [learned, keys]);
  useEffect(() => {
    const handled = new Set([
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "KeyW",
      "KeyA",
      "KeyS",
      "KeyD",
      "KeyZ",
      "KeyQ",
    ]);
    const down = (e: KeyboardEvent) => {
      if (e.code === "Escape") {
        keys.clear();
        setPaused(true);
        return;
      }
      if (
        e.target instanceof HTMLElement &&
        ["INPUT", "SELECT", "TEXTAREA", "BUTTON"].includes(e.target.tagName)
      )
        return;
      if (handled.has(e.code)) {
        e.preventDefault();
        keys.add(e.code);
      }
    };
    const up = (e: KeyboardEvent) => keys.delete(e.code);
    const blur = () => {
      keys.clear();
      setPaused(true);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", blur);
      keys.clear();
    };
  }, [keys]);
  return (
    <div className="racing-app">
      <header className="race-header">
        <a href="/" className="race-brand">
          ignition<span> / RACING</span>
        </a>
        <nav aria-label="Modes">
          <button
            className={!race && !trainingMode && !garageMode && !autonomousMode ? "active" : ""}
            onClick={() => resetSession(false)}
          >
            {t.drive}
          </button>
          <button
            className={trainingMode && trainingInitialMode === "classic" ? "active" : ""}
            onClick={() => {
              keys.clear();
              setPaused(true);
              setRace(undefined);
              setStarted(false);
              setTrainingInitialMode("classic");
              setTrainingMode(true);
              setAutonomousMode(false);
              setGarageMode(false);
              setLearned(undefined);
              setJepaDriver(undefined);
              setFollow(0);
            }}
          >
            {t.training}
          </button>
          <button
            className={(trainingMode && trainingInitialMode === "jepa") || !!jepaDriver ? "active" : ""}
            data-testid="nav-jepa"
            onClick={() => {
              keys.clear();
              setPaused(true);
              setRace(undefined);
              setStarted(false);
              setTrainingInitialMode("jepa");
              setTrainingMode(true);
              setAutonomousMode(false);
              setGarageMode(false);
              setLearned(undefined);
              setJepaDriver(undefined);
              setFollow(0);
            }}
          >
            {t.jepa}
          </button>
          <button
            className={autonomousMode ? "active" : ""}
            data-testid="nav-autonomous-jepa"
            onClick={() => {
              keys.clear();
              setPaused(true);
              setRace(undefined);
              setStarted(false);
              setTrainingMode(false);
              setGarageMode(false);
              setLearned(undefined);
              setJepaDriver(undefined);
              setAutonomousMode(true);
              setFollow(0);
            }}
          >
            {t.autonomous}
          </button>
          <button
            className={(race && !jepaDriver) || garageMode ? "active" : ""}
            data-testid="nav-race"
            onClick={() => {
              keys.clear();
              setPaused(true);
              setTrainingMode(false);
              setAutonomousMode(false);
              setGarageMode(true);
              setJepaDriver(undefined);
            }}
          >
            {t.race}
          </button>
        </nav>
        <button
          className="language"
          onClick={() => {
            keys.clear();
            setPaused(true);
            setLang(lang === "fr" ? "en" : "fr");
          }}
        >
          {lang.toUpperCase()} ↔
        </button>
      </header>
      <main className="race-layout">
        {autonomousMode ? (
          <Suspense fallback={<aside className="race-sidebar"><p>{t.loading}</p></aside>}>
            <AutonomousJepaPanel lang={lang} />
          </Suspense>
        ) : (
          <>
        <aside className="race-sidebar">
          {garageMode ? (
            <Suspense fallback={<p>{t.loading}</p>}>
              <RaceGarage
                initialDriverId={preferredDriver}
                onConfigure={() => {
                  keys.clear();
                  setPaused(true);
                }}
                lang={lang}
                onPractice={(r) => resetSession(true, r)}
                onStart={(session) => {
                  keys.clear();
                  setJepaDriver(undefined);
                  setLearned(session);
                  setRace(session.race);
                  setWorld(session.race.drivers[0].world);
                  setModel(session.humanModel);
                  setFollow(0);
                  setStarted(true);
                  setPaused(false);
                  setReference(false);
                }}
              />
            </Suspense>
          ) : trainingMode ? (
            <Suspense fallback={<p>{t.loading}</p>}>
              <TrainingPanel
                lang={lang}
                initialMode={trainingInitialMode}
                onWorld={setWorld}
                onLaunchJepaRace={launchJepaRace}
                onRace={(id) => {
                  setPreferredDriver(id);
                  setTrainingMode(false);
                  setGarageMode(true);
                  setWorld(new DrivingWorld());
                  setSpeed(0);
                  setPaused(true);
                  keys.clear();
                }}
              />
            </Suspense>
          ) : jepaDriver && jepaResult ? (
            <div className="training-panel" data-testid="jepa-race-sidebar">
              <div className="eyebrow">IGNITION JEPA · LIVE 3D MPC</div>
              <h1>{lang === "fr" ? "Pilote JEPA\nen course." : "JEPA Pilot\nracing live."}</h1>
              <p className="race-intro">
                {lang === "fr"
                  ? "La voiture 1 planifie ses trajectoires dans l’espace latent via @ignitionai/jepa/runtime face à 3 voitures de référence."
                  : "Car 0 plans trajectories in latent space via @ignitionai/jepa/runtime against 3 reference cars."}
              </p>
              <dl className="jepa-metrics-grid">
                <div>
                  <dt>mode</dt>
                  <dd>
                    {jepaDriver.getTelemetry().encoderMode === "structured"
                      ? "structured DeepSets"
                      : jepaDriver.getTelemetry().encoderMode}
                  </dd>
                </div>
                <div>
                  <dt>avgPlanMs</dt>
                  <dd>{jepaDriver.getTelemetry().avgPlanMs.toFixed(2)} ms</dd>
                </div>
                <div>
                  <dt>planCalls</dt>
                  <dd>{jepaDriver.getTelemetry().planCalls}</dd>
                </div>
                <div>
                  <dt>bundle</dt>
                  <dd>{(jepaResult.metrics.bundleSizeBytes / 1024).toFixed(1)} KB</dd>
                </div>
                <div>
                  <dt>predLoss</dt>
                  <dd>{jepaResult.metrics.finalPredLoss.toFixed(4)}</dd>
                </div>
                <div>
                  <dt>latentStd</dt>
                  <dd>{jepaResult.metrics.finalLatentStd.toFixed(3)}</dd>
                </div>
              </dl>
              <div className="training-actions">
                <button
                  className="drive-button"
                  onClick={() => {
                    keys.clear();
                    setPaused(!paused);
                    (document.activeElement as HTMLElement)?.blur();
                  }}
                >
                  {paused ? t.resume : t.pause}
                  <span>↗</span>
                </button>
                <button onClick={() => launchJepaRace(jepaResult)}>
                  {lang === "fr" ? "Relancer la course JEPA" : "Restart JEPA race"}
                </button>
                <button
                  onClick={() => {
                    keys.clear();
                    setPaused(true);
                    setRace(undefined);
                    setStarted(false);
                    setJepaDriver(undefined);
                    setTrainingInitialMode("jepa");
                    setTrainingMode(true);
                  }}
                >
                  {lang === "fr" ? "Retour au labo JEPA" : "Back to JEPA lab"}
                </button>
              </div>
              <div className="local-badge">
                <i />
                @IGNITIONAI/JEPA/RUNTIME
              </div>
            </div>
          ) : (
            <>
              <div className="eyebrow">{t.tag}</div>
              <h1>
                {t.title.split("\n").map((s, i) => (
                  <span key={i}>
                    {s}
                    <br />
                  </span>
                ))}
              </h1>
              <p className="race-intro">{t.intro}</p>
              <div className="vehicle-label">{t.vehicle}</div>
              <div className="vehicle-options">
                {[
                  ["race", t.racecar, "01"],
                  ["sedan-sports", t.sedan, "02"],
                ].map(([id, label, index]) => (
                  <button
                    key={id}
                    className={model === id ? "selected" : ""}
                    onClick={() => {
                      keys.clear();
                      setPaused(true);
                      setModel(id);
                    }}
                    aria-pressed={model === id}
                  >
                    <span>{index}</span>
                    {label}
                    <b>{model === id ? "↗" : "+"}</b>
                  </button>
                ))}
              </div>
              <p className="muted">{t.equal}</p>
              <button
                className="drive-button"
                onClick={() => {
                  keys.clear();
                  setStarted(true);
                  setPaused(!paused);
                  (document.activeElement as HTMLElement)?.blur();
                }}
              >
                {!started ? t.start : paused ? t.resume : t.pause}
                <span>↗</span>
              </button>
              <button
                className="reset-button"
                onClick={() => {
                  keys.clear();
                  resetSession(!!race, reference);
                }}
              >
                {t.reset}
              </button>
              {race && (
                <button
                  className="reset-button"
                  onClick={() => resetSession(true, !reference)}
                >
                  {reference
                    ? lang === "fr"
                      ? "Piloter en solo"
                      : "Drive solo"
                    : lang === "fr"
                      ? "Observer 4 références à règles"
                      : "Watch 4 rule-based references"}
                </button>
              )}
              <div className="race-controls">
                <div className="vehicle-label">{t.controls}</div>
                <p>
                  <kbd>↑ / Z / W</kbd>
                  <span>{t.gas}</span>
                </p>
                <p>
                  <kbd>↓ / S</kbd>
                  <span>{t.brake}</span>
                </p>
                <p>
                  <kbd>← →</kbd>
                  <span>{t.steer}</span>
                </p>
                <p>
                  <kbd>ESC</kbd>
                  <span>{t.pause}</span>
                </p>
              </div>
              <div className="local-badge">
                <i />
                {t.local}
              </div>
            </>
          )}
        </aside>
        <section className="race-viewport" aria-label={t.track}>
          {!trainingMode && !garageMode && !reference && !jepaDriver && (!learned || learned.human) && (
            <button className="recovery-button" disabled={!!race && (race.finished || race.countdown > 0)} onClick={() => {
              keys.clear();
              if (race) race.rescue(0);
              else {
                const p = world.track.nearest(world.car.x, world.car.z);
                Object.assign(world.car, {x:p.x,z:p.z,angle:p.angle,speed:0,steering:0});
              }
              setSpeed(0);
              updateHUD(n => n + 1);
              (document.activeElement as HTMLElement)?.blur();
            }}>
              {lang === "fr" ? "Remettre sur piste" : "Return to track"}{race ? " (+5 s)" : ""}
            </button>
          )}
          <SceneBoundary message={t.error} retry={t.retry}>
            <RacingScene
              world={learned ? learned.race.drivers[follow].world : world}
              keys={keys}
              paused={paused}
              model={model}
              race={race}
              reference={reference}
              learned={learned}
              jepaDriver={jepaDriver}
              onStats={(value) => {
                setSpeed(value);
                updateHUD((n) => n + 1);
              }}
            />
          </SceneBoundary>
          <Loading label={t.loading} />
          {race && <RaceMap race={race} follow={learned ? follow : 0} />}
          {race && jepaDriver && (() => {
            const telemetry = jepaDriver.getTelemetry();
            const modeLabel =
              telemetry.encoderMode === "structured"
                ? "structured DeepSets"
                : telemetry.encoderMode;
            return (
              <div className="jepa-telemetry-hud" data-testid="jepa-telemetry">
                <div className="jepa-hud-title">IGNITION JEPA · MPC</div>
                <div className="jepa-hud-row">
                  <span>mode</span>
                  <strong>{modeLabel}</strong>
                </div>
                <div className="jepa-hud-row">
                  <span>avgPlanMs</span>
                  <strong>{telemetry.avgPlanMs.toFixed(2)} ms</strong>
                </div>
                <div className="jepa-hud-row">
                  <span>planCalls</span>
                  <strong>{telemetry.planCalls}</strong>
                </div>
              </div>
            );
          })()}
          {learned && (
            <div className="spectator-controls">
              <label>
                {lang === "fr" ? "Caméra" : "Camera"}
                <select
                  disabled={learned.human}
                  value={follow}
                  onChange={(e) => setFollow(Number(e.target.value))}
                >
                  {learned.competitors.map((entry, i) => (
                    <option key={i} value={i}>
                      {entry.id === "player" ? (lang === "fr" ? "Vous" : "You") : entry.name}
                    </option>
                  ))}
                </select>
              </label>
              <button onClick={() => {keys.clear();setPaused(!paused);(document.activeElement as HTMLElement)?.blur();}}>
                {paused ? t.resume : t.pause}
              </button>
            </div>
          )}

          <div className="track-label">
            <span>{t.track}</span>
            <small>{trainingMode ? (lang === "fr" ? "Aperçu par session · apprentissage accéléré" : "Session snapshot · accelerated learning") : t.layout}</small>
          </div>
          <div className="session-pill">
            <i />
            {race
              ? `${jepaDriver ? "JEPA MPC" : reference ? (lang === "fr" ? "RÉFÉRENCES À RÈGLES" : "RULE-BASED REFERENCES") : t.race} · ${Math.min(3, race.drivers[learned ? follow : 0].laps + 1)}/3`
              : trainingMode
                ? t.training
                : t.mode}
          </div>
          {race && started && !paused && race.countdown > 0 && (
            <div className="race-countdown" role="status">
              {Math.ceil(race.countdown)}
            </div>
          )}
          {race && (
            <div className="race-timing">
              {race.standings.findIndex(
                (d) => d.id === (learned ? follow : 0),
              ) + 1}
              /{race.drivers.length} · {(race.elapsedTicks / 60).toFixed(1)} s ·
              +{race.drivers[learned ? follow : 0].penaltySeconds} s
              <br />
              <span>{lang === "fr" ? "Tour" : "Lap"} {Math.min(3, race.drivers[learned ? follow : 0].laps + 1)}/3</span>
              {race.ghost && <small className="ghost-race-label">{lang === "fr" ? "MODE FANTÔME" : "GHOST MODE"}</small>}
            </div>
          )}
          {race?.finished && displayedDriver && (
            <div className="pause-overlay" data-testid="race-results">
              <h2>{lang === "fr" ? "Résultat" : "Result"}</h2>
              {race.ghost && <p>{lang === "fr" ? "Course en mode fantôme" : "Ghost race"}</p>}
              {learned && <p>{learned.competitors[follow].name}</p>}
              {jepaDriver && <p>JEPA Pilot (MPC)</p>}
              <p>
                {displayedDriver.finishSeconds === null
                  ? lang === "fr"
                    ? "Temps limite atteint"
                    : "Time limit reached"
                  : `${displayedDriver.finishSeconds.toFixed(2)} s · 3/3`}
              </p>
              <p>
                {lang === "fr" ? "Remises en piste" : "Rescues"}:{" "}
                {displayedDriver.rescues} (+
                {race.drivers[learned ? follow : 0].penaltySeconds} s)
              </p>
              <ol>
                {race.standings.map((d) => (
                  <li key={d.id}>
                    <span className="result-driver">
                      {learned?.competitors[d.id]?.name ??
                        (jepaDriver
                          ? d.id === 0
                            ? "JEPA Pilot (MPC)"
                            : `Reference #${d.id + 1}`
                          : `#${d.id + 1}`)}
                      {learned && <small>{learned.competitors[d.id].id}</small>}
                    </span>
                    <span className="result-time">{d.finishSeconds === null ? "DNF" : `${d.finishSeconds.toFixed(2)} s`}</span>
                  </li>
                ))}
              </ol>
              <button
                data-testid="new-race"
                onClick={() => {
                  if (jepaDriver && jepaResult) {
                    launchJepaRace(jepaResult);
                  } else if (learned) {
                    setGarageMode(true);
                    setPaused(true);
                    setStarted(false);
                    setLearned(undefined);
                    setRace(undefined);
                  } else resetSession(true, reference);
                }}
              >
                {jepaDriver
                  ? lang === "fr"
                    ? "Relancer la course JEPA"
                    : "Restart JEPA race"
                  : learned
                    ? lang === "fr"
                      ? "Nouvelle course"
                      : "New race"
                    : t.reset}
              </button>
            </div>
          )}
          {started && paused && !race?.finished && (
            <div className="pause-overlay">
              <h2>{t.paused}</h2>
              <p>{t.pausedHint}</p>
              <button
                data-testid="resume-race"
                onClick={() => {
                  keys.clear();
                  setPaused(false);
                  (document.activeElement as HTMLElement)?.blur();
                }}
              >
                {t.resume} →
              </button>
            </div>
          )}
          <div className="driving-hint">
            {jepaDriver
              ? lang === "fr"
                ? "Voiture 1 pilotée par Ignition JEPA (World Model + MPC) · Runtime Float32Array sans TF.js"
                : "Car 0 driven by Ignition JEPA (World Model + MPC) · Zero-dependency Float32Array runtime"
              : learned && !learned.human
                ? lang === "fr"
                  ? "Course de réseaux appris · poids figés"
                  : "Learned networks racing · frozen weights"
                : trainingMode
                  ? lang === "fr"
                    ? "Trajectoires collectées pendant l’apprentissage"
                    : "Trajectories collected during learning"
                  : t.hint}
          </div>
          <div className="speedometer">
            <span>{t.speed}</span>
            <strong>{Math.round(speed).toString().padStart(3, "0")}</strong>
            <small>KM/H</small>
            <div className="speed-track">
              <i style={{ width: `${(speed / 115) * 100}%` }} />
            </div>
          </div>
        </section>
          </>
        )}
      </main>
    </div>
  );
}
