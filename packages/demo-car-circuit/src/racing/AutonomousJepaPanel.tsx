import { useCallback, useEffect, useRef, useState } from "react";
import {
  ARENA_HALF_SIZE,
  AUTONOMOUS_ACTION_REPEAT,
  AUTONOMOUS_DT,
  AutonomousDriveEnv,
  PROFILE_WEIGHTS,
  createAutonomousJepaController,
  stepAutonomousKinematics,
  trainAutonomousJepaModel,
  type AutonomousDrivingProfile,
  type AutonomousJepaController,
  type AutonomousJepaTrainProgress,
  type GoalPoint,
  type HazardZone,
  type TrainAutonomousJepaResult,
} from "./autonomous-jepa";

interface AutonomousJepaPanelProps {
  lang: "fr" | "en";
}

type ClickTarget = "goal" | "hazard";

interface LiveMetrics {
  mode: string;
  avgPlanMs: number;
  hazardWeight: number;
  goalWeight: number;
  distanceToGoal: number;
  retrained: number;
  planCalls: number;
  inHazard: boolean;
  speed: number;
}

const CANVAS_SIZE = 600;
const PADDING = 32;

function worldToCanvas(wx: number, wy: number): { cx: number; cy: number } {
  const inner = CANVAS_SIZE - PADDING * 2;
  const cx = PADDING + ((wx + ARENA_HALF_SIZE) / (ARENA_HALF_SIZE * 2)) * inner;
  // Flip Y so +Y is up on screen
  const cy = PADDING + ((ARENA_HALF_SIZE - wy) / (ARENA_HALF_SIZE * 2)) * inner;
  return { cx, cy };
}

function canvasToWorld(
  clientX: number,
  clientY: number,
  rect: DOMRect,
): { wx: number; wy: number } {
  const scaleX = CANVAS_SIZE / rect.width;
  const scaleY = CANVAS_SIZE / rect.height;
  const cx = (clientX - rect.left) * scaleX;
  const cy = (clientY - rect.top) * scaleY;
  const inner = CANVAS_SIZE - PADDING * 2;
  const wx = ((cx - PADDING) / inner) * (ARENA_HALF_SIZE * 2) - ARENA_HALF_SIZE;
  const wy = ARENA_HALF_SIZE - ((cy - PADDING) / inner) * (ARENA_HALF_SIZE * 2);
  return {
    wx: Math.max(-ARENA_HALF_SIZE + 0.5, Math.min(ARENA_HALF_SIZE - 0.5, wx)),
    wy: Math.max(-ARENA_HALF_SIZE + 0.5, Math.min(ARENA_HALF_SIZE - 0.5, wy)),
  };
}

