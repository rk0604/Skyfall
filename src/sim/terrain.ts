import { CONFIG } from '../config';
import { fbm, hash2, valueNoise } from './rng';
import type { Vec3 } from './vec3';

type TerrainConfig = typeof CONFIG.terrain;
type CityConfig = typeof CONFIG.city;

export const BIOME = {
  MOUNTAIN: 0,
  JUNGLE_CLEARING: 1,
  JUNGLE_CANOPY: 2,
  BEACH: 3,
  SEA: 4,
  CITY: 5,
} as const;

export type BiomeId = (typeof BIOME)[keyof typeof BIOME];

export interface TreeProp {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly trunkHeight: number;
  readonly canopyRadius: number;
  readonly variant: number;
}

export interface RockProp {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly scaleZ: number;
  readonly rotY: number;
}

/**
 * Unified tri-biome voxel heightmap terrain (pure data, no rendering):
 * - West: Mountains (ridges & passes blocking radar LOS)
 * - Center: Jungle (canopy blocks low radar LOS; clearings allow placement)
 * - East: Beach & Sea (open sight lines + ocean wave clutter delaying low locks)
 */
export interface Terrain {
  readonly width: number;
  readonly depth: number;
  /** Solid terrain elevation, index = cz * width + cx. */
  readonly heights: Uint8Array;
  /** Effective radar LOS occlusion height (ground + tree canopy in jungle). */
  readonly losHeights: Uint8Array;
  /** Per-column biome ID (see `BIOME`). */
  readonly biomes: Uint8Array;
  /** Deterministic instanced jungle trees & boulders for rendering. */
  readonly trees: readonly TreeProp[];
  readonly rocks: readonly RockProp[];
}

export function heightAtCell(t: Terrain, cx: number, cz: number): number {
  if (cx < 0 || cz < 0 || cx >= t.width || cz >= t.depth) return 0;
  return t.heights[cz * t.width + cx];
}

export function heightAt(t: Terrain, x: number, z: number): number {
  return heightAtCell(t, Math.floor(x), Math.floor(z));
}

export function losHeightAtCell(t: Terrain, cx: number, cz: number): number {
  if (cx < 0 || cz < 0 || cx >= t.width || cz >= t.depth) return 0;
  return t.losHeights[cz * t.width + cx];
}

export function biomeAtCell(t: Terrain, cx: number, cz: number): BiomeId {
  if (cx < 0 || cz < 0 || cx >= t.width || cz >= t.depth) return BIOME.MOUNTAIN;
  return t.biomes[cz * t.width + cx] as BiomeId;
}

