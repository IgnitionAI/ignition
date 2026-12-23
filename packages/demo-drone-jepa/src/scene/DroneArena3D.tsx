import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import {
  ARENA_HALF_X,
  ARENA_HALF_Z,
  DRONE_POIS,
  type DroneHazard,
  type DronePoi,
  type DroneWorldSnapshot,
  type PoiId,
  type Vec3,
} from '../sim/drone-world.js';
import type { RejectedArc3D } from '../jepa/drone-jepa-pilot.js';

export type CameraMode = 'chase' | 'perception' | 'orbital';

export interface DroneArena3DProps {
  snapshot: DroneWorldSnapshot;
  plannedArc: Vec3[];
  rejectedArcs: RejectedArc3D[];
  cameraMode: CameraMode;
  onArenaClick: (x: number, y: number, z: number) => void;
  onSelectPoi: (poiId: PoiId) => void;
}

const TRAIL_MAX_POINTS = 56;
const PERIMETER_POSITIONS = new Float32Array([
  -ARENA_HALF_X, 0, -ARENA_HALF_Z,
  ARENA_HALF_X, 0, -ARENA_HALF_Z,
  ARENA_HALF_X, 0, ARENA_HALF_Z,
  -ARENA_HALF_X, 0, ARENA_HALF_Z,
]);

function normalizeAngleDiff(target: number, current: number): number {
  let diff = target - current;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

// ---------------------------------------------------------------------------
// Tactical Grid Floor, Range Rings & Ocean Horizon
// ---------------------------------------------------------------------------

function TacticalFloor({
  perceptionMode,
  onFloorClick,
  onFloorHover,
  onFloorLeave,
}: {
  perceptionMode: boolean;
  onFloorClick: (x: number, z: number) => void;
  onFloorHover: (x: number, z: number) => void;
  onFloorLeave: () => void;
}) {
  const ringMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const scanRingRef = useRef<THREE.Mesh | null>(null);

  const gridTexture = useMemo(() => {
    if (typeof document === 'undefined') return null;
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#070f22';
    ctx.fillRect(0, 0, size, size);

    // Subtle deep water / tech tile noise
    for (let i = 0; i < 1600; i++) {
      const px = (i * 97) % size;
      const py = (i * 193) % size;
      ctx.fillStyle = i % 3 === 0 ? 'rgba(56, 189, 248, 0.035)' : 'rgba(15, 23, 42, 0.25)';
      ctx.fillRect(px, py, 3, 2);
    }

    // Fine grid lines
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
    ctx.lineWidth = 1;
    const step = size / 8;
    for (let i = 0; i <= 8; i++) {
      const p = i * step;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, size);
      ctx.moveTo(0, p);
      ctx.lineTo(size, p);
      ctx.stroke();
    }

    // Major cross accent
    ctx.strokeStyle = 'rgba(99, 102, 241, 0.28)';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, size - 2, size - 2);

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(9, 9);
    tex.anisotropy = 4;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }, []);

  useEffect(() => {
    return () => {
      gridTexture?.dispose();
    };
  }, [gridTexture]);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (scanRingRef.current) {
      const cycle = (t * 0.22) % 1;
      const scale = 0.2 + cycle * 19.5;
      scanRingRef.current.scale.set(scale, scale, 1);
      if (ringMatRef.current) {
        ringMatRef.current.opacity = (1 - cycle) * (perceptionMode ? 0.34 : 0.16);
      }
    }
  });

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    const { x, z } = e.point;
    const clampedX = Math.max(-ARENA_HALF_X + 1.5, Math.min(ARENA_HALF_X - 1.5, x));
    const clampedZ = Math.max(-ARENA_HALF_Z + 1.5, Math.min(ARENA_HALF_Z - 1.5, z));
    onFloorClick(clampedX, clampedZ);
  };

  const handleMove = (e: ThreeEvent<PointerEvent>) => {
    const { x, z } = e.point;
    if (Math.abs(x) <= ARENA_HALF_X && Math.abs(z) <= ARENA_HALF_Z) {
      onFloorHover(x, z);
    }
  };

  const accentColor = perceptionMode ? '#34d399' : '#38bdf8';

  return (
    <group>
      {/* Distant twilight ocean plane */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.06, 0]} receiveShadow>
        <planeGeometry args={[180, 180]} />
        <meshStandardMaterial
          color={perceptionMode ? '#040a14' : '#060e1f'}
          roughness={0.82}
          metalness={0.28}
        />
      </mesh>

      {/* Main interactive arena floor */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, 0, 0]}
        receiveShadow
        onClick={handleClick}
        onPointerMove={handleMove}
        onPointerLeave={onFloorLeave}
      >
        <planeGeometry args={[ARENA_HALF_X * 2, ARENA_HALF_Z * 2]} />
        <meshStandardMaterial
          map={gridTexture ?? undefined}
          color={perceptionMode ? '#0b192c' : '#0f1c33'}
          roughness={0.62}
          metalness={0.35}
          emissive={perceptionMode ? '#06202a' : '#071024'}
          emissiveIntensity={perceptionMode ? 0.85 : 0.4}
        />
      </mesh>

      {/* Perimeter boundary glowing frame */}
      <lineLoop position={[0, 0.04, 0]}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[PERIMETER_POSITIONS, 3]} />
        </bufferGeometry>
        <lineBasicMaterial color={perceptionMode ? '#34d399' : '#6366f1'} transparent opacity={0.75} />
      </lineLoop>

      {/* Concentric tactical range rings at 6m, 12m, 18m */}
      {[6, 12, 18].map((radius, idx) => (
        <mesh key={radius} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.03, 0]}>
          <ringGeometry args={[radius - 0.06, radius + 0.06, 96]} />
          <meshBasicMaterial
            color={idx === 2 ? '#6366f1' : accentColor}
            transparent
            opacity={perceptionMode ? (idx === 2 ? 0.55 : 0.36) : idx === 2 ? 0.38 : 0.22}
            depthWrite={false}
          />
        </mesh>
      ))}

      {/* Cardinal radar crosshairs */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.025, 0]}>
        <planeGeometry args={[ARENA_HALF_X * 2, 0.04]} />
        <meshBasicMaterial color="#38bdf8" transparent opacity={0.18} depthWrite={false} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, Math.PI / 2]} position={[0, 0.025, 0]}>
        <planeGeometry args={[ARENA_HALF_Z * 2, 0.04]} />
        <meshBasicMaterial color="#38bdf8" transparent opacity={0.18} depthWrite={false} />
      </mesh>

      {/* Animated outward radar pulse */}
      <mesh ref={scanRingRef} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.045, 0]}>
        <ringGeometry args={[0.96, 1.0, 64]} />
        <meshBasicMaterial
          ref={ringMatRef}
          color={accentColor}
          transparent
          opacity={0.18}
          depthWrite={false}
        />
      </mesh>

      {/* Corner altitude beacon pylons defining the 3D airspace */}
      {[
        [-ARENA_HALF_X, -ARENA_HALF_Z],
        [ARENA_HALF_X, -ARENA_HALF_Z],
        [ARENA_HALF_X, ARENA_HALF_Z],
        [-ARENA_HALF_X, ARENA_HALF_Z],
      ].map(([cx, cz]) => (
        <group key={`${cx}-${cz}`} position={[cx, 0, cz]}>
          <mesh position={[0, 6, 0]}>
            <cylinderGeometry args={[0.04, 0.04, 12, 8]} />
            <meshBasicMaterial color="#6366f1" transparent opacity={perceptionMode ? 0.35 : 0.16} />
          </mesh>
          <mesh position={[0, 12, 0]}>
            <sphereGeometry args={[0.18, 10, 10]} />
            <meshBasicMaterial color="#818cf8" />
          </mesh>
        </group>
      ))}
    </group>
  );
}

