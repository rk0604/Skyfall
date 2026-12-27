import { CONFIG } from '../config';
import { fbm, hash2, mulberry32, ridgedFbm, valueNoise } from './rng';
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
  RIVER: 6,
  AIRPORT_PAD: 7,
  POWER_PAD: 8,
} as const;

export type BiomeId = (typeof BIOME)[keyof typeof BIOME];

/** Packed typed-array stride for tree props: [x, y, z, trunkHeight, canopyRadius, variant]. */
export const TREE_STRIDE = 6;
/** Packed typed-array stride for rock props: [x, y, z, scaleX, scaleY, scaleZ, rotY]. */
export const ROCK_STRIDE = 7;

export interface TerrainPass {
  readonly x: number;
  readonly z: number;
  readonly flatWidth: number;
  readonly halfWidth: number;
}

export interface RiverSample {
  readonly x: number;
  readonly z: number;
  readonly width: number;
  readonly t: number;
}

interface SeededMassif {
  readonly x: number;
  readonly z: number;
  readonly rx: number;
  readonly rz: number;
  readonly cosA: number;
  readonly sinA: number;
  readonly height: number;
  readonly ridgeOffset: number;
}

interface RiverSeg {
  readonly ax: number;
  readonly az: number;
  readonly bx: number;
  readonly bz: number;
  readonly dx: number;
  readonly dz: number;
  readonly lenSq: number;
  readonly halfW0: number;
  readonly halfW1: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

interface SeededFeatures {
  readonly seed: number;
  readonly ridgeCenterZ: number;
  readonly ridgePhase1: number;
  readonly ridgePhase2: number;
  readonly passes: readonly TerrainPass[];
  readonly massifs: readonly SeededMassif[];
  readonly river: readonly RiverSample[];
  readonly riverBuckets: readonly RiverSeg[][];
  readonly riverMinX: number;
  readonly riverMaxX: number;
  readonly riverMinZ: number;
  readonly riverMaxZ: number;
}

/**
 * Unified 1000x1000 m tri-biome voxel heightmap terrain (pure data, stored in flat typed arrays):
 * - World coordinates span x ∈ [0, width), z ∈ [0, depth) in meters.
 * - Grid columns have horizontal block size `cellSize` (2 m -> 500x500 columns).
 * - Seeded ridged-noise mountains with varied heights, widths, shapes, and passes.
 * - Carved river channel running from the western/northern mountains to the eastern sea.
 * - Guaranteed flat pads for the city, airport, and power plant.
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
  /** Deterministic generation seed for this map. */
  readonly seed: number;
  /** Solid terrain elevation in meters, index = cz * gridWidth + cx. */
  readonly heights: Uint8Array;
  /** Effective radar LOS occlusion height in meters (ground + tree canopy in jungle). */
  readonly losHeights: Uint8Array;
  /** Per-column biome ID (see `BIOME`), index = cz * gridWidth + cx. */
  readonly biomes: Uint8Array;
  /** Seeded mountain passes carved through the northern/western range. */
  readonly passes: readonly TerrainPass[];
  /** River centerline samples from mountain headwaters to the eastern sea. */
  readonly river: readonly RiverSample[];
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

export function isRiverAt(t: Terrain, x: number, z: number): boolean {
  return biomeAt(t, x, z) === BIOME.RIVER;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/** Distance from (x, z) to an axis-aligned rectangle centered at (cx, cz) with half-extents (hw, hd). */
function boxDistance(x: number, z: number, cx: number, cz: number, hw: number, hd: number): number {
  const dx = Math.max(0, Math.abs(x - cx) - hw);
  const dz = Math.max(0, Math.abs(z - cz) - hd);
  return Math.hypot(dx, dz);
}

/** Curved shoreline world x-coordinate separating the eastern beach from open ocean. */
export function coastlineX(z: number, cfg: TerrainConfig = CONFIG.terrain): number {
  const curve = Math.sin(z * 0.0072 + 0.4) * 35 + Math.cos(z * 0.0158) * 14;
  const southPeninsula = smoothstep(cfg.depth * 0.68, cfg.depth * 0.92, z) * 145;
  return cfg.jungleMaxX + 56 + curve + southPeninsula;
}

/** Build deterministic seeded mountain range, passes, asymmetric massifs, and river centerline. */
function buildSeededFeatures(seed: number, cfg: TerrainConfig): SeededFeatures {
  const rand = mulberry32(seed ^ 0x5bf03635);

  const ridgeCenterZ = cfg.ridge.centerZ + (rand() - 0.5) * 44;
  const ridgePhase1 = rand() * Math.PI * 2;
  const ridgePhase2 = rand() * Math.PI * 2;

  const ridgeCrestZ = (x: number): number =>
    ridgeCenterZ +
    cfg.ridge.wobbleAmp * Math.sin(x * cfg.ridge.wobbleFreq + ridgePhase1) +
    cfg.ridge.wobbleAmp * 0.36 * Math.cos(x * cfg.ridge.wobbleFreq * 1.68 + ridgePhase2);

  // 2 primary navigable mountain passes (plus a 3rd high saddle on half the seeds).
  const pass0X = 112 + rand() * 58;
  const pass1X = 272 + rand() * 68;
  const passes: TerrainPass[] = [
    { x: pass0X, z: ridgeCrestZ(pass0X), flatWidth: 20 + rand() * 6, halfWidth: 16 + rand() * 5 },
    { x: pass1X, z: ridgeCrestZ(pass1X), flatWidth: 20 + rand() * 6, halfWidth: 16 + rand() * 5 },
  ];
  if (rand() > 0.45) {
    const pass2X = 196 + rand() * 44;
    passes.push({
      x: pass2X,
      z: ridgeCrestZ(pass2X),
      flatWidth: 14 + rand() * 5,
      halfWidth: 14 + rand() * 4,
    });
  }

  // Build river centerline flowing from western mountain headwaters through central valley to sea.
  // Stays safely north of z = 720 so City/Airport/Power-Plant pads (z ~ 865) remain untouched.
  const headX = 122 + rand() * 78;
  const headZ = Math.max(185, ridgeCrestZ(headX) - 18 + (rand() - 0.5) * 32);
  const endZ = 595 + rand() * 90;
  const endX = coastlineX(endZ, cfg) + 34;

  const ctrl: [number, number][] = [
    [headX, headZ],
    [235 + rand() * 85, 395 + rand() * 75],
    [400 + rand() * 95, 535 + rand() * 70],
    [575 + rand() * 85, 595 + rand() * 75],
    [endX, endZ],
  ];

  const sampleCount = cfg.river.samples;
  const river: RiverSample[] = [];
  const segCount = ctrl.length - 1;
  for (let i = 0; i <= sampleCount; i++) {
    const u = i / sampleCount;
    const f = u * segCount;
    const sIdx = Math.min(segCount - 1, Math.floor(f));
    const lt = f - sIdx;
    const p0 = ctrl[Math.max(0, sIdx - 1)];
    const p1 = ctrl[sIdx];
    const p2 = ctrl[sIdx + 1];
    const p3 = ctrl[Math.min(segCount, sIdx + 2)];
    const x = catmullRom(p0[0], p1[0], p2[0], p3[0], lt);
    const z = catmullRom(p0[1], p1[1], p2[1], p3[1], lt);
    // Tapers from narrow mountain stream to wide valley river to coastal mouth.
    const w =
      u < 0.72
        ? cfg.river.headwaterWidth +
          (cfg.river.valleyWidth - cfg.river.headwaterWidth) * (u / 0.72)
        : cfg.river.valleyWidth +
          (cfg.river.mouthWidth - cfg.river.valleyWidth) * ((u - 0.72) / 0.28);
    river.push({ x, z, width: w, t: u });
  }

  const bankPad = cfg.river.bankWidth + 8;
  const riverSegs: RiverSeg[] = [];
  let riverMinX = Infinity;
  let riverMaxX = -Infinity;
  let riverMinZ = Infinity;
  let riverMaxZ = -Infinity;

  for (let i = 0; i < river.length - 1; i++) {
    const a = river[i];
    const b = river[i + 1];
    const halfW0 = a.width * 0.5;
    const halfW1 = b.width * 0.5;
    const pad = Math.max(halfW0, halfW1) + bankPad;
    const minX = Math.min(a.x, b.x) - pad;
    const maxX = Math.max(a.x, b.x) + pad;
    const minZ = Math.min(a.z, b.z) - pad;
    const maxZ = Math.max(a.z, b.z) + pad;
    if (minX < riverMinX) riverMinX = minX;
    if (maxX > riverMaxX) riverMaxX = maxX;
    if (minZ < riverMinZ) riverMinZ = minZ;
    if (maxZ > riverMaxZ) riverMaxZ = maxZ;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    riverSegs.push({
      ax: a.x,
      az: a.z,
      bx: b.x,
      bz: b.z,
      dx,
      dz,
      lenSq: dx * dx + dz * dz || 1,
      halfW0,
      halfW1,
      minX,
      maxX,
      minZ,
      maxZ,
    });
  }

  // Seeded asymmetric mountain massifs / spurs across the western highlands (varied heights, widths, shapes).
  const massifs: SeededMassif[] = [];
  const zones: [number, number, number, number][] = [
    [115, 215, 445, 565], // West central spur
    [255, 365, 415, 535], // Inner foothill massif
    [105, 195, 625, 725], // Southwest alpine bluff
    [250, 355, 620, 710], // South-central rocky spur
    [175, 295, 115, 190], // Northern alpine outlier behind ridge
  ];
  const count = Math.min(cfg.ridge.massifCount, zones.length);
  for (let i = 0; i < count; i++) {
    const [xMin, xMax, zMin, zMax] = zones[i];
    const angle = rand() * Math.PI;
    const rx = 34 + rand() * 44;
    const rz = 22 + rand() * 34;
    const height =
      cfg.ridge.massifMinHeight +
      rand() * (cfg.ridge.massifMaxHeight - cfg.ridge.massifMinHeight);
    massifs.push({
      x: xMin + rand() * (xMax - xMin),
      z: zMin + rand() * (zMax - zMin),
      rx,
      rz,
      cosA: Math.cos(angle),
      sinA: Math.sin(angle),
      height,
      ridgeOffset: rand() * 50,
    });
  }

  // Partition river segments into 100 m Z-buckets so queryRiver checks ~6-10 segments instead of 84.
  const bucketCount = 10;
  const riverBuckets: RiverSeg[][] = Array.from({ length: bucketCount }, () => []);
  for (const seg of riverSegs) {
    const b0 = Math.max(0, Math.min(bucketCount - 1, Math.floor(seg.minZ / 100)));
    const b1 = Math.max(0, Math.min(bucketCount - 1, Math.floor(seg.maxZ / 100)));
    for (let b = b0; b <= b1; b++) riverBuckets[b].push(seg);
  }

  return {
    seed,
    ridgeCenterZ,
    ridgePhase1,
    ridgePhase2,
    passes,
    massifs,
    river,
    riverBuckets,
    riverMinX,
    riverMaxX,
    riverMinZ,
    riverMaxZ,
  };
}

const riverOut = { dist: 9999, halfWidth: 0 };

/** Fast zero-allocation distance from world (x, z) to river centerline + local half-width. */
function queryRiver(x: number, z: number, feat: SeededFeatures): { dist: number; halfWidth: number } {
  if (x < feat.riverMinX || x > feat.riverMaxX || z < feat.riverMinZ || z > feat.riverMaxZ) {
    riverOut.dist = 9999;
    riverOut.halfWidth = 0;
    return riverOut;
  }
  const bIdx = Math.max(0, Math.min(feat.riverBuckets.length - 1, Math.floor(z / 100)));
  const segs = feat.riverBuckets[bIdx];
  let bestDistSq = 1e9;
  let bestHalfW = 0;

  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (x < seg.minX || x > seg.maxX || z < seg.minZ || z > seg.maxZ) continue;
    let t = ((x - seg.ax) * seg.dx + (z - seg.az) * seg.dz) / seg.lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const px = seg.ax + seg.dx * t;
    const pz = seg.az + seg.dz * t;
    const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestHalfW = seg.halfW0 + (seg.halfW1 - seg.halfW0) * t;
    }
  }
  riverOut.dist = bestDistSq < 1e9 ? Math.sqrt(bestDistSq) : 9999;
  riverOut.halfWidth = bestHalfW;
  return riverOut;
}

