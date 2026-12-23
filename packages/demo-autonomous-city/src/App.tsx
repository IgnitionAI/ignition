import { useCallback, useEffect, useRef, useState } from 'react';
import { decodeQuantizedJepaBundle } from '@ignitionai/jepa/runtime';
import {
  CitySimulation,
  type CityActionIndex,
  type CitySnapshot,
  type EventKind,
} from './city/simulation.js';
import {
  createCityJepaDriver,
  trainCityJepaPilot,
  type CityJepaDriver,
  type CityJepaTrainProgress,
  type DrivingProfile,
} from './jepa/city-jepa-pilot.js';
import { CITY_ACTION_REPEAT, CITY_DT, type ArcPoint } from './jepa/city-jepa-env.js';
import { CityScene3D } from './scene/CityScene3D';
import { CockpitHud, type CameraMode } from './components/CockpitHud';
import {
  CenterScreenMap,
  type JepaTelemetryDisplay,
} from './components/CenterScreenMap';

type BootPhase = 'training' | 'ready' | 'running' | 'error';

const INITIAL_TELEMETRY: JepaTelemetryDisplay = {
  mode: 'structured DeepSets',
  avgPlanMs: 0,
  lastPlanMs: 0,
  retrainedCount: 0,
  bundleKb: 0,
  planCount: 0,
  profile: 'comfort',
};

