/// <reference types="vite/client" />
import { Suspense, useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import * as THREE from 'three';

const SEDAN_MODEL_URL = `${import.meta.env.BASE_URL}models/sedan-sports.glb`;
useGLTF.preload(SEDAN_MODEL_URL);

const CAR_LENGTH = 4.5;
const CAR_WIDTH = 1.9;
const CAR_HEIGHT = 1.45;

/** Realistic urban fleet palette used when tinting NPC sedans. */
const FLEET_PALETTE = [
  '#1d4ed8', // deep blue
  '#334155', // graphite
  '#e2e8f0', // pearl
  '#881337', // burgundy
  '#eab308', // taxi yellow
  '#047857', // emerald
] as const;

function resolveFleetColor(color?: string): string {
  if (color && color.trim().length > 0) return color;
  return FLEET_PALETTE[0];
}

/**
 * Clones `sedan-sports.glb`, normalizes it to ~4.5m x 1.9m x 1.45m resting at y=0,
 * and applies independent metallic EV or holographic perception materials.
 */
function useClonedSedan(
  bodyColor: string,
  isPerception: boolean,
  isEgo: boolean,
): {
  object: THREE.Group;
  frontWheels: THREE.Object3D[];
  rearWheels: THREE.Object3D[];
} {
  const { scene } = useGLTF(SEDAN_MODEL_URL);

  const result = useMemo(() => {
    const copy = scene.clone(true);
    const box = new THREE.Box3().setFromObject(copy);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());

    // GLB native axes: X = width, Y = height, Z = length (facing +Z).
    const sx = size.x > 0 ? CAR_WIDTH / size.x : 1;
    const sy = size.y > 0 ? CAR_HEIGHT / size.y : 1;
    const sz = size.z > 0 ? CAR_LENGTH / size.z : 1;

    copy.scale.set(sx, sy, sz);
    copy.position.set(-center.x * sx, -box.min.y * sy, -center.z * sz);

    const ownedMaterials: THREE.Material[] = [];
    const frontWheels: THREE.Object3D[] = [];
    const rearWheels: THREE.Object3D[] = [];

    const bodyMat = isPerception
      ? new THREE.MeshStandardMaterial({
          color: isEgo ? '#67e8f9' : '#38bdf8',
          emissive: isEgo ? '#0891b2' : '#0f172a',
          emissiveIntensity: isEgo ? 0.55 : 0.35,
          roughness: 0.25,
          metalness: 0.3,
          transparent: true,
          opacity: isEgo ? 0.62 : 0.48,
        })
      : new THREE.MeshStandardMaterial({
          color: bodyColor,
          roughness: isEgo ? 0.2 : 0.3,
          metalness: isEgo ? 0.64 : 0.44,
        });
    ownedMaterials.push(bodyMat);

    const wheelPerceptionMat = isPerception
      ? new THREE.MeshStandardMaterial({
          color: '#0e7490',
          roughness: 0.5,
          metalness: 0.2,
          transparent: true,
          opacity: 0.55,
        })
      : null;
    if (wheelPerceptionMat) ownedMaterials.push(wheelPerceptionMat);

    copy.traverse((node) => {
      const lower = node.name.toLowerCase();
      if (lower.includes('wheel-front')) {
        frontWheels.push(node);
      } else if (lower.includes('wheel-back')) {
        rearWheels.push(node);
      }

      if (node instanceof THREE.Mesh) {
        const isWheel =
          lower.includes('wheel') ||
          (node.parent !== null && node.parent.name.toLowerCase().includes('wheel'));

        node.castShadow = !isPerception;
        node.receiveShadow = true;

        if (isWheel) {
          if (wheelPerceptionMat) {
            node.material = wheelPerceptionMat;
          } else if (Array.isArray(node.material)) {
            const cloned = node.material.map((m) => m.clone());
            ownedMaterials.push(...cloned);
            node.material = cloned;
          } else if (node.material) {
            const cloned = node.material.clone();
            ownedMaterials.push(cloned);
            node.material = cloned;
          }
        } else {
          node.material = bodyMat;
        }
      }
    });

    return { object: copy, frontWheels, rearWheels, ownedMaterials };
  }, [scene, bodyColor, isPerception, isEgo]);

  useEffect(() => {
    return () => {
      for (const mat of result.ownedMaterials) {
        mat.dispose();
      }
    };
  }, [result]);

  return {
    object: result.object,
    frontWheels: result.frontWheels,
    rearWheels: result.rearWheels,
  };
}