const sampleOut = { height: 0, biome: BIOME.MOUNTAIN as BiomeId };

/** Continuous height + biome classification sampled at world coordinates (x, z) in meters. */
function sampleWorld(
  x: number,
  z: number,
  shoreX: number,
  jungleWestEdge: number,
  cfg: TerrainConfig,
  city: CityConfig,
  feat: SeededFeatures,
): { height: number; biome: BiomeId } {
  const { seed } = feat;
  const { ridge, flatPads } = cfg;
  const ns = cfg.baseNoiseScale;
  const dcCity = Math.hypot(x - city.x, z - city.z);

  // Eastern sea transition.
  if (x >= shoreX && dcCity > cfg.cityFlatRadius + 14) {
    sampleOut.height = cfg.seaLevel;
    sampleOut.biome = BIOME.SEA;
    return sampleOut;
  }

  let h = cfg.baseHeight + fbm(x * ns, z * ns, seed) * cfg.baseNoise;

  // 1. Domain-warped seeded ridged-noise mountain range (varied heights, widths, shapes & passes).
  const mountainWeight = 1 - smoothstep(cfg.mountainMaxX - 45, cfg.mountainMaxX + 85, x);
  if (mountainWeight > 0.001) {
    const crestZ =
      feat.ridgeCenterZ +
      ridge.wobbleAmp * Math.sin(x * ridge.wobbleFreq + feat.ridgePhase1) +
      ridge.wobbleAmp * 0.36 * Math.cos(x * ridge.wobbleFreq * 1.68 + feat.ridgePhase2);

    // Vary spine width smoothly along X so peaks range from razorback ridges to broad massifs.
    const widthMod = 0.68 + 0.78 * valueNoise(x * 0.0055 + 4.2, 1.9, seed + 7);
    const localWidth = ridge.width * widthMod;
    const dz = z - crestZ;
    const envelope = Math.exp(-(dz * dz) / (2 * localWidth * localWidth));

    if (envelope > 0.015) {
      const warpX = x + (fbm(x * ridge.warpScale, z * ridge.warpScale, seed + 19) - 0.5) * ridge.warpAmp;
      const warpZ =
        z + (fbm(x * ridge.warpScale + 17.3, z * ridge.warpScale + 9.1, seed + 29) - 0.5) * ridge.warpAmp;

      const peakBand =
        ridge.minPeak +
        (ridge.maxPeak - ridge.minPeak) * fbm(x * ridge.peakNoiseScale + 10, 3.7, seed + 1);
      const ridgedShape = ridgedFbm(
        warpX * ridge.ridgedScale,
        warpZ * ridge.ridgedScale,
        seed + 13,
        3,
      );
      let r = peakBand * envelope * (0.44 + 0.84 * ridgedShape);

      const js = ridge.jaggedNoiseScale;
      r *= 1 - ridge.jagged / 2 + ridge.jagged * valueNoise(x * js, z * js, seed + 2);

      // Carve seeded passes cleanly through the mountain range.
      for (const p of feat.passes) {
        const dx = Math.max(0, Math.abs(x - p.x) - p.flatWidth);
        const notch = Math.exp(-(dx * dx) / (2 * p.halfWidth * p.halfWidth));
        r *= 1 - notch;
      }
      h += r * mountainWeight;
    }
  }

  // 2. Seeded asymmetric ridged mountain spurs & foothills (varied shapes & orientations).
  for (let i = 0; i < feat.massifs.length; i++) {
    const m = feat.massifs[i];
    const lx = x - m.x;
    const lz = z - m.z;
    const maxR = Math.max(m.rx, m.rz) * 2.2;
    if (lx * lx + lz * lz > maxR * maxR) continue;
    const rx = (lx * m.cosA + lz * m.sinA) / m.rx;
    const rz = (-lx * m.sinA + lz * m.cosA) / m.rz;
    const env = Math.exp(-0.5 * (rx * rx + rz * rz));
    if (env > 0.02) {
      const rNoise = ridgedFbm(
        (x + m.ridgeOffset) * 0.0135,
        (z - m.ridgeOffset) * 0.0135,
        seed + 41 + i * 7,
        2,
      );
      h += m.height * env * (0.42 + 0.82 * rNoise);
    }
  }

  // 3. Central & coastal knolls.
  for (const hill of cfg.hills) {
    const d2 = (x - hill.x) ** 2 + (z - hill.z) ** 2;
    if (d2 < hill.radius * hill.radius * 6) {
      h += hill.height * Math.exp(-d2 / (2 * hill.radius * hill.radius));
    }
  }

  // 4. Steep ridged border wall along the far-west edge only (east opens to the sea).
  if (x < cfg.sideWallWidth) {
    const k = 1 - x / cfg.sideWallWidth;
    const ws = cfg.sideWallNoiseScale;
    const rw = 0.55 + 0.75 * ridgedFbm(x * ws, z * ws, seed + 3, 3);
    h += cfg.sideWallHeight * k * k * rw;
  }

  // 5. Gentle slope down toward the eastern sandy shoreline.
  const distToShore = shoreX - x;
  if (distToShore < 82) {
    const shoreBlend = smoothstep(0, 82, distToShore);
    const beachH = cfg.seaLevel + 2 + shoreBlend * 4.0;
    h = beachH + (h - beachH) * shoreBlend;
  }

  // 6. Carve the seeded river channel from the mountains down to the eastern sea.
  const rq = queryRiver(x, z, feat);
  const inRiverChannel = rq.dist <= rq.halfWidth;
  const nearRiverBank = rq.dist <= rq.halfWidth + cfg.river.bankWidth;
  if (inRiverChannel) {
    h = cfg.riverBedHeight;
  } else if (nearRiverBank) {
    const bankT = smoothstep(0, cfg.river.bankWidth, rq.dist - rq.halfWidth);
    const edgeH = cfg.seaLevel + 2; // 6 m banks rising 2 m above water surface
    h = edgeH + (h - edgeH) * bankT;
  }

  // 7. Guarantee flat pads for City, Airport, and Power Plant on EVERY seed!
  const cityBlend = smoothstep(cfg.cityFlatRadius - 14, cfg.cityFlatRadius + 14, dcCity);
  h = cfg.cityGroundHeight + (h - cfg.cityGroundHeight) * cityBlend;

  const ap = flatPads.airport;
  const dAirport = boxDistance(x, z, ap.x, ap.z, ap.halfW, ap.halfD);
  if (dAirport < ap.blend) {
    const apBlend = smoothstep(0, ap.blend, dAirport);
    h = ap.groundHeight + (h - ap.groundHeight) * apBlend;
  }

  const pp = flatPads.powerPlant;
  const dPower = boxDistance(x, z, pp.x, pp.z, pp.halfW, pp.halfD);
  if (dPower < pp.blend) {
    const ppBlend = smoothstep(0, pp.blend, dPower);
    h = pp.groundHeight + (h - pp.groundHeight) * ppBlend;
  }

  // Quantize to 2 m vertical voxel steps so 2 m cubes stay crisp & greedy-mesh cleanly.
  const stepY = cfg.cellSize;
  const quantH = Math.round(h / stepY) * stepY;
  const finalH = Math.min(cfg.maxHeight, Math.max(cfg.minHeight, quantH));

  // Classify biome cleanly (reusing sampleOut for zero per-cell allocations).
  if (inRiverChannel && dAirport > 4 && dPower > 4 && dcCity > cfg.cityFlatRadius) {
    sampleOut.height = cfg.riverBedHeight;
    sampleOut.biome = BIOME.RIVER;
    return sampleOut;
  }
  if (dcCity <= cfg.cityFlatRadius - 6) {
    sampleOut.height = cfg.cityGroundHeight;
    sampleOut.biome = BIOME.CITY;
    return sampleOut;
  }
  if (dAirport <= 0) {
    sampleOut.height = ap.groundHeight;
    sampleOut.biome = BIOME.AIRPORT_PAD;
    return sampleOut;
  }
  if (dPower <= 0) {
    sampleOut.height = pp.groundHeight;
    sampleOut.biome = BIOME.POWER_PAD;
    return sampleOut;
  }

  // Beach sand strip bordering the eastern ocean.
  if (distToShore < 60 && finalH <= 16) {
    sampleOut.height = finalH;
    sampleOut.biome = BIOME.BEACH;
    return sampleOut;
  }

  // Central Jungle zone (open corridor kept clear immediately along the riverbanks).
  const jungleEastEdge = shoreX - 54;
  const inJungleBand =
    x >= jungleWestEdge &&
    x < jungleEastEdge &&
    z >= 62 &&
    z <= 715 &&
    dcCity > cfg.cityFlatRadius + 18 &&
    dAirport > ap.blend &&
    dPower > pp.blend;

  if (inJungleBand) {
    if (rq.dist <= rq.halfWidth + 14) {
      sampleOut.height = finalH;
      sampleOut.biome = BIOME.JUNGLE_CLEARING;
      return sampleOut;
    }
    for (const c of cfg.jungleClearings) {
      const wobble = (valueNoise(x * 0.026, z * 0.026, seed + 71) - 0.5) * 14;
      if (Math.hypot(x - c.x, z - c.z) <= c.radius + wobble) {
        sampleOut.height = finalH;
        sampleOut.biome = BIOME.JUNGLE_CLEARING;
        return sampleOut;
      }
    }
    sampleOut.height = finalH;
    sampleOut.biome = finalH <= 26 ? BIOME.JUNGLE_CANOPY : BIOME.JUNGLE_CLEARING;
    return sampleOut;
  }

  sampleOut.height = finalH;
  sampleOut.biome = BIOME.MOUNTAIN;
  return sampleOut;
}

