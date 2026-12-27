import { CONFIG } from '../config';
import { fbm, valueNoise } from './rng';
import type { Vec3 } from './vec3';

type TerrainConfig = typeof CONFIG.terrain;
type CityConfig = typeof CONFIG.city;

/**
 * Heightmap terrain made of voxel columns. Pure data, no rendering.
 * Column (cx, cz) covers x ∈ [cx, cx+1), z ∈ [cz, cz+1) and is solid for
 * y ∈ [0, height).
 */
export interface Terrain {
  readonly width: number;
  readonly depth: number;
  /** Column heights, index = cz * width + cx. */
  readonly heights: Uint8Array;
}

/** Height of a column by cell index. Outside the map counts as open ground (0). */
export function heightAtCell(t: Terrain, cx: number, cz: number): number {
  if (cx < 0 || cz < 0 || cx >= t.width || cz >= t.depth) return 0;
  return t.heights[cz * t.width + cx];
}

/** Height of the terrain surface under world position (x, z). */
export function heightAt(t: Terrain, x: number, z: number): number {
  return heightAtCell(t, Math.floor(x), Math.floor(z));
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Continuous height field sampled at a cell centre. */
function rawHeight(x: number, z: number, cfg: TerrainConfig, city: CityConfig): number {
  const { seed, ridge } = cfg;
  const ns = cfg.baseNoiseScale;
  let h = cfg.baseHeight + fbm(x * ns, z * ns, seed) * cfg.baseNoise;

  // Ridge running east-west with a wobbling crest line.
  const crestZ = ridge.centerZ + ridge.wobbleAmp * Math.sin(x * ridge.wobbleFreq + 1.3);
  const dz = z - crestZ;
  const peak =
    ridge.minPeak + (ridge.maxPeak - ridge.minPeak) * fbm(x * ridge.peakNoiseScale + 10, 3.7, seed + 1);
  let r = peak * Math.exp(-(dz * dz) / (2 * ridge.width * ridge.width));
  const js = ridge.jaggedNoiseScale;
  r *= 1 - ridge.jagged / 2 + ridge.jagged * valueNoise(x * js, z * js, seed + 2);

  // Passes: flat-bottomed notches through the ridge.
  for (const p of cfg.passes) {
    const dx = Math.max(0, Math.abs(x - p.x) - p.flatWidth);
    const notch = Math.exp(-(dx * dx) / (2 * p.halfWidth * p.halfWidth));
    r *= 1 - notch;
  }
  h += r;

  // Valley hills.
  for (const hill of cfg.hills) {
    const d2 = (x - hill.x) ** 2 + (z - hill.z) ** 2;
    h += hill.height * Math.exp(-d2 / (2 * hill.radius * hill.radius));
  }

  // Side walls framing the level.
  const edge = Math.min(x, cfg.width - x);
  if (edge < cfg.sideWallWidth) {
    const k = 1 - edge / cfg.sideWallWidth;
    const ws = cfg.sideWallNoiseScale;
    h += cfg.sideWallHeight * k * k * (0.7 + 0.6 * valueNoise(x * ws, z * ws, seed + 3));
  }

  // Flatten the city plateau.
  const dc = Math.hypot(x - city.x, z - city.z);
  const blend = smoothstep(cfg.cityFlatRadius - 2, cfg.cityFlatRadius + 1, dc);
  h = cfg.cityGroundHeight + (h - cfg.cityGroundHeight) * blend;

  return h;
}

/** Build the level's terrain. Deterministic: same config → same heights. */
export function generateTerrain(
  cfg: TerrainConfig = CONFIG.terrain,
  city: CityConfig = CONFIG.city,
): Terrain {
  const heights = new Uint8Array(cfg.width * cfg.depth);
  for (let cz = 0; cz < cfg.depth; cz++) {
    for (let cx = 0; cx < cfg.width; cx++) {
      const h = Math.round(rawHeight(cx + 0.5, cz + 0.5, cfg, city));
      heights[cz * cfg.width + cx] = Math.min(cfg.maxHeight, Math.max(cfg.minHeight, h));
    }
  }
  return { width: cfg.width, depth: cfg.depth, heights };
}

/**
 * Raymarch a 3D ray directly against the terrain heightmap (no Three.js mesh
 * raycasting). Returns the hit voxel column centre and surface height, or null.
 */
export function pickTerrainRay(
  t: Terrain,
  origin: Vec3,
  dir: Vec3,
  maxDist = 700,
): Vec3 | null {
  // Find t-interval where the ray is horizontally inside [0, width) x [0, depth).
  let tMin = 0;
  let tMax = maxDist;

  if (Math.abs(dir.x) < 1e-8) {
    if (origin.x < 0 || origin.x >= t.width) return null;
  } else {
    const tx1 = (0 - origin.x) / dir.x;
    const tx2 = (t.width - origin.x) / dir.x;
    tMin = Math.max(tMin, Math.min(tx1, tx2));
    tMax = Math.min(tMax, Math.max(tx1, tx2));
  }

  if (Math.abs(dir.z) < 1e-8) {
    if (origin.z < 0 || origin.z >= t.depth) return null;
  } else {
    const tz1 = (0 - origin.z) / dir.z;
    const tz2 = (t.depth - origin.z) / dir.z;
    tMin = Math.max(tMin, Math.min(tz1, tz2));
    tMax = Math.min(tMax, Math.max(tz1, tz2));
  }

  if (tMax < tMin || tMax <= 0) return null;

  const step = 0.5;
  let prevT = tMin;
  for (let dist = tMin; dist <= tMax; dist += step) {
    const x = origin.x + dir.x * dist;
    const y = origin.y + dir.y * dist;
    const z = origin.z + dir.z * dist;
    if (x < 0 || x >= t.width || z < 0 || z >= t.depth) {
      prevT = dist;
      continue;
    }
    const groundY = heightAt(t, x, z);
    if (y <= groundY) {
      // Binary-search refine the crossing between prevT and dist.
      let lo = prevT;
      let hi = dist;
      for (let i = 0; i < 6; i++) {
        const mid = (lo + hi) * 0.5;
        const mx = origin.x + dir.x * mid;
        const my = origin.y + dir.y * mid;
        const mz = origin.z + dir.z * mid;
        if (my <= heightAt(t, mx, mz)) hi = mid;
        else lo = mid;
      }
      const hx = origin.x + dir.x * hi;
      const hz = origin.z + dir.z * hi;
      const cx = Math.min(t.width - 1, Math.max(0, Math.floor(hx)));
      const cz = Math.min(t.depth - 1, Math.max(0, Math.floor(hz)));
      return { x: cx + 0.5, y: heightAtCell(t, cx, cz), z: cz + 0.5 };
    }
    prevT = dist;
  }
  return null;
}

/** Debug helper: ASCII map of heights (one char per column). */
export function terrainToAscii(t: Terrain): string {
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij';
  const rows: string[] = [];
  for (let cz = 0; cz < t.depth; cz++) {
    let row = '';
    for (let cx = 0; cx < t.width; cx++) row += chars[heightAtCell(t, cx, cz)] ?? '#';
    rows.push(row);
  }
  return rows.join('\n');
}