/**
 * Sculpted multi-part EV fallback rendered inside `<Suspense>` while the GLB streams,
 * preventing any empty frame flash. Oriented facing +X.
 */
function SculptedEvFallback({
  color,
  isPerception,
}: {
  color: string;
  isPerception: boolean;
}) {
  const bodyColor = isPerception ? '#38bdf8' : color;
  const wheelPositions: Array<[number, number, number]> = [
    [1.36, 0.34, 0.88],
    [1.36, 0.34, -0.88],
    [-1.36, 0.34, 0.88],
    [-1.36, 0.34, -0.88],
  ];

  return (
    <group>
      {/* Lower sculpted chassis */}
      <mesh position={[0, 0.52, 0]} castShadow={!isPerception} receiveShadow>
        <boxGeometry args={[4.42, 0.62, 1.86]} />
        <meshStandardMaterial
          color={bodyColor}
          roughness={0.24}
          metalness={0.55}
          transparent={isPerception}
          opacity={isPerception ? 0.55 : 1}
        />
      </mesh>
      {/* Rounded front nose bevel */}
      <mesh position={[2.1, 0.46, 0]} castShadow={!isPerception}>
        <boxGeometry args={[0.36, 0.44, 1.74]} />
        <meshStandardMaterial
          color={bodyColor}
          roughness={0.24}
          metalness={0.55}
          transparent={isPerception}
          opacity={isPerception ? 0.55 : 1}
        />
      </mesh>
      {/* Sloped fastback cabin */}
      <mesh position={[-0.18, 1.04, 0]} castShadow={!isPerception}>
        <boxGeometry args={[2.38, 0.52, 1.56]} />
        <meshStandardMaterial
          color={isPerception ? '#0c4a6e' : '#0f172a'}
          roughness={0.16}
          metalness={0.75}
          transparent={isPerception}
          opacity={isPerception ? 0.6 : 0.94}
        />
      </mesh>
      {/* 4 spoked wheels */}
      {wheelPositions.map(([wx, wy, wz], idx) => (
        <group key={idx} position={[wx, wy, wz]}>
          <mesh rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.34, 0.34, 0.24, 16]} />
            <meshStandardMaterial color="#0f172a" roughness={0.75} />
          </mesh>
          <mesh rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.2, 0.2, 0.26, 10]} />
            <meshStandardMaterial color="#cbd5e1" metalness={0.8} roughness={0.25} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

/**
 * Panoramic dark-tinted glass greenhouse accents fitted to the normalized 4.5m sedan
 * so windshields and roof glass read cleanly against metallic paint.
 */
function SedanGlassOverlay({ isPerception }: { isPerception: boolean }) {
  return (
    <group>
      {/* Front sloped windshield */}
      <mesh position={[0.72, 1.12, 0]} rotation={[0, 0, -0.58]}>
        <boxGeometry args={[0.96, 0.04, 1.46]} />
        <meshStandardMaterial
          color={isPerception ? '#082f49' : '#0b1220'}
          roughness={0.12}
          metalness={0.85}
          transparent
          opacity={isPerception ? 0.55 : 0.88}
        />
      </mesh>
      {/* Panoramic roof glass */}
      <mesh position={[-0.22, 1.38, 0]}>
        <boxGeometry args={[1.45, 0.04, 1.38]} />
        <meshStandardMaterial
          color={isPerception ? '#082f49' : '#0b1220'}
          roughness={0.12}
          metalness={0.85}
          transparent
          opacity={isPerception ? 0.5 : 0.86}
        />
      </mesh>
      {/* Rear fastback glass */}
      <mesh position={[-1.22, 1.14, 0]} rotation={[0, 0, 0.48]}>
        <boxGeometry args={[0.92, 0.04, 1.42]} />
        <meshStandardMaterial
          color={isPerception ? '#082f49' : '#0b1220'}
          roughness={0.12}
          metalness={0.85}
          transparent
          opacity={isPerception ? 0.5 : 0.86}
        />
      </mesh>
    </group>
  );
}

function EgoSedanModel({
  steering,
  speed,
  isPerception,
}: {
  steering: number;
  speed: number;
  isPerception: boolean;
}) {
  const { object, frontWheels, rearWheels } = useClonedSedan('#f1f5f9', isPerception, true);
  const wheelSpinRef = useRef(0);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);
    wheelSpinRef.current += (speed * dt) / 0.34;
    const steerClamped = Math.max(-0.48, Math.min(0.48, steering));

    for (const w of frontWheels) {
      w.rotation.y = steerClamped;
      w.rotation.x = wheelSpinRef.current;
    }
    for (const w of rearWheels) {
      w.rotation.x = wheelSpinRef.current;
    }
  });

  // Rotate GLB +Z forward axis by +PI/2 around Y so it faces +X.
  return (
    <group rotation={[0, Math.PI / 2, 0]}>
      <primitive object={object} />
    </group>
  );
}

