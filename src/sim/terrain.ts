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
  WETLAND: 9,
  SEA_CLIFF: 10,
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

export interface SeaCliffZone {
  readonly zCenter: number;
  readonly halfLenZ: number;
  readonly depthInland: number;
  readonly height: number;
}

interface SeededFeatures {
  readonly seed: number;
  readonly ridgeCenterZ: number;
  readonly ridgePhase1: number;
  readonly ridgePhase2: number;
  readonly mountainReachX: number;
  readonly forestShiftX: number;
  readonly forestShiftZ: number;
  readonly passes: readonly TerrainPass[];
  readonly massifs: readonly SeededMassif[];
  readonly river: readonly RiverSample[];
  readonly riverBranches: readonly (readonly RiverSample[])[];
  readonly deltaCenterX: number;
  readonly deltaCenterZ: number;
  readonly deltaRadiusX: number;
  readonly deltaRadiusZ: number;
  readonly seaCliffs: readonly SeaCliffZone[];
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
  /** Main river, mountain tributary, and braided wetland delta distributary channels. */
  readonly riverBranches?: readonly (readonly RiverSample[])[];
  /** Steep coastal headland sea cliffs that occlude radar LOS over the ocean. */
  readonly seaCliffs?: readonly SeaCliffZone[];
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
  const s = cfg.width / 1000;
  const zn = z / s;
  const curve =
    (Math.sin(zn * 0.0068 + 0.4) * 38 +
      Math.cos(zn * 0.0145 + 1.1) * 18 +
      Math.sin(zn * 0.029 - 0.7) * 7) *
    s;
  const southPeninsula = smoothstep(cfg.depth * 0.64, cfg.depth * 0.94, z) * 140 * s;
  return cfg.jungleMaxX + 54 * s + curve + southPeninsula;
}