// ---------------------------------------------------------------------------
// Atmospheric Starfield / High-Altitude Motes
// ---------------------------------------------------------------------------

function SkyMotes() {
  const geo = useMemo(() => {
    const count = 240;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      // Deterministic pseudo-random distribution
      const a = Math.sin(i * 12.9898) * 43758.5453;
      const b = Math.sin(i * 78.233) * 43758.5453;
      const c = Math.sin(i * 39.425) * 43758.5453;
      const r = 24 + (a - Math.floor(a)) * 42;
      const theta = (b - Math.floor(b)) * Math.PI * 2;
      const y = 4 + (c - Math.floor(c)) * 28;
      positions[i * 3] = Math.cos(theta) * r;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = Math.sin(theta) * r;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    return g;
  }, []);

  useEffect(() => {
    return () => geo.dispose();
  }, [geo]);

  return (
    <points geometry={geo}>
      <pointsMaterial
        color="#93c5fd"
        size={0.18}
        transparent
        opacity={0.55}
        sizeAttenuation
        depthWrite={false}
      />
    </points>
  );
}

// ---------------------------------------------------------------------------
// 4 Iconic Offshore / Skyline Landmarks (Exact POI positions)
// ---------------------------------------------------------------------------

function HelipadAlpha({ poi, isTarget, onSelect }: { poi: DronePoi; isTarget: boolean; onSelect: () => void }) {
  const strobeRefs = useRef<Array<THREE.MeshStandardMaterial | null>>([]);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    strobeRefs.current.forEach((mat, i) => {
      if (!mat) return;
      const pulse = 0.5 + 0.5 * Math.sin(t * 4.5 + i * (Math.PI / 4));
      mat.emissiveIntensity = isTarget ? 1.4 + pulse * 1.8 : 0.6 + pulse * 0.9;
    });
  });

  return (
    <group
      position={[poi.x, 0, poi.z]}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
    >
      {/* Offshore support legs */}
      {[0, 1, 2, 3].map((i) => {
        const ang = (i * Math.PI) / 2 + Math.PI / 4;
        return (
          <mesh key={i} position={[Math.cos(ang) * 2.1, 0.25, Math.sin(ang) * 2.1]} castShadow>
            <cylinderGeometry args={[0.22, 0.28, 0.5, 10]} />
            <meshStandardMaterial color="#1e293b" metalness={0.7} roughness={0.35} />
          </mesh>
        );
      })}
      {/* Octagonal deck */}
      <mesh position={[0, 0.52, 0]} receiveShadow castShadow>
        <cylinderGeometry args={[3.2, 3.4, 0.28, 8]} />
        <meshStandardMaterial color="#162135" metalness={0.6} roughness={0.38} />
      </mesh>
      {/* Glowing perimeter ring */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.67, 0]}>
        <ringGeometry args={[2.55, 2.75, 8]} />
        <meshStandardMaterial
          color="#34d399"
          emissive="#10b981"
          emissiveIntensity={isTarget ? 1.8 : 0.9}
        />
      </mesh>
      {/* Glowing "H" marking */}
      <group position={[0, 0.68, 0]}>
        <mesh position={[-0.65, 0, 0]}>
          <boxGeometry args={[0.28, 0.03, 1.9]} />
          <meshStandardMaterial color="#6ee7b7" emissive="#34d399" emissiveIntensity={1.6} />
        </mesh>
        <mesh position={[0.65, 0, 0]}>
          <boxGeometry args={[0.28, 0.03, 1.9]} />
          <meshStandardMaterial color="#6ee7b7" emissive="#34d399" emissiveIntensity={1.6} />
        </mesh>
        <mesh position={[0, 0, 0]}>
          <boxGeometry args={[1.3, 0.03, 0.28]} />
          <meshStandardMaterial color="#6ee7b7" emissive="#34d399" emissiveIntensity={1.6} />
        </mesh>
      </group>
      {/* 8 Corner perimeter strobes */}
      {Array.from({ length: 8 }).map((_, i) => {
        const ang = (i * Math.PI) / 4;
        return (
          <mesh key={i} position={[Math.cos(ang) * 2.95, 0.72, Math.sin(ang) * 2.95]}>
            <sphereGeometry args={[0.1, 8, 8]} />
            <meshStandardMaterial
              ref={(el) => {
                strobeRefs.current[i] = el;
              }}
              color="#6ee7b7"
              emissive="#34d399"
              emissiveIntensity={1.2}
            />
          </mesh>
        );
      })}
      {/* Inspection waypoint vertical hover anchor */}
      <mesh position={[0, poi.y, 0]} rotation={[Math.PI / 2, 0, 0]}>
        <torusGeometry args={[1.1, 0.035, 8, 32]} />
        <meshBasicMaterial color="#34d399" transparent opacity={isTarget ? 0.5 : 0.16} />
      </mesh>
    </group>
  );
}