export function biomeAt(t: Terrain, x: number, z: number): BiomeId {
  return biomeAtCell(t, Math.floor(x), Math.floor(z));
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Curved shoreline x-coordinate separating the eastern beach from the open ocean. */
export function coastlineX(z: number, cfg: TerrainConfig = CONFIG.terrain): number {
  // Runs north-south around x≈210 in the north, curving east around the southern bay (z > 205).
  const curve = Math.sin(z * 0.025 + 0.4) * 10 + Math.cos(z * 0.055) * 4;
  const southPeninsula = smoothstep(195, 265, z) * 44;
  return cfg.jungleMaxX + 16 + curve + southPeninsula;
}

/** Continuous height + biome classification sampled at cell centre (x, z). */
function sampleCell(
  x: number,
  z: number,
  cfg: TerrainConfig,
  city: CityConfig,
): { height: number; biome: BiomeId } {
  const { seed, ridge } = cfg;
  const ns = cfg.baseNoiseScale;
  const dcCity = Math.hypot(x - city.x, z - city.z);

  // Eastern sea & sandy beach transition.
  const shoreX = coastlineX(z, cfg);
  if (x >= shoreX && dcCity > cfg.cityFlatRadius + 4) {
    return { height: cfg.seaLevel, biome: BIOME.SEA };
  }

  let h = cfg.baseHeight + fbm(x * ns, z * ns, seed) * cfg.baseNoise;

  // Western Mountain Ridge (strong in x < mountainMaxX + 16, tapering smoothly into jungle).
  const mountainWeight = 1 - smoothstep(cfg.mountainMaxX - 10, cfg.mountainMaxX + 22, x);
  if (mountainWeight > 0.001) {
    const crestZ = ridge.centerZ + ridge.wobbleAmp * Math.sin(x * ridge.wobbleFreq + 1.3);
    const dz = z - crestZ;
    const peak =
      ridge.minPeak +
      (ridge.maxPeak - ridge.minPeak) * fbm(x * ridge.peakNoiseScale + 10, 3.7, seed + 1);
    let r = peak * Math.exp(-(dz * dz) / (2 * ridge.width * ridge.width));
    const js = ridge.jaggedNoiseScale;
    r *= 1 - ridge.jagged / 2 + ridge.jagged * valueNoise(x * js, z * js, seed + 2);

    // Deep flat-bottomed passes through the mountain ridge.
    for (const p of cfg.passes) {
      const dx = Math.max(0, Math.abs(x - p.x) - p.flatWidth);
      const notch = Math.exp(-(dx * dx) / (2 * p.halfWidth * p.halfWidth));
      r *= 1 - notch;
    }
    h += r * mountainWeight;
  }

  // Foothills & jungle knolls & coastal bluffs.
  for (const hill of cfg.hills) {
    const d2 = (x - hill.x) ** 2 + (z - hill.z) ** 2;
    h += hill.height * Math.exp(-d2 / (2 * hill.radius * hill.radius));
  }

  // Steep mountain border wall along the west edge only (east opens to the sea).
  if (x < cfg.sideWallWidth) {
    const k = 1 - x / cfg.sideWallWidth;
    const ws = cfg.sideWallNoiseScale;
    h += cfg.sideWallHeight * k * k * (0.7 + 0.6 * valueNoise(x * ws, z * ws, seed + 3));
  }

  // Gentle slope down toward the eastern sandy shoreline.
  const distToShore = shoreX - x;
  if (distToShore < 24) {
    const shoreBlend = smoothstep(0, 24, distToShore);
    const beachH = 2 + shoreBlend * 2.2;
    h = beachH + (h - beachH) * shoreBlend;
  }

  // Flatten the city plateau.
  const cityBlend = smoothstep(cfg.cityFlatRadius - 4, cfg.cityFlatRadius + 3, dcCity);
  h = cfg.cityGroundHeight + (h - cfg.cityGroundHeight) * cityBlend;

  const finalH = Math.min(cfg.maxHeight, Math.max(cfg.minHeight, Math.round(h)));

  // Classify biome cleanly.
  if (dcCity <= cfg.cityFlatRadius - 2) {
    return { height: finalH, biome: BIOME.CITY };
  }

  // Beach sand strip bordering the eastern ocean.
  if (distToShore < 18 && finalH <= 7) {
    return { height: finalH, biome: BIOME.BEACH };
  }

  // Central Jungle zone (between mountains and beach, north of the southern defensive valley).
  const jungleWestEdge = cfg.mountainMaxX + Math.sin(z * 0.03) * 8;
  const jungleEastEdge = shoreX - 16;
  const inJungleBand =
    x >= jungleWestEdge && x < jungleEastEdge && z >= 18 && z <= 204 && dcCity > cfg.cityFlatRadius + 6;

  if (inJungleBand) {
    // Check if inside one of the sunny clearings where radars/launchers can be placed.
    for (const c of cfg.jungleClearings) {
      const wobble = (valueNoise(x * 0.09, z * 0.09, seed + 71) - 0.5) * 4;
      if (Math.hypot(x - c.x, z - c.z) <= c.radius + wobble) {
        return { height: finalH, biome: BIOME.JUNGLE_CLEARING };
      }
    }
    // High rocky jungle peaks stay clear rock; lowland & slopes get dense canopy!
    if (finalH <= 11) {
      return { height: finalH, biome: BIOME.JUNGLE_CANOPY };
    }
    return { height: finalH, biome: BIOME.JUNGLE_CLEARING };
  }

  return { height: finalH, biome: BIOME.MOUNTAIN };
}

/** Build the unified deterministic 288x288 tri-biome terrain. */
export function generateTerrain(
  cfg: TerrainConfig = CONFIG.terrain,
  city: CityConfig = CONFIG.city,
): Terrain {
  const size = cfg.width * cfg.depth;
  const heights = new Uint8Array(size);
  const losHeights = new Uint8Array(size);
  const biomes = new Uint8Array(size);

  for (let cz = 0; cz < cfg.depth; cz++) {
    for (let cx = 0; cx < cfg.width; cx++) {
      const idx = cz * cfg.width + cx;
      const { height, biome } = sampleCell(cx + 0.5, cz + 0.5, cfg, city);
      heights[idx] = height;
      biomes[idx] = biome;
      // Jungle canopy adds physical tree height to radar LOS occlusion!
      losHeights[idx] =
        biome === BIOME.JUNGLE_CANOPY
          ? Math.min(255, height + cfg.jungleCanopyHeight)
          : height;
    }
  }

  // Deterministic instanced jungle trees on JUNGLE_CANOPY cells (jittered 4x4 grid).
  const trees: TreeProp[] = [];
  for (let cz = 2; cz < cfg.depth - 2; cz += 4) {
    for (let cx = 2; cx < cfg.width - 2; cx += 4) {
      const ox = Math.floor(hash2(cx, cz, cfg.seed + 101) * 3) - 1;
      const oz = Math.floor(hash2(cx, cz, cfg.seed + 102) * 3) - 1;
      const tx = cx + ox;
      const tz = cz + oz;
      if (tx < 1 || tz < 1 || tx >= cfg.width - 1 || tz >= cfg.depth - 1) continue;
      const idx = tz * cfg.width + tx;
      if (biomes[idx] !== BIOME.JUNGLE_CANOPY) continue;
      // Keep ~78% density for organic canopy silhouette while keeping total trees ~600-800.
      if (hash2(tx, tz, cfg.seed + 103) > 0.78) continue;

      const rH = hash2(tx, tz, cfg.seed + 104);
      const rC = hash2(tx, tz, cfg.seed + 105);
      trees.push({
        x: tx + 0.5,
        y: heights[idx],
        z: tz + 0.5,
        trunkHeight: 6.5 + rH * 3.5,
        canopyRadius: 2.3 + rC * 1.4,
        variant: Math.floor(hash2(tx, tz, cfg.seed + 106) * 3),
      });
    }
  }

  // Deterministic instanced boulders/rocks on mountain slopes & coastal bluffs.
  const rocks: RockProp[] = [];
  for (let cz = 4; cz < cfg.depth - 4; cz += 9) {
    for (let cx = 4; cx < cfg.width - 4; cx += 9) {
      if (hash2(cx, cz, cfg.seed + 201) > 0.32) continue;
      const idx = cz * cfg.width + cx;
      const b = biomes[idx];
      const h = heights[idx];
      if (b !== BIOME.MOUNTAIN && b !== BIOME.BEACH) continue;
      if (b === BIOME.MOUNTAIN && (h < 5 || h > 22)) continue;
      if (b === BIOME.BEACH && h < 2) continue;
      const s = 1.1 + hash2(cx, cz, cfg.seed + 202) * 1.8;
      rocks.push({
        x: cx + 0.5,
        y: h,
        z: cz + 0.5,
        scaleX: s * (0.9 + hash2(cx, cz, cfg.seed + 203) * 0.5),
        scaleY: s * (0.6 + hash2(cx, cz, cfg.seed + 204) * 0.6),
        scaleZ: s * (0.9 + hash2(cx, cz, cfg.seed + 205) * 0.5),
        rotY: hash2(cx, cz, cfg.seed + 206) * Math.PI * 2,
      });
    }
  }

  return { width: cfg.width, depth: cfg.depth, heights, losHeights, biomes, trees, rocks };
}

/**
 * Raymarch a 3D ray directly against the terrain heightmap (no Three.js mesh
 * raycasting). Returns the hit voxel column centre and surface height, or null.
 */
export function pickTerrainRay(
  t: Terrain,
  origin: Vec3,
  dir: Vec3,
  maxDist = 1100,
): Vec3 | null {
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

  const step = 0.65;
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
