import { useMemo } from 'react';
import * as THREE from 'three';
import { CITY_MAP, type CityBuilding } from '../../city/map.js';

function toThreeZ(worldZ: number): number {
  return -worldZ;
}

// ---------------------------------------------------------------------------
// Procedural CanvasTexture Generators (Memoized Singletons — Zero Network I/O)
// ---------------------------------------------------------------------------

interface FacadeTextureSet {
  downtownGlass: THREE.CanvasTexture | null;
  shopFront: THREE.CanvasTexture | null;
  residential: THREE.CanvasTexture | null;
  school: THREE.CanvasTexture | null;
  mall: THREE.CanvasTexture | null;
  mallSign: THREE.CanvasTexture | null;
  schoolSign: THREE.CanvasTexture | null;
}

let cachedTextures: FacadeTextureSet | null = null;

function createCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return [canvas, ctx];
}

function makeTexture(
  canvas: HTMLCanvasElement,
  repeatX = 1,
  repeatY = 1,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function buildDowntownGlassTexture(): THREE.CanvasTexture | null {
  const pair = createCanvas(256, 512);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  // Base architectural aluminum curtain-wall frame
  ctx.fillStyle = '#334155';
  ctx.fillRect(0, 0, 256, 512);

  const cols = 4;
  const rows = 8;
  const padX = 6;
  const padY = 8;
  const cellW = 256 / cols;
  const cellH = 512 / rows;

  for (let r = 0; r < rows; r++) {
    // Spandrel floor slab band
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, r * cellH, 256, 10);

    for (let c = 0; c < cols; c++) {
      const x = c * cellW + padX;
      const y = r * cellH + 10 + padY * 0.5;
      const w = cellW - padX * 2;
      const h = cellH - 10 - padY;

      // Subtle sky reflection gradient + deterministic warm office lighting
      const hash = ((r * 31 + c * 17) % 13) / 13;
      const grad = ctx.createLinearGradient(x, y, x, y + h);
      if (hash > 0.72) {
        // Softly lit modern office interior
        grad.addColorStop(0, '#bae6fd');
        grad.addColorStop(0.45, '#fef3c7');
        grad.addColorStop(1, '#fde68a');
      } else if (hash > 0.38) {
        // Bright sky-reflecting glass
        grad.addColorStop(0, '#93c5fd');
        grad.addColorStop(0.55, '#60a5fa');
        grad.addColorStop(1, '#3b82f6');
      } else {
        // Deep tinted architectural glass
        grad.addColorStop(0, '#64748b');
        grad.addColorStop(0.5, '#475569');
        grad.addColorStop(1, '#334155');
      }
      ctx.fillStyle = grad;
      ctx.fillRect(x, y, w, h);

      // Diagonal glass specular reflection streak
      ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + w * 0.55, y);
      ctx.lineTo(x, y + h * 0.65);
      ctx.closePath();
      ctx.fill();

      // Subtle horizontal Venetian blind hint
      ctx.fillStyle = 'rgba(15, 23, 42, 0.12)';
      ctx.fillRect(x, y, w, h * 0.22);
    }
  }

  // Crisp vertical metallic mullions
  ctx.fillStyle = '#94a3b8';
  for (let c = 0; c <= cols; c++) {
    ctx.fillRect(c * cellW - 1.5, 0, 3, 512);
  }

  return makeTexture(canvas, 1, 1);
}

function buildShopFrontTexture(): THREE.CanvasTexture | null {
  const pair = createCanvas(256, 128);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  // Warm limestone / dark urban storefront surround
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(0, 0, 256, 128);

  // Dark signage fascia along top
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 0, 256, 26);
  ctx.fillStyle = '#38bdf8';
  ctx.fillRect(14, 10, 88, 6);
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(118, 10, 64, 6);

  // 3 warm glowing commercial display windows
  const bays = [
    { x: 12, w: 72 },
    { x: 96, w: 64 },
    { x: 172, w: 72 },
  ];
  for (let i = 0; i < bays.length; i++) {
    const b = bays[i];
    const grad = ctx.createLinearGradient(b.x, 34, b.x, 118);
    if (i === 1) {
      // Recessed glass entrance door
      grad.addColorStop(0, '#bae6fd');
      grad.addColorStop(0.5, '#e0f2fe');
      grad.addColorStop(1, '#94a3b8');
    } else {
      // Warm illuminated retail display
      grad.addColorStop(0, '#fef9c3');
      grad.addColorStop(0.55, '#fde68a');
      grad.addColorStop(1, '#f59e0b');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(b.x, 34, b.w, 84);

    // Subtle interior shelf / display silhouette
    ctx.fillStyle = 'rgba(30, 41, 59, 0.16)';
    ctx.fillRect(b.x + 8, 86, b.w - 16, 28);

    // Crisp aluminum window frame
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 3;
    ctx.strokeRect(b.x, 34, b.w, 84);
  }

  // Sidewalk granite plinth
  ctx.fillStyle = '#64748b';
  ctx.fillRect(0, 118, 256, 10);

  return makeTexture(canvas, 1, 1);
}