function RadioTower({ poi, isTarget, onSelect }: { poi: DronePoi; isTarget: boolean; onSelect: () => void }) {
  const beaconMatRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const dishGroupRef = useRef<THREE.Group | null>(null);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (beaconMatRef.current) {
      const flash = Math.sin(t * 5.2) > 0.25 ? 2.6 : 0.4;
      beaconMatRef.current.emissiveIntensity = flash;
    }
    if (dishGroupRef.current) {
      dishGroupRef.current.rotation.y = t * 0.45;
    }
  });

  const towerHeight = poi.y - 0.3;

  return (
    <group
      position={[poi.x, 0, poi.z]}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
    >
      {/* Concrete base pad */}
      <mesh position={[0, 0.25, 0]} castShadow receiveShadow>
        <boxGeometry args={[3.2, 0.5, 3.2]} />
        <meshStandardMaterial color="#1e293b" metalness={0.5} roughness={0.55} />
      </mesh>
      {/* 4 tapered steel legs forming lattice mast */}
      {[
        [-0.95, -0.95],
        [0.95, -0.95],
        [0.95, 0.95],
        [-0.95, 0.95],
      ].map(([lx, lz], idx) => (
        <mesh
          key={idx}
          position={[lx * 0.62, towerHeight / 2 + 0.35, lz * 0.62]}
          rotation={[lz * 0.085, 0, -lx * 0.085]}
          castShadow
        >
          <cylinderGeometry args={[0.06, 0.11, towerHeight, 8]} />
          <meshStandardMaterial color="#64748b" metalness={0.8} roughness={0.28} />
        </mesh>
      ))}
      {/* Horizontal truss rings */}
      {[1.8, 3.4, 5.0, 6.5].map((hy, idx) => {
        const s = 1.65 - idx * 0.28;
        return (
          <mesh key={hy} position={[0, hy, 0]}>
            <boxGeometry args={[s, 0.09, s]} />
            <meshStandardMaterial
              color="#334155"
              metalness={0.75}
              roughness={0.35}
              emissive="#0ea5e9"
              emissiveIntensity={idx === 3 ? 0.55 : 0.1}
            />
          </mesh>
        );
      })}
      {/* Rotating radar/comms relay head */}
      <group ref={dishGroupRef} position={[0, towerHeight + 0.35, 0]}>
        <mesh>
          <cylinderGeometry args={[0.42, 0.52, 0.45, 12]} />
          <meshStandardMaterial color="#0f172a" metalness={0.8} roughness={0.25} />
        </mesh>
        {[0, Math.PI].map((ang, i) => (
          <mesh key={i} position={[Math.sin(ang) * 0.72, 0, Math.cos(ang) * 0.72]} rotation={[0, ang, 0]}>
            <boxGeometry args={[0.72, 0.32, 0.14]} />
            <meshStandardMaterial
              color="#38bdf8"
              emissive="#0284c7"
              emissiveIntensity={isTarget ? 1.8 : 0.9}
            />
          </mesh>
        ))}
      </group>
      {/* Mast spire + aviation red beacon */}
      <mesh position={[0, towerHeight + 1.35, 0]}>
        <cylinderGeometry args={[0.03, 0.06, 1.8, 8]} />
        <meshStandardMaterial color="#94a3b8" metalness={0.85} roughness={0.2} />
      </mesh>
      <mesh position={[0, towerHeight + 2.32, 0]}>
        <sphereGeometry args={[0.2, 12, 12]} />
        <meshStandardMaterial
          ref={beaconMatRef}
          color="#f87171"
          emissive="#ef4444"
          emissiveIntensity={2.0}
        />
      </mesh>
    </group>
  );
}

function OffshoreTurbine({
  poi,
  isTarget,
  windEnabled,
  onSelect,
}: {
  poi: DronePoi;
  isTarget: boolean;
  windEnabled: boolean;
  onSelect: () => void;
}) {
  const rotorRef = useRef<THREE.Group | null>(null);
  const yawRef = useRef<THREE.Group | null>(null);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);
    if (rotorRef.current) {
      rotorRef.current.rotation.z -= dt * (windEnabled ? 3.2 : 1.15);
    }
    if (yawRef.current) {
      const targetYaw = windEnabled ? -0.42 : 0.65;
      yawRef.current.rotation.y += (targetYaw - yawRef.current.rotation.y) * Math.min(1, dt * 2.5);
    }
  });

  const hubHeight = poi.y;

  return (
    <group
      position={[poi.x, 0, poi.z]}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
    >
      {/* Submerged foundation ring */}
      <mesh position={[0, 0.14, 0]}>
        <cylinderGeometry args={[2.0, 2.35, 0.28, 16]} />
        <meshStandardMaterial color="#1e293b" metalness={0.6} roughness={0.5} />
      </mesh>
      {/* Offshore yellow transition piece */}
      <mesh position={[0, 1.0, 0]} castShadow>
        <cylinderGeometry args={[0.52, 0.62, 1.7, 16]} />
        <meshStandardMaterial color="#d97706" metalness={0.35} roughness={0.4} />
      </mesh>
      {/* Tapered titanium tower mast */}
      <mesh position={[0, hubHeight / 2 + 0.85, 0]} castShadow>
        <cylinderGeometry args={[0.28, 0.48, hubHeight - 1.2, 18]} />
        <meshStandardMaterial color="#cbd5e1" metalness={0.45} roughness={0.35} />
      </mesh>
      {/* Nacelle + 3-blade spinning rotor */}
      <group ref={yawRef} position={[0, hubHeight + 0.2, 0]}>
        <mesh position={[0, 0, -0.35]} castShadow>
          <boxGeometry args={[0.85, 0.8, 1.9]} />
          <meshStandardMaterial color="#e2e8f0" metalness={0.45} roughness={0.3} />
        </mesh>
        {/* Status LED strip on nacelle */}
        <mesh position={[0, 0.42, -0.35]}>
          <boxGeometry args={[0.6, 0.08, 1.2]} />
          <meshStandardMaterial
            color="#a5b4fc"
            emissive="#6366f1"
            emissiveIntensity={isTarget ? 2.1 : 1.0}
          />
        </mesh>
        {/* Hub + 3 sleek aerodynamic blades */}
        <group ref={rotorRef} position={[0, 0, 0.68]}>
          <mesh rotation={[Math.PI / 2, 0, 0]}>
            <coneGeometry args={[0.34, 0.72, 14]} />
            <meshStandardMaterial color="#818cf8" metalness={0.5} roughness={0.28} />
          </mesh>
          {[0, (Math.PI * 2) / 3, (Math.PI * 4) / 3].map((ang, i) => (
            <group key={i} rotation={[0, 0, ang]}>
              <mesh position={[0, 1.95, 0]} castShadow>
                <boxGeometry args={[0.22, 3.6, 0.07]} />
                <meshStandardMaterial
                  color="#f1f5f9"
                  metalness={0.25}
                  roughness={0.25}
                  emissive="#818cf8"
                  emissiveIntensity={0.14}
                />
              </mesh>
              {/* Tip indigo safety stripe */}
              <mesh position={[0, 3.55, 0]}>
                <boxGeometry args={[0.23, 0.42, 0.075]} />
                <meshStandardMaterial color="#818cf8" emissive="#6366f1" emissiveIntensity={0.9} />
              </mesh>
            </group>
          ))}
        </group>
      </group>
    </group>
  );
}

