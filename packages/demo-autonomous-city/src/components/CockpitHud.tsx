import type { CitySnapshot } from '../city/simulation.js';
import type { ZoneType } from '../city/map.js';

export type CameraMode = 'cockpit' | 'drone' | 'perception';
export type DriverProfile = 'comfort' | 'dynamic';

export interface CockpitHudProps {
  snapshot: CitySnapshot;
  cameraMode: CameraMode;
  onCameraModeChange: (mode: CameraMode) => void;
  paused: boolean;
  onTogglePause: () => void;
  onReset: () => void;
  showCenterScreen: boolean;
  onToggleCenterScreen: () => void;
}

const ZONE_LABELS: Record<ZoneType, string> = {
  downtown: 'Centre-ville',
  ring_road: 'Rocade',
  residential_school: 'Zone École',
  commercial_parking: 'Parking & Commerces',
};

const CAMERA_OPTIONS: Array<{ id: CameraMode; label: string }> = [
  { id: 'cockpit', label: 'Cockpit Passager' },
  { id: 'drone', label: 'Drone 3D' },
  { id: 'perception', label: 'Perception XPeng' },
];

export function CockpitHud({
  snapshot,
  cameraMode,
  onCameraModeChange,
  paused,
  onTogglePause,
  onReset,
  showCenterScreen,
  onToggleCenterScreen,
}: CockpitHudProps) {
  const { ego, mode } = snapshot;
  const speedKmh = Math.round(Math.abs(ego.speed) * 3.6);
  const zoneLabel =
    mode === 'autopark' || mode === 'parked'
      ? 'Auto-Park APA'
      : ZONE_LABELS[ego.zone];

  return (
    <header className="cockpit-hud">
      <div className="hud-brand">
        <span className={`hud-brand-dot ${paused ? 'paused' : ''}`} />
        <div>
          <div className="hud-brand-title">Ignition JEPA Pilot</div>
          <div className="hud-brand-sub">
            {mode === 'autopark'
              ? 'APA AUTO-PARK ACTIF'
              : mode === 'parked'
                ? 'STATIONNÉ • 0 RETRAINING'
                : 'XNGP AUTONOME • DEEPSETS'}
          </div>
        </div>
      </div>

      <nav className="camera-switcher" aria-label="Mode caméra">
        {CAMERA_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            className={`camera-btn ${cameraMode === opt.id ? 'active' : ''}`}
            onClick={() => onCameraModeChange(opt.id)}
          >
            {opt.label}
          </button>
        ))}
      </nav>

      <div className="hud-cluster">
        <div className={`zone-badge ${ego.zone}`}>
          <span className="speed-limit-sign">{ego.speedLimitKmh}</span>
          <span>{zoneLabel}</span>
        </div>

        <div className="gear-strip" aria-label="Rapport engagé">
          {(['P', 'R', 'D'] as const).map((g) => (
            <span
              key={g}
              className={`gear-pill ${ego.gear === g ? `active-${g}` : ''}`}
            >
              {g}
            </span>
          ))}
        </div>

        <div className="speed-cluster">
          <span className="speed-value">{speedKmh}</span>
          <span className="speed-unit">km/h</span>
        </div>
      </div>

      <div className="hud-actions">
        <button
          type="button"
          className={`hud-icon-btn ${paused ? 'active' : ''}`}
          onClick={onTogglePause}
          title={paused ? 'Reprendre la simulation' : 'Mettre en pause'}
        >
          {paused ? '▶ Play' : '⏸ Pause'}
        </button>
        <button
          type="button"
          className="hud-icon-btn"
          onClick={onReset}
          title="Réinitialiser la ville"
        >
          ↺ Reset
        </button>
        <button
          type="button"
          className={`hud-icon-btn ${showCenterScreen ? 'active' : ''}`}
          onClick={onToggleCenterScreen}
          title="Afficher / masquer l'écran central"
        >
          {showCenterScreen ? 'Écran ▸' : '◂ Écran'}
        </button>
      </div>
    </header>
  );
}
