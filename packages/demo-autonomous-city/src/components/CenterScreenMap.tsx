import { useMemo, type MouseEvent } from 'react';
import { CITY_MAP, getFreeParkingBays } from '../city/map.js';
import type { CitySnapshot, EventKind } from '../city/simulation.js';
import type { DriverProfile } from './CockpitHud';

export interface JepaTelemetryDisplay {
  mode: string;
  avgPlanMs: number;
  lastPlanMs: number;
  retrainedCount: number;
  bundleKb: number;
  planCount: number;
  profile: DriverProfile;
}

export interface CenterScreenMapProps {
  snapshot: CitySnapshot;
  selectedArc: Array<{ x: number; z: number }>;
  profile: DriverProfile;
  telemetry: JepaTelemetryDisplay;
  onSelectDestination: (x: number, z: number) => void;
  onSelectPoi: (poiId: string) => void;
  onStartAutoPark: (bayId: string) => void;
  onProfileChange: (profile: DriverProfile) => void;
  onTriggerEvent: (kind: EventKind) => void;
}

const QUICK_POIS = [
  { id: 'downtown', label: 'Centre-ville', meta: '35 km/h • Feux & piétons' },
  { id: 'ring_road', label: 'Rocade 90', meta: '90 km/h • 2 voies express' },
  { id: 'school', label: 'École Nord', meta: '30 km/h • Zone scolaire' },
  { id: 'parking', label: 'Centre Commercial & Parking', meta: '20 km/h • Auto-Park APA' },
] as const;

const EVENT_BUTTONS: Array<{ kind: EventKind; label: string }> = [
  { kind: 'pedestrian_jaywalk', label: '🚶 Piéton surgit' },
  { kind: 'red_light', label: '🚦 Feu rouge' },
  { kind: 'hard_brake', label: '🚗 Voiture pile' },
  { kind: 'roadblock', label: '🚧 Travaux' },
];

