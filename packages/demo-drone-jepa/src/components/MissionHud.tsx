import { useEffect, useState } from 'react';
import { DRONE_POIS, type DroneWorldSnapshot, type PoiId } from '../sim/drone-world.js';
import type { DroneFlightProfile, DroneJepaTelemetry } from '../jepa/drone-jepa-pilot.js';
import type { CameraMode } from '../scene/DroneArena3D';

export interface MissionHudProps {
  snapshot: DroneWorldSnapshot;
  telemetry: DroneJepaTelemetry;
  hazardProb: number;
  cameraMode: CameraMode;
  profile: DroneFlightProfile;
  hazardWeight: number;
  onSelectPoi: (poiId: PoiId) => void;
  onStartTour: () => void;
  onToggleStorm: () => void;
  onToggleIntruder: () => void;
  onToggleWind: () => void;
  onCameraModeChange: (mode: CameraMode) => void;
  onProfileChange: (profile: DroneFlightProfile) => void;
  onHazardWeightChange: (weight: number) => void;
}

const JEPA_SNIPPET = `import { decodeQuantizedJepaBundle, JepaMpcPlanner }
  from '@ignitionai/jepa/runtime';

const res = await fetch('/models/drone-jepa.f16.jepa');
const bytes = new Uint8Array(await res.arrayBuffer());
const bundle = decodeQuantizedJepaBundle(bytes); // 0 KB TF.js
const planner = new JepaMpcPlanner(bundle, {
  hazardWeight: 28, goalWeight: 2.2,
});
// Dans la boucle Three.js / R3F (zéro ré-entraînement) :
planner.config.hazardWeight = uiSafetyWeight; // 0..35
const { action, bestSequence } = planner.plan(obs, goalObs);`;

