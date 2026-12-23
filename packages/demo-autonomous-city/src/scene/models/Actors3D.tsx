import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Pedestrian3D
// ---------------------------------------------------------------------------

export interface Pedestrian3DProps {
  /** World X coordinate (East +). */
  x: number;
  /** World Z coordinate (North +; internally mapped to Three.js -z). */
  z: number;
  /** Walking heading in radians (0 = +X). */
  heading: number;
  /** Walking speed in m/s (drives limb swing frequency & amplitude). */
  speed: number;
  /** Jacket/coat hex color. */
  jacketColor: string;
  isPerception: boolean;
  /** Optional phase offset in radians so pedestrians walk out of sync. */
  phaseOffset?: number;
  /** Optional alert flag (e.g. jaywalking / close hazard) turning perception box red. */
  isAlert?: boolean;
}

/**
 * Articulated multi-part stylized pedestrian with head, hair, torso jacket, trousers,
 * and smoothly animated swinging arms & legs synced to walking speed.
 */
export function Pedestrian3D({
  x,
  z,
  heading,
  speed,
  jacketColor,
  isPerception,
  phaseOffset = 0,
  isAlert = false,
}: Pedestrian3DProps) {
  const bodyRef = useRef<THREE.Group>(null);
  const leftLegRef = useRef<THREE.Group>(null);
  const rightLegRef = useRef<THREE.Group>(null);
  const leftArmRef = useRef<THREE.Group>(null);
  const rightArmRef = useRef<THREE.Group>(null);
  const phaseRef = useRef(phaseOffset);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);
    const absSpeed = Math.abs(speed);
    const freq = absSpeed > 0.05 ? 4.8 + absSpeed * 2.4 : 0;
    phaseRef.current += dt * freq;

    const amp = Math.min(0.65, absSpeed * 0.34);
    const swing = absSpeed > 0.05 ? Math.sin(phaseRef.current) * amp : 0;
    const bob = absSpeed > 0.05 ? Math.abs(Math.cos(phaseRef.current)) * 0.045 : 0;

    if (bodyRef.current) {
      bodyRef.current.position.y = bob;
    }
    // Facing +X: swinging legs/arms forward/back rotates around local Z!
    if (leftLegRef.current) leftLegRef.current.rotation.z = swing;
    if (rightLegRef.current) rightLegRef.current.rotation.z = -swing;
    if (leftArmRef.current) leftArmRef.current.rotation.z = -swing * 0.85;
    if (rightArmRef.current) rightArmRef.current.rotation.z = swing * 0.85;
  });

  const torsoColor = isPerception ? '#38bdf8' : jacketColor;
  const trouserColor = isPerception ? '#1e3a5f' : '#1e293b';
  const skinColor = isPerception ? '#7dd3fc' : '#f5cba7';

  return (
    <group position={[x, 0, -z]} rotation={[0, heading, 0]}>
      <group ref={bodyRef}>
        {/* Left Leg (hip pivot at y=0.76) */}
        <group ref={leftLegRef} position={[0, 0.76, -0.11]}>
          <mesh position={[0, -0.34, 0]} castShadow={!isPerception}>
            <capsuleGeometry args={[0.075, 0.52, 4, 8]} />
            <meshStandardMaterial color={trouserColor} roughness={0.85} />
          </mesh>
          <mesh position={[0.04, -0.68, 0]}>
            <boxGeometry args={[0.2, 0.09, 0.11]} />
            <meshStandardMaterial color="#0f172a" roughness={0.9} />
          </mesh>
        </group>

        {/* Right Leg */}
        <group ref={rightLegRef} position={[0, 0.76, 0.11]}>
          <mesh position={[0, -0.34, 0]} castShadow={!isPerception}>
            <capsuleGeometry args={[0.075, 0.52, 4, 8]} />
            <meshStandardMaterial color={trouserColor} roughness={0.85} />
          </mesh>
          <mesh position={[0.04, -0.68, 0]}>
            <boxGeometry args={[0.2, 0.09, 0.11]} />
            <meshStandardMaterial color="#0f172a" roughness={0.9} />
          </mesh>
        </group>

        {/* Torso Jacket */}
        <mesh position={[0, 1.08, 0]} castShadow={!isPerception}>
          <boxGeometry args={[0.26, 0.58, 0.38]} />
          <meshStandardMaterial
            color={torsoColor}
            roughness={0.7}
            transparent={isPerception}
            opacity={isPerception ? 0.75 : 1}
          />
        </mesh>

        {/* Left Arm (shoulder pivot at y=1.30) */}
        <group ref={leftArmRef} position={[0, 1.3, -0.24]}>
          <mesh position={[0, -0.24, 0]} castShadow={!isPerception}>
            <capsuleGeometry args={[0.055, 0.38, 4, 8]} />
            <meshStandardMaterial color={torsoColor} roughness={0.75} />
          </mesh>
          <mesh position={[0, -0.47, 0]}>
            <sphereGeometry args={[0.055, 8, 8]} />
            <meshStandardMaterial color={skinColor} roughness={0.8} />
          </mesh>
        </group>

        {/* Right Arm */}
        <group ref={rightArmRef} position={[0, 1.3, 0.24]}>
          <mesh position={[0, -0.24, 0]} castShadow={!isPerception}>
            <capsuleGeometry args={[0.055, 0.38, 4, 8]} />
            <meshStandardMaterial color={torsoColor} roughness={0.75} />
          </mesh>
          <mesh position={[0, -0.47, 0]}>
            <sphereGeometry args={[0.055, 8, 8]} />
            <meshStandardMaterial color={skinColor} roughness={0.8} />
          </mesh>
        </group>

        {/* Head */}
        <mesh position={[0, 1.54, 0]} castShadow={!isPerception}>
          <sphereGeometry args={[0.145, 12, 12]} />
          <meshStandardMaterial color={skinColor} roughness={0.75} />
        </mesh>

        {/* Hair cap */}
        <mesh position={[-0.02, 1.6, 0]}>
          <sphereGeometry args={[0.15, 10, 10, 0, Math.PI * 2, 0, Math.PI * 0.58]} />
          <meshStandardMaterial color={isPerception ? '#0c4a6e' : '#292524'} roughness={0.9} />
        </mesh>
      </group>

      {/* Perception Mode: crisp amber (or red alert) wireframe detection box */}
      {isPerception && (
        <mesh position={[0, 0.92, 0]}>
          <boxGeometry args={[0.88, 1.86, 0.88]} />
          <meshBasicMaterial color={isAlert ? '#ef4444' : '#f59e0b'} wireframe />
        </mesh>
      )}
    </group>
  );
}

