import { useEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { CITY_MAP, type CityCrosswalk, type ParkingBay } from '../city/map.js';
import type { CitySnapshot } from '../city/simulation.js';
import type { CameraMode } from '../components/CockpitHud';
import { Buildings3D } from './models/Buildings3D';
import { EgoXpengCar3D, NpcCar3D } from './models/Vehicles3D';
import { Cyclist3D, Pedestrian3D, TrafficLight3D } from './models/Actors3D';
import { CockpitInterior3D } from './models/Cockpit3D';

export interface CityScene3DProps {
  snapshot: CitySnapshot;
  cameraMode: CameraMode;
  selectedArc: Array<{ x: number; z: number }>;
  rejectedArcs: Array<Array<{ x: number; z: number }>>;
  onSelectParkingBay?: (bayId: string) => void;
}

/**
 * World-to-Three coordinate mapping:
 * - World X (East +)  -> Three X (+)
 * - World Z (North +) -> Three Z (-)
 * This preserves right-handed turn direction: positive steering (+heading)
 * turns visually LEFT from the driver's POV, and rotation.y = heading directly.
 */
function toThreeZ(worldZ: number): number {
  return -worldZ;
}

// ---------------------------------------------------------------------------
// Procedural Ground & Road Surface Textures (Zero Network I/O)
// ---------------------------------------------------------------------------

interface GroundTextureSet {
  asphalt: THREE.CanvasTexture | null;
  grass: THREE.CanvasTexture | null;
  sidewalk: THREE.CanvasTexture | null;
  gantrySign: THREE.CanvasTexture | null;
}

let cachedGroundTextures: GroundTextureSet | null = null;

function createGroundCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return [canvas, ctx];
}