function NpcSedanModel({
  color,
  isPerception,
}: {
  color: string;
  isPerception: boolean;
}) {
  const { object } = useClonedSedan(color, isPerception, false);
  return (
    <group rotation={[0, Math.PI / 2, 0]}>
      <primitive object={object} />
    </group>
  );
}

// ---------------------------------------------------------------------------
// Exported Components
// ---------------------------------------------------------------------------

export interface EgoXpengCar3DProps {
  /** World X coordinate (East +). */
  x: number;
  /** World Z coordinate (North +; internally mapped to Three.js -z). */
  z: number;
  /** Heading in radians (0 = +X, applied as rotation.y = heading). */
  heading: number;
  /** Front wheel steering angle in radians (positive = left). */
  steering: number;
  /** Signed longitudinal speed in m/s. */
  speed: number;
  gear: 'D' | 'R' | 'P';
  isBraking: boolean;
  isPerception: boolean;
}

/**
 * XPeng-inspired pearl silver-white autonomous EV sedan with full-width cyan-white
 * front LED lightbar, dynamic brake/reverse rear LED bar, spinning roof LiDAR pod,
 * and holographic perception overlays.
 */
export function EgoXpengCar3D({
  heading,
  x,
  z,
  steering,
  speed,
  gear,
  isBraking,
  isPerception,
}: EgoXpengCar3DProps) {
  const lidarRingRef = useRef<THREE.Mesh>(null);
  const pulseRingRef = useRef<THREE.Mesh>(null);

  useFrame(({ clock }, delta) => {
    const dt = Math.min(delta, 0.05);
    if (lidarRingRef.current) {
      lidarRingRef.current.rotation.y += dt * 7.5;
    }
    if (pulseRingRef.current && isPerception) {
      const t = (clock.getElapsedTime() * 0.9) % 1;
      const s = 1 + t * 2.8;
      pulseRingRef.current.scale.set(s, s, 1);
      const mat = pulseRingRef.current.material as THREE.MeshBasicMaterial;
      mat.opacity = (1 - t) * 0.55;
    }
  });

  const isReversing = gear === 'R';
  const tailColor = isBraking ? '#ff1e1e' : '#dc2626';
  const tailEmissiveIntensity = isBraking ? 2.4 : 1.05;

  return (
    <group position={[x, 0, -z]} rotation={[0, heading, 0]}>
      <Suspense fallback={<SculptedEvFallback color="#f1f5f9" isPerception={isPerception} />}>
        <EgoSedanModel steering={steering} speed={speed} isPerception={isPerception} />
      </Suspense>

      <SedanGlassOverlay isPerception={isPerception} />

      {/* Signature XPeng full-width cyan-white front LED lightbar */}
      <mesh position={[2.24, 0.58, 0]}>
        <boxGeometry args={[0.06, 0.09, 1.66]} />
        <meshStandardMaterial
          color="#ecfeff"
          emissive="#22d3ee"
          emissiveIntensity={isPerception ? 2.2 : 1.6}
          toneMapped={false}
        />
      </mesh>
      {/* Outer DRL corner blades */}
      <mesh position={[2.22, 0.58, 0.82]} rotation={[0, -0.35, 0]}>
        <boxGeometry args={[0.14, 0.1, 0.08]} />
        <meshBasicMaterial color="#67e8f9" />
      </mesh>
      <mesh position={[2.22, 0.58, -0.82]} rotation={[0, 0.35, 0]}>
        <boxGeometry args={[0.14, 0.1, 0.08]} />
        <meshBasicMaterial color="#67e8f9" />
      </mesh>

      {/* Full-width red rear LED taillight / brake bar */}
      <mesh position={[-2.24, 0.65, 0]}>
        <boxGeometry args={[0.06, 0.11, 1.68]} />
        <meshStandardMaterial
          color={tailColor}
          emissive={tailColor}
          emissiveIntensity={tailEmissiveIntensity}
          toneMapped={false}
        />
      </mesh>

      {/* Crisp white reverse lamps when gear === 'R' */}
      {isReversing && (
        <>
          <mesh position={[-2.25, 0.5, -0.48]}>
            <boxGeometry args={[0.06, 0.09, 0.32]} />
            <meshStandardMaterial
              color="#ffffff"
              emissive="#f8fafc"
              emissiveIntensity={2.4}
              toneMapped={false}
            />
          </mesh>
          <mesh position={[-2.25, 0.5, 0.48]}>
            <boxGeometry args={[0.06, 0.09, 0.32]} />
            <meshStandardMaterial
              color="#ffffff"
              emissive="#f8fafc"
              emissiveIntensity={2.4}
              toneMapped={false}
            />
          </mesh>
        </>
      )}

      {/* Roof-mounted aerodynamic LiDAR sensor pod */}
      <group position={[0.22, 1.46, 0]}>
        {/* Aerodynamic base fairing */}
        <mesh position={[-0.08, 0.04, 0]}>
          <boxGeometry args={[0.62, 0.09, 0.42]} />
          <meshStandardMaterial color="#0f172a" roughness={0.28} metalness={0.72} />
        </mesh>
        {/* Cylindrical LiDAR turret */}
        <mesh position={[0.04, 0.14, 0]}>
          <cylinderGeometry args={[0.14, 0.17, 0.14, 18]} />
          <meshStandardMaterial color="#1e293b" roughness={0.22} metalness={0.8} />
        </mesh>
        {/* Spinning cyan laser ring */}
        <mesh ref={lidarRingRef} position={[0.04, 0.15, 0]}>
          <cylinderGeometry args={[0.155, 0.155, 0.045, 20, 1, true]} />
          <meshStandardMaterial
            color="#22d3ee"
            emissive="#06b6d4"
            emissiveIntensity={1.8}
            side={THREE.DoubleSide}
            toneMapped={false}
          />
        </mesh>
        {/* Top cap */}
        <mesh position={[0.04, 0.22, 0]}>
          <cylinderGeometry args={[0.13, 0.14, 0.025, 18]} />
          <meshStandardMaterial color="#e2e8f0" roughness={0.25} metalness={0.6} />
        </mesh>
      </group>

      {/* Perception Mode: subtle cyan wireframe bounding box + pulsing ground LiDAR ring */}
      {isPerception && (
        <>
          <mesh position={[0, 0.84, 0]}>
            <boxGeometry args={[4.85, 1.72, 2.24]} />
            <meshBasicMaterial color="#22d3ee" wireframe transparent opacity={0.45} />
          </mesh>
          <mesh
            ref={pulseRingRef}
            position={[0, 0.07, 0]}
            rotation={[-Math.PI / 2, 0, 0]}
          >
            <ringGeometry args={[2.1, 2.28, 40]} />
            <meshBasicMaterial
              color="#22d3ee"
              transparent
              opacity={0.45}
              side={THREE.DoubleSide}
              depthWrite={false}
            />
          </mesh>
        </>
      )}
    </group>
  );
}

