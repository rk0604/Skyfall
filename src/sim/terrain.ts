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

/** Packed typed-array stride for tree props: [x, y, z, trunkHeight, canopyRadius, variant]. */
export const TREE_STRIDE = 6;
/** Packed typed-array stride for rock props: [x, y, z, scaleX, scaleY, scaleZ, rotY]. */
export const ROCK_STRIDE = 7;

/**
 * Unified 1000x1000 m tri-biome voxel heightmap terrain (pure data, stored in flat typed arrays):
 * - World coordinates span x ∈ [0, width), z ∈ [0, depth) in meters.
 * - Grid columns have horizontal block size `cellSize` (2 m -> 500x500 columns).
 * - West: Mountains (ridges & passes blocking radar LOS)
 * - Center: Jungle (canopy blocks low radar LOS; clearings allow placement)
 * - East: Beach & Sea (open sight lines + ocean wave clutter delaying low locks)
 */
export interface Terrain {
  /** World dimensions in meters. */
  readonly width: number;
  readonly depth: number;
  /** Horizontal block width/depth in meters (2 m on the 1000x1000 m map). */
  readonly cellSize: number;
  /** Number of grid columns along X and Z (width / cellSize, depth / cellSize). */
  readonly gridWidth: number;
  readonly gridDepth: number;
  /** Solid terrain elevation in meters, index = cz * gridWidth + cx. */
  readonly heights: Uint8Array;
  /** Effective radar LOS occlusion height in meters (ground + tree canopy in jungle). */
  readonly losHeights: Uint8Array;
  /** Per-column biome ID (see `BIOME`), index = cz * gridWidth + cx. */
  readonly biomes: Uint8Array;
  /** Packed Float32Array of deterministic jungle trees (stride = TREE_STRIDE). */
  readonly treeData: Float32Array;
  readonly treeCount: number;
  /** Packed Float32Array of deterministic mountain/coastal boulders (stride = ROCK_STRIDE). */
  readonly rockData: Float32Array;
  readonly rockCount: number;
}

export function heightAtCell(t: Terrain, cx: number, cz: number): number {
  if (cx < 0 || cz < 0 || cx >= t.gridWidth || cz >= t.gridDepth) return 0;
  return t.heights[cz * t.gridWidth + cx];
}

export function heightAt(t: Terrain, x: number, z: number): number {
  return heightAtCell(t, Math.floor(x / t.cellSize), Math.floor(z / t.cellSize));
}

export function losHeightAtCell(t: Terrain, cx: number, cz: number): number {
  if (cx < 0 || cz < 0 || cx >= t.gridWidth || cz >= t.gridDepth) return 0;
  return t.losHeights[cz * t.gridWidth + cx];
}

export function losHeightAt(t: Terrain, x: number, z: number): number {
  return losHeightAtCell(t, Math.floor(x / t.cellSize), Math.floor(z / t.cellSize));
}

export function biomeAtCell(t: Terrain, cx: number, cz: number): BiomeId {
  if (cx < 0 || cz < 0 || cx >= t.gridWidth || cz >= t.gridDepth) return BIOME.MOUNTAIN;
  return t.biomes[cz * t.gridWidth + cx] as BiomeId;
}