/** Build deterministic seeded mountain range, passes, asymmetric massifs, and river centerline. */
function buildSeededFeatures(seed: number, cfg: TerrainConfig): SeededFeatures {
  const rand = mulberry32(seed ^ 0x5bf03635);
  const s = cfg.width / 1000;

  const ridgeCenterZ = cfg.ridge.centerZ + (rand() - 0.5) * 44 * s;
  const ridgePhase1 = rand() * Math.PI * 2;
  const ridgePhase2 = rand() * Math.PI * 2;

  const ridgeCrestZ = (x: number): number =>
    ridgeCenterZ +
    cfg.ridge.wobbleAmp * Math.sin(x * cfg.ridge.wobbleFreq + ridgePhase1) +
    cfg.ridge.wobbleAmp * 0.36 * Math.cos(x * cfg.ridge.wobbleFreq * 1.68 + ridgePhase2);

  // 2 primary navigable mountain passes (plus a 3rd high saddle on half the seeds).
  const pass0X = (112 + rand() * 58) * s;
  const pass1X = (272 + rand() * 68) * s;
  const passes: TerrainPass[] = [
    { x: pass0X, z: ridgeCrestZ(pass0X), flatWidth: (20 + rand() * 6) * s, halfWidth: (16 + rand() * 5) * s },
    { x: pass1X, z: ridgeCrestZ(pass1X), flatWidth: (20 + rand() * 6) * s, halfWidth: (16 + rand() * 5) * s },
  ];
  if (rand() > 0.45) {
    const pass2X = (196 + rand() * 44) * s;
    passes.push({
      x: pass2X,
      z: ridgeCrestZ(pass2X),
      flatWidth: (14 + rand() * 5) * s,
      halfWidth: (14 + rand() * 4) * s,
    });
  }

  // Build naturally meandering main river from seeded headwaters to the eastern sea,
  // plus a seeded tributary fork and a braided wetland delta where the river meets the sea!
  const headX = (95 + rand() * 145) * s;
  const headZ = Math.max(150 * s, ridgeCrestZ(headX) - 18 * s + (rand() - 0.5) * 40 * s);
  const endZ = (470 + rand() * 165) * s;
  const endX = coastlineX(endZ, cfg) + 28 * s;
  const bendDir = rand() > 0.5 ? 1 : -1;

  const sampleSpline = (
    ctrlPts: [number, number][],
    samples: number,
    wStart: number,
    wMid: number,
    wEnd: number,
  ): RiverSample[] => {
    const out: RiverSample[] = [];
    const segs = ctrlPts.length - 1;
    for (let i = 0; i <= samples; i++) {
      const u = i / samples;
      const f = u * segs;
      const sIdx = Math.min(segs - 1, Math.floor(f));
      const lt = f - sIdx;
      const p0 = ctrlPts[Math.max(0, sIdx - 1)];
      const p1 = ctrlPts[sIdx];
      const p2 = ctrlPts[sIdx + 1];
      const p3 = ctrlPts[Math.min(segs, sIdx + 2)];
      const x = catmullRom(p0[0], p1[0], p2[0], p3[0], lt);
      const z = catmullRom(p0[1], p1[1], p2[1], p3[1], lt);
      const w = u < 0.7 ? wStart + (wMid - wStart) * (u / 0.7) : wMid + (wEnd - wMid) * ((u - 0.7) / 0.3);
      out.push({ x, z, width: w, t: u });
    }
    return out;
  };

  const ctrl: [number, number][] = [
    [headX, headZ],
    [(185 + rand() * 65) * s, (295 + rand() * 55 + bendDir * 42) * s],
    [(290 + rand() * 70) * s, (465 + rand() * 65 - bendDir * 58) * s],
    [(405 + rand() * 75) * s, (430 + rand() * 75 + bendDir * 64) * s],
    [(520 + rand() * 65) * s, (560 + rand() * 60 - bendDir * 52) * s],
    [(620 + rand() * 50) * s, endZ + bendDir * 24 * s],
    [endX, endZ],
  ];

  const river = sampleSpline(
    ctrl,
    cfg.river.samples,
    cfg.river.headwaterWidth,
    cfg.river.valleyWidth,
    cfg.river.mouthWidth,
  );

  // Seeded northern/central tributary feeding into the mid-river confluence!
  const confPt = river[Math.floor(river.length * 0.48)];
  const tribStartX = Math.min(cfg.width * 0.64, Math.max(180 * s, confPt.x + (rand() - 0.35) * 180 * s));
  const tribStartZ = (115 + rand() * 95) * s;
  const tribCtrl: [number, number][] = [
    [tribStartX, tribStartZ],
    [(tribStartX + confPt.x) * 0.5 + bendDir * 44 * s, (tribStartZ + confPt.z) * 0.45],
    [(tribStartX + confPt.x) * 0.5 - bendDir * 26 * s, (tribStartZ + confPt.z) * 0.76],
    [confPt.x, confPt.z],
  ];
  const tributary = sampleSpline(
    tribCtrl,
    26,
    cfg.river.headwaterWidth * 0.72,
    cfg.river.headwaterWidth * 0.95,
    cfg.river.valleyWidth * 0.7,
  );

  // Braided Wetland Delta: split into north & south distributaries ~520 m inland from the sea!
  const apexPt = river[Math.floor(river.length * 0.78)];
  const northMouthZ = Math.max(220 * s, endZ - (58 + rand() * 34) * s);
  const southMouthZ = Math.min(685 * s, endZ + (56 + rand() * 34) * s);
  const northMouthX = coastlineX(northMouthZ, cfg) + 28 * s;
  const southMouthX = coastlineX(southMouthZ, cfg) + 28 * s;

  const deltaNorth = sampleSpline(
    [
      [apexPt.x, apexPt.z],
      [(apexPt.x + northMouthX) * 0.48, apexPt.z - 28 * s],
      [(apexPt.x + northMouthX) * 0.78, northMouthZ + 12 * s],
      [northMouthX, northMouthZ],
    ],
    20,
    cfg.river.valleyWidth * 0.62,
    cfg.river.valleyWidth * 0.56,
    cfg.river.mouthWidth * 0.58,
  );
  const deltaSouth = sampleSpline(
    [
      [apexPt.x, apexPt.z],
      [(apexPt.x + southMouthX) * 0.46, apexPt.z + 30 * s],
      [(apexPt.x + southMouthX) * 0.78, southMouthZ - 12 * s],
      [southMouthX, southMouthZ],
    ],
    20,
    cfg.river.valleyWidth * 0.62,
    cfg.river.valleyWidth * 0.56,
    cfg.river.mouthWidth * 0.58,
  );

  const riverBranches: RiverSample[][] = [river, tributary, deltaNorth, deltaSouth];
  const deltaCenterX = (apexPt.x + endX) * 0.54;
  const deltaCenterZ = (northMouthZ + southMouthZ) * 0.5;
  const deltaRadiusX = Math.max(130 * s, (endX - apexPt.x) * 0.66);
  const deltaRadiusZ = Math.max(92 * s, (southMouthZ - northMouthZ) * 0.68);

  const bankPad = cfg.river.bankWidth + 8;
  const riverSegs: RiverSeg[] = [];
  let riverMinX = Infinity;
  let riverMaxX = -Infinity;
  let riverMinZ = Infinity;
  let riverMaxZ = -Infinity;

  for (const branch of riverBranches) {
    for (let i = 0; i < branch.length - 1; i++) {
      const a = branch[i];
      const b = branch[i + 1];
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
  }

  // Steep Coastal Sea Cliffs along the eastern shoreline that create radar blind spots over the ocean!
  // Strictly clear of the wetland delta mouth and the southern coastal Port (z in [2920, 3400]).
  const seaCliffs: SeaCliffZone[] = [];
  const northCliffZ = Math.min(northMouthZ - 115 * s, (175 + rand() * 110) * s);
  if (northCliffZ > 95 * s) {
    seaCliffs.push({
      zCenter: northCliffZ,
      halfLenZ: (72 + rand() * 42) * s,
      depthInland: (42 + rand() * 22) * s,
      height: 60 + rand() * 32,
    });
  }
  const southGapTop = southMouthZ + 75 * s;
  const southGapBot = CONFIG.port.z - CONFIG.port.quayHalfD - 90 * s;
  if (southGapBot - southGapTop > 90 * s) {
    const midZ = (southGapTop + southGapBot) * 0.5;
    seaCliffs.push({
      zCenter: midZ,
      halfLenZ: Math.min(82 * s, (southGapBot - southGapTop) * 0.42),
      depthInland: (38 + rand() * 20) * s,
      height: 56 + rand() * 30,
    });
  }

  // Dynamic per-seed mountain reach & forest macro-offset (breaks fixed left-mountains / top-right-forest!).
  const mountainReachX = (340 + rand() * 135) * s;
  const forestShiftX = (rand() - 0.5) * 420 * s;
  const forestShiftZ = (rand() - 0.5) * 260 * s;

  // Seeded asymmetric mountain massifs scattered across west, center, AND north-east highlands!
  const massifs: SeededMassif[] = [];
  const zones: [number, number, number, number][] = [
    [105 * s, 215 * s, 445 * s, 575 * s], // West central spur
    [255 * s, 385 * s, 415 * s, 545 * s], // Central valley massif
    [100 * s, 210 * s, 615 * s, 725 * s], // Southwest alpine bluff
    [260 * s, 415 * s, 605 * s, 715 * s], // South-central rocky spur
    [175 * s, 320 * s, 105 * s, 190 * s], // Northern alpine outlier
    [545 * s, 650 * s, 115 * s, 245 * s], // Northeast highland ridge (east of clearing corridor)
    [560 * s, 655 * s, 355 * s, 465 * s], // East-central interior bluff
  ];
  for (let i = 0; i < zones.length; i++) {
    const [xMin, xMax, zMin, zMax] = zones[i];
    if (i >= 5 && rand() < 0.3) continue;
    const angle = rand() * Math.PI;
    const rx = (32 + rand() * 46) * s;
    const rz = (22 + rand() * 36) * s;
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
      ridgeOffset: rand() * 50 * s,
    });
  }

  // Partition river segments into 10 Z-buckets so queryRiver checks ~8-15 segments instead of all.
  const bucketCount = 10;
  const bucketSpan = cfg.depth / bucketCount;
  const riverBuckets: RiverSeg[][] = Array.from({ length: bucketCount }, () => []);
  for (const seg of riverSegs) {
    const b0 = Math.max(0, Math.min(bucketCount - 1, Math.floor(seg.minZ / bucketSpan)));
    const b1 = Math.max(0, Math.min(bucketCount - 1, Math.floor(seg.maxZ / bucketSpan)));
    for (let b = b0; b <= b1; b++) riverBuckets[b].push(seg);
  }

  return {
    seed,
    ridgeCenterZ,
    ridgePhase1,
    ridgePhase2,
    mountainReachX,
    forestShiftX,
    forestShiftZ,
    passes,
    massifs,
    river,
    riverBranches,
    deltaCenterX,
    deltaCenterZ,
    deltaRadiusX,
    deltaRadiusZ,
    seaCliffs,
    riverBuckets,
    riverMinX,
    riverMaxX,
    riverMinZ,
    riverMaxZ,
  };
}