/**
 * Build the unified deterministic 1000x1000 m tri-biome terrain in flat typed arrays.
 * Pass `seedOverride` to generate a new seeded layout of ridged mountains, passes, and river.
 */
export function generateTerrain(
  cfg: TerrainConfig = CONFIG.terrain,
  city: CityConfig = CONFIG.city,
  seedOverride?: number,
): Terrain {
  const seed = seedOverride !== undefined ? seedOverride : cfg.seed;
  const cellSize = cfg.cellSize;
  const gridWidth = Math.round(cfg.width / cellSize);
  const gridDepth = Math.round(cfg.depth / cellSize);
  const size = gridWidth * gridDepth;
  const heights = new Uint8Array(size);
  const losHeights = new Uint8Array(size);
  const biomes = new Uint8Array(size);

  const features = buildSeededFeatures(seed, cfg);

  for (let cz = 0; cz < gridDepth; cz++) {
    const wz = (cz + 0.5) * cellSize;
    const shoreX = coastlineX(wz, cfg);
    const jungleWestEdge = cfg.mountainMaxX + Math.sin(wz * 0.0086) * 28;
    const rowOff = cz * gridWidth;
    for (let cx = 0; cx < gridWidth; cx++) {
      const wx = (cx + 0.5) * cellSize;
      const idx = rowOff + cx;
      const sample = sampleWorld(wx, wz, shoreX, jungleWestEdge, cfg, city, features);
      heights[idx] = sample.height;
      biomes[idx] = sample.biome;
      losHeights[idx] =
        sample.biome === BIOME.JUNGLE_CANOPY
          ? Math.min(255, sample.height + cfg.jungleCanopyHeight)
          : sample.height;
    }
  }

  // Deterministic instanced jungle trees on JUNGLE_CANOPY cells (jittered 7-cell = 14 m grid).
  const treeTmp: number[] = [];
  for (let cz = 3; cz < gridDepth - 3; cz += 7) {
    for (let cx = 3; cx < gridWidth - 3; cx += 7) {
      const ox = Math.floor(hash2(cx, cz, seed + 101) * 5) - 2;
      const oz = Math.floor(hash2(cx, cz, seed + 102) * 5) - 2;
      const tx = cx + ox;
      const tz = cz + oz;
      if (tx < 2 || tz < 2 || tx >= gridWidth - 2 || tz >= gridDepth - 2) continue;
      const idx = tz * gridWidth + tx;
      if (biomes[idx] !== BIOME.JUNGLE_CANOPY) continue;
      if (hash2(tx, tz, seed + 103) > 0.76) continue;

      const rH = hash2(tx, tz, seed + 104);
      const rC = hash2(tx, tz, seed + 105);
      treeTmp.push(
        (tx + 0.5) * cellSize,
        heights[idx],
        (tz + 0.5) * cellSize,
        14.0 + rH * 7.5,
        5.5 + rC * 3.2,
        Math.floor(hash2(tx, tz, seed + 106) * 3),
      );
    }
  }
  const treeData = new Float32Array(treeTmp);
  const treeCount = treeTmp.length / TREE_STRIDE;

  // Deterministic instanced boulders/rocks on mountain slopes & coastal bluffs (32 m grid).
  const rockTmp: number[] = [];
  for (let cz = 8; cz < gridDepth - 8; cz += 16) {
    for (let cx = 8; cx < gridWidth - 8; cx += 16) {
      if (hash2(cx, cz, seed + 201) > 0.36) continue;
      const idx = cz * gridWidth + cx;
      const b = biomes[idx];
      const h = heights[idx];
      if (b !== BIOME.MOUNTAIN && b !== BIOME.BEACH) continue;
      if (b === BIOME.MOUNTAIN && (h < 10 || h > 58)) continue;
      if (b === BIOME.BEACH && h < 6) continue;
      const s = 3.2 + hash2(cx, cz, seed + 202) * 4.5;
      rockTmp.push(
        (cx + 0.5) * cellSize,
        h,
        (cz + 0.5) * cellSize,
        s * (0.9 + hash2(cx, cz, seed + 203) * 0.5),
        s * (0.6 + hash2(cx, cz, seed + 204) * 0.6),
        s * (0.9 + hash2(cx, cz, seed + 205) * 0.5),
        hash2(cx, cz, seed + 206) * Math.PI * 2,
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
    seed,
    heights,
    losHeights,
    biomes,
    passes: features.passes,
    river: features.river,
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