export function biomeAt(t: Terrain, x: number, z: number): BiomeId {
  return biomeAtCell(t, Math.floor(x / t.cellSize), Math.floor(z / t.cellSize));
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Curved shoreline world x-coordinate separating the eastern beach from open ocean. */
export function coastlineX(z: number, cfg: TerrainConfig = CONFIG.terrain): number {
  const curve = Math.sin(z * 0.0072 + 0.4) * 35 + Math.cos(z * 0.0158) * 14;
  const southPeninsula = smoothstep(cfg.depth * 0.68, cfg.depth * 0.92, z) * 145;
  return cfg.jungleMaxX + 56 + curve + southPeninsula;
}

/** Continuous height + biome classification sampled at world coordinates (x, z) in meters. */
function sampleWorld(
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
  if (x >= shoreX && dcCity > cfg.cityFlatRadius + 14) {
    return { height: cfg.seaLevel, biome: BIOME.SEA };
  }

  let h = cfg.baseHeight + fbm(x * ns, z * ns, seed) * cfg.baseNoise;

  // Western Mountain Ridge (strong in x < mountainMaxX + 55, tapering smoothly into jungle).
  const mountainWeight = 1 - smoothstep(cfg.mountainMaxX - 35, cfg.mountainMaxX + 75, x);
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

  // Foothills, jungle knolls & coastal bluffs.
  for (const hill of cfg.hills) {
    const d2 = (x - hill.x) ** 2 + (z - hill.z) ** 2;
    h += hill.height * Math.exp(-d2 / (2 * hill.radius * hill.radius));
  }

  // Steep mountain border wall along the far-west edge only (east opens to the sea).
  if (x < cfg.sideWallWidth) {
    const k = 1 - x / cfg.sideWallWidth;
    const ws = cfg.sideWallNoiseScale;
    h += cfg.sideWallHeight * k * k * (0.7 + 0.6 * valueNoise(x * ws, z * ws, seed + 3));
  }

  // Gentle slope down toward the eastern sandy shoreline.
  const distToShore = shoreX - x;
  if (distToShore < 82) {
    const shoreBlend = smoothstep(0, 82, distToShore);
    const beachH = 4 + shoreBlend * 5.0;
    h = beachH + (h - beachH) * shoreBlend;
  }

  // Flatten the city plateau.
  const cityBlend = smoothstep(cfg.cityFlatRadius - 14, cfg.cityFlatRadius + 10, dcCity);
  h = cfg.cityGroundHeight + (h - cfg.cityGroundHeight) * cityBlend;

  // Quantize to 2 m vertical voxel steps so 2 m cubes stay crisp & greedy-mesh cleanly!
  const stepY = cfg.cellSize;
  const quantH = Math.round(h / stepY) * stepY;
  const finalH = Math.min(cfg.maxHeight, Math.max(cfg.minHeight, quantH));

  // Classify biome cleanly.
  if (dcCity <= cfg.cityFlatRadius - 6) {
    return { height: finalH, biome: BIOME.CITY };
  }

  // Beach sand strip bordering the eastern ocean.
  if (distToShore < 60 && finalH <= 16) {
    return { height: finalH, biome: BIOME.BEACH };
  }

  // Central Jungle zone (between mountains and beach, north of the southern defensive valley).
  const jungleWestEdge = cfg.mountainMaxX + Math.sin(z * 0.0086) * 28;
  const jungleEastEdge = shoreX - 54;
  const inJungleBand =
    x >= jungleWestEdge &&
    x < jungleEastEdge &&
    z >= 62 &&
    z <= 710 &&
    dcCity > cfg.cityFlatRadius + 18;

  if (inJungleBand) {
    // Sunny clearings where radars/launchers can be placed.
    for (const c of cfg.jungleClearings) {
      const wobble = (valueNoise(x * 0.026, z * 0.026, seed + 71) - 0.5) * 14;
      if (Math.hypot(x - c.x, z - c.z) <= c.radius + wobble) {
        return { height: finalH, biome: BIOME.JUNGLE_CLEARING };
      }
    }
    // High rocky jungle peaks stay open rock; lowland & slopes get dense canopy.
    if (finalH <= 26) {
      return { height: finalH, biome: BIOME.JUNGLE_CANOPY };
    }
    return { height: finalH, biome: BIOME.JUNGLE_CLEARING };
  }

  return { height: finalH, biome: BIOME.MOUNTAIN };
}

/** Build the unified deterministic 1000x1000 m tri-biome terrain in flat typed arrays. */
export function generateTerrain(
  cfg: TerrainConfig = CONFIG.terrain,
  city: CityConfig = CONFIG.city,
): Terrain {
  const cellSize = cfg.cellSize;
  const gridWidth = Math.round(cfg.width / cellSize);
  const gridDepth = Math.round(cfg.depth / cellSize);
  const size = gridWidth * gridDepth;
  const heights = new Uint8Array(size);
  const losHeights = new Uint8Array(size);
  const biomes = new Uint8Array(size);

  for (let cz = 0; cz < gridDepth; cz++) {
    const wz = (cz + 0.5) * cellSize;
    const rowOff = cz * gridWidth;
    for (let cx = 0; cx < gridWidth; cx++) {
      const wx = (cx + 0.5) * cellSize;
      const idx = rowOff + cx;
      const { height, biome } = sampleWorld(wx, wz, cfg, city);
      heights[idx] = height;
      biomes[idx] = biome;
      losHeights[idx] =
        biome === BIOME.JUNGLE_CANOPY
          ? Math.min(255, height + cfg.jungleCanopyHeight)
          : height;
    }
  }

  // Deterministic instanced jungle trees on JUNGLE_CANOPY cells (jittered 7-cell = 14 m grid).
  const treeTmp: number[] = [];
  for (let cz = 3; cz < gridDepth - 3; cz += 7) {
    for (let cx = 3; cx < gridWidth - 3; cx += 7) {
      const ox = Math.floor(hash2(cx, cz, cfg.seed + 101) * 5) - 2;
      const oz = Math.floor(hash2(cx, cz, cfg.seed + 102) * 5) - 2;
      const tx = cx + ox;
      const tz = cz + oz;
      if (tx < 2 || tz < 2 || tx >= gridWidth - 2 || tz >= gridDepth - 2) continue;
      const idx = tz * gridWidth + tx;
      if (biomes[idx] !== BIOME.JUNGLE_CANOPY) continue;
      if (hash2(tx, tz, cfg.seed + 103) > 0.76) continue;

      const rH = hash2(tx, tz, cfg.seed + 104);
      const rC = hash2(tx, tz, cfg.seed + 105);
      treeTmp.push(
        (tx + 0.5) * cellSize,
        heights[idx],
        (tz + 0.5) * cellSize,
        14.0 + rH * 7.5,
        5.5 + rC * 3.2,
        Math.floor(hash2(tx, tz, cfg.seed + 106) * 3),
      );
    }
  }
  const treeData = new Float32Array(treeTmp);
  const treeCount = treeTmp.length / TREE_STRIDE;

  // Deterministic instanced boulders/rocks on mountain slopes & coastal bluffs (32 m grid).
  const rockTmp: number[] = [];
  for (let cz = 8; cz < gridDepth - 8; cz += 16) {
    for (let cx = 8; cx < gridWidth - 8; cx += 16) {
      if (hash2(cx, cz, cfg.seed + 201) > 0.36) continue;
      const idx = cz * gridWidth + cx;
      const b = biomes[idx];
      const h = heights[idx];
      if (b !== BIOME.MOUNTAIN && b !== BIOME.BEACH) continue;
      if (b === BIOME.MOUNTAIN && (h < 10 || h > 56)) continue;
      if (b === BIOME.BEACH && h < 4) continue;
      const s = 3.2 + hash2(cx, cz, cfg.seed + 202) * 4.5;
      rockTmp.push(
        (cx + 0.5) * cellSize,
        h,
        (cz + 0.5) * cellSize,
        s * (0.9 + hash2(cx, cz, cfg.seed + 203) * 0.5),
        s * (0.6 + hash2(cx, cz, cfg.seed + 204) * 0.6),
        s * (0.9 + hash2(cx, cz, cfg.seed + 205) * 0.5),
        hash2(cx, cz, cfg.seed + 206) * Math.PI * 2,
      );
    }
  }
  const rockData = new Float32Array(rockTmp);
  const rockCount = rockTmp.length / ROCK_STRIDE;

  return {
    width: cfg.width,
    depth: cfg.depth,
    cellSize,
    gridWidth,
    gridDepth,
    heights,
    losHeights,
    biomes,
    treeData,
    treeCount,
    rockData,
    rockCount,
  };
}

/**
 * Raymarch a 3D ray directly against the terrain heightmap (no Three.js mesh
 * raycasting). Returns the hit column world centre and surface height, or null.
 */
export function pickTerrainRay(
  t: Terrain,
  origin: Vec3,
  dir: Vec3,
  maxDist = 3600,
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

  const step = Math.max(0.65, t.cellSize * 0.65);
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
      const cx = Math.min(t.gridWidth - 1, Math.max(0, Math.floor(hx / t.cellSize)));
      const cz = Math.min(t.gridDepth - 1, Math.max(0, Math.floor(hz / t.cellSize)));
      return {
        x: (cx + 0.5) * t.cellSize,
        y: heightAtCell(t, cx, cz),
        z: (cz + 0.5) * t.cellSize,
      };
    }
    prevT = dist;
  }
  return null;
}