export default function AutonomousJepaPanel({ lang }: AutonomousJepaPanelProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const envRef = useRef<AutonomousDriveEnv | null>(null);
  const controllerRef = useRef<AutonomousJepaController | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const trailRef = useRef<Array<{ x: number; y: number }>>([]);
  const plannedSeqRef = useRef<number[]>([]);

  const [trainedResult, setTrainedResult] = useState<TrainAutonomousJepaResult | null>(null);
  const [training, setTraining] = useState(false);
  const [progress, setProgress] = useState<AutonomousJepaTrainProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [running, setRunning] = useState(false);
  const [profile, setProfile] = useState<AutonomousDrivingProfile>("prudent");
  const [clickTarget, setClickTarget] = useState<ClickTarget>("goal");
  const [hazardEnabled, setHazardEnabled] = useState(true);
  const [goal, setGoal] = useState<GoalPoint>({ x: 6, y: 5 });
  const [hazard, setHazard] = useState<HazardZone>({
    x: 0,
    y: 0,
    radius: 2.5,
    enabled: true,
  });

  const [metrics, setMetrics] = useState<LiveMetrics>({
    mode: "mlp",
    avgPlanMs: 0,
    hazardWeight: PROFILE_WEIGHTS.prudent.hazardWeight,
    goalWeight: PROFILE_WEIGHTS.prudent.goalWeight,
    distanceToGoal: 0,
    retrained: 0,
    planCalls: 0,
    inHazard: false,
    speed: 0,
  });

  // Lazily initialize the arena environment once
  if (!envRef.current) {
    envRef.current = new AutonomousDriveEnv({
      terminateOnHazard: false,
      maxSteps: 100_000,
      initialGoal: goal,
      initialHazard: hazard,
      profile,
      seed: 42,
    });
    envRef.current.setState({ x: -6, y: -5, angle: 0.5, speed: 2.0 });
  }

  const drawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const env = envRef.current;
    if (!canvas || !env) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const inner = CANVAS_SIZE - PADDING * 2;
    const unitsToPx = inner / (ARENA_HALF_SIZE * 2);

    // Background
    ctx.fillStyle = "#11191d";
    ctx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);

    // Grid lines every 2 world units
    ctx.strokeStyle = "#1e2c33";
    ctx.lineWidth = 1;
    for (let u = -ARENA_HALF_SIZE; u <= ARENA_HALF_SIZE; u += 2) {
      const p1 = worldToCanvas(u, -ARENA_HALF_SIZE);
      const p2 = worldToCanvas(u, ARENA_HALF_SIZE);
      ctx.beginPath();
      ctx.moveTo(p1.cx, p1.cy);
      ctx.lineTo(p2.cx, p2.cy);
      ctx.stroke();

      const h1 = worldToCanvas(-ARENA_HALF_SIZE, u);
      const h2 = worldToCanvas(ARENA_HALF_SIZE, u);
      ctx.beginPath();
      ctx.moveTo(h1.cx, h1.cy);
      ctx.lineTo(h2.cx, h2.cy);
      ctx.stroke();
    }

    // Arena border
    ctx.strokeStyle = "#3b4e57";
    ctx.lineWidth = 2;
    ctx.strokeRect(PADDING, PADDING, inner, inner);

    // Forbidden hazard zone
    const hz = env.getHazardZone();
    if (hz.enabled) {
      const { cx, cy } = worldToCanvas(hz.x, hz.y);
      const rPx = hz.radius * unitsToPx;

      const grad = ctx.createRadialGradient(cx, cy, rPx * 0.15, cx, cy, rPx);
      grad.addColorStop(0, "rgba(255, 72, 72, 0.42)");
      grad.addColorStop(1, "rgba(255, 72, 72, 0.14)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, rPx, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.setLineDash([6, 5]);
      ctx.strokeStyle = "#ff5a5a";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, rPx, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = "#ff8b8b";
      ctx.font = "700 10px monospace";
      ctx.textAlign = "center";
      ctx.fillText("FORBIDDEN ZONE", cx, cy + 4);
    }

    // Dynamic Goal / Waypoint
    const g = env.getGoal();
    const gp = worldToCanvas(g.x, g.y);
    ctx.strokeStyle = "#7ef29d";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(gp.cx, gp.cy, 13, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(gp.cx, gp.cy, 5, 0, Math.PI * 2);
    ctx.fillStyle = "#7ef29d";
    ctx.fill();

    ctx.fillStyle = "#7ef29d";
    ctx.font = "700 10px monospace";
    ctx.textAlign = "center";
    ctx.fillText(`GOAL (${g.x.toFixed(1)}, ${g.y.toFixed(1)})`, gp.cx, gp.cy - 18);

    // Trail
    const trail = trailRef.current;
    if (trail.length > 1) {
      ctx.strokeStyle = "rgba(237, 255, 122, 0.28)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      const start = worldToCanvas(trail[0].x, trail[0].y);
      ctx.moveTo(start.cx, start.cy);
      for (let i = 1; i < trail.length; i++) {
        const pt = worldToCanvas(trail[i].x, trail[i].y);
        ctx.lineTo(pt.cx, pt.cy);
      }
      ctx.stroke();
    }

    // Planned JEPA MPC trajectory arc
    const car = env.getState();
    const seq = plannedSeqRef.current;
    if (seq.length > 0) {
      let sim = { ...car };
      ctx.strokeStyle = profile === "prudent" ? "#edff7a" : "#ff9b4a";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      const p0 = worldToCanvas(sim.x, sim.y);
      ctx.moveTo(p0.cx, p0.cy);
      for (let i = 0; i < seq.length; i++) {
        sim = stepAutonomousKinematics(
          sim,
          seq[i],
          AUTONOMOUS_DT,
          AUTONOMOUS_ACTION_REPEAT,
        ).state;
        const pt = worldToCanvas(sim.x, sim.y);
        ctx.lineTo(pt.cx, pt.cy);
      }
      ctx.stroke();
    }

    // Car chassis
    const cp = worldToCanvas(car.x, car.y);
    ctx.save();
    ctx.translate(cp.cx, cp.cy);
    // Canvas Y is inverted relative to world Y, so negate angle
    ctx.rotate(-car.angle);
    ctx.fillStyle = env.isInHazard() ? "#ff5a5a" : "#edff7a";
    ctx.strokeStyle = "#11191d";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(14, 0);
    ctx.lineTo(-10, -8);
    ctx.lineTo(-7, 0);
    ctx.lineTo(-10, 8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }, [profile]);

  useEffect(() => {
    drawCanvas();
  }, [drawCanvas, goal, hazard, trainedResult]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      controllerRef.current?.dispose();
    };
  }, []);

  // Real-time MPC simulation loop
  useEffect(() => {
    if (!running || !controllerRef.current || !envRef.current) return;

    let rafId = 0;
    let lastTick = performance.now();
    const stepIntervalMs = 80; // ~12.5 Hz macro-step decision loop

    const tick = (now: number) => {
      const env = envRef.current;
      const ctrl = controllerRef.current;
      if (!env || !ctrl) return;

      if (now - lastTick >= stepIntervalMs) {
        lastTick = now;
        const obs = env.observe();
        const goalObs = env.goalObservation();
        const plan = ctrl.planWithTrajectory(obs, goalObs);
        plannedSeqRef.current = plan.bestSequence;
        env.step(plan.action);

        const car = env.getState();
        trailRef.current.push({ x: car.x, y: car.y });
        if (trailRef.current.length > 140) {
          trailRef.current.shift();
        }

        const tel = ctrl.getTelemetry();
        setMetrics({
          mode: tel.encoderMode,
          avgPlanMs: tel.avgPlanMs,
          hazardWeight: tel.hazardWeight,
          goalWeight: tel.goalWeight,
          distanceToGoal: env.distanceToGoal(),
          retrained: tel.retrainedCount,
          planCalls: tel.planCalls,
          inHazard: env.isInHazard(),
          speed: car.speed,
        });
        drawCanvas();
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [running, drawCanvas]);

  const handleTrain = async () => {
    abortRef.current?.abort();
    const abort = new AbortController();
    abortRef.current = abort;
    setRunning(false);
    setTraining(true);
    setError(null);
    setProgress(null);

    try {
      const result = await trainAutonomousJepaModel({
        explorationEpisodes: 32,
        hazardEncounterEpisodes: 20,
        maxStepsPerEpisode: 70,
        trainSteps: 140,
        seed: 42,
        signal: abort.signal,
        yieldEverySteps: 6,
        onProgress: setProgress,
      });

      controllerRef.current?.dispose();
      const ctrl = createAutonomousJepaController(result.bundle, {
        profile,
        initialGoal: goal,
        seed: 42,
      });
      controllerRef.current = ctrl;
      setTrainedResult(result);

      const env = envRef.current!;
      env.setState({ x: -6, y: -5, angle: 0.45, speed: 2.0 });
      env.setGoal(goal.x, goal.y);
      env.setHazardZone(hazard.x, hazard.y, hazard.radius, hazard.enabled);
      trailRef.current = [{ x: -6, y: -5 }];
      plannedSeqRef.current = [];

      const tel = ctrl.getTelemetry();
      setMetrics({
        mode: tel.encoderMode,
        avgPlanMs: 0,
        hazardWeight: tel.hazardWeight,
        goalWeight: tel.goalWeight,
        distanceToGoal: env.distanceToGoal(),
        retrained: 0,
        planCalls: 0,
        inHazard: env.isInHazard(),
        speed: 2.0,
      });
      setRunning(true);
    } catch (err) {
      if ((err as Error)?.name !== "AbortError") {
        setError((err as Error)?.message ?? String(err));
      }
    } finally {
      setTraining(false);
    }
  };

  const handleProfileSwitch = (next: AutonomousDrivingProfile) => {
    setProfile(next);
    envRef.current?.setProfile(next);
    controllerRef.current?.setProfile(next);
    const w = PROFILE_WEIGHTS[next];
    setMetrics((m) => ({
      ...m,
      hazardWeight: w.hazardWeight,
      goalWeight: w.goalWeight,
    }));
  };

  const handleToggleHazard = () => {
    const nextEnabled = !hazardEnabled;
    setHazardEnabled(nextEnabled);
    const nextHz = { ...hazard, enabled: nextEnabled };
    setHazard(nextHz);
    envRef.current?.setHazardEnabled(nextEnabled);
    drawCanvas();
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const env = envRef.current;
    if (!canvas || !env) return;
    const rect = canvas.getBoundingClientRect();
    const { wx, wy } = canvasToWorld(e.clientX, e.clientY, rect);

    if (clickTarget === "hazard" || e.shiftKey) {
      const nextHz: HazardZone = {
        x: wx,
        y: wy,
        radius: hazard.radius,
        enabled: true,
      };
      setHazard(nextHz);
      setHazardEnabled(true);
      env.setHazardZone(wx, wy, hazard.radius, true);
    } else {
      const nextGoal: GoalPoint = { x: wx, y: wy };
      setGoal(nextGoal);
      env.setGoal(wx, wy);
      controllerRef.current?.setGoal(wx, wy);
      setMetrics((m) => ({ ...m, distanceToGoal: env.distanceToGoal() }));
    }
    drawCanvas();
  };

  const handleResetCar = () => {
    const env = envRef.current;
    if (!env) return;
    env.setState({ x: -6.5, y: -5.5, angle: 0.45, speed: 2.0 });
    trailRef.current = [{ x: -6.5, y: -5.5 }];
    plannedSeqRef.current = [];
    controllerRef.current?.reset();
    setMetrics((m) => ({
      ...m,
      distanceToGoal: env.distanceToGoal(),
      inHazard: env.isInHazard(),
      speed: 2.0,
    }));
    drawCanvas();
  };

  const progressPct =
    progress && progress.totalSteps > 0
      ? Math.round((progress.step / progress.totalSteps) * 100)
      : 0;

  return (
    <>
      <aside className="race-sidebar" data-testid="autonomous-jepa-sidebar">
        <div className="training-panel">
          <div className="eyebrow">IGNITION JEPA · ZERO-RETRAINING MPC</div>
          <h1>
            {lang === "fr"
              ? "Objectifs dynamiques.\nZéro ré-entraînement."
              : "Dynamic goals.\nZero retraining."}
          </h1>
          <p className="race-intro">
            {lang === "fr"
              ? "Un seul modèle du monde JEPA figé s’adapte instantanément aux nouveaux waypoints, zones interdites et profils de conduite."
              : "ONE frozen JEPA world model adapts instantly to moving waypoints, forbidden hazard zones, and Prudent vs Aggressive profiles."}
          </p>

          <div className="training-actions">
            <button
              className="drive-button"
              data-testid="autonomous-train-btn"
              disabled={training}
              onClick={handleTrain}
            >
              {training
                ? lang === "fr"
                  ? `Entraînement (${progress?.phase ?? "…"} ${progressPct}%)`
                  : `Training (${progress?.phase ?? "…"} ${progressPct}%)`
                : trainedResult
                  ? lang === "fr"
                    ? "Ré-entraîner le modèle JEPA"
                    : "Retrain JEPA world model"
                  : lang === "fr"
                    ? "Entraîner 1 modèle JEPA"
                    : "Train 1 JEPA World Model"}
              <span>↗</span>
            </button>

            {trainedResult && (
              <div className="autonomous-row-actions">
                <button
                  data-testid="autonomous-play-pause"
                  onClick={() => setRunning((r) => !r)}
                >
                  {running
                    ? lang === "fr"
                      ? "Pause MPC"
                      : "Pause MPC"
                    : lang === "fr"
                      ? "Démarrer MPC"
                      : "Run MPC"}
                </button>
                <button onClick={handleResetCar}>
                  {lang === "fr" ? "Réinitialiser" : "Reset Car"}
                </button>
              </div>
            )}
          </div>

          {training && progress && (
            <div className="training-guide">
              <strong>
                {progress.phase.toUpperCase()} · {progressPct}%
              </strong>
              <progress max={100} value={progressPct} />
              <span>
                {progress.transitions} transitions
                {progress.predLoss !== null
                  ? ` · predLoss ${progress.predLoss.toFixed(4)}`
                  : ""}
              </span>
            </div>
          )}

          {error && <p role="alert">{error}</p>}

          <div className="vehicle-label">
            {lang === "fr" ? "PROFIL EN DIRECT (SANS RÉ-ENTRAÎNER)" : "LIVE PROFILE (ZERO RETRAINING)"}
          </div>
          <div className="training-mode-tabs">
            <button
              data-testid="profile-prudent"
              className={profile === "prudent" ? "active" : ""}
              onClick={() => handleProfileSwitch("prudent")}
            >
              {lang === "fr" ? "Prudent (H=25)" : "Prudent (H=25)"}
            </button>
            <button
              data-testid="profile-aggressive"
              className={profile === "aggressive" ? "active" : ""}
              onClick={() => handleProfileSwitch("aggressive")}
            >
              {lang === "fr" ? "Agressif (H=3)" : "Aggressive (H=3)"}
            </button>
          </div>

          <div className="vehicle-label">
            {lang === "fr" ? "INTERACTION SUR LA CARTE" : "CANVAS INTERACTION"}
          </div>
          <div className="training-mode-tabs">
            <button
              className={clickTarget === "goal" ? "active" : ""}
              onClick={() => setClickTarget("goal")}
            >
              {lang === "fr" ? "Clic: Déplacer Goal" : "Click: Move Goal"}
            </button>
            <button
              className={clickTarget === "hazard" ? "active" : ""}
              onClick={() => setClickTarget("hazard")}
            >
              {lang === "fr" ? "Clic: Déplacer Zone" : "Click: Move Hazard"}
            </button>
          </div>

          <div className="training-actions">
            <button data-testid="toggle-hazard-btn" onClick={handleToggleHazard}>
              {hazardEnabled
                ? lang === "fr"
                  ? "Zone interdite: ACTIVE (cliquer pour masquer)"
                  : "Forbidden hazard zone: ON (click to disable)"
                : lang === "fr"
                  ? "Zone interdite: DÉSACTIVÉE (cliquer pour activer)"
                  : "Forbidden hazard zone: OFF (click to enable)"}
            </button>
          </div>

          <dl className="jepa-metrics-grid" data-testid="autonomous-metrics">
            <div>
              <dt>mode</dt>
              <dd>{metrics.mode}</dd>
            </div>
            <div>
              <dt>avgPlanMs</dt>
              <dd>{metrics.avgPlanMs.toFixed(2)} ms</dd>
            </div>
            <div>
              <dt>hazardWeight</dt>
              <dd>{metrics.hazardWeight.toFixed(1)}</dd>
            </div>
            <div>
              <dt>goalWeight</dt>
              <dd>{metrics.goalWeight.toFixed(1)}</dd>
            </div>
            <div>
              <dt>distanceToGoal</dt>
              <dd>{metrics.distanceToGoal.toFixed(2)} m</dd>
            </div>
            <div>
              <dt>retrained</dt>
              <dd className="jepa-pass">{metrics.retrained} times</dd>
            </div>
          </dl>

          <div className="local-badge">
            <i />
            @IGNITIONAI/JEPA/RUNTIME · FROZEN WEIGHTS
          </div>
        </div>
      </aside>

      <section className="race-viewport autonomous-viewport" aria-label="Autonomous JEPA Arena">
        <div className="autonomous-canvas-wrap">
          <canvas
            ref={canvasRef}
            width={CANVAS_SIZE}
            height={CANVAS_SIZE}
            className="autonomous-canvas"
            data-testid="autonomous-jepa-canvas"
            onClick={handleCanvasClick}
          />
        </div>

        <div className="track-label">
          <span>AUTONOMOUS JEPA ARENA</span>
          <small>
            {lang === "fr"
              ? "Cliquez n’importe où pour déplacer l’objectif en direct (Shift+Clic pour la zone rouge)"
              : "Click anywhere to move the live waypoint (Shift+Click to move the red hazard zone)"}
          </small>
        </div>

        <div className="session-pill">
          <i />
          {profile === "prudent" ? "PRUDENT · H=25 / G=2.0" : "AGGRESSIVE · H=3 / G=4.5"} ·{" "}
          RETRAINED: 0 TIMES
        </div>

        <div className="driving-hint">
          {trainedResult
            ? lang === "fr"
              ? "Poids JEPA figés · MPC latent @ignitionai/jepa/runtime sans TF.js"
              : "Frozen JEPA weights · Latent MPC via @ignitionai/jepa/runtime (zero TF.js)"
            : lang === "fr"
              ? "Cliquez sur « Entraîner 1 modèle JEPA » pour démarrer la démonstration"
              : "Click “Train 1 JEPA World Model” to start the live zero-retraining demo"}
        </div>
      </section>
    </>
  );
}