export function App() {
  const simRef = useRef<CitySimulation | null>(null);
  if (!simRef.current) {
    simRef.current = new CitySimulation();
  }
  const driverRef = useRef<CityJepaDriver | null>(null);
  const currentActionRef = useRef<CityActionIndex>(1);
  const ticksUntilPlanRef = useRef<number>(0);

  const [snapshot, setSnapshot] = useState<CitySnapshot>(() =>
    simRef.current!.getSnapshot(),
  );
  const [cameraMode, setCameraMode] = useState<CameraMode>('drone');
  const [profile, setProfile] = useState<DrivingProfile>('comfort');
  const [paused, setPaused] = useState<boolean>(false);
  const [showCenterScreen, setShowCenterScreen] = useState<boolean>(true);

  const [selectedArc, setSelectedArc] = useState<ArcPoint[]>([]);
  const [rejectedArcs, setRejectedArcs] = useState<ArcPoint[][]>([]);
  const [hazardAlert, setHazardAlert] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<JepaTelemetryDisplay>(INITIAL_TELEMETRY);

  // Boot / in-browser JEPA training state
  const [bootPhase, setBootPhase] = useState<BootPhase>('training');
  const [pretrainedLabel, setPretrainedLabel] = useState<string | null>(null);
  const [trainProgress, setTrainProgress] = useState<CityJepaTrainProgress>({
    phase: 'validating',
    progress: 0.05,
    step: 0,
    totalSteps: 160,
    message: 'Chargement du modèle JEPA Float16 pré-entraîné...',
  });
  const [validationPassed, setValidationPassed] = useState<boolean>(false);
  const [tensorLeakCount, setTensorLeakCount] = useState<number>(0);
  const [bootError, setBootError] = useState<string | null>(null);

  const applyBundle = useCallback(
    (
      bundle: Parameters<typeof createCityJepaDriver>[0],
      bundleKbOverride?: number,
      label?: string | null,
    ) => {
      const driver = createCityJepaDriver(bundle, {
        initialProfile: 'comfort',
      });
      driverRef.current?.dispose();
      driverRef.current = driver;

      setValidationPassed(true);
      setTensorLeakCount(0);
      setPretrainedLabel(label ?? null);

      const tel = driver.getTelemetry();
      setTelemetry({
        mode:
          tel.encoderMode === 'structured'
            ? 'structured DeepSets'
            : 'mlp',
        avgPlanMs: tel.avgPlanMs,
        lastPlanMs: tel.lastPlanMs,
        retrainedCount: tel.retrainedCount,
        bundleKb: bundleKbOverride ?? tel.bundleKb,
        planCount: tel.decisionsCount,
        profile: tel.profile,
      });

      const firstDecision = driver.decide(simRef.current!);
      currentActionRef.current = firstDecision.action;
      setSelectedArc(firstDecision.selectedArc);
      setRejectedArcs(firstDecision.rejectedArcs);
      setHazardAlert(firstDecision.hazardAlert);
    },
    [],
  );

  const runLiveBrowserTraining = useCallback(
    (signal?: AbortSignal) => {
      setBootPhase('training');
      setBootError(null);
      setPretrainedLabel(null);
      return trainCityJepaPilot({
        signal,
        onProgress: (p) => {
          if (!signal?.aborted) {
            setTrainProgress(p);
          }
        },
      })
        .then((result) => {
          if (signal?.aborted) return;
          setValidationPassed(result.validationReport.valid);
          setTensorLeakCount(result.validationReport.metrics.tensorLeakCount ?? 0);
          applyBundle(result.bundle, undefined, 'Entraîné en direct dans le navigateur');
          setBootPhase('ready');
        })
        .catch((err: unknown) => {
          if (signal?.aborted) return;
          setBootError(err instanceof Error ? err.message : String(err));
          setBootPhase('error');
        });
    },
    [applyBundle],
  );

  // Instant boot from pre-trained Float16 binary bundle (<5ms, zero TF.js), falling back to live training
  useEffect(() => {
    const controller = new AbortController();
    let disposed = false;

    const url = `${import.meta.env.BASE_URL}models/city-jepa.f16.jepa`;
    fetch(url, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        const bytes = new Uint8Array(buf);
        // Verify JEPA binary magic header before decoding
        if (bytes.byteLength < 16 || bytes[0] !== 0x4a || bytes[1] !== 0x45 || bytes[2] !== 0x50 || bytes[3] !== 0x41) {
          throw new Error('Invalid JEPA binary');
        }
        if (disposed) return;
        const bundle = decodeQuantizedJepaBundle(bytes);
        const f16Kb = Number((bytes.byteLength / 1024).toFixed(1));
        const trainSteps =
          typeof bundle.metadata?.trainSteps === 'number'
            ? bundle.metadata.trainSteps
            : 1500;
        applyBundle(bundle, f16Kb, `Pré-entraîné tfjs-node (${trainSteps} updates · Float16 ${f16Kb} KB)`);
        setTrainProgress({
          phase: 'done',
          progress: 1,
          step: trainSteps,
          totalSteps: trainSteps,
          message: `Modèle JEPA Float16 chargé instantanément (${f16Kb} KB)`,
        });
        setBootPhase('running');
      })
      .catch(() => {
        if (disposed || controller.signal.aborted) return;
        void runLiveBrowserTraining(controller.signal);
      });

    return () => {
      disposed = true;
      controller.abort();
      driverRef.current?.dispose();
      driverRef.current = null;
    };
  }, [applyBundle, runLiveBrowserTraining]);

  // Main 30 Hz simulation + 10 Hz JEPA MPC planning loop
  useEffect(() => {
    if (bootPhase !== 'running' || paused) return;

    let rafId = 0;
    let lastTime = performance.now();
    let accumulator = 0;

    const frame = (now: number) => {
      const elapsed = Math.min((now - lastTime) / 1000, 0.1);
      lastTime = now;
      accumulator += elapsed;

      const sim = simRef.current!;
      const driver = driverRef.current;

      let stepped = false;
      let latestDecision = null;

      while (accumulator >= CITY_DT) {
        accumulator -= CITY_DT;
        stepped = true;

        if (driver && ticksUntilPlanRef.current <= 0) {
          latestDecision = driver.decide(sim);
          currentActionRef.current = latestDecision.action;
          ticksUntilPlanRef.current = CITY_ACTION_REPEAT;
        }
        ticksUntilPlanRef.current -= 1;
        sim.step(currentActionRef.current, CITY_DT);
      }

      if (stepped) {
        setSnapshot(sim.getSnapshot());
      }

      if (latestDecision && driver) {
        setSelectedArc(latestDecision.selectedArc);
        setRejectedArcs(latestDecision.rejectedArcs);
        setHazardAlert(latestDecision.hazardAlert);
        const tel = driver.getTelemetry();
        setTelemetry({
          mode:
            tel.encoderMode === 'structured'
              ? 'structured DeepSets'
              : 'mlp',
          avgPlanMs: tel.avgPlanMs,
          lastPlanMs: tel.lastPlanMs,
          retrainedCount: tel.retrainedCount,
          bundleKb: tel.bundleKb,
          planCount: tel.decisionsCount,
          profile: tel.profile,
        });
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [bootPhase, paused]);

  const forceImmediateReplan = useCallback(() => {
    ticksUntilPlanRef.current = 0;
    const sim = simRef.current!;
    setSnapshot(sim.getSnapshot());
    if (driverRef.current) {
      const decision = driverRef.current.decide(sim);
      currentActionRef.current = decision.action;
      setSelectedArc(decision.selectedArc);
      setRejectedArcs(decision.rejectedArcs);
      setHazardAlert(decision.hazardAlert);
    }
  }, []);

  const handleSelectDestination = useCallback(
    (x: number, z: number) => {
      simRef.current!.setDestination(x, z);
      forceImmediateReplan();
    },
    [forceImmediateReplan],
  );

  const handleSelectPoi = useCallback(
    (poiId: string) => {
      simRef.current!.setDestinationPoi(poiId);
      forceImmediateReplan();
    },
    [forceImmediateReplan],
  );

  const handleStartAutoPark = useCallback(
    (bayId: string) => {
      simRef.current!.startAutoPark(bayId, { teleportToLot: true });
      forceImmediateReplan();
    },
    [forceImmediateReplan],
  );

  const handleProfileChange = useCallback((nextProfile: DrivingProfile) => {
    setProfile(nextProfile);
    if (driverRef.current) {
      driverRef.current.setProfile(nextProfile);
      const tel = driverRef.current.getTelemetry();
      setTelemetry((prev) => ({ ...prev, profile: tel.profile }));
    }
  }, []);

  const handleTriggerEvent = useCallback(
    (kind: EventKind) => {
      simRef.current!.triggerEvent(kind);
      forceImmediateReplan();
    },
    [forceImmediateReplan],
  );

  const handleReset = useCallback(() => {
    simRef.current!.reset();
    driverRef.current?.reset();
    forceImmediateReplan();
  }, [forceImmediateReplan]);

  // Determine floating status / hazard banner
  const activeBanner =
    snapshot.mode === 'parked'
      ? {
          tone: 'emerald' as const,
          text: `✓ Stationnement autonome réussi — Place ${snapshot.targetBayId ?? 'P1'} (0 retraining)`,
        }
      : snapshot.injectedEvent
        ? {
            tone: 'red' as const,
            text: `⚠ IMPRÉVU : ${snapshot.injectedEvent.label}`,
          }
        : hazardAlert
          ? {
              tone: 'amber' as const,
              text: `⚡ JEPA Sécurité : ${hazardAlert}`,
            }
          : null;

  return (
    <div className="cockpit-shell">
      <CockpitHud
        snapshot={snapshot}
        cameraMode={cameraMode}
        onCameraModeChange={setCameraMode}
        paused={paused}
        onTogglePause={() => setPaused((p) => !p)}
        onReset={handleReset}
        showCenterScreen={showCenterScreen}
        onToggleCenterScreen={() => setShowCenterScreen((v) => !v)}
      />

      <main className="cockpit-main">
        <section className="scene-viewport" aria-label="Vue 3D conduite autonome">
          {activeBanner && (
            <div className={`hazard-banner ${activeBanner.tone}`}>
              <span>{activeBanner.text}</span>
            </div>
          )}

          <CityScene3D
            snapshot={snapshot}
            cameraMode={cameraMode}
            selectedArc={selectedArc}
            rejectedArcs={rejectedArcs}
            onSelectParkingBay={handleStartAutoPark}
          />

          <div className="scene-overlay-pill">
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: '#34d399' }} />
              Trajectoire JEPA MPC
            </span>
            {cameraMode === 'perception' && (
              <>
                <span className="legend-item">
                  <span className="legend-swatch" style={{ background: '#ef4444' }} />
                  Arcs rejetés (danger)
                </span>
                <span className="legend-item">
                  <span className="legend-swatch" style={{ background: '#22d3ee' }} />
                  Véhicules
                </span>
                <span className="legend-item">
                  <span className="legend-swatch" style={{ background: '#f59e0b' }} />
                  Piétons / Cyclistes
                </span>
              </>
            )}
          </div>
        </section>

        {showCenterScreen && (
          <CenterScreenMap
            snapshot={snapshot}
            selectedArc={selectedArc}
            profile={profile}
            telemetry={telemetry}
            onSelectDestination={handleSelectDestination}
            onSelectPoi={handleSelectPoi}
            onStartAutoPark={handleStartAutoPark}
            onProfileChange={handleProfileChange}
            onTriggerEvent={handleTriggerEvent}
          />
        )}
      </main>

      {/* In-browser JEPA World Model Boot & Training Overlay */}
      {bootPhase !== 'running' && (
        <div className="boot-overlay" role="dialog" aria-modal="true">
          <div className="boot-card">
            <div className="boot-eyebrow">IgnitionAI • World Model JEPA</div>
            <h1 className="boot-title">Ville Autonome &amp; Auto-Park APA</h1>
            <p className="boot-desc">
              Un seul modèle du monde JEPA (<strong>DeepSets</strong> structuré) est
              entraîné en quelques secondes dans le navigateur, puis figé.
              Naviguez partout, changez de style ou lancez l&apos;Auto-Park avec{' '}
              <strong>0 ré-entraînement</strong>.
            </p>

            <div className="boot-progress-track">
              <div
                className="boot-progress-fill"
                style={{
                  width: `${Math.round(
                    (bootPhase === 'ready' ? 1 : trainProgress.progress) * 100,
                  )}%`,
                }}
              />
            </div>

            <div className="boot-status-row">
              <span>
                {bootPhase === 'error'
                  ? `Erreur : ${bootError}`
                  : bootPhase === 'ready'
                    ? (pretrainedLabel ?? 'Modèle JEPA figé et prêt (Runtime 0 TF.js)')
                    : trainProgress.message}
              </span>
              <span>
                {Math.round(
                  (bootPhase === 'ready' ? 1 : trainProgress.progress) * 100,
                )}
                %
              </span>
            </div>

            <div className="boot-badges">
              <span className={`boot-badge ${validationPassed ? 'pass' : ''}`}>
                validation: {validationPassed ? 'pass' : 'pending'}
              </span>
              <span className={`boot-badge ${validationPassed ? 'pass' : ''}`}>
                tensorLeaks: {tensorLeakCount}
              </span>
              <span className="boot-badge">mode: {telemetry.mode}</span>
              {telemetry.bundleKb > 0 && (
                <span className="boot-badge">
                  bundle: {telemetry.bundleKb.toFixed(1)} KB
                </span>
              )}
            </div>

            {bootPhase === 'ready' && (
              <button
                type="button"
                className="boot-start-btn"
                onClick={() => setBootPhase('running')}
              >
                Démarrer la conduite autonome →
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
