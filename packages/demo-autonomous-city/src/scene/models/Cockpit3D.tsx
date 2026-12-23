import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';

export interface CockpitInterior3DProps {
  /** Front wheel steering angle in radians (positive = left). */
  steering: number;
  /** Current vehicle speed in km/h. */
  speedKmh: number;
  gear: 'D' | 'R' | 'P';
  isPerception: boolean;
}

/**
 * Generates a live-updating CanvasTexture for the digital instrument cluster behind
 * the steering wheel showing speed (km/h), gear (P/R/D), and XNGP autonomous status.
 */
function useClusterTexture(speedKmh: number, gear: 'D' | 'R' | 'P', isPerception: boolean) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const texture = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 192;
    canvasRef.current = canvas;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;

    // Background dark automotive glass
    ctx.fillStyle = isPerception ? '#040c1a' : '#08101e';
    ctx.fillRect(0, 0, w, h);

    // Subtle top cyan accent line
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, '#0ea5e9');
    grad.addColorStop(0.5, '#34d399');
    grad.addColorStop(1, '#22d3ee');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, 6);

    // Left: Gear indicator (P / R / D)
    ctx.font = 'bold 42px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const gears: Array<'P' | 'R' | 'D'> = ['P', 'R', 'D'];
    gears.forEach((g, idx) => {
      ctx.fillStyle = g === gear ? '#34d399' : '#334155';
      ctx.fillText(g, 34 + idx * 42, h * 0.56);
    });

    // Center: Speed readout
    const roundedSpeed = Math.max(0, Math.round(speedKmh));
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 84px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(String(roundedSpeed), w * 0.54, h * 0.48);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '600 22px system-ui, -apple-system, sans-serif';
    ctx.fillText('km/h', w * 0.54, h * 0.82);

    // Right: Autonomous JEPA badge
    ctx.fillStyle = '#064e3b';
    ctx.fillRect(w - 148, 42, 122, 42);
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 2;
    ctx.strokeRect(w - 148, 42, 122, 42);

    ctx.fillStyle = '#34d399';
    ctx.font = 'bold 22px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('JEPA ON', w - 87, 64);

    // Battery / range micro text
    ctx.fillStyle = '#38bdf8';
    ctx.font = '600 20px system-ui, -apple-system, sans-serif';
    ctx.fillText('94%  482 km', w - 87, 134);

    texture.needsUpdate = true;
  }, [speedKmh, gear, isPerception, texture]);

  useEffect(() => {
    return () => {
      texture.dispose();
    };
  }, [texture]);

  return texture;
}

/**
 * XPeng-inspired EV passenger cockpit interior mounted in ego-vehicle local space
 * (+X forward, +Y up, -Z left/driver side, +Z right/passenger side).
 * Designed around the cockpit camera at local (-0.12, 1.34, +0.22).
 */