export function MissionHud({
  snapshot,
  telemetry,
  hazardProb,
  cameraMode,
  profile,
  hazardWeight,
  onSelectPoi,
  onStartTour,
  onToggleStorm,
  onToggleIntruder,
  onToggleWind,
  onCameraModeChange,
  onProfileChange,
  onHazardWeightChange,
}: MissionHudProps) {
  const [codeOpen, setCodeOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [mobileControlsOpen, setMobileControlsOpen] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(id);
  }, [copied]);

  useEffect(() => {
    if (!codeOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCodeOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [codeOpen]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(JEPA_SNIPPET);
      setCopied(true);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = JEPA_SNIPPET;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopied(true);
    }
  };

  const riskPct = Math.round(Math.max(0, Math.min(1, hazardProb)) * 100);
  const riskTone = riskPct >= 45 ? 'danger' : riskPct >= 18 ? 'warn' : 'safe';

  return (
    <div className="hud-layer">
      {/* ── Top Bar ─────────────────────────────────────────────────────── */}
      <header className="hud-topbar">
        <div className="hud-brand-group">
          <a href="/" className="hud-back-link">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
              <path d="M19 12H5" strokeLinecap="round" strokeLinejoin="round" />
              <path d="m12 19-7-7 7-7" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>IgnitionAI</span>
          </a>
          <div className="hud-title-block">
            <span className="hud-live-dot" aria-hidden="true" />
            <h1 className="hud-title">Ignition Drone 3D · JEPA</h1>
          </div>
        </div>

        <div className="hud-badges" aria-label="Télémétrie JEPA en direct">
          <span className="hud-pill mono">
            Float16 {telemetry.bundleKb > 0 ? `${telemetry.bundleKb.toFixed(1)} KB` : '—'}
          </span>
          <span className="hud-pill mono accent-emerald">0 KB TF.js</span>
          <span className="hud-pill mono accent-indigo">
            Ré-entraîné : {telemetry.retrainedCount}×
          </span>
          <span className="hud-pill mono">
            Plan : {telemetry.lastPlanMs.toFixed(1)} ms
          </span>
          <span className={`hud-pill mono risk-${riskTone}`}>
            Risque : {riskPct}%
          </span>
          <span className="hud-pill mono accent-cyan">
            Cibles : {snapshot.waypointsReached}
          </span>
        </div>
      </header>

      {/* Subtle Floating Status Toast when inside hazard */}
      {snapshot.inHazard && (
        <div className="hud-alert-pill" role="status" aria-live="polite">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
            <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
            <path d="M12 9v4M12 17h.01" strokeLinecap="round" />
          </svg>
          <span>Zone à risque détectée — contournement JEPA actif</span>
        </div>
      )}

      {/* Perception Legend Pill (shown in Perception JEPA mode) */}
      {cameraMode === 'perception' && !snapshot.inHazard && (
        <div className="hud-legend-pill" aria-label="Légende Perception JEPA">
          <span className="legend-dot-item">
            <span className="legend-swatch emerald" aria-hidden="true" />
            Arc retenu (MPC)
          </span>
          <span className="legend-dot-item">
            <span className="legend-swatch crimson" aria-hidden="true" />
            Arcs rejetés (danger)
          </span>
          <span className="legend-dot-item">
            <span className="legend-swatch amber" aria-hidden="true" />
            Sphère / Intrus
          </span>
        </div>
      )}

      {/* ── Bottom Docks Wrapper (Left + Right on desktop, collapsible on mobile) ── */}
      <div className="hud-bottom-area">
        <div className={`hud-docks-wrap ${mobileControlsOpen ? 'mobile-open' : ''}`}>
          {/* ── Bottom-Left Control Dock ────────────────────────────────────── */}
          <aside className="hud-dock hud-dock-left" aria-label="Destinations et aléas 3D">
        <div className="dock-section">
          <div className="dock-heading">
            <span>Destinations 3D</span>
            <span className="dock-sub">zéro ré-entraînement</span>
          </div>
          <div className="poi-row">
            {DRONE_POIS.map((poi) => {
              const active = !snapshot.tourActive && snapshot.target.poiId === poi.id;
              return (
                <button
                  key={poi.id}
                  type="button"
                  aria-pressed={active}
                  className={`dock-chip ${active ? 'active' : ''}`}
                  onClick={() => onSelectPoi(poi.id)}
                >
                  <span
                    className="chip-dot"
                    style={{ background: poi.accent }}
                    aria-hidden="true"
                  />
                  <span>{poi.shortLabel}</span>
                </button>
              );
            })}
            <button
              type="button"
              aria-pressed={snapshot.tourActive}
              className={`dock-chip tour-chip ${snapshot.tourActive ? 'active' : ''}`}
              onClick={onStartTour}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v3M12 19v3M2 12h3M19 12h3" strokeLinecap="round" />
              </svg>
              <span>Mission 4 Points</span>
            </button>
          </div>
          <p className="dock-hint">Cliquez dans l&apos;arène 3D pour téléporter la cible</p>
        </div>

        <div className="dock-divider" />

        <div className="dock-section">
          <div className="dock-heading">
            <span>Aléas en direct</span>
            <span className="dock-sub">1 clic</span>
          </div>
          <div className="hazard-row">
            <button
              type="button"
              aria-pressed={snapshot.stormEnabled}
              className={`dock-toggle storm ${snapshot.stormEnabled ? 'active' : ''}`}
              onClick={onToggleStorm}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z" strokeLinejoin="round" />
              </svg>
              <span>Zone Orage</span>
            </button>

            <button
              type="button"
              aria-pressed={snapshot.intruderEnabled}
              className={`dock-toggle intruder ${snapshot.intruderEnabled ? 'active' : ''}`}
              onClick={onToggleIntruder}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
                <circle cx="12" cy="12" r="3" />
                <path d="m4.9 4.9 4.2 4.2m5.8 5.8 4.2 4.2m0-14.2-4.2 4.2m-5.8 5.8-4.2 4.2" strokeLinecap="round" />
              </svg>
              <span>Drone intrus</span>
            </button>

            <button
              type="button"
              aria-pressed={snapshot.wind.enabled}
              className={`dock-toggle wind ${snapshot.wind.enabled ? 'active' : ''}`}
              onClick={onToggleWind}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
                <path d="M17.7 7.7a2.5 2.5 0 1 1 1.8 4.3H2" strokeLinecap="round" />
                <path d="M9.6 4.6A2 2 0 1 1 11 8H2" strokeLinecap="round" />
                <path d="M12.6 19.4A2 2 0 1 0 14 16H2" strokeLinecap="round" />
              </svg>
              <span>Rafale vent</span>
            </button>
          </div>
        </div>
      </aside>

      {/* ── Bottom-Right JEPA Brain Panel ───────────────────────────────── */}
      <aside className="hud-dock hud-dock-right" aria-label="Panneau de contrôle JEPA">
        <div className="dock-section">
          <div className="dock-heading">
            <span>Caméra</span>
          </div>
          <div className="segmented-row">
            <button
              type="button"
              aria-pressed={cameraMode === 'chase'}
              className={`seg-btn ${cameraMode === 'chase' ? 'active' : ''}`}
              onClick={() => onCameraModeChange('chase')}
            >
              Chase 3D
            </button>
            <button
              type="button"
              aria-pressed={cameraMode === 'perception'}
              className={`seg-btn perception ${cameraMode === 'perception' ? 'active' : ''}`}
              onClick={() => onCameraModeChange('perception')}
            >
              Perception JEPA
            </button>
            <button
              type="button"
              aria-pressed={cameraMode === 'orbital'}
              className={`seg-btn ${cameraMode === 'orbital' ? 'active' : ''}`}
              onClick={() => onCameraModeChange('orbital')}
            >
              Vue Orbitale
            </button>
          </div>
        </div>

        <div className="dock-divider" />

        <div className="dock-section">
          <div className="dock-heading">
            <span>Sécurité à l&apos;inférence</span>
            <span className="dock-sub">sans ré-entraîner</span>
          </div>
          <div className="segmented-row two">
            <button
              type="button"
              aria-pressed={profile === 'prudent'}
              className={`seg-btn prudent ${profile === 'prudent' ? 'active' : ''}`}
              onClick={() => onProfileChange('prudent')}
            >
              Prudent
            </button>
            <button
              type="button"
              aria-pressed={profile === 'express'}
              className={`seg-btn express ${profile === 'express' ? 'active' : ''}`}
              onClick={() => onProfileChange('express')}
            >
              Express
            </button>
          </div>

          <label className="slider-row" htmlFor="hazard-weight-slider">
            <span className="slider-label">hazardWeight</span>
            <span className="slider-val mono">{Math.round(hazardWeight)}</span>
          </label>
          <input
            id="hazard-weight-slider"
            type="range"
            min={0}
            max={35}
            step={1}
            value={Math.round(hazardWeight)}
            className="hazard-slider"
            onChange={(e) => onHazardWeightChange(Number(e.target.value))}
          />
        </div>

        <button
          type="button"
          className="code-trigger-btn"
          aria-expanded={codeOpen}
          onClick={() => setCodeOpen(true)}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
            <path d="m16 18 6-6-6-6M8 6l-6 6 6 6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
            <span>Code (12 lignes)</span>
          </button>
        </aside>
        </div>

        {/* ── Mobile Quick Bar (visible only <= 820px) ───────────────────── */}
        <div className="mobile-quick-bar" aria-label="Contrôles rapides mobile">
          <button
            type="button"
            className="mobile-bar-btn primary"
            aria-expanded={mobileControlsOpen}
            onClick={() => setMobileControlsOpen((v) => !v)}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
              <path d="M4 6h16M4 12h16M4 18h10" strokeLinecap="round" />
            </svg>
            <span>{mobileControlsOpen ? 'Fermer' : 'Contrôles'}</span>
          </button>
          <button
            type="button"
            aria-pressed={cameraMode === 'perception'}
            className={`mobile-bar-btn ${cameraMode === 'perception' ? 'active-emerald' : ''}`}
            onClick={() => onCameraModeChange(cameraMode === 'perception' ? 'chase' : 'perception')}
          >
            <span>{cameraMode === 'perception' ? 'Chase 3D' : 'Perception'}</span>
          </button>
          <button
            type="button"
            className="mobile-bar-btn"
            aria-label="Afficher le code TypeScript"
            onClick={() => setCodeOpen(true)}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
              <path d="m16 18 6-6-6-6M8 6l-6 6 6 6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>Code</span>
          </button>
        </div>
      </div>

      {/* ── Code Snippet Modal Drawer ───────────────────────────────────── */}
      {codeOpen && (
        <div
          className="code-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Snippet TypeScript Ignition JEPA"
          onClick={() => setCodeOpen(false)}
        >
          <div className="code-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="code-modal-header">
              <div>
                <div className="code-modal-eyebrow">@ignitionai/jepa/runtime · 0 KB TF.js</div>
                <h2 className="code-modal-title">Intégrer JEPA dans Three.js / R3F</h2>
              </div>
              <div className="code-modal-actions">
                <button
                  type="button"
                  className={`copy-btn ${copied ? 'copied' : ''}`}
                  onClick={handleCopy}
                >
                  {copied ? 'Copié ✓' : 'Copier'}
                </button>
                <button
                  type="button"
                  className="close-btn"
                  aria-label="Fermer"
                  onClick={() => setCodeOpen(false)}
                >
                  ✕
                </button>
              </div>
            </div>
            <pre className="code-pre">
              <code>{JEPA_SNIPPET}</code>
            </pre>
            <div className="code-modal-footer">
              <span>Encodeur : <strong>{telemetry.encoderMode === 'structured' ? 'DeepSets structuré' : 'MLP'}</strong></span>
              <span>Bundle Float16 : <strong>{telemetry.bundleKb.toFixed(1)} KB</strong></span>
              <span>Horizon MPC : <strong>{telemetry.horizon} pas</strong></span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