function buildAsphaltTexture(): THREE.CanvasTexture | null {
  const pair = createGroundCanvas(256, 256);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  ctx.fillStyle = '#364152';
  ctx.fillRect(0, 0, 256, 256);

  // Fine mineral aggregate speckle (deterministic)
  for (let i = 0; i < 2400; i++) {
    const x = (i * 73) % 256;
    const y = ((i * 137) + Math.floor(i / 4)) % 256;
    const shade = i % 3 === 0 ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.14)';
    ctx.fillStyle = shade;
    ctx.fillRect(x, y, 2, 2);
  }

  // Subtle longitudinal tire wear bands
  ctx.fillStyle = 'rgba(15, 23, 42, 0.08)';
  ctx.fillRect(0, 52, 256, 36);
  ctx.fillRect(0, 168, 256, 36);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function buildGrassTexture(): THREE.CanvasTexture | null {
  const pair = createGroundCanvas(256, 256);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  ctx.fillStyle = '#538a4e';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle mowed park stripes
  ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
  for (let x = 0; x < 256; x += 32) {
    ctx.fillRect(x, 0, 16, 256);
  }

  // Organic turf grain variation
  for (let i = 0; i < 2200; i++) {
    const x = (i * 89) % 256;
    const y = (i * 151) % 256;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(134, 239, 172, 0.14)' : 'rgba(20, 83, 45, 0.14)';
    ctx.fillRect(x, y, 2, 3);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(28, 28);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function buildSidewalkTexture(): THREE.CanvasTexture | null {
  const pair = createGroundCanvas(256, 256);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  ctx.fillStyle = '#d6dce5';
  ctx.fillRect(0, 0, 256, 256);

  // Clean urban concrete flagstone paving grid
  ctx.strokeStyle = 'rgba(100, 116, 139, 0.28)';
  ctx.lineWidth = 2;
  for (let p = 0; p <= 256; p += 32) {
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, 256);
    ctx.moveTo(0, p);
    ctx.lineTo(256, p);
    ctx.stroke();
  }

  // Subtle stone tile tonal variation
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if ((r * 7 + c * 11) % 5 === 0) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
        ctx.fillRect(c * 32 + 1, r * 32 + 1, 30, 30);
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function buildGantrySignTexture(): THREE.CanvasTexture | null {
  const pair = createGroundCanvas(512, 128);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  ctx.fillStyle = '#1d4ed8';
  ctx.fillRect(0, 0, 512, 128);

  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 6;
  ctx.strokeRect(8, 8, 496, 112);

  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 34px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('ROCADE EXPRESS  •  90', 256, 48);

  ctx.font = '600 22px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = '#bfdbfe';
  ctx.fillText('CENTRE-VILLE   ↓   PARKING SUD', 256, 90);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function getGroundTextures(): GroundTextureSet {
  if (cachedGroundTextures) return cachedGroundTextures;
  cachedGroundTextures = {
    asphalt: buildAsphaltTexture(),
    grass: buildGrassTexture(),
    sidewalk: buildSidewalkTexture(),
    gantrySign: buildGantrySignTexture(),
  };
  return cachedGroundTextures;
}

/** Raised urban sidewalk blocks with crisp stone curbs (placed off-road). */
const RAISED_SIDEWALKS: Array<{ x: number; z: number; w: number; d: number }> = [
  // 4 Core downtown quadrants between roads at x,z in {-28, 0, 28}
  { x: -14, z: 14, w: 18.2, d: 18.2 },
  { x: 14, z: 14, w: 18.2, d: 18.2 },
  { x: -14, z: -14, w: 18.2, d: 18.2 },
  { x: 14, z: -14, w: 18.2, d: 18.2 },
  // 4 Downtown flank blocks
  { x: -42, z: 18, w: 13.5, d: 18.0 },
  { x: -42, z: -18, w: 13.5, d: 18.0 },
  { x: 42, z: 18, w: 13.5, d: 18.0 },
  { x: 42, z: -18, w: 13.5, d: 18.0 },
  // North residential & school blocks
  { x: -18, z: 63, w: 26.0, d: 10.0 },
  { x: 19, z: 63, w: 24.0, d: 10.0 },
  { x: -16, z: 42, w: 16.0, d: 9.0 },
  { x: 16, z: 42, w: 16.0, d: 9.0 },
  // South residential blocks
  { x: -16, z: -40, w: 16.0, d: 9.0 },
  { x: 16, z: -40, w: 16.0, d: 9.0 },
];

// ---------------------------------------------------------------------------
// Static Road Network & Ground Layers (Memoized once from CITY_MAP)
// ---------------------------------------------------------------------------

function RoadNetwork({ isPerception }: { isPerception: boolean }) {
  const groundTextures = useMemo(() => getGroundTextures(), []);

  const segments = useMemo(() => {
    return CITY_MAP.segments
      .map((seg) => {
        const a = CITY_MAP.nodeById[seg.from];
        const b = CITY_MAP.nodeById[seg.to];
        if (!a || !b) return null;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        const mx = (a.x + b.x) / 2;
        const mz = (a.z + b.z) / 2;
        const angle = Math.atan2(dz, dx);
        return {
          id: seg.id,
          mx,
          mz,
          len,
          width: seg.width,
          angle,
          zone: seg.zone,
        };
      })
      .filter((s): s is NonNullable<typeof s> => s !== null);
  }, []);

  const groundColor = isPerception ? '#070e1c' : '#ffffff';
  const plazaColor = isPerception ? '#0a1628' : '#cbd5e1';
  const parkingColor = isPerception ? '#0b192e' : '#cbd5e1';
  const roadColor = isPerception ? '#0f1f38' : '#ffffff';
  const rocadeColor = isPerception ? '#132645' : '#e2e8f0';
  const lineColor = isPerception ? '#38bdf8' : '#f8fafc';
  const edgeLineColor = isPerception ? '#22d3ee' : '#e2e8f0';

  return (
    <group>
      {/* Base Ground (Textured Lush Daylight Grass vs XNGP Dark Slate) */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.06, 0]} receiveShadow>
        <planeGeometry args={[360, 360]} />
        <meshStandardMaterial
          map={isPerception ? null : groundTextures.grass}
          color={groundColor}
          roughness={0.95}
        />
      </mesh>

      {/* Perception Radar Grid */}
      {isPerception && (
        <gridHelper
          args={[260, 52, '#1e3a5f', '#0d1d36']}
          position={[0, 0.01, 0]}
        />
      )}

      {/* Downtown Base Pavement Pad */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, 0]} receiveShadow>
        <planeGeometry args={[78, 78]} />
        <meshStandardMaterial color={plazaColor} roughness={0.9} />
      </mesh>

      {/* Raised Sidewalks & Stone Curbs around Downtown & Residential Blocks */}
      {!isPerception &&
        RAISED_SIDEWALKS.map((sw, idx) => (
          <group key={idx} position={[sw.x, 0, toThreeZ(sw.z)]}>
            {/* Stone curb outer rim */}
            <mesh position={[0, 0.075, 0]} receiveShadow>
              <boxGeometry args={[sw.w + 0.35, 0.15, sw.d + 0.35]} />
              <meshStandardMaterial color="#94a3b8" roughness={0.85} />
            </mesh>
            {/* Textured concrete sidewalk deck */}
            <mesh position={[0, 0.095, 0]} receiveShadow>
              <boxGeometry args={[sw.w, 0.15, sw.d]} />
              <meshStandardMaterial
                map={groundTextures.sidewalk}
                color="#ffffff"
                roughness={0.82}
              />
            </mesh>
          </group>
        ))}

      {/* Parking Lot Asphalt Pad (South: z in [-76, -54]) */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, 0.005, toThreeZ(-65)]}
        receiveShadow
      >
        <planeGeometry args={[62, 24]} />
        <meshStandardMaterial
          map={isPerception ? null : groundTextures.asphalt}
          color={parkingColor}
          roughness={0.86}
        />
      </mesh>

      {/* Road Segments */}
      {segments.map((seg) => {
        const isRing = seg.zone === 'ring_road';
        const dashCount = Math.max(2, Math.floor(seg.len / 6));
        return (
          <group
            key={seg.id}
            position={[seg.mx, 0.02, toThreeZ(seg.mz)]}
            rotation={[0, seg.angle, 0]}
          >
            {/* Textured Asphalt Roadbed */}
            <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
              <planeGeometry args={[seg.len + seg.width * 0.45, seg.width]} />
              <meshStandardMaterial
                map={isPerception ? null : groundTextures.asphalt}
                color={isRing ? rocadeColor : roadColor}
                roughness={0.86}
              />
            </mesh>

            {/* Crisp outer shoulder lane lines */}
            {[-seg.width * 0.44, seg.width * 0.44].map((zOff, i) => (
              <mesh
                key={i}
                rotation={[-Math.PI / 2, 0, 0]}
                position={[0, 0.012, zOff]}
              >
                <planeGeometry args={[seg.len * 0.92, isRing ? 0.18 : 0.11]} />
                <meshBasicMaterial
                  color={edgeLineColor}
                  transparent
                  opacity={isPerception ? 0.55 : 0.78}
                />
              </mesh>
            ))}

            {/* Dashed center lane markings */}
            {Array.from({ length: dashCount }).map((_, idx) => {
              const t = (idx + 0.5) / dashCount - 0.5;
              return (
                <mesh
                  key={idx}
                  rotation={[-Math.PI / 2, 0, 0]}
                  position={[t * seg.len * 0.88, 0.014, 0]}
                >
                  <planeGeometry args={[Math.min(2.6, (seg.len / dashCount) * 0.48), isRing ? 0.2 : 0.14]} />
                  <meshBasicMaterial
                    color={isRing && isPerception ? '#818cf8' : lineColor}
                    transparent
                    opacity={isPerception ? 0.78 : 0.88}
                  />
                </mesh>
              );
            })}
          </group>
        );
      })}

      {/* Roundabouts */}
      {CITY_MAP.roundabouts.map((rb) => (
        <group key={rb.id} position={[rb.x, 0.025, toThreeZ(rb.z)]}>
          {/* Asphalt ring */}
          <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
            <ringGeometry args={[rb.radius - rb.roadWidth * 0.55, rb.radius + rb.roadWidth * 0.55, 40]} />
            <meshStandardMaterial
              map={isPerception ? null : groundTextures.asphalt}
              color={roadColor}
              roughness={0.86}
            />
          </mesh>
          {/* Crisp circular lane marking */}
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.012, 0]}>
            <ringGeometry args={[rb.radius - 0.1, rb.radius + 0.1, 40]} />
            <meshBasicMaterial
              color={lineColor}
              transparent
              opacity={isPerception ? 0.72 : 0.85}
            />
          </mesh>
          {/* Stone curb & lush green central island */}
          <mesh position={[0, 0.12, 0]} receiveShadow>
            <cylinderGeometry
              args={[rb.radius - rb.roadWidth * 0.52, rb.radius - rb.roadWidth * 0.46, 0.24, 32]}
            />
            <meshStandardMaterial
              color={isPerception ? '#1e3a5f' : '#cbd5e1'}
              roughness={0.85}
            />
          </mesh>
          <mesh position={[0, 0.18, 0]} receiveShadow>
            <cylinderGeometry
              args={[rb.radius - rb.roadWidth * 0.6, rb.radius - rb.roadWidth * 0.55, 0.18, 32]}
            />
            <meshStandardMaterial
              color={isPerception ? '#0c2824' : '#22c55e'}
              roughness={0.9}
            />
          </mesh>
        </group>
      ))}

      {/* Highway Gantry Signs on the Rocade (North, East, West) */}
      {[
        { x: 0, z: 95, rotY: 0 },
        { x: 95, z: 0, rotY: Math.PI / 2 },
        { x: -95, z: 0, rotY: Math.PI / 2 },
      ].map((g, idx) => (
        <group key={idx} position={[g.x, 0, toThreeZ(g.z)]} rotation={[0, g.rotY, 0]}>
          <mesh position={[0, 3.6, -6.4]} castShadow={!isPerception}>
            <boxGeometry args={[0.45, 7.2, 0.45]} />
            <meshStandardMaterial color="#64748b" metalness={0.55} roughness={0.38} />
          </mesh>
          <mesh position={[0, 3.6, 6.4]} castShadow={!isPerception}>
            <boxGeometry args={[0.45, 7.2, 0.45]} />
            <meshStandardMaterial color="#64748b" metalness={0.55} roughness={0.38} />
          </mesh>
          <mesh position={[0, 7.0, 0]} castShadow={!isPerception}>
            <boxGeometry args={[0.5, 0.5, 13.4]} />
            <meshStandardMaterial color="#64748b" metalness={0.55} roughness={0.38} />
          </mesh>
          <mesh position={[0, 6.45, 0]} rotation={[0, Math.PI / 2, 0]}>
            <boxGeometry args={[6.6, 1.65, 0.25]} />
            <meshStandardMaterial
              map={groundTextures.gantrySign}
              color="#ffffff"
              emissive="#1e40af"
              emissiveIntensity={isPerception ? 0.45 : 0.12}
              roughness={0.35}
            />
          </mesh>
        </group>
      ))}
    </group>
  );
}