function CargoDeck({ poi, isTarget, onSelect }: { poi: DronePoi; isTarget: boolean; onSelect: () => void }) {
  return (
    <group
      position={[poi.x, 0, poi.z]}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
    >
      {/* Steel pilings */}
      {[
        [-2.3, -1.7],
        [2.3, -1.7],
        [2.3, 1.7],
        [-2.3, 1.7],
      ].map(([px, pz], i) => (
        <mesh key={i} position={[px, 0.25, pz]} castShadow>
          <cylinderGeometry args={[0.22, 0.26, 0.5, 10]} />
          <meshStandardMaterial color="#334155" metalness={0.75} roughness={0.35} />
        </mesh>
      ))}
      {/* Industrial offshore deck */}
      <mesh position={[0, 0.54, 0]} castShadow receiveShadow>
        <boxGeometry args={[5.4, 0.28, 4.1]} />
        <meshStandardMaterial color="#1e293b" metalness={0.62} roughness={0.42} />
      </mesh>
      {/* Glowing amber deck edge */}
      <mesh position={[0, 0.69, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[2.1, 2.22, 4]} />
        <meshStandardMaterial
          color="#fbbf24"
          emissive="#f59e0b"
          emissiveIntensity={isTarget ? 1.8 : 0.75}
        />
      </mesh>
      {/* Shipping containers */}
      <mesh position={[-1.25, 1.16, -0.55]} castShadow>
        <boxGeometry args={[2.1, 0.96, 1.05]} />
        <meshStandardMaterial color="#0284c7" metalness={0.35} roughness={0.48} />
      </mesh>
      <mesh position={[-1.25, 1.16, 0.72]} castShadow>
        <boxGeometry args={[2.1, 0.96, 1.05]} />
        <meshStandardMaterial color="#d97706" metalness={0.35} roughness={0.48} />
      </mesh>
      <mesh position={[1.35, 1.16, -0.15]} castShadow>
        <boxGeometry args={[1.65, 0.96, 2.1]} />
        <meshStandardMaterial color="#059669" metalness={0.35} roughness={0.48} />
      </mesh>
      <mesh position={[-1.25, 2.12, -0.55]} castShadow>
        <boxGeometry args={[2.0, 0.92, 1.02]} />
        <meshStandardMaterial color="#dc2626" metalness={0.3} roughness={0.5} />
      </mesh>
      {/* Beacon gantry corner frame */}
      <mesh position={[2.35, 1.8, 1.7]}>
        <cylinderGeometry args={[0.06, 0.08, 2.4, 8]} />
        <meshStandardMaterial color="#64748b" metalness={0.8} roughness={0.3} />
      </mesh>
      <mesh position={[2.35, 3.08, 1.7]}>
        <sphereGeometry args={[0.16, 10, 10]} />
        <meshStandardMaterial color="#fde68a" emissive="#f59e0b" emissiveIntensity={isTarget ? 2.4 : 1.1} />
      </mesh>
    </group>
  );
}

// ---------------------------------------------------------------------------
// Detailed 3D Carbon Quadcopter (Hero Vehicle)
// ---------------------------------------------------------------------------

function QuadcopterHero({
  snapshotRef,
  perceptionMode,
  smoothPoseRef,
}: {
  snapshotRef: React.MutableRefObject<DroneWorldSnapshot>;
  perceptionMode: boolean;
  smoothPoseRef: React.MutableRefObject<{
    x: number;
    y: number;
    z: number;
    yaw: number;
    pitch: number;
    roll: number;
  }>;
}) {
  const rootRef = useRef<THREE.Group | null>(null);
  const bodyRef = useRef<THREE.Group | null>(null);
  const groundMarkerRef = useRef<THREE.Group | null>(null);
  const tetherLineRef = useRef<THREE.Line | null>(null);
  const rotorRefs = useRef<Array<THREE.Group | null>>([]);
  const trailLineRef = useRef<THREE.Line | null>(null);
  const trailPointsRef = useRef<Vec3[]>([]);
  const trailTickRef = useRef<number>(0);

  const tetherGeo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    return g;
  }, []);

  const trailGeo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(TRAIL_MAX_POINTS * 3), 3),
    );
    g.setDrawRange(0, 0);
    return g;
  }, []);

  const tetherObj = useMemo(() => {
    const mat = new THREE.LineBasicMaterial({
      color: '#34d399',
      transparent: true,
      opacity: 0.42,
    });
    return new THREE.Line(tetherGeo, mat);
  }, [tetherGeo]);

  const trailObj = useMemo(() => {
    const mat = new THREE.LineBasicMaterial({
      color: '#60a5fa',
      transparent: true,
      opacity: 0.52,
    });
    return new THREE.Line(trailGeo, mat);
  }, [trailGeo]);

  useEffect(() => {
    tetherLineRef.current = tetherObj;
    trailLineRef.current = trailObj;
    return () => {
      tetherGeo.dispose();
      trailGeo.dispose();
      (tetherObj.material as THREE.Material).dispose();
      (trailObj.material as THREE.Material).dispose();
    };
  }, [tetherGeo, trailGeo, tetherObj, trailObj]);

  useFrame(({ clock }, delta) => {
    const dt = Math.min(delta, 0.05);
    const snap = snapshotRef.current;
    const d = snap.drone;
    const pose = smoothPoseRef.current;

    const alpha = Math.min(1, dt * 13);
    pose.x += (d.x - pose.x) * alpha;
    pose.y += (d.y - pose.y) * alpha;
    pose.z += (d.z - pose.z) * alpha;
    pose.yaw += normalizeAngleDiff(d.yaw, pose.yaw) * Math.min(1, dt * 10);
    pose.pitch += (d.pitch - pose.pitch) * Math.min(1, dt * 12);
    pose.roll += (d.roll - pose.roll) * Math.min(1, dt * 12);

    const hoverBob = Math.sin(clock.getElapsedTime() * 5.0) * 0.035;

    if (rootRef.current) {
      rootRef.current.position.set(pose.x, pose.y + hoverBob, pose.z);
    }
    if (bodyRef.current) {
      bodyRef.current.rotation.set(pose.pitch, pose.yaw, pose.roll, 'YXZ');
    }
    if (groundMarkerRef.current) {
      groundMarkerRef.current.position.set(pose.x, 0.05, pose.z);
      const scale = 0.72 + Math.min(0.9, pose.y * 0.06);
      groundMarkerRef.current.scale.set(scale, 1, scale);
    }

    // Altitude tether drop-line
    const tetherAttr = tetherGeo.getAttribute('position') as THREE.BufferAttribute;
    tetherAttr.setXYZ(0, pose.x, 0.06, pose.z);
    tetherAttr.setXYZ(1, pose.x, Math.max(0.08, pose.y - 0.14), pose.z);
    tetherAttr.needsUpdate = true;

    // Spin 4 rotors based on individual motor thrusts
    rotorRefs.current.forEach((grp, idx) => {
      if (!grp) return;
      const thrust = d.motorThrusts[idx] ?? 0.55;
      const dir = idx % 2 === 0 ? 1 : -1;
      grp.rotation.y += dir * dt * (28 + thrust * 32);
    });

    // Update subtle flight breadcrumb trail
    trailTickRef.current += dt;
    if (trailTickRef.current >= 0.07) {
      trailTickRef.current = 0;
      const pts = trailPointsRef.current;
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(pose.x - last.x, pose.y - last.y, pose.z - last.z) > 0.22) {
        pts.push({ x: pose.x, y: pose.y, z: pose.z });
        if (pts.length > TRAIL_MAX_POINTS) {
          pts.shift();
        }
        const attr = trailGeo.getAttribute('position') as THREE.BufferAttribute;
        for (let i = 0; i < pts.length; i++) {
          attr.setXYZ(i, pts[i].x, pts[i].y, pts[i].z);
        }
        attr.needsUpdate = true;
        trailGeo.setDrawRange(0, pts.length);
      }
    }
  });

  const arms: Array<[number, number, number]> = [
    [-0.58, 0.06, 0.58],  // FL
    [0.58, 0.06, 0.58],   // FR
    [-0.58, 0.06, -0.58], // RL
    [0.58, 0.06, -0.58],  // RR
  ];

  return (
    <group>
      {/* Flight trail ribbon */}
      <primitive object={trailObj} />

      {/* Altitude drop tether */}
      <primitive object={tetherObj} />

      {/* Ground projection ring directly under the drone */}
      <group ref={groundMarkerRef}>
        <mesh rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.52, 0.68, 32]} />
          <meshBasicMaterial
            color={perceptionMode ? '#34d399' : '#38bdf8'}
            transparent
            opacity={perceptionMode ? 0.8 : 0.45}
            depthWrite={false}
          />
        </mesh>
        <mesh rotation={[-Math.PI / 2, 0, 0]}>
          <circleGeometry args={[0.16, 16]} />
          <meshBasicMaterial color="#34d399" transparent opacity={0.65} depthWrite={false} />
        </mesh>
      </group>

      {/* Sculpted Carbon Quadcopter */}
      <group ref={rootRef}>
        <group ref={bodyRef}>
          {/* Central carbon fuselage */}
          <mesh castShadow>
            <boxGeometry args={[0.54, 0.18, 0.92]} />
            <meshStandardMaterial color="#0f172a" metalness={0.78} roughness={0.22} />
          </mesh>
          {/* Upper aerodynamic canopy shell */}
          <mesh position={[0, 0.11, 0.04]} scale={[0.92, 0.62, 1.05]} castShadow>
            <sphereGeometry args={[0.28, 16, 12]} />
            <meshStandardMaterial color="#1e293b" metalness={0.72} roughness={0.2} />
          </mesh>
          {/* Indigo forward LED visor */}
          <mesh position={[0, 0.03, 0.46]}>
            <boxGeometry args={[0.42, 0.075, 0.05]} />
            <meshStandardMaterial color="#a5b4fc" emissive="#6366f1" emissiveIntensity={2.8} />
          </mesh>
          {/* Emerald tail status LED */}
          <mesh position={[0, 0.04, -0.46]}>
            <boxGeometry args={[0.32, 0.06, 0.05]} />
            <meshStandardMaterial color="#6ee7b7" emissive="#10b981" emissiveIntensity={2.6} />
          </mesh>
          {/* Gimbal camera pod */}
          <group position={[0, -0.14, 0.22]}>
            <mesh>
              <sphereGeometry args={[0.11, 12, 12]} />
              <meshStandardMaterial color="#0b1120" metalness={0.85} roughness={0.2} />
            </mesh>
            <mesh position={[0, 0, 0.095]} rotation={[Math.PI / 2, 0, 0]}>
              <cylinderGeometry args={[0.045, 0.045, 0.04, 12]} />
              <meshStandardMaterial color="#38bdf8" emissive="#0ea5e9" emissiveIntensity={1.6} />
            </mesh>
          </group>
          {/* Twin carbon landing skids */}
          {[-0.24, 0.24].map((sx) => (
            <group key={sx} position={[sx, -0.19, 0]}>
              <mesh rotation={[Math.PI / 2, 0, 0]}>
                <cylinderGeometry args={[0.022, 0.022, 0.72, 8]} />
                <meshStandardMaterial color="#334155" metalness={0.75} roughness={0.3} />
              </mesh>
              <mesh position={[0, 0.08, 0.2]}>
                <cylinderGeometry args={[0.018, 0.018, 0.16, 6]} />
                <meshStandardMaterial color="#334155" metalness={0.75} roughness={0.3} />
              </mesh>
              <mesh position={[0, 0.08, -0.2]}>
                <cylinderGeometry args={[0.018, 0.018, 0.16, 6]} />
                <meshStandardMaterial color="#334155" metalness={0.75} roughness={0.3} />
              </mesh>
            </group>
          ))}

          {/* Downward volumetric gimbal scan cone */}
          <mesh position={[0, -1.1, 0]}>
            <coneGeometry args={[1.05, 1.95, 24, 1, true]} />
            <meshBasicMaterial
              color={perceptionMode ? '#34d399' : '#38bdf8'}
              transparent
              opacity={perceptionMode ? 0.15 : 0.065}
              side={THREE.DoubleSide}
              depthWrite={false}
            />
          </mesh>

          {/* Subtle JEPA perception bounding sphere around ego drone */}
          {perceptionMode && (
            <mesh>
              <icosahedronGeometry args={[1.08, 1]} />
              <meshBasicMaterial color="#34d399" wireframe transparent opacity={0.32} />
            </mesh>
          )}

          {/* 4 Diagonal arms, motors & spinning translucent rotor discs */}
          {arms.map(([ax, ay, az], idx) => {
            const isFront = az > 0;
            const rotY = Math.atan2(ax, az);
            return (
              <group key={idx}>
                {/* Carbon arm strut */}
                <mesh
                  position={[ax * 0.5, ay * 0.6, az * 0.5]}
                  rotation={[0, rotY, Math.PI / 2]}
                  castShadow
                >
                  <cylinderGeometry args={[0.038, 0.048, 0.84, 8]} />
                  <meshStandardMaterial color="#1e293b" metalness={0.8} roughness={0.28} />
                </mesh>
                {/* Motor housing + rotor assembly */}
                <group position={[ax, ay + 0.03, az]}>
                  <mesh>
                    <cylinderGeometry args={[0.085, 0.095, 0.11, 12]} />
                    <meshStandardMaterial color="#475569" metalness={0.88} roughness={0.2} />
                  </mesh>
                  {/* Navigation tip LED ring */}
                  <mesh position={[0, -0.055, 0]} rotation={[Math.PI / 2, 0, 0]}>
                    <torusGeometry args={[0.09, 0.014, 6, 16]} />
                    <meshStandardMaterial
                      color={isFront ? '#818cf8' : '#34d399'}
                      emissive={isFront ? '#6366f1' : '#10b981'}
                      emissiveIntensity={2.4}
                    />
                  </mesh>
                  {/* Spinning blades + translucent disc */}
                  <group
                    ref={(el) => {
                      rotorRefs.current[idx] = el;
                    }}
                    position={[0, 0.075, 0]}
                  >
                    <mesh>
                      <boxGeometry args={[0.68, 0.012, 0.065]} />
                      <meshStandardMaterial color="#e2e8f0" metalness={0.4} roughness={0.3} />
                    </mesh>
                    <mesh rotation={[-Math.PI / 2, 0, 0]}>
                      <ringGeometry args={[0.09, 0.36, 24]} />
                      <meshBasicMaterial
                        color={isFront ? '#818cf8' : '#34d399'}
                        transparent
                        opacity={0.22}
                        side={THREE.DoubleSide}
                        depthWrite={false}
                      />
                    </mesh>
                  </group>
                </group>
              </group>
            );
          })}
        </group>
      </group>
    </group>
  );
}