export function CockpitInterior3D({
  steering,
  speedKmh,
  gear,
  isPerception,
}: CockpitInterior3DProps) {
  const wheelRef = useRef<THREE.Group>(null);
  const smoothedSteerRef = useRef(steering);
  const clusterTexture = useClusterTexture(speedKmh, gear, isPerception);

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);
    const alpha = 1 - Math.exp(-14 * dt);
    smoothedSteerRef.current += (steering - smoothedSteerRef.current) * alpha;
    if (wheelRef.current) {
      // Positive steering turns left -> counter-clockwise around the steering column axis.
      wheelRef.current.rotation.z = smoothedSteerRef.current * 4.2;
    }
  });

  const ambientHex = isPerception ? '#38bdf8' : '#22d3ee';

  return (
    <group>
      {/* Sleek sculpted EV front hood contour visible out the windshield */}
      <group position={[1.72, 0.84, 0]}>
        <mesh position={[0, 0, 0]}>
          <boxGeometry args={[1.48, 0.14, 1.66]} />
          <meshStandardMaterial
            color={isPerception ? '#1e293b' : '#e2e8f0'}
            roughness={0.22}
            metalness={0.62}
          />
        </mesh>
        {/* Subtle left & right hood fender ridges */}
        <mesh position={[0.04, 0.075, -0.74]} rotation={[0, 0, -0.04]}>
          <boxGeometry args={[1.38, 0.05, 0.18]} />
          <meshStandardMaterial
            color={isPerception ? '#334155' : '#f1f5f9'}
            roughness={0.22}
            metalness={0.65}
          />
        </mesh>
        <mesh position={[0.04, 0.075, 0.74]} rotation={[0, 0, -0.04]}>
          <boxGeometry args={[1.38, 0.05, 0.18]} />
          <meshStandardMaterial
            color={isPerception ? '#334155' : '#f1f5f9'}
            roughness={0.22}
            metalness={0.65}
          />
        </mesh>
      </group>

      {/* Sculpted dark matte dashboard */}
      <group position={[0.94, 0.9, 0]}>
        {/* Main soft-touch matte upper dash */}
        <mesh position={[0, 0.04, 0]}>
          <boxGeometry args={[0.48, 0.24, 1.78]} />
          <meshStandardMaterial color="#0b1120" roughness={0.78} metalness={0.12} />
        </mesh>
        {/* Lower recessed knee bolster */}
        <mesh position={[-0.08, -0.14, 0]}>
          <boxGeometry args={[0.34, 0.18, 1.74]} />
          <meshStandardMaterial color="#111827" roughness={0.85} metalness={0.08} />
        </mesh>
        {/* Brushed-metal horizontal trim bar */}
        <mesh position={[-0.24, 0.07, 0]}>
          <boxGeometry args={[0.025, 0.045, 1.72]} />
          <meshStandardMaterial color="#94a3b8" roughness={0.28} metalness={0.82} />
        </mesh>
        {/* Subtle cyan ambient LED strip spanning the cabin */}
        <mesh position={[-0.245, 0.11, 0]}>
          <boxGeometry args={[0.02, 0.016, 1.7]} />
          <meshStandardMaterial
            color={ambientHex}
            emissive={ambientHex}
            emissiveIntensity={1.6}
            toneMapped={false}
          />
        </mesh>
      </group>

      {/* Left & Right A-Pillars framing the panoramic windshield */}
      <mesh position={[0.88, 1.48, -0.84]} rotation={[0, 0, 0.42]}>
        <boxGeometry args={[0.075, 0.96, 0.085]} />
        <meshStandardMaterial color="#0f172a" roughness={0.7} metalness={0.18} />
      </mesh>
      <mesh position={[0.88, 1.48, 0.84]} rotation={[0, 0, 0.42]}>
        <boxGeometry args={[0.075, 0.96, 0.085]} />
        <meshStandardMaterial color="#0f172a" roughness={0.7} metalness={0.18} />
      </mesh>
      {/* Top windshield header rail */}
      <mesh position={[0.66, 1.88, 0]}>
        <boxGeometry args={[0.14, 0.07, 1.72]} />
        <meshStandardMaterial color="#0f172a" roughness={0.8} />
      </mesh>

      {/* Digital Instrument Cluster Screen behind the steering wheel */}
      <group position={[0.82, 1.11, -0.36]} rotation={[0, -Math.PI / 2, 0]}>
        {/* Slim bezel frame */}
        <mesh position={[0, 0, -0.012]}>
          <boxGeometry args={[0.44, 0.175, 0.02]} />
          <meshStandardMaterial color="#1e293b" roughness={0.3} metalness={0.65} />
        </mesh>
        {/* Active digital display plane facing -X (toward cabin/camera) */}
        <mesh position={[0, 0, 0.002]}>
          <planeGeometry args={[0.41, 0.15]} />
          <meshBasicMaterial map={clusterTexture} toneMapped={false} />
        </mesh>
      </group>

      {/* Steering Column */}
      <mesh position={[0.76, 1.03, -0.36]} rotation={[0, 0, Math.PI / 2 + 0.18]}>
        <cylinderGeometry args={[0.042, 0.048, 0.24, 12]} />
        <meshStandardMaterial color="#0f172a" roughness={0.65} metalness={0.3} />
      </mesh>

      {/* Flat-Bottom Sport Steering Wheel (driver side = -Z) */}
      <group
        position={[0.66, 1.05, -0.36]}
        rotation={[0, -Math.PI / 2, 0]}
      >
        {/* Slight ergonomic tilt toward driver */}
        <group rotation={[0.16, 0, 0]}>
          <group ref={wheelRef}>
            {/* Upper curved sport rim (partial torus leaving flat bottom) */}
            <mesh rotation={[0, 0, -Math.PI * 0.22]}>
              <torusGeometry args={[0.195, 0.022, 12, 32, Math.PI * 1.44]} />
              <meshStandardMaterial color="#1e293b" roughness={0.42} metalness={0.28} />
            </mesh>
            {/* Flat-bottom sport bar */}
            <mesh position={[0, -0.132, 0]}>
              <boxGeometry args={[0.3, 0.036, 0.036]} />
              <meshStandardMaterial color="#334155" roughness={0.32} metalness={0.55} />
            </mesh>
            {/* Left & Right grip bolsters */}
            <mesh position={[-0.19, 0.02, 0]} rotation={[0, 0, 0.1]}>
              <capsuleGeometry args={[0.025, 0.08, 6, 10]} />
              <meshStandardMaterial color="#0f172a" roughness={0.55} />
            </mesh>
            <mesh position={[0.19, 0.02, 0]} rotation={[0, 0, -0.1]}>
              <capsuleGeometry args={[0.025, 0.08, 6, 10]} />
              <meshStandardMaterial color="#0f172a" roughness={0.55} />
            </mesh>

            {/* 3 Sculpted Brushed-Metal Spokes */}
            {/* Left spoke */}
            <mesh position={[-0.095, -0.01, 0]} rotation={[0, 0, 0.08]}>
              <boxGeometry args={[0.16, 0.032, 0.022]} />
              <meshStandardMaterial color="#64748b" roughness={0.28} metalness={0.78} />
            </mesh>
            {/* Right spoke */}
            <mesh position={[0.095, -0.01, 0]} rotation={[0, 0, -0.08]}>
              <boxGeometry args={[0.16, 0.032, 0.022]} />
              <meshStandardMaterial color="#64748b" roughness={0.28} metalness={0.78} />
            </mesh>
            {/* Bottom split spoke */}
            <mesh position={[0, -0.095, 0]}>
              <boxGeometry args={[0.044, 0.14, 0.022]} />
              <meshStandardMaterial color="#64748b" roughness={0.28} metalness={0.78} />
            </mesh>

            {/* Center Airbag Hub */}
            <mesh rotation={[Math.PI / 2, 0, 0]}>
              <cylinderGeometry args={[0.062, 0.066, 0.04, 18]} />
              <meshStandardMaterial color="#0f172a" roughness={0.5} metalness={0.35} />
            </mesh>
            {/* Subtle cyan emblem ring on hub */}
            <mesh position={[0, 0, 0.022]}>
              <ringGeometry args={[0.022, 0.03, 18]} />
              <meshBasicMaterial color="#22d3ee" />
            </mesh>

            {/* Top-center emerald autonomous driving alignment marker */}
            <mesh position={[0, 0.195, 0]}>
              <boxGeometry args={[0.036, 0.028, 0.046]} />
              <meshStandardMaterial
                color="#34d399"
                emissive="#10b981"
                emissiveIntensity={1.6}
                toneMapped={false}
              />
            </mesh>
          </group>
        </group>
      </group>
    </group>
  );
}