function buildResidentialTexture(): THREE.CanvasTexture | null {
  const pair = createCanvas(256, 256);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  // Warm French cream stucco facade with subtle plaster grain
  ctx.fillStyle = '#f5efe6';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle horizontal masonry courses
  ctx.fillStyle = 'rgba(180, 165, 145, 0.18)';
  for (let y = 0; y < 256; y += 16) {
    ctx.fillRect(0, y, 256, 1.5);
  }

  // Stone base plinth
  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(0, 224, 256, 32);

  // Neat 2-floor residential windows with shutters
  const cols = [42, 128, 214];
  const rows = [46, 146];
  for (const ry of rows) {
    for (const cx of cols) {
      const w = 34;
      const h = 48;
      const x = cx - w / 2;

      // Shutters (soft French slate-blue)
      ctx.fillStyle = '#64748b';
      ctx.fillRect(x - 13, ry, 11, h);
      ctx.fillRect(x + w + 2, ry, 11, h);

      // Window glass
      const grad = ctx.createLinearGradient(x, ry, x, ry + h);
      grad.addColorStop(0, '#93c5fd');
      grad.addColorStop(0.55, '#fef3c7');
      grad.addColorStop(1, '#dbeafe');
      ctx.fillStyle = grad;
      ctx.fillRect(x, ry, w, h);

      // White window muntins & sill
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3;
      ctx.strokeRect(x, ry, w, h);
      ctx.beginPath();
      ctx.moveTo(cx, ry);
      ctx.lineTo(cx, ry + h);
      ctx.moveTo(x, ry + h * 0.5);
      ctx.lineTo(x + w, ry + h * 0.5);
      ctx.stroke();

      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(x - 4, ry + h, w + 8, 5);
    }
  }

  return makeTexture(canvas, 1, 1);
}

function buildSchoolTexture(): THREE.CanvasTexture | null {
  const pair = createCanvas(512, 256);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  // Warm ochre-cream institutional facade
  ctx.fillStyle = '#fef3c7';
  ctx.fillRect(0, 0, 512, 256);

  // Horizontal amber accent frieze & stone foundation
  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(0, 0, 512, 18);
  ctx.fillStyle = '#d6d3d1';
  ctx.fillRect(0, 224, 512, 32);

  // Wide bright classroom windows (2 rows x 6 bays)
  const cols = 6;
  const rows = 2;
  const cellW = 512 / cols;
  for (let r = 0; r < rows; r++) {
    const y = r === 0 ? 34 : 132;
    for (let c = 0; c < cols; c++) {
      const x = c * cellW + 10;
      const w = cellW - 20;
      const h = 72;

      const grad = ctx.createLinearGradient(x, y, x, y + h);
      grad.addColorStop(0, '#bae6fd');
      grad.addColorStop(0.6, '#e0f2fe');
      grad.addColorStop(1, '#fef9c3');
      ctx.fillStyle = grad;
      ctx.fillRect(x, y, w, h);

      ctx.strokeStyle = '#78716c';
      ctx.lineWidth = 3;
      ctx.strokeRect(x, y, w, h);

      // Vertical classroom mullions
      ctx.beginPath();
      ctx.moveTo(x + w / 3, y);
      ctx.lineTo(x + w / 3, y + h);
      ctx.moveTo(x + (2 * w) / 3, y);
      ctx.lineTo(x + (2 * w) / 3, y + h);
      ctx.stroke();

      // Sill
      ctx.fillStyle = '#e7e5e4';
      ctx.fillRect(x - 3, y + h, w + 6, 5);
    }
  }

  return makeTexture(canvas, 1, 1);
}

function buildMallTexture(): THREE.CanvasTexture | null {
  const pair = createCanvas(512, 256);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  // Sleek modern silver-slate architectural cladding
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(0, 0, 512, 256);

  // Upper modern teal-slate glass ribbon
  const topGrad = ctx.createLinearGradient(0, 22, 0, 118);
  topGrad.addColorStop(0, '#67e8f9');
  topGrad.addColorStop(0.5, '#0ea5e9');
  topGrad.addColorStop(1, '#0284c7');
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 22, 512, 96);

  // Lower warm retail atrium glazing
  const botGrad = ctx.createLinearGradient(0, 134, 0, 242);
  botGrad.addColorStop(0, '#fef9c3');
  botGrad.addColorStop(0.6, '#fde68a');
  botGrad.addColorStop(1, '#e0f2fe');
  ctx.fillStyle = botGrad;
  ctx.fillRect(0, 134, 512, 108);

  // Architectural white-silver vertical fins
  ctx.fillStyle = '#f8fafc';
  for (let x = 0; x <= 512; x += 32) {
    ctx.fillRect(x - 2, 18, 4, 232);
  }

  // Horizontal transom beam
  ctx.fillStyle = '#0f766e';
  ctx.fillRect(0, 116, 512, 18);
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 0, 512, 22);

  return makeTexture(canvas, 2, 1);
}