// ---------------------------------------------------------------------------
// JEPA Latent Imagination: Emerald Planned Ribbon + Crimson Rejected Arcs
// ---------------------------------------------------------------------------

function JepaTrajectoryArcs({
  plannedArc,
  rejectedArcs,
  perceptionMode,
}: {
  plannedArc: Vec3[];
  rejectedArcs: RejectedArc3D[];
  perceptionMode: boolean;
}) {
  const ribbonGeo = useMemo(() => {
    if (plannedArc.length < 2) return null;
    const pts = plannedArc.map((p) => new THREE.Vector3(p.x, p.y, p.z));
    // Avoid zero-length degenerate curves when drone hovers
    const unique: THREE.Vector3[] = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].distanceToSquared(unique[unique.length - 1]) > 0.002) {
        unique.push(pts[i]);
      }
    }
    if (unique.length < 2) return null;
    const curve = new THREE.CatmullRomCurve3(unique);
    return new THREE.TubeGeometry(curve, Math.max(12, unique.length * 6), perceptionMode ? 0.13 : 0.095, 8, false);
  }, [plannedArc, perceptionMode]);

  useEffect(() => {
    return () => {
      ribbonGeo?.dispose();
    };
  }, [ribbonGeo]);

  const rejectedGeos = useMemo(() => {
    return rejectedArcs
      .filter((arc) => arc.points.length >= 2)
      .map((arc) => {
        const pts = arc.points.map((p) => new THREE.Vector3(p.x, p.y, p.z));
        const unique: THREE.Vector3[] = [pts[0]];
        for (let i = 1; i < pts.length; i++) {
          if (pts[i].distanceToSquared(unique[unique.length - 1]) > 0.002) {
            unique.push(pts[i]);
          }
        }
        if (unique.length < 2) return null;
        const curve = new THREE.CatmullRomCurve3(unique);
        const radius = perceptionMode ? 0.055 : 0.032;
        return {
          geo: new THREE.TubeGeometry(curve, Math.max(10, unique.length * 4), radius, 6, false),
          hazardScore: arc.hazardScore,
        };
      })
      .filter((item): item is { geo: THREE.TubeGeometry; hazardScore: number } => item !== null);
  }, [rejectedArcs, perceptionMode]);

  useEffect(() => {
    return () => {
      rejectedGeos.forEach((item) => item.geo.dispose());
    };
  }, [rejectedGeos]);

  return (
    <group>
      {/* Winning JEPA MPC Trajectory Ribbon */}
      {ribbonGeo && (
        <mesh geometry={ribbonGeo}>
          <meshStandardMaterial
            color="#34d399"
            emissive="#10b981"
            emissiveIntensity={perceptionMode ? 2.4 : 1.7}
            transparent
            opacity={perceptionMode ? 0.96 : 0.88}
            depthWrite={false}
          />
        </mesh>
      )}

      {/* Waypoint glow nodes along planned arc */}
      {plannedArc.slice(1).map((p, idx) => (
        <mesh key={idx} position={[p.x, p.y, p.z]}>
          <sphereGeometry args={[idx === plannedArc.length - 2 ? 0.22 : 0.11, 10, 10]} />
          <meshBasicMaterial
            color={idx === plannedArc.length - 2 ? '#a7f3d0' : '#34d399'}
            transparent
            opacity={0.92}
          />
        </mesh>
      ))}

      {/* Translucent Crimson Rejected Candidate Arcs */}
      {rejectedGeos.map((item, idx) => {
        const dangerBoost = Math.min(1, item.hazardScore);
        const opacity = perceptionMode ? 0.42 + dangerBoost * 0.45 : 0.16 + dangerBoost * 0.24;
        return (
          <mesh key={idx} geometry={item.geo}>
            <meshBasicMaterial
              color={dangerBoost > 0.35 ? '#f43f5e' : '#fb7185'}
              transparent
              opacity={opacity}
              depthWrite={false}
            />
          </mesh>
        );
      })}
    </group>
  );
}