// ---------------------------------------------------------------------------
// Cyclist3D
// ---------------------------------------------------------------------------

export interface Cyclist3DProps {
  /** World X coordinate (East +). */
  x: number;
  /** World Z coordinate (North +; internally mapped to Three.js -z). */
  z: number;
  /** Heading in radians (0 = +X). */
  heading: number;
  /** Cycling speed in m/s (spins wheels & pedals). */
  speed: number;
  /** Bicycle frame hex color. */
  frameColor: string;
  isPerception: boolean;
  /** Optional alert flag turning perception box red when close. */
  isAlert?: boolean;
}

/**
 * Detailed 3D bicycle (diamond frame tubes, spinning spoked front/rear wheels, handlebars,
 * saddle, glowing red rear LED) with a leaning helmeted cyclist and pedaling legs.
 */
export function Cyclist3D({
  x,
  z,
  heading,
  speed,
  frameColor,
  isPerception,
  isAlert = false,
}: Cyclist3DProps) {
  const frontWheelRef = useRef<THREE.Group>(null);
  const rearWheelRef = useRef<THREE.Group>(null);
  const leftLegRef = useRef<THREE.Group>(null);
  const rightLegRef = useRef<THREE.Group>(null);
  const phaseRef = useRef(0);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);
    const spinDelta = (speed * dt) / 0.34;
    phaseRef.current += dt * Math.max(0, Math.abs(speed) * 2.2);

    // Facing +X: wheels roll around local Z axis (negative Z rotation rolls forward toward +X).
    if (frontWheelRef.current) frontWheelRef.current.rotation.z -= spinDelta;
    if (rearWheelRef.current) rearWheelRef.current.rotation.z -= spinDelta;

    const pedalSwing = Math.sin(phaseRef.current) * 0.45;
    if (leftLegRef.current) leftLegRef.current.rotation.z = pedalSwing;
    if (rightLegRef.current) rightLegRef.current.rotation.z = -pedalSwing;
  });

  const bikePaint = isPerception ? '#38bdf8' : frameColor;
  const jerseyColor = isPerception ? '#7dd3fc' : '#0ea5e9';

  const renderWheel = (ref: React.RefObject<THREE.Group | null>, wx: number) => (
    <group ref={ref} position={[wx, 0.35, 0]}>
      {/* Tire */}
      <mesh>
        <torusGeometry args={[0.33, 0.036, 8, 20]} />
        <meshStandardMaterial color="#0f172a" roughness={0.85} />
      </mesh>
      {/* Inner rim */}
      <mesh>
        <torusGeometry args={[0.29, 0.015, 6, 20]} />
        <meshStandardMaterial color="#cbd5e1" metalness={0.75} roughness={0.25} />
      </mesh>
      {/* Crossed spokes */}
      {[0, Math.PI / 4, Math.PI / 2, (3 * Math.PI) / 4].map((angle, idx) => (
        <mesh key={idx} rotation={[0, 0, angle]}>
          <boxGeometry args={[0.58, 0.012, 0.012]} />
          <meshStandardMaterial color="#94a3b8" metalness={0.6} roughness={0.35} />
        </mesh>
      ))}
      {/* Hub */}
      <mesh rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.04, 0.04, 0.09, 10]} />
        <meshStandardMaterial color="#475569" metalness={0.7} />
      </mesh>
    </group>
  );

  return (
    <group position={[x, 0, -z]} rotation={[0, heading, 0]}>
      {/* Front & Rear Spoked Wheels */}
      {renderWheel(frontWheelRef, 0.56)}
      {renderWheel(rearWheelRef, -0.56)}

      {/* Diamond Frame Tubes */}
      {/* Top tube */}
      <mesh position={[0.03, 0.78, 0]} rotation={[0, 0, 0.08]}>
        <cylinderGeometry args={[0.022, 0.022, 0.64, 8]} />
        <meshStandardMaterial color={bikePaint} metalness={0.5} roughness={0.35} />
      </mesh>
      {/* Down tube */}
      <mesh position={[0.16, 0.54, 0]} rotation={[0, 0, 0.84]}>
        <cylinderGeometry args={[0.024, 0.024, 0.68, 8]} />
        <meshStandardMaterial color={bikePaint} metalness={0.5} roughness={0.35} />
      </mesh>
      {/* Seat tube */}
      <mesh position={[-0.18, 0.62, 0]} rotation={[0, 0, -0.22]}>
        <cylinderGeometry args={[0.022, 0.022, 0.64, 8]} />
        <meshStandardMaterial color={bikePaint} metalness={0.5} roughness={0.35} />
      </mesh>
      {/* Rear stays */}
      <mesh position={[-0.39, 0.55, 0]} rotation={[0, 0, -0.68]}>
        <cylinderGeometry args={[0.016, 0.016, 0.56, 8]} />
        <meshStandardMaterial color={bikePaint} metalness={0.5} roughness={0.35} />
      </mesh>
      {/* Front fork */}
      <mesh position={[0.45, 0.62, 0]} rotation={[0, 0, -0.28]}>
        <cylinderGeometry args={[0.022, 0.018, 0.62, 8]} />
        <meshStandardMaterial color={bikePaint} metalness={0.5} roughness={0.35} />
      </mesh>

      {/* Handlebars */}
      <mesh position={[0.38, 0.92, 0]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.018, 0.018, 0.52, 8]} />
        <meshStandardMaterial color="#1e293b" roughness={0.5} metalness={0.4} />
      </mesh>

      {/* Saddle */}
      <mesh position={[-0.24, 0.94, 0]}>
        <boxGeometry args={[0.24, 0.06, 0.13]} />
        <meshStandardMaterial color="#0f172a" roughness={0.8} />
      </mesh>

      {/* Glowing red rear safety LED */}
      <mesh position={[-0.36, 0.84, 0]}>
        <sphereGeometry args={[0.04, 8, 8]} />
        <meshStandardMaterial
          color="#ef4444"
          emissive="#ff2a2a"
          emissiveIntensity={2.2}
          toneMapped={false}
        />
      </mesh>

      {/* Leaning Cyclist Rider */}
      <group position={[-0.18, 0.96, 0]}>
        {/* Leaning torso */}
        <mesh position={[0.16, 0.24, 0]} rotation={[0, 0, -0.52]} castShadow={!isPerception}>
          <boxGeometry args={[0.24, 0.52, 0.34]} />
          <meshStandardMaterial
            color={jerseyColor}
            roughness={0.65}
            transparent={isPerception}
            opacity={isPerception ? 0.78 : 1}
          />
        </mesh>

        {/* Arms reaching to handlebars */}
        <mesh position={[0.36, 0.14, -0.18]} rotation={[0, 0, 0.78]}>
          <capsuleGeometry args={[0.045, 0.38, 4, 8]} />
          <meshStandardMaterial color={jerseyColor} roughness={0.7} />
        </mesh>
        <mesh position={[0.36, 0.14, 0.18]} rotation={[0, 0, 0.78]}>
          <capsuleGeometry args={[0.045, 0.38, 4, 8]} />
          <meshStandardMaterial color={jerseyColor} roughness={0.7} />
        </mesh>

        {/* Pedaling Legs */}
        <group ref={leftLegRef} position={[0.02, -0.04, -0.11]}>
          <mesh position={[0.06, -0.24, 0]} rotation={[0, 0, 0.22]}>
            <capsuleGeometry args={[0.065, 0.42, 4, 8]} />
            <meshStandardMaterial color="#1e293b" roughness={0.85} />
          </mesh>
        </group>
        <group ref={rightLegRef} position={[0.02, -0.04, 0.11]}>
          <mesh position={[0.06, -0.24, 0]} rotation={[0, 0, -0.22]}>
            <capsuleGeometry args={[0.065, 0.42, 4, 8]} />
            <meshStandardMaterial color="#1e293b" roughness={0.85} />
          </mesh>
        </group>

        {/* Head + Aero Cycling Helmet */}
        <mesh position={[0.34, 0.52, 0]}>
          <sphereGeometry args={[0.13, 10, 10]} />
          <meshStandardMaterial color={isPerception ? '#7dd3fc' : '#f5cba7'} roughness={0.75} />
        </mesh>
        <mesh position={[0.34, 0.59, 0]} scale={[1.2, 0.72, 1.05]}>
          <sphereGeometry args={[0.145, 10, 10, 0, Math.PI * 2, 0, Math.PI * 0.6]} />
          <meshStandardMaterial
            color={isPerception ? '#38bdf8' : '#f8fafc'}
            roughness={0.3}
            metalness={0.25}
          />
        </mesh>
      </group>

      {/* Perception Mode: crisp amber (or red alert) wireframe detection box */}
      {isPerception && (
        <mesh position={[0, 0.92, 0]}>
          <boxGeometry args={[2.0, 1.82, 0.96]} />
          <meshBasicMaterial color={isAlert ? '#ef4444' : '#f59e0b'} wireframe />
        </mesh>
      )}
    </group>
  );
}