/**
 * Detailed construction roadblock: orange/white striped Jersey barriers + warning beacon
 * cones with a flashing amber strobe light.
 */
function RoadblockAssembly({
  isPerception,
  length = 3.2,
  width = 2.6,
}: {
  isPerception: boolean;
  length?: number;
  width?: number;
}) {
  const beaconMatRef = useRef<THREE.MeshStandardMaterial>(null);

  useFrame(({ clock }) => {
    if (beaconMatRef.current) {
      const flash = Math.sin(clock.getElapsedTime() * 8) > 0 ? 2.6 : 0.3;
      beaconMatRef.current.emissiveIntensity = flash;
    }
  });

  const stripeOffsets = [-0.85, -0.42, 0, 0.42, 0.85];
  const conePositions: Array<[number, number]> = [
    [length * 0.42, -width * 0.36],
    [length * 0.42, width * 0.36],
    [-length * 0.42, -width * 0.36],
    [-length * 0.42, width * 0.36],
  ];

  return (
    <group>
      {/* Jersey barrier base */}
      <mesh position={[0, 0.24, 0]} castShadow={!isPerception} receiveShadow>
        <boxGeometry args={[0.72, 0.48, width * 0.88]} />
        <meshStandardMaterial color="#cbd5e1" roughness={0.85} />
      </mesh>
      {/* Upper tapered Jersey barrier wall */}
      <mesh position={[0, 0.68, 0]} castShadow={!isPerception}>
        <boxGeometry args={[0.36, 0.48, width * 0.86]} />
        <meshStandardMaterial color="#ea580c" roughness={0.6} />
      </mesh>
      {/* Reflective orange/white diagonal hazard stripes across top rail */}
      {stripeOffsets.map((sz, idx) => (
        <mesh key={idx} position={[0, 0.96, sz * (width / 2.6)]}>
          <boxGeometry args={[0.38, 0.24, 0.24]} />
          <meshStandardMaterial
            color={idx % 2 === 0 ? '#f97316' : '#f8fafc'}
            emissive={idx % 2 === 0 ? '#ea580c' : '#94a3b8'}
            emissiveIntensity={isPerception ? 0.55 : 0.2}
          />
        </mesh>
      ))}
      {/* Flashing amber warning beacon on top center */}
      <mesh position={[0, 1.18, 0]}>
        <cylinderGeometry args={[0.1, 0.12, 0.18, 12]} />
        <meshStandardMaterial
          ref={beaconMatRef}
          color="#fbbf24"
          emissive="#f59e0b"
          emissiveIntensity={2.0}
          toneMapped={false}
        />
      </mesh>
      {/* 4 Traffic Cones flanking the barrier */}
      {conePositions.map(([cx, cz], idx) => (
        <group key={idx} position={[cx, 0, cz]}>
          <mesh position={[0, 0.04, 0]}>
            <boxGeometry args={[0.36, 0.08, 0.36]} />
            <meshStandardMaterial color="#1e293b" roughness={0.8} />
          </mesh>
          <mesh position={[0, 0.34, 0]} castShadow={!isPerception}>
            <coneGeometry args={[0.15, 0.56, 10]} />
            <meshStandardMaterial color="#f97316" roughness={0.5} />
          </mesh>
          <mesh position={[0, 0.36, 0]}>
            <cylinderGeometry args={[0.075, 0.1, 0.11, 10]} />
            <meshStandardMaterial color="#f8fafc" emissive="#e2e8f0" emissiveIntensity={0.25} />
          </mesh>
        </group>
      ))}

      {isPerception && (
        <mesh position={[0, 0.7, 0]}>
          <boxGeometry args={[length + 0.4, 1.45, width + 0.4]} />
          <meshBasicMaterial color="#fb923c" wireframe />
        </mesh>
      )}
    </group>
  );
}