// ---------------------------------------------------------------------------
// Pulsing 3D Target Beacon Ring + Vertical Light Beam
// ---------------------------------------------------------------------------

function TargetBeacon({ target }: { target: Vec3 }) {
  const outerRingRef = useRef<THREE.Mesh | null>(null);
  const innerRingRef = useRef<THREE.Mesh | null>(null);
  const diamondRef = useRef<THREE.Mesh | null>(null);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (outerRingRef.current) {
      outerRingRef.current.rotation.z = t * 1.1;
      const pulse = 1 + Math.sin(t * 3.4) * 0.12;
      outerRingRef.current.scale.set(pulse, pulse, 1);
    }
    if (innerRingRef.current) {
      innerRingRef.current.rotation.x = Math.PI / 2 + Math.sin(t * 1.8) * 0.45;
      innerRingRef.current.rotation.y = t * 1.6;
    }
    if (diamondRef.current) {
      diamondRef.current.rotation.y = t * 2.2;
      diamondRef.current.position.y = Math.sin(t * 3.5) * 0.18;
    }
  });

  return (
    <group position={[target.x, 0, target.z]}>
      {/* Vertical translucent beacon beam */}
      <mesh position={[0, Math.max(3.5, target.y * 0.5 + 2.2), 0]}>
        <cylinderGeometry args={[0.06, 0.28, Math.max(7, target.y + 4.4), 16, 1, true]} />
        <meshBasicMaterial
          color="#34d399"
          transparent
          opacity={0.14}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>
      {/* Ground target anchor circle */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.055, 0]}>
        <ringGeometry args={[0.85, 1.05, 32]} />
        <meshBasicMaterial color="#34d399" transparent opacity={0.55} depthWrite={false} />
      </mesh>

      {/* 3D floating target reticle */}
      <group position={[0, target.y, 0]}>
        <mesh ref={outerRingRef} rotation={[Math.PI / 2, 0, 0]}>
          <torusGeometry args={[1.15, 0.065, 10, 48]} />
          <meshStandardMaterial color="#6ee7b7" emissive="#10b981" emissiveIntensity={2.2} />
        </mesh>
        <mesh ref={innerRingRef}>
          <torusGeometry args={[0.72, 0.038, 8, 36]} />
          <meshStandardMaterial color="#a7f3d0" emissive="#34d399" emissiveIntensity={2.0} />
        </mesh>
        <mesh ref={diamondRef}>
          <octahedronGeometry args={[0.24, 0]} />
          <meshStandardMaterial color="#ecfdf5" emissive="#34d399" emissiveIntensity={2.6} />
        </mesh>
      </group>
    </group>
  );
}

// ---------------------------------------------------------------------------
// Live 3D Hazards: Storm Geodesic Spheres + Patrolling Intruder Drone
// ---------------------------------------------------------------------------

function StormSphere({ hazard, perceptionMode }: { hazard: DroneHazard; perceptionMode: boolean }) {
  const wireRef = useRef<THREE.Mesh | null>(null);
  const ringRef = useRef<THREE.Mesh | null>(null);
  const coreMatRef = useRef<THREE.MeshBasicMaterial | null>(null);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (wireRef.current) {
      wireRef.current.rotation.y = t * 0.35;
      wireRef.current.rotation.x = t * 0.18;
    }
    if (ringRef.current) {
      ringRef.current.rotation.z = -t * 0.85;
    }
    if (coreMatRef.current) {
      const pulse = 0.5 + 0.5 * Math.sin(t * 4.2);
      coreMatRef.current.opacity = (perceptionMode ? 0.24 : 0.16) + pulse * 0.1;
    }
  });

  return (
    <group position={[hazard.x, 0, hazard.z]}>
      {/* Ground danger zone disc */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.055, 0]}>
        <circleGeometry args={[hazard.radius, 36]} />
        <meshBasicMaterial color="#ef4444" transparent opacity={perceptionMode ? 0.26 : 0.14} depthWrite={false} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.06, 0]}>
        <ringGeometry args={[hazard.radius - 0.14, hazard.radius, 36]} />
        <meshBasicMaterial color="#f87171" transparent opacity={0.75} depthWrite={false} />
      </mesh>

      {/* Geodesic storm sphere */}
      <group position={[0, hazard.y, 0]}>
        <mesh>
          <sphereGeometry args={[hazard.radius * 0.86, 20, 20]} />
          <meshBasicMaterial
            ref={coreMatRef}
            color="#ef4444"
            transparent
            opacity={0.2}
            depthWrite={false}
          />
        </mesh>
        <mesh ref={wireRef}>
          <icosahedronGeometry args={[hazard.radius, 2]} />
          <meshBasicMaterial
            color={perceptionMode ? '#fb7185' : '#f43f5e'}
            wireframe
            transparent
            opacity={perceptionMode ? 0.82 : 0.52}
          />
        </mesh>
        <mesh ref={ringRef} rotation={[Math.PI / 2.2, 0.2, 0]}>
          <torusGeometry args={[hazard.radius * 1.06, 0.055, 8, 48]} />
          <meshStandardMaterial color="#fda4af" emissive="#ef4444" emissiveIntensity={1.9} />
        </mesh>
      </group>
    </group>
  );
}