function CrosswalkMesh({ cw, isPerception }: { cw: CityCrosswalk; isPerception: boolean }) {
  const stripeCount = 5;
  const stripeSpacing = cw.width / (stripeCount + 0.5);
  const stripeColor = cw.isSchoolZone ? '#facc15' : '#f8fafc';

  return (
    <group position={[cw.x, 0.04, toThreeZ(cw.z)]} rotation={[0, cw.angle, 0]}>
      {Array.from({ length: stripeCount }).map((_, i) => {
        const offset = (i - (stripeCount - 1) / 2) * stripeSpacing;
        return (
          <mesh key={i} position={[offset, 0, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <planeGeometry args={[stripeSpacing * 0.52, cw.length]} />
            <meshBasicMaterial
              color={stripeColor}
              transparent
              opacity={isPerception ? 0.7 : 0.92}
            />
          </mesh>
        );
      })}
    </group>
  );
}

function ParkingBayMesh({
  bay,
  isTarget,
  onSelect,
}: {
  bay: ParkingBay;
  isTarget: boolean;
  onSelect?: (bayId: string) => void;
}) {
  return (
    <group
      position={[bay.x, 0.035, toThreeZ(bay.z)]}
      rotation={[0, bay.heading, 0]}
    >
      {/* Clickable bay pad */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        onClick={(e) => {
          if (!bay.occupied && onSelect) {
            e.stopPropagation();
            onSelect(bay.id);
          }
        }}
      >
        <planeGeometry args={[bay.length, bay.width]} />
        <meshBasicMaterial
          color={bay.occupied ? '#334155' : isTarget ? '#34d399' : '#10b981'}
          transparent
          opacity={bay.occupied ? 0.22 : isTarget ? 0.62 : 0.3}
        />
      </mesh>
      {/* White bay boundary lines */}
      <mesh position={[0, 0.008, bay.width / 2]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[bay.length, 0.12]} />
        <meshBasicMaterial color="#f8fafc" />
      </mesh>
      <mesh position={[0, 0.008, -bay.width / 2]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[bay.length, 0.12]} />
        <meshBasicMaterial color="#f8fafc" />
      </mesh>
      <mesh position={[-bay.length / 2, 0.008, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[0.12, bay.width]} />
        <meshBasicMaterial color="#f8fafc" />
      </mesh>
    </group>
  );
}

/**
 * Custom 3D Trajectory Ribbon on the road surface for JEPA MPC planned & rejected arcs.
 */
function TrajectoryRibbon({
  points,
  color,
  width,
  opacity,
  yOffset,
}: {
  points: Array<{ x: number; z: number }>;
  color: string;
  width: number;
  opacity: number;
  yOffset: number;
}) {
  const geometry = useMemo(() => {
    if (points.length < 2) return null;
    const positions: number[] = [];
    const indices: number[] = [];
    const halfW = width * 0.5;

    for (let i = 0; i < points.length; i++) {
      const curr = points[i];
      const prev = points[Math.max(0, i - 1)];
      const next = points[Math.min(points.length - 1, i + 1)];
      const dx = next.x - prev.x;
      const dz = toThreeZ(next.z) - toThreeZ(prev.z);
      const len = Math.hypot(dx, dz) || 1;
      const nx = -dz / len;
      const nz = dx / len;

      const cx = curr.x;
      const cz = toThreeZ(curr.z);
      positions.push(cx + nx * halfW, yOffset, cz + nz * halfW);
      positions.push(cx - nx * halfW, yOffset, cz - nz * halfW);

      if (i < points.length - 1) {
        const base = i * 2;
        indices.push(base, base + 1, base + 2);
        indices.push(base + 1, base + 3, base + 2);
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setIndex(indices);
    geom.computeVertexNormals();
    return geom;
  }, [points, width, yOffset]);

  useEffect(() => {
    return () => {
      geometry?.dispose();
    };
  }, [geometry]);

  if (!geometry) return null;

  return (
    <mesh geometry={geometry}>
      <meshBasicMaterial
        color={color}
        transparent
        opacity={opacity}
        side={THREE.DoubleSide}
        depthWrite={false}
      />
    </mesh>
  );
}

// ---------------------------------------------------------------------------
// Camera Rig (Cockpit Passager | Drone 3D | Perception XPeng)
// ---------------------------------------------------------------------------

function CameraController({
  snapshot,
  cameraMode,
}: {
  snapshot: CitySnapshot;
  cameraMode: CameraMode;
}) {
  const { camera } = useThree();
  const desiredPos = useRef(new THREE.Vector3());
  const desiredLook = useRef(new THREE.Vector3());
  const currentLook = useRef(new THREE.Vector3());
  const initialized = useRef(false);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);
    const { ego } = snapshot;
    const fwdX = Math.cos(ego.heading);
    const fwdZ = -Math.sin(ego.heading); // Three.js Z = -world.z
    const rightX = -fwdZ;
    const rightZ = fwdX;
    const egoThreeZ = toThreeZ(ego.z);

    if (cameraMode === 'cockpit') {
      // Passenger POV slightly to the right of the driver's seat looking out the windshield
      desiredPos.current.set(
        ego.x - fwdX * 0.12 + rightX * 0.22,
        1.34,
        egoThreeZ - fwdZ * 0.12 + rightZ * 0.22,
      );
      desiredLook.current.set(
        ego.x + fwdX * 22,
        1.08,
        egoThreeZ + fwdZ * 22,
      );
      camera.position.copy(desiredPos.current);
      currentLook.current.copy(desiredLook.current);
      camera.lookAt(currentLook.current);
      initialized.current = true;
      return;
    }

    if (cameraMode === 'perception') {
      // Elevated XPeng XNGP perception view behind & above ego showing full forward corridor
      desiredPos.current.set(
        ego.x - fwdX * 14.5,
        11.5,
        egoThreeZ - fwdZ * 14.5,
      );
      desiredLook.current.set(
        ego.x + fwdX * 12,
        0.5,
        egoThreeZ + fwdZ * 12,
      );
    } else {
      // 'drone': smooth cinematic chase/drone camera
      desiredPos.current.set(
        ego.x - fwdX * 13.5,
        8.2,
        egoThreeZ - fwdZ * 13.5,
      );
      desiredLook.current.set(
        ego.x + fwdX * 7,
        1.1,
        egoThreeZ + fwdZ * 7,
      );
    }

    if (!initialized.current) {
      camera.position.copy(desiredPos.current);
      currentLook.current.copy(desiredLook.current);
      initialized.current = true;
    } else {
      const alpha = 1 - Math.exp(-5.5 * dt);
      camera.position.lerp(desiredPos.current, alpha);
      currentLook.current.lerp(desiredLook.current, alpha);
    }
    camera.lookAt(currentLook.current);
  });

  return null;
}

// ---------------------------------------------------------------------------
// Main 3D Scene Content
// ---------------------------------------------------------------------------

function CitySceneContent({
  snapshot,
  cameraMode,
  selectedArc,
  rejectedArcs,
  onSelectParkingBay,
}: CityScene3DProps) {
  const isPerception = cameraMode === 'perception';
  const isCockpit = cameraMode === 'cockpit';
  const { ego } = snapshot;
  const isEgoBraking = ego.speed < 0.2 || (snapshot.injectedEvent !== null && ego.speed < 2);

  return (
    <>
      {/* Sky & Atmospheric Fog: Crisp Daylight vs Sleek XPeng XNGP Dark Navy-Slate */}
      <color attach="background" args={[isPerception ? '#08101e' : '#bae6fd']} />
      <fog
        attach="fog"
        args={[
          isPerception ? '#08101e' : '#dbeafe',
          isPerception ? 70 : 115,
          isPerception ? 210 : 295,
        ]}
      />

      {/* Lighting Rig */}
      <ambientLight intensity={isPerception ? 0.65 : 0.45} />
      <directionalLight
        position={isPerception ? [45, 85, 38] : [65, 110, 55]}
        intensity={isPerception ? 1.1 : 1.85}
        color={isPerception ? '#bae6fd' : '#fff7ed'}
        castShadow={!isPerception}
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-125}
        shadow-camera-right={125}
        shadow-camera-top={125}
        shadow-camera-bottom={-125}
        shadow-camera-near={10}
        shadow-camera-far={280}
        shadow-bias={-0.0005}
      />
      {/* Subtle cool sky fill light so shaded facades & cars always read crisply */}
      <directionalLight
        position={[-55, 45, -40]}
        intensity={isPerception ? 0.45 : 0.45}
        color={isPerception ? '#38bdf8' : '#e0f2fe'}
      />
      <hemisphereLight
        args={[
          isPerception ? '#38bdf8' : '#e0f2fe',
          isPerception ? '#0f172a' : '#86efac',
          isPerception ? 0.65 : 0.85,
        ]}
      />

      {/* Static City Road Network, Crosswalks & Parking Bays */}
      <RoadNetwork isPerception={isPerception} />

      {CITY_MAP.crosswalks.map((cw) => (
        <CrosswalkMesh key={cw.id} cw={cw} isPerception={isPerception} />
      ))}

      {/* Procedural Textured 3D Architecture, Trees, Streetlamps & Rocade Guardrails */}
      <Buildings3D isPerception={isPerception} />

      {/* Parking Bays & Static Parked Cars */}
      {CITY_MAP.parkingBays.map((bay) => (
        <ParkingBayMesh
          key={bay.id}
          bay={bay}
          isTarget={snapshot.targetBayId === bay.id}
          onSelect={onSelectParkingBay}
        />
      ))}
      {CITY_MAP.parkingBays
        .filter((bay) => bay.occupied)
        .map((bay) => (
          <NpcCar3D
            key={`parked_${bay.id}`}
            x={bay.x}
            z={bay.z}
            heading={bay.heading}
            color={bay.parkedCarColor ?? '#475569'}
            isPerception={isPerception}
            showDetectionBox={false}
          />
        ))}

      {/* Cantilevered 3D Traffic Lights */}
      {snapshot.trafficLights.map((tl) => (
        <TrafficLight3D
          key={tl.id}
          x={tl.x}
          z={tl.z}
          phase={tl.state}
          isPerception={isPerception}
        />
      ))}

      {/* Active Roadblocks (Jersey Barriers + Flashing Amber Beacons) */}
      {snapshot.roadblocks.map((rb) => (
        <NpcCar3D
          key={rb.id}
          x={rb.x}
          z={rb.z}
          heading={rb.heading}
          isPerception={isPerception}
          isRoadblock
          length={rb.length}
          width={rb.width}
        />
      ))}

      {/* NPC Vehicles */}
      {snapshot.npcCars.map((car) => {
        const dist = Math.hypot(car.x - ego.x, car.z - ego.z);
        return (
          <NpcCar3D
            key={car.id}
            x={car.x}
            z={car.z}
            heading={car.heading}
            color={car.color}
            isPerception={isPerception}
            isBraking={car.braking}
            showDetectionBox={isPerception && dist < 48}
            length={car.length}
            width={car.width}
          />
        );
      })}

      {/* Articulated Pedestrians */}
      {snapshot.pedestrians.map((ped, idx) => {
        const dist = Math.hypot(ped.x - ego.x, ped.z - ego.z);
        return (
          <Pedestrian3D
            key={ped.id}
            x={ped.x}
            z={ped.z}
            heading={ped.heading}
            speed={ped.speed}
            jacketColor={ped.jaywalking ? '#ef4444' : ped.color}
            isPerception={isPerception}
            phaseOffset={idx * 1.37}
            isAlert={ped.jaywalking || dist < 14}
          />
        );
      })}

      {/* Detailed 3D Cyclists */}
      {snapshot.cyclists.map((cyc) => {
        const dist = Math.hypot(cyc.x - ego.x, cyc.z - ego.z);
        return (
          <Cyclist3D
            key={cyc.id}
            x={cyc.x}
            z={cyc.z}
            heading={cyc.heading}
            speed={cyc.speed}
            frameColor={cyc.color}
            isPerception={isPerception}
            isAlert={dist < 14}
          />
        );
      })}

      {/* Ego Autonomous Vehicle (Exterior XPeng EV or Passenger Cockpit Interior) */}
      {isCockpit ? (
        <group position={[ego.x, 0, toThreeZ(ego.z)]} rotation={[0, ego.heading, 0]}>
          <CockpitInterior3D
            steering={ego.steering}
            speedKmh={Math.abs(ego.speed) * 3.6}
            gear={ego.gear}
            isPerception={isPerception}
          />
        </group>
      ) : (
        <EgoXpengCar3D
          x={ego.x}
          z={ego.z}
          heading={ego.heading}
          steering={ego.steering}
          speed={ego.speed}
          gear={ego.gear}
          isBraking={isEgoBraking}
          isPerception={isPerception}
        />
      )}

      {/* JEPA MPC Planned Trajectory Ribbon (Glowing Emerald) */}
      <TrajectoryRibbon
        points={selectedArc}
        color={isPerception ? '#34d399' : '#10b981'}
        width={isPerception ? 1.65 : 1.15}
        opacity={isPerception ? 0.9 : 0.55}
        yOffset={0.14}
      />

      {/* JEPA Rejected Hazard Arcs (Translucent Red in Perception View) */}
      {isPerception &&
        rejectedArcs.map((arc, idx) => (
          <TrajectoryRibbon
            key={idx}
            points={arc}
            color="#ef4444"
            width={0.7}
            opacity={0.45}
            yOffset={0.11}
          />
        ))}

      {/* Camera Rig */}
      <CameraController snapshot={snapshot} cameraMode={cameraMode} />
    </>
  );
}

export function CityScene3D(props: CityScene3DProps) {
  return (
    <Canvas
      shadows
      dpr={[1, 2]}
      camera={{ position: [-15, 10, 15], fov: 56, near: 0.1, far: 350 }}
      style={{ width: '100%', height: '100%', display: 'block' }}
    >
      <CitySceneContent {...props} />
    </Canvas>
  );
}