export function CenterScreenMap({
  snapshot,
  selectedArc,
  profile,
  telemetry,
  onSelectDestination,
  onSelectPoi,
  onStartAutoPark,
  onProfileChange,
  onTriggerEvent,
}: CenterScreenMapProps) {
  const freeBays = useMemo(() => getFreeParkingBays(), []);

  const roadLines = useMemo(() => {
    return CITY_MAP.segments
      .map((seg) => {
        const a = CITY_MAP.nodeById[seg.from];
        const b = CITY_MAP.nodeById[seg.to];
        if (!a || !b) return null;
        return {
          id: seg.id,
          x1: a.x,
          y1: -a.z,
          x2: b.x,
          y2: -b.z,
          width: seg.width,
          zone: seg.zone,
        };
      })
      .filter((s): s is NonNullable<typeof s> => s !== null);
  }, []);

  const handleSvgClick = (event: MouseEvent<SVGSVGElement>) => {
    const svg = event.currentTarget;
    const rect = svg.getBoundingClientRect();
    const normX = (event.clientX - rect.left) / rect.width;
    const normY = (event.clientY - rect.top) / rect.height;
    // viewBox is "-122 -122 244 244", with SVG y = -world.z
    const worldX = -122 + normX * 244;
    const worldZ = -(-122 + normY * 244);
    onSelectDestination(
      Math.max(-115, Math.min(115, worldX)),
      Math.max(-115, Math.min(115, worldZ)),
    );
  };

  const routePoints = useMemo(() => {
    return snapshot.route.waypoints.map((w) => `${w.x.toFixed(1)},${(-w.z).toFixed(1)}`).join(' ');
  }, [snapshot.route.waypoints]);

  const arcPoints = useMemo(() => {
    return selectedArc.map((p) => `${p.x.toFixed(1)},${(-p.z).toFixed(1)}`).join(' ');
  }, [selectedArc]);

  const egoDeg = -(snapshot.ego.heading * 180) / Math.PI;
  const activeBayId = snapshot.targetBayId ?? freeBays[0]?.id ?? 'P1';

  return (
    <aside className="center-screen" aria-label="Écran Central Google Maps et XPeng APA">
      <div className="center-screen-header">
        <div className="center-screen-title">
          <span>Navigation &amp; Infotainment</span>
        </div>
        <span className="jepa-pill">JEPA 0-Retrain</span>
      </div>

      {/* Interactive 2D Vector City Map */}
      <div className="map-container">
        <div className="map-svg-wrap">
          <svg
            className="map-svg"
            viewBox="-122 -122 244 244"
            onClick={handleSvgClick}
            role="img"
            aria-label="Carte interactive de la ville autonome"
          >
            {/* Base terrain */}
            <rect x="-122" y="-122" width="244" height="244" fill="#070d19" />

            {/* Subtle zone regions */}
            <rect
              x="-82"
              y="-82"
              width="164"
              height="164"
              rx="22"
              fill="rgba(30, 41, 59, 0.25)"
              stroke="rgba(129, 140, 248, 0.22)"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            {/* North Residential & School Zone (world z in [42, 82] => SVG y in [-82, -42]) */}
            <rect
              x="-60"
              y="-80"
              width="120"
              height="38"
              rx="6"
              fill="rgba(245, 158, 11, 0.08)"
              stroke="rgba(245, 158, 11, 0.25)"
              strokeWidth="0.8"
            />
            {/* South Shopping Center & Parking (world z in [-84, -42] => SVG y in [42, 84]) */}
            <rect
              x="-60"
              y="42"
              width="120"
              height="42"
              rx="6"
              fill="rgba(16, 185, 129, 0.08)"
              stroke="rgba(16, 185, 129, 0.25)"
              strokeWidth="0.8"
            />

            {/* Road Network */}
            {roadLines.map((seg) => (
              <g key={seg.id}>
                <line
                  x1={seg.x1}
                  y1={seg.y1}
                  x2={seg.x2}
                  y2={seg.y2}
                  stroke={seg.zone === 'ring_road' ? '#1e293b' : '#162033'}
                  strokeWidth={Math.max(seg.width * 0.78, 4.2)}
                  strokeLinecap="round"
                />
                <line
                  x1={seg.x1}
                  y1={seg.y1}
                  x2={seg.x2}
                  y2={seg.y2}
                  stroke={seg.zone === 'ring_road' ? 'rgba(129,140,248,0.42)' : 'rgba(148,163,184,0.22)'}
                  strokeWidth="0.65"
                  strokeDasharray="2.5 2.5"
                />
              </g>
            ))}

            {/* Roundabouts */}
            {CITY_MAP.roundabouts.map((rb) => (
              <g key={rb.id}>
                <circle
                  cx={rb.x}
                  cy={-rb.z}
                  r={rb.radius}
                  fill="none"
                  stroke="#1e293b"
                  strokeWidth={rb.roadWidth * 0.85}
                />
                <circle
                  cx={rb.x}
                  cy={-rb.z}
                  r={rb.radius - rb.roadWidth * 0.42}
                  fill="#0d281f"
                  stroke="rgba(16,185,129,0.4)"
                  strokeWidth="0.7"
                />
              </g>
            ))}

            {/* Buildings */}
            {CITY_MAP.buildings.map((b) =>
              b.kind === 'tree' ? (
                <circle
                  key={b.id}
                  cx={b.x}
                  cy={-b.z}
                  r={b.w * 0.45}
                  fill="rgba(16, 185, 129, 0.45)"
                />
              ) : (
                <rect
                  key={b.id}
                  x={b.x - b.w / 2}
                  y={-b.z - b.d / 2}
                  width={b.w}
                  height={b.d}
                  rx="1.2"
                  fill={
                    b.kind === 'school'
                      ? 'rgba(245, 158, 11, 0.55)'
                      : b.kind === 'mall'
                        ? 'rgba(20, 184, 166, 0.5)'
                        : 'rgba(51, 65, 85, 0.65)'
                  }
                  stroke="rgba(148, 163, 184, 0.25)"
                  strokeWidth="0.5"
                />
              ),
            )}

            {/* Parking Bays (clickable free bays!) */}
            {CITY_MAP.parkingBays.map((bay) => {
              const isSelected = snapshot.targetBayId === bay.id;
              return (
                <g
                  key={bay.id}
                  onClick={(e) => {
                    if (!bay.occupied) {
                      e.stopPropagation();
                      onStartAutoPark(bay.id);
                    }
                  }}
                  style={{ cursor: bay.occupied ? 'default' : 'pointer' }}
                >
                  <rect
                    x={bay.x - bay.width / 2}
                    y={-bay.z - bay.length / 2}
                    width={bay.width}
                    height={bay.length}
                    rx="0.8"
                    fill={
                      bay.occupied
                        ? 'rgba(71, 85, 105, 0.55)'
                        : isSelected
                          ? 'rgba(52, 211, 153, 0.72)'
                          : 'rgba(16, 185, 129, 0.34)'
                    }
                    stroke={bay.occupied ? '#475569' : '#34d399'}
                    strokeWidth={isSelected ? '1.1' : '0.7'}
                  />
                  {!bay.occupied && (
                    <text
                      x={bay.x}
                      y={-bay.z + 1.2}
                      textAnchor="middle"
                      fontSize="2.7"
                      fontWeight="700"
                      fill="#ecfdf5"
                    >
                      {bay.label}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Zone labels */}
            <text x="-18" y="-69" textAnchor="middle" fontSize="4.6" fontWeight="700" fill="#fbbf24">
              ÉCOLE 30
            </text>
            <text x="0" y="88" textAnchor="middle" fontSize="4.6" fontWeight="700" fill="#34d399">
              CENTRE COMMERCIAL &amp; PARKING
            </text>
            <text x="0" y="-102" textAnchor="middle" fontSize="4.6" fontWeight="700" fill="#818cf8">
              ROCADE 90
            </text>
            <text x="0" y="-14" textAnchor="middle" fontSize="4.2" fontWeight="700" fill="#7dd3fc">
              CENTRE-VILLE 35
            </text>

            {/* Active A* Route Polyline */}
            {routePoints && (
              <polyline
                points={routePoints}
                fill="none"
                stroke="#22d3ee"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeOpacity="0.82"
              />
            )}

            {/* Live JEPA Planned Trajectory Arc */}
            {arcPoints && (
              <polyline
                points={arcPoints}
                fill="none"
                stroke="#34d399"
                strokeWidth="2.8"
                strokeLinecap="round"
              />
            )}

            {/* Destination Pin */}
            <g transform={`translate(${snapshot.destination.x}, ${-snapshot.destination.z})`}>
              <circle r="4.6" fill="rgba(34, 211, 238, 0.25)" />
              <circle r="2.4" fill="#22d3ee" stroke="#ecfeff" strokeWidth="0.9" />
            </g>

            {/* Traffic Lights */}
            {snapshot.trafficLights.map((tl) => (
              <circle
                key={tl.id}
                cx={tl.x}
                cy={-tl.z}
                r="2.2"
                fill={
                  tl.state === 'red'
                    ? '#ef4444'
                    : tl.state === 'amber'
                      ? '#f59e0b'
                      : '#22c55e'
                }
                stroke="#0f172a"
                strokeWidth="0.6"
              />
            ))}

            {/* Roadblocks */}
            {snapshot.roadblocks.map((rb) => (
              <rect
                key={rb.id}
                x={rb.x - 2.4}
                y={-rb.z - 2.4}
                width="4.8"
                height="4.8"
                rx="0.8"
                fill="#f97316"
                stroke="#fef08a"
                strokeWidth="0.7"
              />
            ))}

            {/* NPC Cars */}
            {snapshot.npcCars.map((car) => (
              <circle
                key={car.id}
                cx={car.x}
                cy={-car.z}
                r="1.9"
                fill={car.braking ? '#f87171' : '#94a3b8'}
              />
            ))}

            {/* Cyclists */}
            {snapshot.cyclists.map((cyc) => (
              <circle key={cyc.id} cx={cyc.x} cy={-cyc.z} r="1.4" fill="#38bdf8" />
            ))}

            {/* Pedestrians */}
            {snapshot.pedestrians.map((ped) => (
              <circle
                key={ped.id}
                cx={ped.x}
                cy={-ped.z}
                r={ped.jaywalking ? '2.1' : '1.2'}
                fill={ped.jaywalking ? '#ef4444' : '#fbbf24'}
              />
            ))}

            {/* Ego Vehicle Arrow */}
            <g
              transform={`translate(${snapshot.ego.x}, ${-snapshot.ego.z}) rotate(${egoDeg})`}
            >
              <circle r="5.5" fill="rgba(16, 185, 129, 0.22)" />
              <polygon
                points="4.8,0 -3.4,-2.9 -1.8,0 -3.4,2.9"
                fill="#34d399"
                stroke="#ecfdf5"
                strokeWidth="0.8"
              />
            </g>
          </svg>
        </div>

        <div className="map-hint">
          <span>Cliquez sur la carte pour naviguer</span>
          <span className="map-dest-label">→ {snapshot.destination.label}</span>
        </div>
      </div>

      {/* Quick POI Chips */}
      <div className="screen-section">
        <div className="section-header">
          <span>Destinations rapides</span>
          <span>ETA {Math.max(1, Math.round(snapshot.route.etaSeconds))}s</span>
        </div>
        <div className="poi-chips">
          {QUICK_POIS.map((poi) => {
            const isActive = snapshot.destination.label.toLowerCase().includes(poi.label.slice(0, 6).toLowerCase());
            return (
              <button
                key={poi.id}
                type="button"
                className={`poi-chip ${isActive ? 'active' : ''}`}
                onClick={() => onSelectPoi(poi.id)}
              >
                <div className="poi-chip-name">{poi.label}</div>
                <div className="poi-chip-meta">{poi.meta}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* XPeng APA Auto-Park Drawer */}
      <div className="screen-section">
        <div className="autopark-box">
          <div className="autopark-top">
            <div>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#a7f3d0' }}>
                XPeng APA — Auto-Park JEPA
              </div>
              <div style={{ fontSize: 10.5, color: '#94a3b8' }}>
                Choisissez une place libre (marche arrière R incluse)
              </div>
            </div>
            <button
              type="button"
              className="autopark-btn"
              onClick={() => onStartAutoPark(activeBayId)}
            >
              Auto-Park JEPA
            </button>
          </div>
          <div className="bay-grid">
            {freeBays.map((bay) => (
              <button
                key={bay.id}
                type="button"
                className={`bay-btn ${snapshot.targetBayId === bay.id ? 'active' : ''}`}
                onClick={() => onStartAutoPark(bay.id)}
              >
                {bay.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Driving Profile Toggle */}
      <div className="screen-section">
        <div className="section-header">
          <span>Style de conduite (live, 0 retraining)</span>
        </div>
        <div className="profile-toggle">
          <button
            type="button"
            className={`profile-btn ${profile === 'comfort' ? 'active-comfort' : ''}`}
            onClick={() => onProfileChange('comfort')}
          >
            🛡 Confort / Prudent
          </button>
          <button
            type="button"
            className={`profile-btn ${profile === 'dynamic' ? 'active-dynamic' : ''}`}
            onClick={() => onProfileChange('dynamic')}
          >
            ⚡ Dynamique
          </button>
        </div>
      </div>

      {/* 1-Click Spectator Imprévus */}
      <div className="screen-section">
        <div className="section-header">
          <span>Injecter un imprévu devant le véhicule</span>
        </div>
        <div className="event-grid">
          {EVENT_BUTTONS.map((ev) => (
            <button
              key={ev.kind}
              type="button"
              className="event-btn"
              onClick={() => onTriggerEvent(ev.kind)}
            >
              {ev.label}
            </button>
          ))}
        </div>
      </div>

      {/* Live JEPA Telemetry */}
      <div className="screen-section">
        <div className="section-header">
          <span>Télémétrie JEPA Runtime</span>
          <span style={{ color: '#34d399' }}>FROZEN WEIGHTS</span>
        </div>
        <div className="telemetry-grid">
          <div className="telemetry-cell">
            <div className="telemetry-label">Architecture</div>
            <div className="telemetry-value cyan">{telemetry.mode}</div>
          </div>
          <div className="telemetry-cell">
            <div className="telemetry-label">Plan MPC moyen</div>
            <div className="telemetry-value emerald">
              {telemetry.avgPlanMs.toFixed(2)} ms
            </div>
          </div>
          <div className="telemetry-cell">
            <div className="telemetry-label">Ré-entraînement</div>
            <div className="telemetry-value emerald">
              {telemetry.retrainedCount} times
            </div>
          </div>
          <div className="telemetry-cell">
            <div className="telemetry-label">Poids Bundle</div>
            <div className="telemetry-value">{telemetry.bundleKb.toFixed(1)} KB</div>
          </div>
        </div>
      </div>
    </aside>
  );
}