function IntruderDrone({ hazard, perceptionMode }: { hazard: DroneHazard; perceptionMode: boolean }) {
  const strobeMatRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const bodyRef = useRef<THREE.Group | null>(null);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (strobeMatRef.current) {
      strobeMatRef.current.emissiveIntensity = Math.sin(t * 10) > 0 ? 3.2 : 0.5;
    }
    if (bodyRef.current && Math.hypot(hazard.vx, hazard.vz) > 0.2) {
      bodyRef.current.rotation.y = Math.atan2(hazard.vx, hazard.vz);
    }
  });

  return (
    <group position={[hazard.x, hazard.y, hazard.z]}>
      {/* Safety bubble wireframe */}
      <mesh>
        <icosahedronGeometry args={[hazard.radius, 1]} />
        <meshBasicMaterial
          color="#fb923c"
          wireframe
          transparent
          opacity={perceptionMode ? 0.72 : 0.32}
        />
      </mesh>
      {/* Aggressive smaller amber/red quadcopter */}
      <group ref={bodyRef} scale={[0.85, 0.85, 0.85]}>
        <mesh>
          <boxGeometry args={[0.48, 0.16, 0.78]} />
          <meshStandardMaterial color="#271216" metalness={0.7} roughness={0.28} />
        </mesh>
        <mesh position={[0, 0.12, 0]}>
          <sphereGeometry args={[0.14, 10, 10]} />
          <meshStandardMaterial
            ref={strobeMatRef}
            color="#fde047"
            emissive="#ef4444"
            emissiveIntensity={2.5}
          />
        </mesh>
        {[
          [-0.45, 0.05, 0.45],
          [0.45, 0.05, 0.45],
          [-0.45, 0.05, -0.45],
          [0.45, 0.05, -0.45],
        ].map(([ax, ay, az], idx) => (
          <mesh key={idx} position={[ax, ay, az]} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[0.07, 0.26, 16]} />
            <meshBasicMaterial color="#f59e0b" transparent opacity={0.55} side={THREE.DoubleSide} />
          </mesh>
        ))}
      </group>
      {/* Subtle ground projection under intruder */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -hazard.y + 0.06, 0]}>
        <ringGeometry args={[0.65, 0.82, 24]} />
        <meshBasicMaterial color="#f59e0b" transparent opacity={0.42} depthWrite={false} />
      </mesh>
    </group>
  );
}

// ---------------------------------------------------------------------------
// Animated Crosswind Streaks
// ---------------------------------------------------------------------------

function WindStreaks({ wind }: { wind: { enabled: boolean; x: number; z: number } }) {
  const groupRef = useRef<THREE.Group | null>(null);
  const streaks = useMemo(() => {
    return Array.from({ length: 24 }).map((_, i) => ({
      x: ((i * 7.3) % 34) - 17,
      y: 1.5 + ((i * 2.9) % 9.5),
      z: ((i * 11.1) % 34) - 17,
      len: 2.2 + (i % 4) * 0.9,
      speed: 7 + (i % 5) * 1.4,
    }));
  }, []);

  const windAngle = Math.atan2(wind.x, wind.z);

  useFrame((_, delta) => {
    if (!groupRef.current || !wind.enabled) return;
    const dt = Math.min(delta, 0.05);
    const mag = Math.max(0.5, Math.hypot(wind.x, wind.z));
    const nx = wind.x / mag;
    const nz = wind.z / mag;

    groupRef.current.children.forEach((child, idx) => {
      const s = streaks[idx];
      child.position.x += nx * s.speed * dt;
      child.position.z += nz * s.speed * dt;
      if (child.position.x > 19) child.position.x -= 38;
      if (child.position.x < -19) child.position.x += 38;
      if (child.position.z > 19) child.position.z -= 38;
      if (child.position.z < -19) child.position.z += 38;
    });
  });

  if (!wind.enabled) return null;

  return (
    <group ref={groupRef}>
      {streaks.map((s, i) => (
        <mesh key={i} position={[s.x, s.y, s.z]} rotation={[0, windAngle, 0]}>
          <boxGeometry args={[0.04, 0.04, s.len]} />
          <meshBasicMaterial color="#38bdf8" transparent opacity={0.42} depthWrite={false} />
        </mesh>
      ))}
    </group>
  );
}

// ---------------------------------------------------------------------------
// Smoothly Damped Camera Controller (Chase 3D | Perception JEPA | Orbital)
// ---------------------------------------------------------------------------

function CameraRig({
  cameraMode,
  smoothPoseRef,
  targetRef,
}: {
  cameraMode: CameraMode;
  smoothPoseRef: React.MutableRefObject<{
    x: number;
    y: number;
    z: number;
    yaw: number;
    pitch: number;
    roll: number;
  }>;
  targetRef: React.MutableRefObject<Vec3>;
}) {
  const { camera } = useThree();
  const controlsRef = useRef<ComponentRef<typeof OrbitControls> | null>(null);
  const lookTargetRef = useRef(new THREE.Vector3(-3.0, 4.4, 2.8));
  const desiredPosRef = useRef(new THREE.Vector3());
  const desiredLookRef = useRef(new THREE.Vector3());
  const prevModeRef = useRef<CameraMode>(cameraMode);
  const initializedRef = useRef<boolean>(false);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);
    const pose = smoothPoseRef.current;
    const tgt = targetRef.current;

    if (prevModeRef.current !== cameraMode) {
      if (cameraMode === 'orbital') {
        camera.position.set(22, 18.5, 22);
        if (controlsRef.current) {
          controlsRef.current.target.set(0, 2.2, 0);
          controlsRef.current.update();
        }
      }
      prevModeRef.current = cameraMode;
    }

    if (cameraMode === 'orbital') {
      controlsRef.current?.update();
      return;
    }

    if (cameraMode === 'chase') {
      // Behind drone along direction away from target so both drone + emerald arc + target sit in frame
      const dx = tgt.x - pose.x;
      const dz = tgt.z - pose.z;
      const dLen = Math.hypot(dx, dz);
      const backX = dLen > 1.2 ? -dx / dLen : -Math.sin(pose.yaw);
      const backZ = dLen > 1.2 ? -dz / dLen : -Math.cos(pose.yaw);

      desiredPosRef.current.set(
        pose.x + backX * 8.6,
        Math.max(4.4, pose.y + 3.9),
        pose.z + backZ * 8.6,
      );
      desiredLookRef.current.set(
        pose.x * 0.62 + tgt.x * 0.38,
        pose.y * 0.65 + tgt.y * 0.35,
        pose.z * 0.62 + tgt.z * 0.38,
      );
    } else {
      // perception: elevated tactical X-ray angle framing the whole active corridor + MPC arcs
      const midX = (pose.x + tgt.x) * 0.42;
      const midZ = (pose.z + tgt.z) * 0.42;
      desiredPosRef.current.set(midX + 13.5, 16.5, midZ + 14.5);
      desiredLookRef.current.set(midX, Math.max(2.0, (pose.y + tgt.y) * 0.45), midZ);
    }

    if (!initializedRef.current) {
      camera.position.copy(desiredPosRef.current);
      lookTargetRef.current.copy(desiredLookRef.current);
      initializedRef.current = true;
    } else {
      const posLerp = Math.min(1, dt * 3.8);
      const lookLerp = Math.min(1, dt * 5.0);
      camera.position.lerp(desiredPosRef.current, posLerp);
      lookTargetRef.current.lerp(desiredLookRef.current, lookLerp);
    }
    camera.lookAt(lookTargetRef.current);
  });

  if (cameraMode === 'orbital') {
    return (
      <OrbitControls
        ref={controlsRef}
        makeDefault
        enableDamping
        dampingFactor={0.08}
        maxPolarAngle={Math.PI * 0.47}
        minPolarAngle={0.18}
        minDistance={8}
        maxDistance={46}
      />
    );
  }

  return null;
}