// ---------------------------------------------------------------------------
// TrafficLight3D
// ---------------------------------------------------------------------------

export interface TrafficLight3DProps {
  /** World X coordinate of the intersection center (East +). */
  x: number;
  /** World Z coordinate of the intersection center (North +; mapped to Three.js -z). */
  z: number;
  /** Current signal phase. */
  phase: 'green' | 'amber' | 'red';
  isPerception: boolean;
}

/**
 * Cantilevered dark-steel L-shaped traffic signal pole positioned on the intersection
 * corner with a hooded 3-lens signal head, emissive lenses, and a soft glow halo on the
 * active lens.
 */
export function TrafficLight3D({ x, z, phase, isPerception }: TrafficLight3DProps) {
  const isRed = phase === 'red';
  const isAmber = phase === 'amber';
  const isGreen = phase === 'green';

  const activeColor = isRed ? '#ef4444' : isAmber ? '#f59e0b' : '#22c55e';
  const activeY = isRed ? 0.42 : isAmber ? 0 : -0.42;

  return (
    <group position={[x + 4.6, 0, -(z + 4.6)]}>
      {/* Concrete plinth base */}
      <mesh position={[0, 0.22, 0]} castShadow={!isPerception} receiveShadow>
        <cylinderGeometry args={[0.26, 0.32, 0.44, 10]} />
        <meshStandardMaterial color="#64748b" roughness={0.88} />
      </mesh>

      {/* Vertical dark-steel mast */}
      <mesh position={[0, 3.05, 0]} castShadow={!isPerception}>
        <cylinderGeometry args={[0.11, 0.16, 5.7, 10]} />
        <meshStandardMaterial color="#1e293b" metalness={0.68} roughness={0.35} />
      </mesh>

      {/* Cantilevered horizontal L-arm reaching over the roadway */}
      <mesh position={[-1.45, 5.78, 0]} rotation={[0, 0, Math.PI / 2]} castShadow={!isPerception}>
        <cylinderGeometry args={[0.085, 0.11, 3.0, 10]} />
        <meshStandardMaterial color="#1e293b" metalness={0.68} roughness={0.35} />
      </mesh>

      {/* Corner gusset brace */}
      <mesh position={[-0.45, 5.38, 0]} rotation={[0, 0, 0.78]}>
        <cylinderGeometry args={[0.04, 0.04, 0.95, 8]} />
        <meshStandardMaterial color="#334155" metalness={0.65} roughness={0.4} />
      </mesh>

      {/* Hooded 3-lens signal housing mounted on the cantilever arm */}
      <group position={[-2.4, 5.18, 0]}>
        {/* Main matte housing */}
        <mesh castShadow={!isPerception}>
          <boxGeometry args={[0.46, 1.42, 0.46]} />
          <meshStandardMaterial color="#0f172a" roughness={0.55} metalness={0.35} />
        </mesh>

        {/* Three lenses (Red / Amber / Green) visible on all 4 sides + visors */}
        {(
          [
            { y: 0.42, color: '#ef4444', offColor: '#3f1111', active: isRed },
            { y: 0.0, color: '#f59e0b', offColor: '#3b2408', active: isAmber },
            { y: -0.42, color: '#22c55e', offColor: '#0c2e19', active: isGreen },
          ] as const
        ).map((lens, idx) => (
          <group key={idx} position={[0, lens.y, 0]}>
            {/* Emissive signal globe protruding slightly from housing */}
            <mesh>
              <sphereGeometry args={[0.155, 12, 12]} />
              <meshStandardMaterial
                color={lens.active ? lens.color : lens.offColor}
                emissive={lens.active ? lens.color : '#000000'}
                emissiveIntensity={lens.active ? 2.4 : 0}
                toneMapped={false}
              />
            </mesh>
            {/* Top visor hood */}
            <mesh position={[0, 0.16, 0]}>
              <boxGeometry args={[0.54, 0.04, 0.54]} />
              <meshStandardMaterial color="#1e293b" roughness={0.6} />
            </mesh>
          </group>
        ))}

        {/* Soft glow halo around the currently active lens */}
        <mesh position={[0, activeY, 0]}>
          <sphereGeometry args={[0.34, 14, 14]} />
          <meshBasicMaterial
            color={activeColor}
            transparent
            opacity={isPerception ? 0.42 : 0.28}
            depthWrite={false}
          />
        </mesh>
      </group>

      {/* Perception mode red-light stop zone ring at intersection center */}
      {isPerception && isRed && (
        <mesh position={[-4.6, 0.12, 4.6]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[2.5, 3.15, 32]} />
          <meshBasicMaterial
            color="#ef4444"
            transparent
            opacity={0.62}
            side={THREE.DoubleSide}
            depthWrite={false}
          />
        </mesh>
      )}
    </group>
  );
}