const riverOut = { dist: 9999, halfWidth: 0 };

/** Fast zero-allocation distance from world (x, z) to river centerline + local half-width. */
function queryRiver(x: number, z: number, depth: number, feat: SeededFeatures): { dist: number; halfWidth: number } {
  if (x < feat.riverMinX || x > feat.riverMaxX || z < feat.riverMinZ || z > feat.riverMaxZ) {
    riverOut.dist = 9999;
    riverOut.halfWidth = 0;
    return riverOut;
  }
  const bucketSpan = depth / feat.riverBuckets.length;
  const bIdx = Math.max(0, Math.min(feat.riverBuckets.length - 1, Math.floor(z / bucketSpan)));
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
  const s = cfg.width / 1000;
  const ns = cfg.baseNoiseScale;
  const dcCity = Math.hypot(x - city.x, z - city.z);

  // Eastern sea transition.
  if (x >= shoreX && dcCity > cfg.cityFlatRadius + 14 * s) {
    sampleOut.height = cfg.seaLevel;
    sampleOut.biome = BIOME.SEA;
    return sampleOut;
  }

  let h = cfg.baseHeight + fbm(x * ns, z * ns, seed) * cfg.baseNoise;

  // 1. Domain-warped seeded ridged-noise mountain range (dynamic per-seed east-west reach!).
  const mountainWeight = 1 - smoothstep(feat.mountainReachX - 55 * s, feat.mountainReachX + 95 * s, x);
  if (mountainWeight > 0.001) {
    const crestZ =
      feat.ridgeCenterZ +
      ridge.wobbleAmp * Math.sin(x * ridge.wobbleFreq + feat.ridgePhase1) +
      ridge.wobbleAmp * 0.36 * Math.cos(x * ridge.wobbleFreq * 1.68 + feat.ridgePhase2);

    // Vary spine width smoothly along X so peaks range from razorback ridges to broad massifs.
    const widthMod = 0.68 + 0.78 * valueNoise((x / s) * 0.0055 + 4.2, 1.9, seed + 7);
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
  const massifNoiseScale = 0.0135 / s;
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
        (x + m.ridgeOffset) * massifNoiseScale,
        (z - m.ridgeOffset) * massifNoiseScale,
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

  // 5. Coastal shoreline: either steep Sea Cliffs (radar-occluding headlands) or gentle sandy beach.
  const distToShore = shoreX - x;
  let cliffStrength = 0;
  let cliffTargetH = 0;
  for (let i = 0; i < feat.seaCliffs.length; i++) {
    const sc = feat.seaCliffs[i];
    const dz = Math.abs(z - sc.zCenter);
    if (dz < sc.halfLenZ * 1.3 && distToShore < sc.depthInland * 1.45) {
      const zEnv = 1 - smoothstep(sc.halfLenZ * 0.65, sc.halfLenZ * 1.25, dz);
      const seawardFace = smoothstep(0, 12, distToShore);
      const inlandTaper = 1 - smoothstep(sc.depthInland * 0.45, sc.depthInland * 1.4, distToShore);
      const env = zEnv * seawardFace * inlandTaper;
      if (env > cliffStrength) {
        cliffStrength = env;
        const crag = 0.8 + 0.35 * ridgedFbm((x / s) * 0.025, (z / s) * 0.025, seed + 109 + i * 11, 2);
        cliffTargetH = sc.height * crag;
      }
    }
  }

  if (cliffStrength > 0.04) {
    h = Math.max(h, cfg.seaLevel + cliffTargetH * cliffStrength);
  } else {
    const shoreSlopeWidth = 82 * s;
    if (distToShore < shoreSlopeWidth) {
      const shoreBlend = smoothstep(0, shoreSlopeWidth, distToShore);
      const beachH = cfg.seaLevel + cfg.cellSize + shoreBlend * cfg.cellSize * 1.5;
      h = beachH + (h - beachH) * shoreBlend;
    }
  }

  // 5a. Low-lying Wetland Delta apron where the braided river meets the eastern sea!
  const ddx = (x - feat.deltaCenterX) / feat.deltaRadiusX;
  const ddz = (z - feat.deltaCenterZ) / feat.deltaRadiusZ;
  const deltaDistSq = ddx * ddx + ddz * ddz;
  const inWetlandDelta = deltaDistSq < 1.0 && distToShore > 0;
  if (deltaDistSq < 1.35) {
    const deltaFlat = 1 - smoothstep(0.65, 1.32, Math.sqrt(deltaDistSq));
    const marshH = cfg.seaLevel + cfg.cellSize;
    h = h + (marshH - h) * deltaFlat;
  }

  // 5b. 9C Coastal Port harbour basin (guaranteed open sea east of quay) & flat dock apron on shore.
  const port = CONFIG.port;
  const inPortHarbour =
    x >= port.quayX + 10 &&
    x <= port.quayX + 280 &&
    Math.abs(z - port.z) <= port.quayHalfD + 36;
  if (inPortHarbour) {
    sampleOut.height = cfg.seaLevel;
    sampleOut.biome = BIOME.SEA;
    return sampleOut;
  }
  const portApronCx = port.quayX - port.apronWidth * 0.5 + 4;
  const dPortApron = boxDistance(x, z, portApronCx, port.z, port.apronWidth * 0.5 + 4, port.quayHalfD);
  if (dPortApron < 52 * s) {
    const portBlend = smoothstep(0, 52 * s, dPortApron);
    h = port.groundY + (h - port.groundY) * portBlend;
  }

  // 6. Carve the seeded river channel from the mountains down to the eastern sea.
  const rq = queryRiver(x, z, cfg.depth, feat);
  const inRiverChannel = rq.dist <= rq.halfWidth;
  const nearRiverBank = rq.dist <= rq.halfWidth + cfg.river.bankWidth;
  if (inRiverChannel) {
    h = cfg.riverBedHeight;
  } else if (nearRiverBank) {
    const bankT = smoothstep(0, cfg.river.bankWidth, rq.dist - rq.halfWidth);
    const edgeH = cfg.seaLevel + cfg.cellSize; // banks rising 1 voxel above water surface
    h = edgeH + (h - edgeH) * bankT;
  }

  // 7. Guarantee flat pads for City, Airport, and Power Plant on EVERY seed, with organic outer transitions.
  const ap = flatPads.airport;
  const pp = flatPads.powerPlant;
  const dAirport = boxDistance(x, z, ap.x, ap.z, ap.halfW, ap.halfD);
  const dPower = boxDistance(x, z, pp.x, pp.z, pp.halfW, pp.halfD);
  const nearCityPad = dcCity < cfg.cityFlatRadius + 82 * s;
  const nearApPad = dAirport < ap.blend * 1.8;
  const nearPpPad = dPower < pp.blend * 1.8;

  if (nearCityPad || nearApPad || nearPpPad) {
    const padJitter = (valueNoise((x / s) * 0.018, (z / s) * 0.018, seed + 83) - 0.5) * 44 * s;
    if (nearCityPad) {
      const cityBlend = smoothstep(cfg.cityFlatRadius - 12 * s, cfg.cityFlatRadius + 58 * s + padJitter, dcCity);
      h = cfg.cityGroundHeight + (h - cfg.cityGroundHeight) * cityBlend;
    }
    if (nearApPad) {
      const apBlendRange = ap.blend * 1.45 + Math.max(0, padJitter * 0.6);
      if (dAirport < apBlendRange) {
        const apBlend = smoothstep(0, apBlendRange, dAirport);
        h = ap.groundHeight + (h - ap.groundHeight) * apBlend;
      }
    }
    if (nearPpPad) {
      const ppBlendRange = pp.blend * 1.45 + Math.max(0, padJitter * 0.6);
      if (dPower < ppBlendRange) {
        const ppBlend = smoothstep(0, ppBlendRange, dPower);
        h = pp.groundHeight + (h - pp.groundHeight) * ppBlend;
      }
    }
  }

  // Quantize to vertical voxel steps so cubes stay crisp & greedy-mesh cleanly.
  const stepY = cfg.cellSize;
  const quantH = Math.round(h / stepY) * stepY;
  const finalH = Math.min(cfg.maxHeight, Math.max(cfg.minHeight, quantH));

  // Classify biome cleanly (reusing sampleOut for zero per-cell allocations).
  if (inRiverChannel && dAirport > 4 * s && dPower > 4 * s && dcCity > cfg.cityFlatRadius) {
    sampleOut.height = cfg.riverBedHeight;
    sampleOut.biome = BIOME.RIVER;
    return sampleOut;
  }
  if (dcCity <= cfg.cityFlatRadius - 6 * s) {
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
  if (dPortApron <= 0) {
    sampleOut.height = port.groundY;
    sampleOut.biome = BIOME.POWER_PAD;
    return sampleOut;
  }

  // Coastal Sea Cliffs (steep rocky headlands overlooking the ocean)
  if (cliffStrength > 0.22 && finalH >= cfg.seaLevel + 16) {
    sampleOut.height = finalH;
    sampleOut.biome = BIOME.SEA_CLIFF;
    return sampleOut;
  }

  // Low-lying Wetland Delta islands between braided distributary channels
  if (inWetlandDelta && finalH <= cfg.seaLevel + 12) {
    sampleOut.height = finalH;
    sampleOut.biome = BIOME.WETLAND;
    return sampleOut;
  }

  // Beach sand strip bordering the eastern ocean (organic noise-modulated dune edge).
  if (distToShore < 85 * s && finalH <= cfg.seaLevel + 16) {
    const beachNoise = (fbm((x / s) * 0.022, (z / s) * 0.022, seed + 59) - 0.5) * 26 * s;
    if (distToShore < 56 * s + beachNoise) {
      sampleOut.height = finalH;
      sampleOut.biome = BIOME.BEACH;
      return sampleOut;
    }
  }

  // Dynamic Seeded Forest / Jungle Biome (varies organically across west, center & east per seed!)
  // Keeps the southern defensive valley (z > 690*s) open meadow for radar & launcher placement.
  if (
    x >= 95 * s &&
    x < shoreX - 24 * s &&
    z >= 45 * s &&
    z <= 695 * s &&
    finalH <= 36 &&
    dcCity > cfg.cityFlatRadius + 24 * s &&
    dAirport > ap.blend &&
    dPower > pp.blend
  ) {
    const nx = x / s;
    const nz = z / s;
    const macroField = fbm(
      (x + feat.forestShiftX) * 0.00055,
      (z + feat.forestShiftZ) * 0.00055,
      seed + 131,
    );
    const inClassicZone =
      x >= jungleWestEdge - 60 * s &&
      x < shoreX - 48 * s &&
      z >= 100 * s &&
      z <= 680 * s;
    const inForestRegion = macroField > 0.44 || inClassicZone;

    if (inForestRegion) {
      // Organic riverbank clearing corridor with wavy treeline edge
      const riverTreeWobble = (valueNoise(nx * 0.045, nz * 0.045, seed + 73) - 0.5) * 22 * s;
      if (rq.dist <= rq.halfWidth + 14 * s + riverTreeWobble) {
        sampleOut.height = finalH;
        sampleOut.biome = BIOME.JUNGLE_CLEARING;
        return sampleOut;
      }

      // Domain-warped organic forest density field creates natural irregular meadows & corridors.
      const wx = nx + (fbm(nx * 0.011, nz * 0.011, seed + 71) - 0.5) * 115;
      const wz = nz + (fbm(nx * 0.011 + 23.1, nz * 0.011 + 9.7, seed + 79) - 0.5) * 115;
      const forestNoise = fbm(wx * 0.014, wz * 0.014, seed + 89);

      // Guarantee usable glades around clearing anchor coordinates, but heavily warped so they
      // blend organically into the FBM meadow network instead of reading as circles/semi-circles!
      let clearingPull = 0;
      for (const c of cfg.jungleClearings) {
        const dx = (x - c.x) / (c.radius * 0.85);
        const dz = (z - c.z) / (c.radius * 0.85);
        const dSq = dx * dx + dz * dz;
        if (dSq < 1.6) {
          const core = Math.exp(-dSq * 1.45);
          if (core > clearingPull) clearingPull = core;
        }
      }

      // Combine natural FBM glade field + anchor glade pull; fade canopy gently near the outer macro edges.
      const southFade = smoothstep(695 * s, 615 * s, z);
      const macroFade = smoothstep(0.42, 0.56, macroField);
      const edgeFactor = Math.min(southFade, inClassicZone ? 1 : macroFade);
      const density = forestNoise * (0.55 + 0.45 * edgeFactor) - clearingPull * 0.72;

      sampleOut.height = finalH;
      if (finalH > cfg.baseHeight + 32 || density < 0.34) {
        sampleOut.biome = BIOME.JUNGLE_CLEARING;
      } else {
        sampleOut.biome = BIOME.JUNGLE_CANOPY;
      }
      return sampleOut;
    }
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

  const s = cfg.width / 1000;
  for (let cz = 0; cz < gridDepth; cz++) {
    const wz = (cz + 0.5) * cellSize;
    const shoreX = coastlineX(wz, cfg);
    const jungleWestEdge = cfg.mountainMaxX + Math.sin((wz / s) * 0.0086) * 28 * s;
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

  // Deterministic instanced jungle trees on JUNGLE_CANOPY cells with wide organic jitter.
  const treeStep = cellSize >= 4 ? 9 : 7;
  const treeScale = cellSize >= 4 ? 1.85 : 1.0;
  const treeTmp: number[] = [];
  for (let cz = 4; cz < gridDepth - 4; cz += treeStep) {
    for (let cx = 4; cx < gridWidth - 4; cx += treeStep) {
      const ox = Math.floor(hash2(cx, cz, seed + 101) * 7) - 3;
      const oz = Math.floor(hash2(cx, cz, seed + 102) * 7) - 3;
      const tx = cx + ox;
      const tz = cz + oz;
      if (tx < 2 || tz < 2 || tx >= gridWidth - 2 || tz >= gridDepth - 2) continue;
      const idx = tz * gridWidth + tx;
      if (biomes[idx] !== BIOME.JUNGLE_CANOPY) continue;
      if (hash2(tx, tz, seed + 103) > 0.78) continue;

      const rH = hash2(tx, tz, seed + 104);
      const rC = hash2(tx, tz, seed + 105);
      treeTmp.push(
        (tx + 0.5) * cellSize,
        heights[idx],
        (tz + 0.5) * cellSize,
        (13.0 + rH * 9.0) * treeScale,
        (5.2 + rC * 3.8) * treeScale,
        Math.floor(hash2(tx, tz, seed + 106) * 3),
      );
    }
  }
  const treeData = new Float32Array(treeTmp);
  const treeCount = treeTmp.length / TREE_STRIDE;

  // Deterministic instanced boulders/rocks on mountain slopes & coastal bluffs.
  const rockStep = cellSize >= 4 ? 22 : 16;
  const rockScale = cellSize >= 4 ? 2.1 : 1.0;
  const rockTmp: number[] = [];
  for (let cz = 8; cz < gridDepth - 8; cz += rockStep) {
    for (let cx = 8; cx < gridWidth - 8; cx += rockStep) {
      if (hash2(cx, cz, seed + 201) > 0.36) continue;
      const idx = cz * gridWidth + cx;
      const b = biomes[idx];
      const h = heights[idx];
      if (b !== BIOME.MOUNTAIN && b !== BIOME.BEACH) continue;
      if (b === BIOME.MOUNTAIN && (h < 12 || h > 110)) continue;
      if (b === BIOME.BEACH && h < 8) continue;
      const sc = (3.2 + hash2(cx, cz, seed + 202) * 4.5) * rockScale;
      rockTmp.push(
        (cx + 0.5) * cellSize,
        h,
        (cz + 0.5) * cellSize,
        sc * (0.9 + hash2(cx, cz, seed + 203) * 0.5),
        sc * (0.6 + hash2(cx, cz, seed + 204) * 0.6),
        sc * (0.9 + hash2(cx, cz, seed + 205) * 0.5),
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
    riverBranches: features.riverBranches,
    seaCliffs: features.seaCliffs,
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
  maxDist = 14000,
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