// ---------------------------------------------------------------------------
// Main Exported 3D Canvas Component
// ---------------------------------------------------------------------------

export function DroneArena3D({
  snapshot,
  plannedArc,
  rejectedArcs,
  cameraMode,
  onArenaClick,
  onSelectPoi,
}: DroneArena3DProps) {
  const perceptionMode = cameraMode === 'perception';
  const [hoverPoint, setHoverPoint] = useState<{ x: number; z: number } | null>(null);

  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;

  const targetRef = useRef<Vec3>({
    x: snapshot.target.x,
    y: snapshot.target.y,
    z: snapshot.target.z,
  });
  targetRef.current = {
    x: snapshot.target.x,
    y: snapshot.target.y,
    z: snapshot.target.z,
  };

  const smoothPoseRef = useRef({
    x: snapshot.drone.x,
    y: snapshot.drone.y,
    z: snapshot.drone.z,
    yaw: snapshot.drone.yaw,
    pitch: snapshot.drone.pitch,
    roll: snapshot.drone.roll,
  });

  const handleFloorClick = (x: number, z: number) => {
    const nextY = Math.max(2.6, Math.min(8.5, snapshot.target.y));
    onArenaClick(x, nextY, z);
  };

  const activePoiId = snapshot.target.poiId;

  return (
    <div className="arena-canvas-wrap" aria-label="Arène 3D de vol autonome JEPA">
      <Canvas
        shadows
        dpr={[1, 2]}
        camera={{ position: [-16.8, 7.6, 15.8], fov: 46, near: 0.1, far: 220 }}
        gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.12 }}
      >
        <color attach="background" args={[perceptionMode ? '#030812' : '#060b18']} />
        <fog attach="fog" args={[perceptionMode ? '#030812' : '#060b18', 28, 78]} />

        {/* Cinematic Lighting Rig */}
        <hemisphereLight args={['#93c5fd', '#0f172a', perceptionMode ? 0.45 : 0.72]} />
        <directionalLight
          position={[18, 28, 16]}
          intensity={perceptionMode ? 1.05 : 1.7}
          color="#e0f2fe"
          castShadow
          shadow-mapSize-width={1024}
          shadow-mapSize-height={1024}
          shadow-camera-left={-22}
          shadow-camera-right={22}
          shadow-camera-top={22}
          shadow-camera-bottom={-22}
        />
        <directionalLight position={[-18, 12, -16]} intensity={0.85} color="#818cf8" />
        <pointLight
          position={[snapshot.target.x, snapshot.target.y + 1, snapshot.target.z]}
          intensity={perceptionMode ? 6 : 4}
          distance={12}
          color="#34d399"
        />

        <SkyMotes />

        <TacticalFloor
          perceptionMode={perceptionMode}
          onFloorClick={handleFloorClick}
          onFloorHover={(x, z) => setHoverPoint({ x, z })}
          onFloorLeave={() => setHoverPoint(null)}
        />

        {/* Hover reticle for click-to-fly */}
        {hoverPoint && (
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[hoverPoint.x, 0.065, hoverPoint.z]}>
            <ringGeometry args={[0.55, 0.75, 24]} />
            <meshBasicMaterial color="#34d399" transparent opacity={0.55} depthWrite={false} />
          </mesh>
        )}

        {/* 4 Iconic Procedural Offshore / Skyline Landmarks */}
        {DRONE_POIS.map((poi) => {
          const isTarget = activePoiId === poi.id;
          const handleSelect = () => onSelectPoi(poi.id);
          if (poi.id === 'helipad') {
            return <HelipadAlpha key={poi.id} poi={poi} isTarget={isTarget} onSelect={handleSelect} />;
          }
          if (poi.id === 'tower') {
            return <RadioTower key={poi.id} poi={poi} isTarget={isTarget} onSelect={handleSelect} />;
          }
          if (poi.id === 'turbine') {
            return (
              <OffshoreTurbine
                key={poi.id}
                poi={poi}
                isTarget={isTarget}
                windEnabled={snapshot.wind.enabled}
                onSelect={handleSelect}
              />
            );
          }
          return <CargoDeck key={poi.id} poi={poi} isTarget={isTarget} onSelect={handleSelect} />;
        })}

        {/* Active 3D Target Beacon */}
        <TargetBeacon target={snapshot.target} />

        {/* Live 3D Hazards (Storm Spheres & Intruder Drone) */}
        {snapshot.hazards
          .filter((h) => h.active)
          .map((h) =>
            h.kind === 'storm' ? (
              <StormSphere key={h.id} hazard={h} perceptionMode={perceptionMode} />
            ) : (
              <IntruderDrone key={h.id} hazard={h} perceptionMode={perceptionMode} />
            ),
          )}

        {/* Animated Crosswind Ribbons */}
        <WindStreaks wind={snapshot.wind} />

        {/* JEPA Latent MPC Planned Ribbon & Rejected Hazard Arcs */}
        <JepaTrajectoryArcs
          plannedArc={plannedArc}
          rejectedArcs={rejectedArcs}
          perceptionMode={perceptionMode}
        />

        {/* Hero Carbon Quadcopter */}
        <QuadcopterHero
          snapshotRef={snapshotRef}
          perceptionMode={perceptionMode}
          smoothPoseRef={smoothPoseRef}
        />

        <CameraRig
          cameraMode={cameraMode}
          smoothPoseRef={smoothPoseRef}
          targetRef={targetRef}
        />
      </Canvas>
    </div>
  );
}
