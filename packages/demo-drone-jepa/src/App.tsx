import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DRONE_ACTION_REPEAT,
  DRONE_DT,
  DroneWorld,
  type DroneActionIndex,
  type DroneWorldSnapshot,
  type PoiId,
  type Vec3,
} from './sim/drone-world.js';
import {
  createDroneJepaPilotFromBinary,
  DRONE_PROFILES,
  type DroneFlightProfile,
  type DroneJepaPilot,
  type DroneJepaTelemetry,
  type RejectedArc3D,
} from './jepa/drone-jepa-pilot.js';
import { DroneArena3D, type CameraMode } from './scene/DroneArena3D';
import { MissionHud } from './components/MissionHud';

type BootState = 'loading' | 'running' | 'error';

const INITIAL_TELEMETRY: DroneJepaTelemetry = {
  encoderMode: 'structured',
  profile: 'prudent',
  hazardWeight: DRONE_PROFILES.prudent.hazardWeight,
  goalWeight: DRONE_PROFILES.prudent.goalWeight,
  avgPlanMs: 0,
  lastPlanMs: 0,
  decisionsCount: 0,
  retrainedCount: 0,
  bundleBytes: 0,
  bundleKb: 0,
  paramCount: 0,
  horizon: 10,
};

export function App() {
  const worldRef = useRef<DroneWorld | null>(null);
  if (!worldRef.current) {
    worldRef.current = new DroneWorld({
      tourActive: true,
      stormEnabled: true,
      intruderEnabled: false,
      windEnabled: false,
      seed: 7,
    });
  }

  const pilotRef = useRef<DroneJepaPilot | null>(null);
  const currentActionRef = useRef<DroneActionIndex>(0);
  const ticksUntilPlanRef = useRef<number>(0);

  const [bootState, setBootState] = useState<BootState>('loading');
  const [bootError, setBootError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<DroneWorldSnapshot>(() =>
    worldRef.current!.snapshot(),
  );
  const [plannedArc, setPlannedArc] = useState<Vec3[]>([]);
  const [rejectedArcs, setRejectedArcs] = useState<RejectedArc3D[]>([]);
  const [hazardProb, setHazardProb] = useState<number>(0);
  const [telemetry, setTelemetry] = useState<DroneJepaTelemetry>(INITIAL_TELEMETRY);

  const [cameraMode, setCameraMode] = useState<CameraMode>('chase');
  const [profile, setProfile] = useState<DroneFlightProfile>('prudent');
  const [hazardWeight, setHazardWeight] = useState<number>(
    DRONE_PROFILES.prudent.hazardWeight,
  );

  const replanNow = useCallback(() => {
    const world = worldRef.current!;
    const pilot = pilotRef.current;
    ticksUntilPlanRef.current = 0;
    setSnapshot(world.snapshot());
    if (!pilot) return;
    const decision = pilot.plan(world);
    currentActionRef.current = decision.action;
    setPlannedArc(decision.plannedArc);
    setRejectedArcs(decision.rejectedArcs);
    setHazardProb(decision.hazardProb);
    setTelemetry(pilot.getTelemetry());
  }, []);

  // Instant Float16 boot — zero TF.js runtime!
  useEffect(() => {
    const controller = new AbortController();
    let disposed = false;

    const url = `${import.meta.env.BASE_URL}models/drone-jepa.f16.jepa`;
    fetch(url, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
        const buf = await res.arrayBuffer();
        if (disposed) return;
        const pilot = createDroneJepaPilotFromBinary(new Uint8Array(buf), {
          initialProfile: 'prudent',
          seed: 42,
        });
        pilotRef.current?.dispose();
        pilotRef.current = pilot;

        const world = worldRef.current!;
        const first = pilot.plan(world);
        currentActionRef.current = first.action;
        ticksUntilPlanRef.current = DRONE_ACTION_REPEAT;

        setPlannedArc(first.plannedArc);
        setRejectedArcs(first.rejectedArcs);
        setHazardProb(first.hazardProb);
        setTelemetry(pilot.getTelemetry());
        setSnapshot(world.snapshot());
        setBootState('running');
      })
      .catch((err: unknown) => {
        if (disposed || controller.signal.aborted) return;
        setBootError(err instanceof Error ? err.message : String(err));
        setBootState('error');
      });

    return () => {
      disposed = true;
      controller.abort();
      pilotRef.current?.dispose();
      pilotRef.current = null;
    };
  }, []);

  // Main 30 Hz physics + 10 Hz JEPA MPC planning loop
  useEffect(() => {
    if (bootState !== 'running') return;

    let rafId = 0;
    let lastTime = performance.now();
    let accumulator = 0;

    const frame = (now: number) => {
      const elapsed = Math.min((now - lastTime) / 1000, 0.1);
      lastTime = now;
      accumulator += elapsed;

      const world = worldRef.current!;
      const pilot = pilotRef.current;

      let stepped = false;
      let latestDecision = null;

      while (accumulator >= DRONE_DT) {
        accumulator -= DRONE_DT;
        stepped = true;

        if (pilot && ticksUntilPlanRef.current <= 0) {
          latestDecision = pilot.plan(world);
          currentActionRef.current = latestDecision.action;
          ticksUntilPlanRef.current = DRONE_ACTION_REPEAT;
        }
        ticksUntilPlanRef.current -= 1;
        world.stepTick(currentActionRef.current, DRONE_DT);
      }

      if (stepped) {
        setSnapshot(world.snapshot());
      }
      if (latestDecision && pilot) {
        setPlannedArc(latestDecision.plannedArc);
        setRejectedArcs(latestDecision.rejectedArcs);
        setHazardProb(latestDecision.hazardProb);
        setTelemetry(pilot.getTelemetry());
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [bootState]);

  const handleSelectPoi = useCallback(
    (poiId: PoiId) => {
      worldRef.current!.selectPoi(poiId);
      replanNow();
    },
    [replanNow],
  );

  const handleArenaClick = useCallback(
    (x: number, y: number, z: number) => {
      worldRef.current!.setTarget(x, y, z, `Point (${Math.round(x)}, ${Math.round(z)})`);
      replanNow();
    },
    [replanNow],
  );

  const handleStartTour = useCallback(() => {
    worldRef.current!.startInspectionTour();
    replanNow();
  }, [replanNow]);

  const handleToggleStorm = useCallback(() => {
    const world = worldRef.current!;
    const next = !world.snapshot().stormEnabled;
    world.setStormEnabled(next, true);
    replanNow();
  }, [replanNow]);

  const handleToggleIntruder = useCallback(() => {
    const world = worldRef.current!;
    const next = !world.snapshot().intruderEnabled;
    world.setIntruderEnabled(next);
    replanNow();
  }, [replanNow]);

  const handleToggleWind = useCallback(() => {
    const world = worldRef.current!;
    const next = !world.snapshot().wind.enabled;
    world.setWindEnabled(next);
    replanNow();
  }, [replanNow]);

  const handleProfileChange = useCallback(
    (nextProfile: DroneFlightProfile) => {
      setProfile(nextProfile);
      const nextWeight = DRONE_PROFILES[nextProfile].hazardWeight;
      setHazardWeight(nextWeight);
      if (pilotRef.current) {
        pilotRef.current.setProfile(nextProfile);
        replanNow();
      }
    },
    [replanNow],
  );

  const handleHazardWeightChange = useCallback(
    (weight: number) => {
      setHazardWeight(weight);
      if (weight >= 18) setProfile('prudent');
      else setProfile('express');
      if (pilotRef.current) {
        pilotRef.current.setHazardWeight(weight);
        replanNow();
      }
    },
    [replanNow],
  );

  return (
    <div className="app-shell">
      <DroneArena3D
        snapshot={snapshot}
        plannedArc={plannedArc}
        rejectedArcs={rejectedArcs}
        cameraMode={cameraMode}
        onArenaClick={handleArenaClick}
        onSelectPoi={handleSelectPoi}
      />

      <MissionHud
        snapshot={snapshot}
        telemetry={telemetry}
        hazardProb={hazardProb}
        cameraMode={cameraMode}
        profile={profile}
        hazardWeight={hazardWeight}
        onSelectPoi={handleSelectPoi}
        onStartTour={handleStartTour}
        onToggleStorm={handleToggleStorm}
        onToggleIntruder={handleToggleIntruder}
        onToggleWind={handleToggleWind}
        onCameraModeChange={setCameraMode}
        onProfileChange={handleProfileChange}
        onHazardWeightChange={handleHazardWeightChange}
      />

      {bootState === 'loading' && (
        <div className="boot-pill" role="status" aria-live="polite">
          <span className="boot-spinner" aria-hidden="true" />
          <span>Chargement modèle JEPA Float16...</span>
        </div>
      )}

      {bootState === 'error' && (
        <div className="boot-pill error" role="alert">
          <span>Erreur de chargement Float16 : {bootError}</span>
        </div>
      )}
    </div>
  );
}