export interface NpcCar3DProps {
  /** World X coordinate (East +). */
  x: number;
  /** World Z coordinate (North +; internally mapped to Three.js -z). */
  z: number;
  /** Heading in radians (0 = +X, applied as rotation.y = heading). */
  heading: number;
  /** Optional fleet paint hex color. */
  color?: string;
  isPerception: boolean;
  /** When true, renders a striped Jersey barrier + flashing beacon cones roadblock. */
  isRoadblock?: boolean;
  /** Optional braking state for brighter rear brake lights & red perception box. */
  isBraking?: boolean;
  /** Optional override to show/hide perception bounding box (defaults to `isPerception`). */
  showDetectionBox?: boolean;
  /** Optional roadblock footprint length in meters. */
  length?: number;
  /** Optional roadblock footprint width in meters. */
  width?: number;
}

/**
 * NPC traffic vehicle (cloned `sedan-sports.glb` with realistic fleet tinting, headlights,
 * and taillights) or a construction roadblock assembly when `isRoadblock` is true.
 */
export function NpcCar3D({
  x,
  z,
  heading,
  color,
  isPerception,
  isRoadblock = false,
  isBraking = false,
  showDetectionBox,
  length,
  width,
}: NpcCar3DProps) {
  if (isRoadblock) {
    return (
      <group position={[x, 0, -z]} rotation={[0, heading, 0]}>
        <RoadblockAssembly isPerception={isPerception} length={length} width={width} />
      </group>
    );
  }

  const paintColor = resolveFleetColor(color);
  const renderBox = showDetectionBox ?? isPerception;

  return (
    <group position={[x, 0, -z]} rotation={[0, heading, 0]}>
      <Suspense fallback={<SculptedEvFallback color={paintColor} isPerception={isPerception} />}>
        <NpcSedanModel color={paintColor} isPerception={isPerception} />
      </Suspense>

      <SedanGlassOverlay isPerception={isPerception} />

      {/* Warm white headlights */}
      <mesh position={[2.23, 0.56, -0.58]}>
        <boxGeometry args={[0.06, 0.11, 0.34]} />
        <meshStandardMaterial
          color="#fef9c3"
          emissive="#fde68a"
          emissiveIntensity={isPerception ? 1.0 : 1.3}
        />
      </mesh>
      <mesh position={[2.23, 0.56, 0.58]}>
        <boxGeometry args={[0.06, 0.11, 0.34]} />
        <meshStandardMaterial
          color="#fef9c3"
          emissive="#fde68a"
          emissiveIntensity={isPerception ? 1.0 : 1.3}
        />
      </mesh>

      {/* Red rear taillights (brighter when braking) */}
      <mesh position={[-2.23, 0.62, -0.58]}>
        <boxGeometry args={[0.06, 0.11, 0.38]} />
        <meshStandardMaterial
          color={isBraking ? '#ff1e1e' : '#dc2626'}
          emissive={isBraking ? '#ff2a2a' : '#b91c1c'}
          emissiveIntensity={isBraking ? 2.4 : 1.0}
          toneMapped={false}
        />
      </mesh>
      <mesh position={[-2.23, 0.62, 0.58]}>
        <boxGeometry args={[0.06, 0.11, 0.38]} />
        <meshStandardMaterial
          color={isBraking ? '#ff1e1e' : '#dc2626'}
          emissive={isBraking ? '#ff2a2a' : '#b91c1c'}
          emissiveIntensity={isBraking ? 2.4 : 1.0}
          toneMapped={false}
        />
      </mesh>

      {/* Perception wireframe detection box */}
      {renderBox && (
        <mesh position={[0, 0.82, 0]}>
          <boxGeometry args={[4.85, 1.68, 2.22]} />
          <meshBasicMaterial
            color={isBraking ? '#ef4444' : '#38bdf8'}
            wireframe
          />
        </mesh>
      )}
    </group>
  );
}