function buildSignTexture(text: string, bg: string, fg: string, accent: string): THREE.CanvasTexture | null {
  const pair = createCanvas(512, 96);
  if (!pair) return null;
  const [canvas, ctx] = pair;

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 512, 96);

  ctx.fillStyle = accent;
  ctx.fillRect(0, 84, 512, 12);
  ctx.fillRect(0, 0, 512, 6);

  ctx.fillStyle = fg;
  ctx.font = 'bold 42px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 256, 46);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function getFacadeTextures(): FacadeTextureSet {
  if (cachedTextures) return cachedTextures;
  cachedTextures = {
    downtownGlass: buildDowntownGlassTexture(),
    shopFront: buildShopFrontTexture(),
    residential: buildResidentialTexture(),
    school: buildSchoolTexture(),
    mall: buildMallTexture(),
    mallSign: buildSignTexture('CENTRE COMMERCIAL', '#0f172a', '#f8fafc', '#14b8a6'),
    schoolSign: buildSignTexture('ÉCOLE NORD', '#1e293b', '#fef3c7', '#f59e0b'),
  };
  return cachedTextures;
}

// ---------------------------------------------------------------------------
// Individual Architectural Components
// ---------------------------------------------------------------------------

function StylizedTree({
  x,
  z,
  scale = 1,
  variant = 0,
  isPerception,
}: {
  x: number;
  z: number;
  scale?: number;
  variant?: number;
  isPerception: boolean;
}) {
  const foliageColors = [
    ['#15803d', '#16a34a', '#22c55e'],
    ['#166534', '#15803d', '#4ade80'],
    ['#047857', '#10b981', '#34d399'],
  ][variant % 3];

  if (isPerception) {
    return (
      <group position={[x, 0, toThreeZ(z)]} scale={scale}>
        <mesh position={[0, 1.1, 0]}>
          <cylinderGeometry args={[0.16, 0.24, 2.2, 6]} />
          <meshStandardMaterial color="#1e293b" transparent opacity={0.45} />
        </mesh>
        <mesh position={[0, 3.0, 0]}>
          <dodecahedronGeometry args={[1.55, 0]} />
          <meshBasicMaterial color="#0d9488" wireframe transparent opacity={0.28} />
        </mesh>
      </group>
    );
  }

  return (
    <group position={[x, 0, toThreeZ(z)]} scale={scale}>
      {/* Tree planter ring */}
      <mesh position={[0, 0.08, 0]} receiveShadow>
        <cylinderGeometry args={[0.72, 0.78, 0.16, 10]} />
        <meshStandardMaterial color="#78716c" roughness={0.9} />
      </mesh>
      {/* Tapered trunk */}
      <mesh position={[0, 1.25, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[0.18, 0.32, 2.5, 8]} />
        <meshStandardMaterial color="#6b4423" roughness={0.92} />
      </mesh>
      {/* Multi-crown layered foliage */}
      <mesh position={[0, 2.85, 0]} castShadow receiveShadow>
        <dodecahedronGeometry args={[1.45, 1]} />
        <meshStandardMaterial color={foliageColors[0]} roughness={0.82} />
      </mesh>
      <mesh position={[0.55, 3.45, 0.35]} castShadow receiveShadow>
        <dodecahedronGeometry args={[1.05, 1]} />
        <meshStandardMaterial color={foliageColors[1]} roughness={0.8} />
      </mesh>
      <mesh position={[-0.45, 3.75, -0.3]} castShadow receiveShadow>
        <dodecahedronGeometry args={[0.92, 1]} />
        <meshStandardMaterial color={foliageColors[2]} roughness={0.78} />
      </mesh>
    </group>
  );
}

function PerceptionBuildingVolume({ b }: { b: CityBuilding }) {
  return (
    <group position={[b.x, 0, toThreeZ(b.z)]}>
      <mesh position={[0, b.h / 2, 0]}>
        <boxGeometry args={[b.w, b.h, b.d]} />
        <meshStandardMaterial
          color="#0f2038"
          roughness={0.8}
          metalness={0.15}
          transparent
          opacity={0.32}
          depthWrite={false}
        />
      </mesh>
      <mesh position={[0, b.h / 2, 0]}>
        <boxGeometry args={[b.w + 0.05, b.h + 0.05, b.d + 0.05]} />
        <meshBasicMaterial
          color={b.kind === 'school' ? '#f59e0b' : b.kind === 'mall' ? '#14b8a6' : '#38bdf8'}
          wireframe
          transparent
          opacity={0.16}
        />
      </mesh>
      {/* Subtle roofline highlight */}
      <mesh position={[0, b.h + 0.08, 0]}>
        <boxGeometry args={[b.w + 0.12, 0.14, b.d + 0.12]} />
        <meshBasicMaterial
          color={b.kind === 'school' ? '#f59e0b' : b.kind === 'mall' ? '#2dd4bf' : '#38bdf8'}
          transparent
          opacity={0.32}
        />
      </mesh>
    </group>
  );
}

function DowntownTower({
  b,
  textures,
}: {
  b: CityBuilding;
  textures: FacadeTextureSet;
}) {
  const isShop = b.kind === 'shop';
  const podiumH = Math.min(3.5, b.h * 0.34);
  const towerH = Math.max(2, b.h - podiumH);
  const towerW = isShop ? b.w - 0.15 : b.w - 0.45;
  const towerD = isShop ? b.d - 0.15 : b.d - 0.45;

  const awningPalette = ['#0284c7', '#e11d48', '#0d9488', '#d97706', '#4f46e5', '#059669'];
  const hash = b.id.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const awningColor = isShop ? b.color : awningPalette[hash % awningPalette.length];

  return (
    <group position={[b.x, 0, toThreeZ(b.z)]}>
      {/* Sidewalk base slab */}
      <mesh position={[0, 0.08, 0]} receiveShadow>
        <boxGeometry args={[b.w + 1.2, 0.16, b.d + 1.2]} />
        <meshStandardMaterial color="#cbd5e1" roughness={0.88} />
      </mesh>

      {/* Ground-floor commercial podium */}
      <mesh position={[0, podiumH / 2 + 0.16, 0]} castShadow receiveShadow>
        <boxGeometry args={[b.w, podiumH, b.d]} />
        <meshStandardMaterial
          map={textures.shopFront}
          color="#ffffff"
          roughness={0.45}
          metalness={0.12}
        />
      </mesh>

      {/* Colored shop awnings on front & back facades */}
      <mesh position={[0, podiumH - 0.25, b.d / 2 + 0.42]} rotation={[0.28, 0, 0]} castShadow>
        <boxGeometry args={[b.w * 0.86, 0.14, 0.95]} />
        <meshStandardMaterial color={awningColor} roughness={0.65} />
      </mesh>
      <mesh position={[0, podiumH - 0.25, -b.d / 2 - 0.42]} rotation={[-0.28, 0, 0]} castShadow>
        <boxGeometry args={[b.w * 0.86, 0.14, 0.95]} />
        <meshStandardMaterial color={awningColor} roughness={0.65} />
      </mesh>

      {/* Podium cornice band */}
      <mesh position={[0, podiumH + 0.26, 0]} castShadow receiveShadow>
        <boxGeometry args={[b.w + 0.28, 0.28, b.d + 0.28]} />
        <meshStandardMaterial color="#e2e8f0" roughness={0.55} metalness={0.2} />
      </mesh>

      {/* Glazed upper tower */}
      <mesh position={[0, podiumH + 0.26 + towerH / 2, 0]} castShadow receiveShadow>
        <boxGeometry args={[towerW, towerH, towerD]} />
        <meshStandardMaterial
          map={textures.downtownGlass}
          color={isShop ? '#f1f5f9' : '#e0f2fe'}
          roughness={0.24}
          metalness={0.48}
        />
      </mesh>

      {/* Rooftop parapet & cap */}
      <mesh position={[0, podiumH + 0.26 + towerH + 0.28, 0]} castShadow receiveShadow>
        <boxGeometry args={[towerW + 0.24, 0.56, towerD + 0.24]} />
        <meshStandardMaterial color="#475569" roughness={0.6} metalness={0.35} />
      </mesh>
      <mesh position={[0, podiumH + 0.26 + towerH + 0.52, 0]} receiveShadow>
        <boxGeometry args={[towerW - 0.4, 0.14, towerD - 0.4]} />
        <meshStandardMaterial color="#94a3b8" roughness={0.85} />
      </mesh>

      {/* Rooftop HVAC units & mechanical penthouse */}
      <mesh position={[towerW * 0.18, podiumH + 0.26 + towerH + 1.05, -towerD * 0.15]} castShadow>
        <boxGeometry args={[Math.min(2.6, towerW * 0.34), 1.0, Math.min(2.2, towerD * 0.32)]} />
        <meshStandardMaterial color="#cbd5e1" roughness={0.7} metalness={0.25} />
      </mesh>
      <mesh position={[-towerW * 0.22, podiumH + 0.26 + towerH + 0.88, towerD * 0.18]} castShadow>
        <boxGeometry args={[1.4, 0.72, 1.2]} />
        <meshStandardMaterial color="#94a3b8" roughness={0.65} metalness={0.3} />
      </mesh>

      {/* Architectural spire / antenna on tall downtown towers */}
      {b.h >= 15 && (
        <group position={[0, podiumH + 0.26 + towerH + 0.55, 0]}>
          <mesh position={[0, 2.2, 0]} castShadow>
            <cylinderGeometry args={[0.06, 0.16, 4.4, 8]} />
            <meshStandardMaterial color="#cbd5e1" metalness={0.75} roughness={0.25} />
          </mesh>
          <mesh position={[0, 4.45, 0]}>
            <sphereGeometry args={[0.14, 10, 10]} />
            <meshBasicMaterial color="#ef4444" />
          </mesh>
        </group>
      )}
    </group>
  );
}

function SchoolBuilding({
  b,
  textures,
}: {
  b: CityBuilding;
  textures: FacadeTextureSet;
}) {
  const roofH = 2.6;
  const frontZ = b.d / 2; // Faces South road (z=54 -> Three +Z relative to z=63)

  return (
    <group position={[b.x, 0, toThreeZ(b.z)]}>
      {/* Courtyard concrete pad */}
      <mesh position={[0, 0.06, 1.4]} receiveShadow>
        <boxGeometry args={[b.w + 5.5, 0.12, b.d + 4.8]} />
        <meshStandardMaterial color="#e7e5e4" roughness={0.9} />
      </mesh>

      {/* Main school building body */}
      <mesh position={[0, b.h / 2 + 0.12, 0]} castShadow receiveShadow>
        <boxGeometry args={[b.w, b.h, b.d]} />
        <meshStandardMaterial map={textures.school} color="#ffffff" roughness={0.72} />
      </mesh>

      {/* Pitched terracotta hip roof */}
      <mesh position={[0, b.h + 0.12 + roofH / 2, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[0.1, 1, roofH, 4]} />
        <meshStandardMaterial color="#b45309" roughness={0.82} />
      </mesh>
      {/* Wide rectangular pitched roof deck covering the full 20x9 footprint */}
      <mesh position={[0, b.h + 0.72, 0]} castShadow receiveShadow>
        <boxGeometry args={[b.w + 0.8, 1.2, b.d + 0.8]} />
        <meshStandardMaterial color="#c2410c" roughness={0.82} />
      </mesh>
      <mesh position={[0, b.h + 1.7, 0]} castShadow receiveShadow>
        <boxGeometry args={[b.w - 1.4, 0.95, b.d - 2.2]} />
        <meshStandardMaterial color="#9a3412" roughness={0.84} />
      </mesh>

      {/* Welcoming Entrance Canopy facing road */}
      <group position={[0, 0.12, frontZ + 1.2]}>
        <mesh position={[0, 3.1, 0]} castShadow>
          <boxGeometry args={[6.4, 0.32, 2.5]} />
          <meshStandardMaterial color="#f59e0b" roughness={0.45} metalness={0.2} />
        </mesh>
        {[-2.8, 2.8].map((px, i) => (
          <mesh key={i} position={[px, 1.55, 0.95]} castShadow>
            <cylinderGeometry args={[0.14, 0.14, 3.1, 10]} />
            <meshStandardMaterial color="#334155" metalness={0.5} roughness={0.4} />
          </mesh>
        ))}
        {/* ÉCOLE NORD signage board */}
        <mesh position={[0, 3.75, 1.15]}>
          <boxGeometry args={[5.4, 0.95, 0.16]} />
          <meshStandardMaterial map={textures.schoolSign} roughness={0.35} />
        </mesh>
      </group>

      {/* Yellow & dark safety bollards along school zone frontage */}
      {[-9, -6.5, -4, 4, 6.5, 9].map((bx, i) => (
        <group key={i} position={[bx, 0.12, frontZ + 3.4]}>
          <mesh position={[0, 0.48, 0]} castShadow>
            <cylinderGeometry args={[0.11, 0.13, 0.96, 10]} />
            <meshStandardMaterial color="#facc15" roughness={0.4} metalness={0.2} />
          </mesh>
          <mesh position={[0, 0.78, 0]}>
            <cylinderGeometry args={[0.115, 0.115, 0.14, 10]} />
            <meshStandardMaterial color="#0f172a" roughness={0.5} />
          </mesh>
        </group>
      ))}

      {/* Courtyard perimeter fence (left & right wings) */}
      {[-b.w / 2 - 2.4, b.w / 2 + 2.4].map((fx, i) => (
        <group key={i} position={[fx, 0.12, 1.2]}>
          <mesh position={[0, 0.72, 0]} castShadow>
            <boxGeometry args={[0.12, 1.3, b.d + 4.0]} />
            <meshStandardMaterial color="#475569" roughness={0.6} metalness={0.4} />
          </mesh>
          <mesh position={[0, 1.38, 0]}>
            <boxGeometry args={[0.18, 0.1, b.d + 4.2]} />
            <meshStandardMaterial color="#f59e0b" roughness={0.5} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

function MallBuilding({
  b,
  textures,
}: {
  b: CityBuilding;
  textures: FacadeTextureSet;
}) {
  // Mall is at world z=-81 (Three z=+81); parking lot is at world z=-68 (Three z=+68),
  // so parking lot faces local -Z!
  const frontZ = -b.d / 2;

  return (
    <group position={[b.x, 0, toThreeZ(b.z)]}>
      {/* Wide commercial promenade sidewalk */}
      <mesh position={[0, 0.08, -1.6]} receiveShadow>
        <boxGeometry args={[b.w + 4.5, 0.16, b.d + 4.2]} />
        <meshStandardMaterial color="#e2e8f0" roughness={0.85} />
      </mesh>

      {/* Main wide mall volume */}
      <mesh position={[0, b.h / 2 + 0.16, 0]} castShadow receiveShadow>
        <boxGeometry args={[b.w, b.h, b.d]} />
        <meshStandardMaterial
          map={textures.mall}
          color="#ffffff"
          roughness={0.32}
          metalness={0.35}
        />
      </mesh>

      {/* Central protruding glass atrium pavilion */}
      <mesh position={[0, (b.h + 1.8) / 2 + 0.16, frontZ - 0.8]} castShadow receiveShadow>
        <boxGeometry args={[14, b.h + 1.8, 3.2]} />
        <meshStandardMaterial
          color="#bae6fd"
          roughness={0.18}
          metalness={0.55}
        />
      </mesh>

      {/* Illuminated cantilevered entrance canopy */}
      <group position={[0, 0.16, frontZ - 2.6]}>
        <mesh position={[0, 4.1, 0]} castShadow>
          <boxGeometry args={[16.5, 0.42, 3.4]} />
          <meshStandardMaterial color="#0f766e" roughness={0.35} metalness={0.35} />
        </mesh>
        {/* Warm under-canopy LED strip */}
        <mesh position={[0, 3.86, 0]}>
          <boxGeometry args={[15.6, 0.08, 2.4]} />
          <meshBasicMaterial color="#fef9c3" />
        </mesh>
        {[-7.2, -2.8, 2.8, 7.2].map((px, i) => (
          <mesh key={i} position={[px, 2.05, -1.2]} castShadow>
            <cylinderGeometry args={[0.18, 0.2, 4.1, 10]} />
            <meshStandardMaterial color="#cbd5e1" metalness={0.6} roughness={0.3} />
          </mesh>
        ))}
      </group>

      {/* Illuminated signage strip & CENTRE COMMERCIAL sign */}
      <mesh position={[0, b.h + 0.45, frontZ - 0.15]}>
        <boxGeometry args={[b.w + 0.4, 0.55, 0.35]} />
        <meshStandardMaterial
          color="#14b8a6"
          emissive="#0d9488"
          emissiveIntensity={0.45}
          roughness={0.3}
        />
      </mesh>
      <mesh position={[0, b.h + 1.25, frontZ - 2.45]} rotation={[0, Math.PI, 0]}>
        <boxGeometry args={[11.5, 1.75, 0.22]} />
        <meshStandardMaterial map={textures.mallSign} roughness={0.3} />
      </mesh>

      {/* Rooftop atrium skylights */}
      {[-13, 0, 13].map((sx, i) => (
        <mesh key={i} position={[sx, b.h + 0.55, 0]} castShadow>
          <boxGeometry args={[8.5, 0.7, 3.6]} />
          <meshStandardMaterial color="#7dd3fc" roughness={0.18} metalness={0.5} />
        </mesh>
      ))}
    </group>
  );
}

function ResidentialHouse({
  b,
  textures,
}: {
  b: CityBuilding;
  textures: FacadeTextureSet;
}) {
  const hash = b.id.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const roofColors = ['#b45309', '#c2410c', '#475569', '#9a3412', '#334155'];
  const roofColor = roofColors[hash % roofColors.length];
  const wallTints = ['#fffbeb', '#fef2f2', '#f8fafc', '#fefce8'];
  const wallTint = wallTints[hash % wallTints.length];
  const roofH = 2.6;

  return (
    <group position={[b.x, 0, toThreeZ(b.z)]}>
      {/* Yard patio / lawn pad */}
      <mesh position={[0, 0.05, 0]} receiveShadow>
        <boxGeometry args={[b.w + 1.8, 0.1, b.d + 1.8]} />
        <meshStandardMaterial color="#d6d3d1" roughness={0.92} />
      </mesh>

      {/* Warm stucco house body */}
      <mesh position={[0, b.h / 2 + 0.1, 0]} castShadow receiveShadow>
        <boxGeometry args={[b.w, b.h, b.d]} />
        <meshStandardMaterial map={textures.residential} color={wallTint} roughness={0.82} />
      </mesh>

      {/* White roof eaves trim */}
      <mesh position={[0, b.h + 0.18, 0]} castShadow>
        <boxGeometry args={[b.w + 0.65, 0.22, b.d + 0.65]} />
        <meshStandardMaterial color="#f8fafc" roughness={0.7} />
      </mesh>

      {/* Pitched pyramid/hip roof */}
      <mesh
        position={[0, b.h + 0.25 + roofH / 2, 0]}
        rotation={[0, Math.PI / 4, 0]}
        scale={[b.w / Math.max(b.w, b.d), 1, b.d / Math.max(b.w, b.d)]}
        castShadow
        receiveShadow
      >
        <coneGeometry args={[Math.max(b.w, b.d) * 0.76, roofH, 4]} />
        <meshStandardMaterial color={roofColor} roughness={0.84} />
      </mesh>

      {/* Brick chimney */}
      <mesh position={[b.w * 0.24, b.h + roofH * 0.75, -b.d * 0.18]} castShadow>
        <boxGeometry args={[0.75, 1.8, 0.75]} />
        <meshStandardMaterial color="#9a3412" roughness={0.88} />
      </mesh>
    </group>
  );
}

// ---------------------------------------------------------------------------
// Urban Streetscape Props: Streetlamps, Floodlights, Extra Trees, Guardrails
// ---------------------------------------------------------------------------

interface LampSpec {
  x: number;
  z: number;
  rotY: number;
  isFlood?: boolean;
}

const STREET_LAMPS: LampSpec[] = [
  // Downtown central avenues (offset ±5.4m from road centerlines)
  { x: -14, z: 5.4, rotY: Math.PI },
  { x: 14, z: 5.4, rotY: Math.PI },
  { x: -14, z: -5.4, rotY: 0 },
  { x: 14, z: -5.4, rotY: 0 },
  { x: 5.4, z: 14, rotY: -Math.PI / 2 },
  { x: 5.4, z: -14, rotY: -Math.PI / 2 },
  { x: -5.4, z: 14, rotY: Math.PI / 2 },
  { x: -5.4, z: -14, rotY: Math.PI / 2 },
  { x: -33.4, z: 14, rotY: -Math.PI / 2 },
  { x: 33.4, z: -14, rotY: Math.PI / 2 },
  // Parking lot floodlight poles
  { x: -25, z: -55, rotY: 0, isFlood: true },
  { x: 0, z: -55, rotY: 0, isFlood: true },
  { x: 25, z: -55, rotY: 0, isFlood: true },
  { x: -25, z: -73, rotY: Math.PI, isFlood: true },
  { x: 25, z: -73, rotY: Math.PI, isFlood: true },
];

const EXTRA_TREES: Array<{ x: number; z: number; scale: number; variant: number }> = [
  // Downtown boulevard accents (off-road sidewalk corners)
  { x: -22.5, z: 6.5, scale: 0.85, variant: 0 },
  { x: 22.5, z: 6.5, scale: 0.85, variant: 1 },
  { x: -22.5, z: -6.5, scale: 0.85, variant: 2 },
  { x: 22.5, z: -6.5, scale: 0.85, variant: 0 },
  { x: -6.5, z: 22.5, scale: 0.82, variant: 1 },
  { x: 6.5, z: 22.5, scale: 0.82, variant: 2 },
  { x: -6.5, z: -22.5, scale: 0.82, variant: 0 },
  { x: 6.5, z: -22.5, scale: 0.82, variant: 1 },
  // Residential North yards & school greenery
  { x: 8, z: 63, scale: 0.95, variant: 1 },
  { x: 20, z: 63, scale: 0.9, variant: 2 },
  { x: 31, z: 63, scale: 0.95, variant: 0 },
  { x: -24, z: 42, scale: 0.92, variant: 2 },
  { x: 24, z: 42, scale: 0.92, variant: 0 },
  { x: -43, z: 63, scale: 1.05, variant: 1 },
  { x: 43, z: 63, scale: 1.05, variant: 0 },
  // Residential South yards & park edges
  { x: -24, z: -40, scale: 0.92, variant: 1 },
  { x: 24, z: -40, scale: 0.92, variant: 2 },
  { x: -43, z: -62, scale: 1.0, variant: 0 },
  { x: 43, z: -62, scale: 1.0, variant: 1 },
  // Greenbelt trees inside the Rocade perimeter
  { x: 78, z: 34, scale: 1.25, variant: 0 },
  { x: 78, z: -34, scale: 1.2, variant: 1 },
  { x: -78, z: 34, scale: 1.25, variant: 2 },
  { x: -78, z: -34, scale: 1.2, variant: 0 },
  { x: 32, z: 83, scale: 1.15, variant: 1 },
  { x: -32, z: 83, scale: 1.15, variant: 2 },
  { x: 66, z: 66, scale: 1.3, variant: 0 },
  { x: -66, z: 66, scale: 1.3, variant: 1 },
  { x: 66, z: -66, scale: 1.3, variant: 2 },
  { x: -66, z: -66, scale: 1.3, variant: 0 },
];

function StreetLamp({ lamp, isPerception }: { lamp: LampSpec; isPerception: boolean }) {
  const height = lamp.isFlood ? 7.2 : 5.4;
  return (
    <group position={[lamp.x, 0, toThreeZ(lamp.z)]} rotation={[0, lamp.rotY, 0]}>
      {/* Dark steel pole */}
      <mesh position={[0, height / 2, 0]} castShadow={!isPerception}>
        <cylinderGeometry args={[0.08, 0.13, height, 8]} />
        <meshStandardMaterial
          color={isPerception ? '#1e293b' : '#334155'}
          metalness={0.65}
          roughness={0.35}
        />
      </mesh>
      {/* Curved/cantilevered arm */}
      <mesh position={[0, height - 0.15, 0.72]} rotation={[0.18, 0, 0]}>
        <boxGeometry args={[0.1, 0.1, 1.45]} />
        <meshStandardMaterial
          color={isPerception ? '#1e293b' : '#334155'}
          metalness={0.65}
          roughness={0.35}
        />
      </mesh>
      {/* LED lamp head */}
      <mesh position={[0, height - 0.05, 1.35]}>
        <boxGeometry args={[lamp.isFlood ? 0.85 : 0.42, 0.14, 0.34]} />
        <meshStandardMaterial color="#1e293b" metalness={0.5} roughness={0.4} />
      </mesh>
      {/* Warm glowing LED diffuser */}
      <mesh position={[0, height - 0.13, 1.35]}>
        <boxGeometry args={[lamp.isFlood ? 0.76 : 0.36, 0.05, 0.26]} />
        <meshBasicMaterial color={isPerception ? '#38bdf8' : '#fef3c7'} />
      </mesh>
    </group>
  );
}

function RocadeGuardrails({ isPerception }: { isPerception: boolean }) {
  const rails = useMemo(() => {
    return CITY_MAP.segments
      .filter((seg) => seg.from.startsWith('rr_') && seg.to.startsWith('rr_'))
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
          halfW: seg.width * 0.5 + 0.45,
          angle,
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);
  }, []);

  const railColor = isPerception ? '#1e3a5f' : '#94a3b8';
  const stripeColor = isPerception ? '#38bdf8' : '#f8fafc';

  return (
    <group>
      {rails.map((r) => (
        <group
          key={r.id}
          position={[r.mx, 0, toThreeZ(r.mz)]}
          rotation={[0, r.angle, 0]}
        >
          {/* Outer & inner metallic W-beam guardrails */}
          {[-r.halfW, r.halfW].map((offsetZ, idx) => (
            <group key={idx} position={[0, 0, offsetZ]}>
              <mesh position={[0, 0.62, 0]}>
                <boxGeometry args={[r.len * 0.94, 0.24, 0.12]} />
                <meshStandardMaterial
                  color={railColor}
                  metalness={0.7}
                  roughness={0.32}
                />
              </mesh>
              {/* Crisp reflective delineator strip */}
              <mesh position={[0, 0.78, 0]}>
                <boxGeometry args={[r.len * 0.92, 0.05, 0.06]} />
                <meshBasicMaterial
                  color={stripeColor}
                  transparent
                  opacity={isPerception ? 0.55 : 0.85}
                />
              </mesh>
            </group>
          ))}
        </group>
      ))}
    </group>
  );
}

// ---------------------------------------------------------------------------
// Exported Main Component: Buildings3D
// ---------------------------------------------------------------------------

export interface Buildings3DProps {
  isPerception: boolean;
}

export function Buildings3D({ isPerception }: Buildings3DProps) {
  const textures = useMemo(() => getFacadeTextures(), []);

  return (
    <group>
      {CITY_MAP.buildings.map((b, idx) => {
        if (b.kind === 'tree') {
          return (
            <StylizedTree
              key={b.id}
              x={b.x}
              z={b.z}
              scale={Math.max(0.85, b.h / 5.5)}
              variant={idx}
              isPerception={isPerception}
            />
          );
        }

        if (isPerception) {
          return <PerceptionBuildingVolume key={b.id} b={b} />;
        }

        switch (b.kind) {
          case 'school':
            return <SchoolBuilding key={b.id} b={b} textures={textures} />;
          case 'mall':
            return <MallBuilding key={b.id} b={b} textures={textures} />;
          case 'residential':
            return <ResidentialHouse key={b.id} b={b} textures={textures} />;
          case 'office':
          case 'shop':
          default:
            return <DowntownTower key={b.id} b={b} textures={textures} />;
        }
      })}

      {/* Extra boulevard, residential yard, and greenbelt trees */}
      {EXTRA_TREES.map((t, i) => (
        <StylizedTree
          key={`extra_tree_${i}`}
          x={t.x}
          z={t.z}
          scale={t.scale}
          variant={t.variant}
          isPerception={isPerception}
        />
      ))}

      {/* Urban streetlamps & parking lot floodlight poles */}
      {STREET_LAMPS.map((lamp, i) => (
        <StreetLamp key={`lamp_${i}`} lamp={lamp} isPerception={isPerception} />
      ))}

      {/* Rocade highway guardrails & reflective edge strips */}
      <RocadeGuardrails isPerception={isPerception} />
    </group>
  );
}
