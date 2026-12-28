import { CONFIG } from '../config';
import { fbm, hash2, mulberry32, ridgedFbm } from './rng';
import {
  BIOME,
  ROCK_STRIDE,
  TREE_STRIDE,
  type BiomeId,
  type RiverBranchV2,
  type RiverSample,
  type SeaCliffZone,
  type StarterRoadSegment,
  type Terrain,
  type TerrainPass,
} from './terrainTypes';

export type { RiverBranchV2, StarterRoadSegment };

type TerrainConfig = typeof CONFIG.terrain;
type CityConfig = typeof CONFIG.city;

/** Extra biome IDs introduced by the 7-stage generator (backwards compatible with BIOME). */
export const BIOME_V2 = BIOME;

export interface TerrainV2 extends Terrain {
  /** Per-cell water surface elevation (meters) on BIOME.RIVER cells; 0 elsewhere. */
  readonly waterHeights: Float32Array;
  /** Per-cell local slope (max height delta to 4-neighbors in meters). */
  readonly slopes: Uint8Array;
  /** Structured river branches with monotonic downhill waterY. */
  readonly riverBranchesV2: readonly RiverBranchV2[];
  /** Free starter road segments linking City, Depot, Airport, Power Plant & Port. */
  readonly starterRoads: readonly StarterRoadSegment[];
  /** Per-row exact coastal shoreline X coordinate (meters). */
  readonly coastLineX: Float32Array;
  /** Generation time in milliseconds (for before/after profiling). */
  readonly genMs: number;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function distToSegSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): { distSq: number; t: number } {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz || 1;
  let t = ((px - ax) * dx + (pz - az) * dz) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const qx = ax + dx * t;
  const qz = az + dz * t;
  return { distSq: (px - qx) * (px - qx) + (pz - qz) * (pz - qz), t };
}

function boxDistance(x: number, z: number, cx: number, cz: number, hw: number, hd: number): number {
  const dx = Math.max(0, Math.abs(x - cx) - hw);
  const dz = Math.max(0, Math.abs(z - cz) - hd);
  return Math.hypot(dx, dz);
}

interface RidgeSeg {
  readonly ax: number;
  readonly az: number;
  readonly bx: number;
  readonly bz: number;
  readonly peakH: number;
  readonly width: number;
  readonly foothillW: number;
  readonly isMain: boolean;
}

/**
 * STAGE 1..7 Ordered Terrain Generator (4000x4000 m, 4 m cells, deterministic per seed).
 * Every stage builds strictly on the output of the previous stage:
 * 1. Land & coast (rolling ground across whole map + bays/headlands + sea cliffs)
 * 2. Connected ridged mountains (branching spines, foothills, valleys, >=2 passes, domain-warped)
 * 3. Downhill rivers, tributaries & braided wetland delta (monotonic waterY, sloped banks)
 * 4. Smoothly blended building sites (City, Airport, Power Plant, Depot, Port; wide noise-warped edges)
 * 5. Physical biomes (height, slope, distance to water -> snow, rock, delta, farmland, beach, meadow)
 * 6. Organic forests (ragged feathered edges, mixed tree sizes, excluded from roads/sites/steep slopes)
 * 7. Free starter roads linking City, Depot, Airport, Power Plant & Port (with bridges where needed)
 */
export function generateTerrainV2(
  cfg: TerrainConfig = CONFIG.terrain,
  city: CityConfig = CONFIG.city,
  seedOverride?: number,
): TerrainV2 {
  const t0 = performance.now();
  const seed = seedOverride !== undefined ? seedOverride : cfg.seed;
  const rand = mulberry32((seed ^ 0x9e3779b9) >>> 0);
  const cellSize = cfg.cellSize;
  const gridWidth = Math.round(cfg.width / cellSize);
  const gridDepth = Math.round(cfg.depth / cellSize);
  const size = gridWidth * gridDepth;
  const W = cfg.width;
  const D = cfg.depth;
  const s = W / 1000;

  const hFloat = new Float32Array(size);
  const waterHeights = new Float32Array(size);
  const heights = new Uint8Array(size);
  const losHeights = new Uint8Array(size);
  const biomes = new Uint8Array(size);
  const slopes = new Uint8Array(size);
  const coastLineX = new Float32Array(gridDepth);

  const seaLevel = cfg.seaLevel; // 4 m
  const port = CONFIG.port;

  // ============================================================================
  // STAGE 1: LAND & COAST (rolling terrain across the whole map + bays/headlands)
  // ============================================================================
  const cPhase1 = rand() * Math.PI * 2;
  const cPhase2 = rand() * Math.PI * 2;
  const cPhase3 = rand() * Math.PI * 2;
  const bayZ1 = (180 + rand() * 190) * s;
  const bayZ2 = (520 + rand() * 170) * s;
  const headlandZ1 = (320 + rand() * 160) * s;

  const computeCoastX = (z: number): number => {
    const zn = z / s;
    const base =
      3240 +
      (Math.sin(zn * 0.0058 + cPhase1) * 46 +
        Math.cos(zn * 0.0125 + cPhase2) * 24 +
        Math.sin(zn * 0.024 + cPhase3) * 10) *
        s;
    // Carve 2 natural bays and 1 headland jutting seaward
    const bay1 = -Math.exp(-((z - bayZ1) ** 2) / (2 * (75 * s) ** 2)) * 55 * s;
    const bay2 = -Math.exp(-((z - bayZ2) ** 2) / (2 * (85 * s) ** 2)) * 48 * s;
    const head1 = Math.exp(-((z - headlandZ1) ** 2) / (2 * (62 * s) ** 2)) * 52 * s;
    // Smoothly bound shoreline without hard clamp flats, and gently anchor at the Coastal Port quay.
    const rawUnclamped = base + bay1 + bay2 + head1;
    const raw = 3270 + Math.tanh((rawUnclamped - 3270) / 310) * 310;
    const portAnchor = Math.exp(-((z - port.z) ** 2) / (2 * 230 ** 2));
    return raw + (port.quayX - raw) * portAnchor;
  };

  for (let cz = 0; cz < gridDepth; cz++) {
    coastLineX[cz] = computeCoastX((cz + 0.5) * cellSize);
  }

  // Rolling hills across the ENTIRE 4000x4000 m map (including the south!)
  const landOffX = (rand() - 0.5) * 800;
  const landOffZ = (rand() - 0.5) * 800;
  for (let cz = 0; cz < gridDepth; cz++) {
    const wz = (cz + 0.5) * cellSize;
    const shoreX = coastLineX[cz];
    const row = cz * gridWidth;
    for (let cx = 0; cx < gridWidth; cx++) {
      const wx = (cx + 0.5) * cellSize;
      const distToShore = shoreX - wx;
      if (distToShore <= 0) {
        hFloat[row + cx] = seaLevel;
        continue;
      }
      // Domain-warped rolling hills (10..36 m across the whole landmass; 2-octave fast warp)
      const qx = wx + landOffX + (fbm(wx * 0.00075, wz * 0.00075, seed + 11, 2) - 0.5) * 320;
      const qz = wz + landOffZ + (fbm(wx * 0.00075 + 7.3, wz * 0.00075 + 2.9, seed + 17, 2) - 0.5) * 320;
      const macroRoll = fbm(qx * 0.0009, qz * 0.0009, seed + 23, 3); // 0..1
      const midRoll = fbm(wx * 0.0024, wz * 0.0024, seed + 29, 2); // 0..1
      // Gentle continental rise inland from the eastern coast
      const inlandRise = smoothstep(0, 2200, distToShore) * 14;
      let h = 10 + macroRoll * 22 + midRoll * 8 + inlandRise;

      // Smooth slope down to the shoreline over 260 m
      if (distToShore < 260) {
        const k = smoothstep(0, 260, distToShore);
        h = seaLevel + 2.5 + (h - (seaLevel + 2.5)) * k;
      }
      hFloat[row + cx] = h;
    }
  }

  // ============================================================================
  // STAGE 2: CONNECTED RIDGED MOUNTAINS (branching spines, foothills, valleys, >=2 passes)
  // ============================================================================
  const ridgeSegs: RidgeSeg[] = [];
  const passes: TerrainPass[] = [];

  // Main mountain spine: winding connected backbone sweeping across north/west highlands
  const spineStyle = rand();
  const spinePts: [number, number][] = [];
  const spineNodes = 7;
  const startZ = (280 + rand() * 140) * s;
  const endZ = spineStyle < 0.5 ? (160 + rand() * 120) * s : (310 + rand() * 130) * s;
  const maxSpineX = (540 + rand() * 165) * s; // 2160..2820 m (varies per seed!)
  for (let i = 0; i < spineNodes; i++) {
    const u = i / (spineNodes - 1);
    const sx = (45 + u * (maxSpineX / s - 45)) * s;
    const arch = Math.sin(u * Math.PI) * (65 + rand() * 55) * s * (spineStyle < 0.5 ? -1 : 1);
    const sz = startZ + (endZ - startZ) * u + arch + (rand() - 0.5) * 48 * s;
    spinePts.push([sx, clamp(sz, 340, 1750)]);
  }
  for (let i = 0; i < spinePts.length - 1; i++) {
    const u = (i + 0.5) / (spinePts.length - 1);
    ridgeSegs.push({
      ax: spinePts[i][0],
      az: spinePts[i][1],
      bx: spinePts[i + 1][0],
      bz: spinePts[i + 1][1],
      peakH: 130 + Math.sin(u * Math.PI) * 58 + (rand() - 0.5) * 26,
      width: 145 + rand() * 55,
      foothillW: 390 + rand() * 110,
      isMain: true,
    });
  }

  // 3 branching spur ridges radiating south/southwest/southeast from the main backbone
  // (connected at real ridge junctions -> valleys between them, zero isolated round blobs!)
  const branchIndices = [1, 3, 4];
  for (let bi = 0; bi < branchIndices.length; bi++) {
    const root = spinePts[branchIndices[bi]];
    const dirAngle =
      bi === 0
        ? Math.PI * (0.48 + (rand() - 0.5) * 0.24) // south-southwest
        : bi === 1
          ? Math.PI * (0.52 + (rand() - 0.5) * 0.28) // south-central
          : Math.PI * (0.36 + (rand() - 0.5) * 0.25); // southeast
    const segLen = (155 + rand() * 95) * s;
    const midX = clamp(root[0] + Math.cos(dirAngle) * segLen * 0.55 + (rand() - 0.5) * 160, 180, 2780);
    const midZ = clamp(root[1] + Math.sin(dirAngle) * segLen * 0.55, 600, 2350);
    const tipX = clamp(midX + Math.cos(dirAngle + (rand() - 0.5) * 0.55) * segLen * 0.55, 160, 2750);
    const tipZ = clamp(midZ + Math.sin(dirAngle + (rand() - 0.5) * 0.55) * segLen * 0.55, 900, 2750);

    const h1 = 95 + rand() * 48;
    const h2 = 58 + rand() * 34;
    ridgeSegs.push({
      ax: root[0],
      az: root[1],
      bx: midX,
      bz: midZ,
      peakH: h1,
      width: 115 + rand() * 45,
      foothillW: 310 + rand() * 90,
      isMain: false,
    });
    ridgeSegs.push({
      ax: midX,
      az: midZ,
      bx: tipX,
      bz: tipZ,
      peakH: h2,
      width: 95 + rand() * 35,
      foothillW: 260 + rand() * 80,
      isMain: false,
    });
  }

  // Carve 2-3 navigable mountain passes cleanly through the main spine
  const passFracs = rand() > 0.4 ? [0.26, 0.56, 0.8] : [0.3, 0.68];
  for (const pf of passFracs) {
    const f = pf * (spinePts.length - 1);
    const idx0 = Math.min(spinePts.length - 2, Math.floor(f));
    const lt = f - idx0;
    const px = spinePts[idx0][0] + (spinePts[idx0 + 1][0] - spinePts[idx0][0]) * lt;
    const pz = spinePts[idx0][1] + (spinePts[idx0 + 1][1] - spinePts[idx0][1]) * lt;
    passes.push({
      x: px,
      z: pz,
      flatWidth: (18 + rand() * 8) * s,
      halfWidth: (24 + rand() * 10) * s,
    });
  }

  // Pick 1-2 coastal sea-cliff headlands (strictly clear of port & central river mouth)
  const seaCliffs: SeaCliffZone[] = [
    {
      zCenter: clamp(headlandZ1, 460, 1420),
      halfLenZ: (68 + rand() * 36) * s,
      depthInland: (42 + rand() * 18) * s,
      height: 58 + rand() * 28,
    },
  ];

  // Apply connected domain-warped ridged mountains + coastal sea cliffs to hFloat
  for (let cz = 0; cz < gridDepth; cz++) {
    const wz = (cz + 0.5) * cellSize;
    const shoreX = coastLineX[cz];
    const row = cz * gridWidth;
    for (let cx = 0; cx < gridWidth; cx++) {
      const wx = (cx + 0.5) * cellSize;
      const distToShore = shoreX - wx;
      if (distToShore <= 0) continue;

      // Strong domain warp on coordinates so ridge envelopes & peaks are jagged, NEVER round!
      const warpX = wx + (fbm(wx * 0.0014, wz * 0.0014, seed + 41, 2) - 0.5) * 320;
      const warpZ = wz + (fbm(wx * 0.0014 + 19.1, wz * 0.0014 + 7.7, seed + 43, 2) - 0.5) * 320;

      let bestMountain = 0;
      let bestFoothill = 0;
      for (let i = 0; i < ridgeSegs.length; i++) {
        const seg = ridgeSegs[i];
        const { distSq } = distToSegSq(warpX, warpZ, seg.ax, seg.az, seg.bx, seg.bz);
        const maxR = seg.foothillW * 1.4;
        if (distSq > maxR * maxR) continue;
        const d = Math.sqrt(distSq);

        // Sharp ridge crest + broad foothill skirt
        const spineEnv = Math.exp(-(d * d) / (2 * seg.width * seg.width));
        const footEnv = Math.exp(-(d * d) / (2 * seg.foothillW * seg.foothillW));
        const contrib = seg.peakH * spineEnv;
        if (contrib > bestMountain) bestMountain = contrib;
        const fContrib = seg.peakH * 0.24 * footEnv;
        if (fContrib > bestFoothill) bestFoothill = fContrib;
      }

      if (bestMountain > 0.5 || bestFoothill > 0.5) {
        const ridgeDetail = ridgedFbm(warpX * 0.0028, warpZ * 0.0028, seed + 53, 3);
        const fineCrag = ridgedFbm(wx * 0.0075, wz * 0.0075, seed + 59, 1);
        let mH = bestMountain * (0.38 + 0.78 * ridgeDetail) * (0.85 + 0.25 * fineCrag) + bestFoothill * (0.55 + 0.55 * ridgeDetail);

        // Carve smooth N-S navigable passes cleanly through the main mountain spine
        for (let pi = 0; pi < passes.length; pi++) {
          const p = passes[pi];
          const dxAbs = Math.abs(wx - p.x);
          const dzAbs = Math.abs(wz - p.z);
          if (dxAbs < p.flatWidth + p.halfWidth * 3.2 && dzAbs < 440) {
            const dx = Math.max(0, dxAbs - p.flatWidth);
            const notchX = Math.exp(-(dx * dx) / (2 * p.halfWidth * p.halfWidth));
            const notchZ = 1 - smoothstep(260, 440, dzAbs);
            mH *= 1 - notchX * notchZ * 0.94;
          }
        }
        // Taper mountains smoothly before the eastern sea
        const seaTaper = smoothstep(40, 320, distToShore);
        hFloat[row + cx] += mH * seaTaper;
      }

      // Coastal Sea Cliffs on selected headlands (sheer seaward bluff, smooth inland taper)
      for (let i = 0; i < seaCliffs.length; i++) {
        const sc = seaCliffs[i];
        const dz = Math.abs(wz - sc.zCenter);
        if (dz < sc.halfLenZ * 1.35 && distToShore < sc.depthInland * 1.6) {
          const zEnv = 1 - smoothstep(sc.halfLenZ * 0.55, sc.halfLenZ * 1.3, dz);
          const seaFace = smoothstep(0, 24, distToShore);
          const inTaper = 1 - smoothstep(sc.depthInland * 0.4, sc.depthInland * 1.55, distToShore);
          const env = zEnv * seaFace * inTaper;
          if (env > 0.01) {
            const crag = 0.78 + 0.36 * ridgedFbm(wx * 0.006, wz * 0.006, seed + 109 + i * 7, 2);
            hFloat[row + cx] = Math.max(hFloat[row + cx], seaLevel + sc.height * crag * env);
          }
        }
      }
    }
  }

  // ============================================================================
  // STAGE 3: DOWNHILL RIVERS, TRIBUTARIES & BRAIDED DELTA (monotonic waterY!)
  // ============================================================================
  const sampleHFloat = (x: number, z: number): number => {
    const cx = clamp(Math.floor(x / cellSize), 0, gridWidth - 1);
    const cz = clamp(Math.floor(z / cellSize), 0, gridDepth - 1);
    return hFloat[cz * gridWidth + cx];
  };

  // Pick main river headwater high on the western/central mountain spine (guaranteed in mountains!)
  let headX = spinePts[1][0];
  let headZ = spinePts[1][1] + 55;
  let bestHeadH = -1;
  for (let attempt = 0; attempt < 24; attempt++) {
    const u = 0.14 + (attempt / 24) * 0.36;
    const f = u * (spinePts.length - 1);
    const i0 = Math.min(spinePts.length - 2, Math.floor(f));
    const lt = f - i0;
    const px = spinePts[i0][0] + (spinePts[i0 + 1][0] - spinePts[i0][0]) * lt;
    const pz = spinePts[i0][1] + (spinePts[i0 + 1][1] - spinePts[i0][1]) * lt + 70;
    const h = sampleHFloat(px, pz);
    if (h > bestHeadH && h >= 55) {
      bestHeadH = h;
      headX = px;
      headZ = pz;
    }
  }

  // River mouth on the eastern coast, cleanly between the northern sea cliff and southern port
  const mouthZ = clamp(
    Math.max(seaCliffs[0].zCenter + seaCliffs[0].halfLenZ + 380, 1950) + rand() * 480,
    1850,
    port.z - port.quayHalfD - 420,
  );
  const mouthX = computeCoastX(mouthZ) + 40;

  // Trace a smooth, gradient-guided downhill meandering river path from (sx, sz) to (tx, tz)
  const traceDownhillRiver = (
    sx: number,
    sz: number,
    tx: number,
    tz: number,
    wStart: number,
    wEnd: number,
    meanderAmp: number,
    meanderPhase: number,
  ): (RiverSample & { readonly waterY: number })[] => {
    const rawPts: { x: number; z: number }[] = [{ x: sx, z: sz }];
    let cx = sx;
    let cz = sz;
    let vx = tx - sx;
    let vz = tz - sz;
    const vLen = Math.hypot(vx, vz) || 1;
    vx /= vLen;
    vz /= vLen;

    const stepDist = 44;
    const maxSteps = 120;
    for (let step = 0; step < maxSteps; step++) {
      const remX = tx - cx;
      const remZ = tz - cz;
      const rem = Math.hypot(remX, remZ);
      if (rem <= stepDist * 1.15) {
        rawPts.push({ x: tx, z: tz });
        break;
      }
      const goalX = remX / rem;
      const goalZ = remZ / rem;

      // Sample terrain gradient (downhill vector)
      const hL = sampleHFloat(cx - 32, cz);
      const hR = sampleHFloat(cx + 32, cz);
      const hU = sampleHFloat(cx, cz - 32);
      const hD = sampleHFloat(cx, cz + 32);
      let gx = hL - hR;
      let gz = hU - hD;
      const gLen = Math.hypot(gx, gz);
      if (gLen > 0.5) {
        gx /= gLen;
        gz /= gLen;
      } else {
        gx = 0;
        gz = 0;
      }

      // Repel smoothly from southern facility zone (z > 2950) & central clearing anchor
      let repelX = 0;
      let repelZ = 0;
      if (cz > 2650 && cx < 2900) {
        repelZ = -smoothstep(2650, 3050, cz) * 0.9;
      }
      const cl2 = cfg.jungleClearings[2];
      if (cl2) {
        const cdx = cx - cl2.x;
        const cdz = cz - cl2.z;
        const cd = Math.hypot(cdx, cdz);
        if (cd < 160 && cd > 1) {
          const push = (1 - cd / 160) * 1.1;
          repelX += (cdx / cd) * push;
          repelZ += (cdz / cd) * push;
        }
      }

      // Gentle perpendicular meander wave
      const perpX = -goalZ;
      const perpZ = goalX;
      const meander = Math.sin(step * 0.24 + meanderPhase) * meanderAmp * Math.min(1, rem / 500);

      const goalPull = 0.58 + (1 - Math.min(1, rem / 1600)) * 0.35;
      const downPull = 0.28 * Math.min(1, rem / 700);
      let dx = vx * 0.42 + goalX * goalPull + gx * downPull + perpX * meander + repelX;
      let dz = vz * 0.42 + goalZ * goalPull + gz * downPull + perpZ * meander + repelZ;
      const dLen = Math.hypot(dx, dz) || 1;
      vx = dx / dLen;
      vz = dz / dLen;
      cx = clamp(cx + vx * stepDist, 80, W - 40);
      cz = clamp(cz + vz * stepDist, 80, D - 80);
      rawPts.push({ x: cx, z: cz });
    }

    // Smooth raw polyline twice (Chaikin-like moving average preserving endpoints)
    let pts = rawPts;
    for (let pass = 0; pass < 3; pass++) {
      const next = [pts[0]];
      for (let i = 1; i < pts.length - 1; i++) {
        next.push({
          x: pts[i - 1].x * 0.25 + pts[i].x * 0.5 + pts[i + 1].x * 0.25,
          z: pts[i - 1].z * 0.25 + pts[i].z * 0.5 + pts[i + 1].z * 0.25,
        });
      }
      next.push(pts[pts.length - 1]);
      pts = next;
    }

    // Compute strictly monotonic non-increasing downhill waterY from mountain headwater to seaLevel!
    const n = pts.length;
    const out: (RiverSample & { readonly waterY: number })[] = [];
    let curWaterY = Math.max(seaLevel + 16, sampleHFloat(pts[0].x, pts[0].z) - 2);
    for (let i = 0; i < n; i++) {
      const u = i / Math.max(1, n - 1);
      const localGround = sampleHFloat(pts[i].x, pts[i].z);
      // Target elevation slopes cleanly down toward seaLevel as u -> 1
      const targetMax = seaLevel + (curWaterY - seaLevel) * (1 - u * 0.08);
      const ideal = Math.min(localGround - 1.5, targetMax);
      curWaterY = Math.max(seaLevel, Math.min(curWaterY, ideal));
      // Smoothly approach seaLevel over the lower 25% near the coast
      if (u > 0.72) {
        const coastK = smoothstep(0.72, 0.96, u);
        curWaterY = Math.min(curWaterY, seaLevel + (curWaterY - seaLevel) * (1 - coastK));
      }
      if (i === n - 1) curWaterY = seaLevel;
      const width = wStart + (wEnd - wStart) * Math.pow(u, 1.25);
      out.push({ x: pts[i].x, z: pts[i].z, width, t: u, waterY: curWaterY });
    }
    return out;
  };

  const mainRiver = traceDownhillRiver(
    headX,
    headZ,
    mouthX,
    mouthZ,
    18,
    72,
    0.26,
    rand() * Math.PI * 2,
  );

  // Tributary starting high on a northern/eastern mountain ridge, joining main river at a natural acute angle!
  const confIdx = Math.floor(mainRiver.length * (0.42 + rand() * 0.14));
  const confPt = mainRiver[confIdx];
  const tribOrigin = spinePts[Math.min(spinePts.length - 2, 4)];
  const tribStartX = clamp(tribOrigin[0] + (rand() - 0.5) * 140, 1200, 2700);
  const tribStartZ = clamp(tribOrigin[1] + 40, 320, 1350);
  const tributaryRaw = traceDownhillRiver(
    tribStartX,
    tribStartZ,
    confPt.x,
    confPt.z,
    14,
    confPt.width * 0.62,
    0.2,
    rand() * Math.PI * 2,
  );
  // Clamp tributary waterY so it smoothly meets confPt.waterY at the confluence without ever rising!
  const tributary = tributaryRaw.map((pt, i) => {
    const u = i / Math.max(1, tributaryRaw.length - 1);
    const wy = Math.max(confPt.waterY, pt.waterY * (1 - u) + confPt.waterY * u);
    return { ...pt, waterY: i === tributaryRaw.length - 1 ? confPt.waterY : wy };
  });
  // Enforce monotonicity on tributary after confluence blending
  for (let i = 1; i < tributary.length; i++) {
    if (tributary[i].waterY > tributary[i - 1].waterY) {
      (tributary[i] as { waterY: number }).waterY = tributary[i - 1].waterY;
    }
  }

  // Braided Wetland Delta: split off north & south distributaries ~460 m inland from the sea mouth!
  const apexIdx = Math.floor(mainRiver.length * 0.78);
  const apexPt = mainRiver[apexIdx];
  const northMouthZ = clamp(mouthZ - (190 + rand() * 90), seaCliffs[0].zCenter + seaCliffs[0].halfLenZ + 120, mouthZ - 140);
  const southMouthZ = clamp(mouthZ + (180 + rand() * 90), mouthZ + 140, port.z - port.quayHalfD - 220);
  const deltaNorth = traceDownhillRiver(
    apexPt.x,
    apexPt.z,
    computeCoastX(northMouthZ) + 40,
    northMouthZ,
    apexPt.width * 0.55,
    46,
    0.16,
    0.6,
  ).map((pt) => ({ ...pt, waterY: Math.min(apexPt.waterY, pt.waterY) }));
  const deltaSouth = traceDownhillRiver(
    apexPt.x,
    apexPt.z,
    computeCoastX(southMouthZ) + 40,
    southMouthZ,
    apexPt.width * 0.55,
    46,
    0.16,
    2.4,
  ).map((pt) => ({ ...pt, waterY: Math.min(apexPt.waterY, pt.waterY) }));

  const riverBranchesV2: RiverBranchV2[] = [
    { kind: 'main', samples: mainRiver },
    { kind: 'tributary', samples: tributary },
    { kind: 'delta', samples: deltaNorth },
    { kind: 'delta', samples: deltaSouth },
  ];

  // Carve sloped river valleys & channels into hFloat and populate waterHeights
  interface CarveSeg {
    ax: number;
    az: number;
    bx: number;
    bz: number;
    w0: number;
    w1: number;
    wy0: number;
    wy1: number;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  }
  const carveSegs: CarveSeg[] = [];
  const bankMargin = 96;
  for (const br of riverBranchesV2) {
    const pts = br.samples;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const pad = Math.max(a.width, b.width) * 0.5 + bankMargin;
      carveSegs.push({
        ax: a.x,
        az: a.z,
        bx: b.x,
        bz: b.z,
        w0: a.width * 0.5,
        w1: b.width * 0.5,
        wy0: a.waterY,
        wy1: b.waterY,
        minX: Math.min(a.x, b.x) - pad,
        maxX: Math.max(a.x, b.x) + pad,
        minZ: Math.min(a.z, b.z) - pad,
        maxZ: Math.max(a.z, b.z) + pad,
      });
    }
  }
  // Spatial Z-buckets for fast carving
  const numBuckets = 20;
  const bucketH = D / numBuckets;
  const segBuckets: CarveSeg[][] = Array.from({ length: numBuckets }, () => []);
  for (const seg of carveSegs) {
    const b0 = clamp(Math.floor(seg.minZ / bucketH), 0, numBuckets - 1);
    const b1 = clamp(Math.floor(seg.maxZ / bucketH), 0, numBuckets - 1);
    for (let b = b0; b <= b1; b++) segBuckets[b].push(seg);
  }

  const deltaCx = (apexPt.x + mouthX) * 0.52;
  const deltaCz = (northMouthZ + southMouthZ) * 0.5;
  const deltaRx = Math.max(260, (mouthX - apexPt.x) * 0.65);
  const deltaRz = Math.max(220, (southMouthZ - northMouthZ) * 0.65);

  const isRiverMask = new Uint8Array(size);
  const isDeltaMask = new Uint8Array(size);

  for (let cz = 0; cz < gridDepth; cz++) {
    const wz = (cz + 0.5) * cellSize;
    const shoreX = coastLineX[cz];
    const row = cz * gridWidth;
    const segs = segBuckets[clamp(Math.floor(wz / bucketH), 0, numBuckets - 1)];

    for (let cx = 0; cx < gridWidth; cx++) {
      const wx = (cx + 0.5) * cellSize;
      if (wx >= shoreX) continue;

      // Gently flatten the low-lying wetland delta apron with organic domain-warped marsh edges (no oval!)
      const ddx = (wx - deltaCx) / deltaRx;
      const ddz = (wz - deltaCz) / deltaRz;
      const deltaWarp = (fbm(wx * 0.0045, wz * 0.0045, seed + 163) - 0.5) * 0.72;
      const dDelta = Math.sqrt(ddx * ddx + ddz * ddz) + deltaWarp;
      if (dDelta < 1.35) {
        const k = 1 - smoothstep(0.55, 1.35, Math.max(0, dDelta));
        const marshH = seaLevel + 3.0;
        hFloat[row + cx] = hFloat[row + cx] + (marshH - hFloat[row + cx]) * k;
        if (dDelta < 0.88) isDeltaMask[row + cx] = 1;
      }

      if (segs.length === 0) continue;
      let bestDist = 9999;
      let bestHalfW = 0;
      let bestWaterY = seaLevel;
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i];
        if (wx < seg.minX || wx > seg.maxX || wz < seg.minZ || wz > seg.maxZ) continue;
        const { distSq, t } = distToSegSq(wx, wz, seg.ax, seg.az, seg.bx, seg.bz);
        const d = Math.sqrt(distSq);
        if (d < bestDist) {
          bestDist = d;
          bestHalfW = seg.w0 + (seg.w1 - seg.w0) * t;
          bestWaterY = seg.wy0 + (seg.wy1 - seg.wy0) * t;
        }
      }

      if (bestDist <= bestHalfW) {
        // Inside channel: smoothly carved riverbed below monotonic waterY
        const frac = bestDist / Math.max(1, bestHalfW);
        const depth = 3.2 * (1 - frac * frac * 0.55);
        hFloat[row + cx] = Math.max(0, bestWaterY - depth);
        waterHeights[row + cx] = bestWaterY;
        isRiverMask[row + cx] = 1;
      } else if (bestDist <= bestHalfW + bankMargin) {
        // Sloped natural riverbank transitioning smoothly from water edge up to valley terrain!
        const bankT = smoothstep(0, bankMargin, bestDist - bestHalfW);
        const bankRimY = bestWaterY + 2.2;
        const carved = bankRimY + (hFloat[row + cx] - bankRimY) * bankT;
        if (carved < hFloat[row + cx]) {
          hFloat[row + cx] = carved;
        }
      }
    }
  }

  // ============================================================================
  // STAGE 4: BUILDING SITES (wide noise-warped smooth blends, zero circles/hard lines)
  // ============================================================================
  const ap = CONFIG.airport;
  const pp = CONFIG.powerPlant;
  const dep = CONFIG.depot;
  const portApronCx = port.quayX - port.apronWidth * 0.5 + 4;
  // 1 = city, 2 = airport, 3 = power/port, 4 = buffer/depot (no trees)
  const siteMask = new Uint8Array(size);

  const blendSite = (
    idx: number,
    d: number,
    blendDist: number,
    targetH: number,
    warp: number,
    siteTag: number,
  ): boolean => {
    const effBlend = blendDist + warp;
    if (d <= 0) {
      hFloat[idx] = targetH;
      siteMask[idx] = siteTag;
      isRiverMask[idx] = 0;
      waterHeights[idx] = 0;
      return true;
    }
    if (d < effBlend) {
      const k = smoothstep(0, effBlend, d);
      hFloat[idx] = targetH + (hFloat[idx] - targetH) * k;
      if (d < 24 && siteMask[idx] === 0) siteMask[idx] = 4;
    }
    return false;
  };

  for (let cz = 0; cz < gridDepth; cz++) {
    const wz = (cz + 0.5) * cellSize;
    const row = cz * gridWidth;
    for (let cx = 0; cx < gridWidth; cx++) {
      const wx = (cx + 0.5) * cellSize;
      const idx = row + cx;

      // Guaranteed open harbour water east of the Coastal Port quay so ships ALWAYS reach every berth!
      if (
        wx >= port.quayX + 10 &&
        wx <= port.quayX + 360 &&
        Math.abs(wz - port.z) <= port.quayHalfD + 56
      ) {
        hFloat[idx] = seaLevel;
        isRiverMask[idx] = 0;
        waterHeights[idx] = 0;
        siteMask[idx] = 4;
        continue;
      }

      const edgeWarp = (fbm(wx * 0.004, wz * 0.004, seed + 173) - 0.5) * 76;

      // City (2x footprint + wide 175 m feathered edge)
      const dCity = boxDistance(
        wx,
        wz,
        city.x,
        city.z,
        city.footprintW * 0.5 + 22,
        city.footprintD * 0.5 + 22,
      );
      blendSite(idx, dCity, 175, cfg.cityGroundHeight, edgeWarp, 1);

      // Supply Depot
      const dDep = Math.hypot(wx - dep.x, wz - dep.z) - 42;
      blendSite(idx, dDep, 120, cfg.cityGroundHeight, edgeWarp * 0.5, 4);

      // Airport & Runway (matches CONFIG.terrain.flatPads.airport exactly)
      const apPad = cfg.flatPads.airport;
      const dAp = boxDistance(wx, wz, apPad.x, apPad.z, apPad.halfW, apPad.halfD);
      blendSite(idx, dAp, 175, apPad.groundHeight, edgeWarp, 2);

      // Power Plant (matches CONFIG.terrain.flatPads.powerPlant exactly)
      const ppPad = cfg.flatPads.powerPlant;
      const dPp = boxDistance(wx, wz, ppPad.x, ppPad.z, ppPad.halfW, ppPad.halfD);
      blendSite(idx, dPp, 155, ppPad.groundHeight, edgeWarp, 3);

      // Coastal Port Quay Apron
      const dPort = boxDistance(
        wx,
        wz,
        portApronCx,
        port.z,
        port.apronWidth * 0.5 + 8,
        port.quayHalfD + 6,
      );
      blendSite(idx, dPort, 130, port.groundY, edgeWarp * 0.5, 3);
    }
  }

  // Quantize to 2 m or 4 m voxel steps cleanly (use 2 m vertical step or cellSize? Keep cellSize=4 m for greedy meshing!)
  for (let i = 0; i < size; i++) {
    const q = Math.round(hFloat[i] / cellSize) * cellSize;
    heights[i] = clamp(q, cfg.minHeight, cfg.maxHeight);
  }

  // Compute per-cell local slope (max elevation difference to 4-neighbors)
  for (let cz = 0; cz < gridDepth; cz++) {
    const row = cz * gridWidth;
    for (let cx = 0; cx < gridWidth; cx++) {
      const h = heights[row + cx];
      let maxDiff = 0;
      if (cx > 0) maxDiff = Math.max(maxDiff, Math.abs(heights[row + cx - 1] - h));
      if (cx < gridWidth - 1) maxDiff = Math.max(maxDiff, Math.abs(heights[row + cx + 1] - h));
      if (cz > 0) maxDiff = Math.max(maxDiff, Math.abs(heights[row - gridWidth + cx] - h));
      if (cz < gridDepth - 1) maxDiff = Math.max(maxDiff, Math.abs(heights[row + gridWidth + cx] - h));
      slopes[row + cx] = maxDiff;
    }
  }

  // ============================================================================
  // STAGE 5: PHYSICAL BIOMES (height, slope, distance to water)
  // ============================================================================
  for (let cz = 0; cz < gridDepth; cz++) {
    const wz = (cz + 0.5) * cellSize;
    const shoreX = coastLineX[cz];
    const row = cz * gridWidth;
    for (let cx = 0; cx < gridWidth; cx++) {
      const wx = (cx + 0.5) * cellSize;
      const idx = row + cx;
      const h = heights[idx];
      const sl = slopes[idx];
      const distToShore = shoreX - wx;

      // Open sea (or guaranteed port harbour)
      const inPortHarbour =
        wx >= port.quayX + 10 &&
        wx <= port.quayX + 360 &&
        Math.abs(wz - port.z) <= port.quayHalfD + 56;
      if (distToShore <= 0 || inPortHarbour) {
        heights[idx] = seaLevel;
        biomes[idx] = BIOME.SEA;
        losHeights[idx] = seaLevel;
        continue;
      }

      if (isRiverMask[idx]) {
        biomes[idx] = BIOME.RIVER;
        losHeights[idx] = heights[idx];
        continue;
      }
      if (siteMask[idx] === 1) {
        biomes[idx] = BIOME.CITY;
        losHeights[idx] = h;
        continue;
      }
      if (siteMask[idx] === 2) {
        biomes[idx] = BIOME.AIRPORT_PAD;
        losHeights[idx] = h;
        continue;
      }
      if (siteMask[idx] === 3) {
        biomes[idx] = BIOME.POWER_PAD;
        losHeights[idx] = h;
        continue;
      }

      // Coastal Sea Cliffs: steep high headlands right on the ocean
      if (distToShore < 210 && (h >= 36 || (distToShore < 110 && sl >= 8 && h >= 20))) {
        biomes[idx] = BIOME.SEA_CLIFF;
        losHeights[idx] = h;
        continue;
      }

      // Wetland Delta at river mouth
      if (isDeltaMask[idx] && h <= seaLevel + 8) {
        biomes[idx] = BIOME.WETLAND;
        losHeights[idx] = h;
        continue;
      }

      // Sandy beach along gentle coasts
      if (distToShore < 72 && h <= seaLevel + 8 && sl <= 4) {
        const bNoise = (fbm(wx * 0.008, wz * 0.008, seed + 191) - 0.5) * 32;
        if (distToShore < 44 + bNoise) {
          biomes[idx] = BIOME.BEACH;
          losHeights[idx] = h;
          continue;
        }
      }

      // High snow & bare alpine rock
      if (h >= 68 || sl >= 8) {
        biomes[idx] = BIOME.MOUNTAIN;
        losHeights[idx] = h;
        continue;
      }

      // Farmland patchwork near the city & gentle lowland valleys (keeps southern defensive belt open meadow/farmland!)
      const dCityFarm = Math.hypot(wx - city.x, wz - city.z);
      const farmWarp = (fbm(wx * 0.0012, wz * 0.0012, seed + 211) - 0.5) * 440;
      const farmPatchNoise = fbm(wx * 0.0018, wz * 0.0018, seed + 223);
      if (h >= 8 && h <= 34 && sl <= 4 && (dCityFarm < 980 || (dCityFarm + farmWarp < 1180 && farmPatchNoise > 0.36))) {
        biomes[idx] = BIOME_V2.FARMLAND as BiomeId;
        losHeights[idx] = h;
        continue;
      }

      biomes[idx] = BIOME.JUNGLE_CLEARING; // natural rolling meadow/valley floor
      losHeights[idx] = h;
    }
  }

  // ============================================================================
  // STAGE 7 (PATH RESERVATION BEFORE TREE SCATTER): FREE STARTER ROADS
  // Links City <-> Supply Depot <-> Airport <-> Power Plant <-> Coastal Port
  // ============================================================================
  const starterRoads: StarterRoadSegment[] = [];
  const roadMask = new Uint8Array(size);

  const addStarterRoadLink = (ax: number, az: number, bx: number, bz: number): void => {
    const dist = Math.hypot(bx - ax, bz - az);
    const steps = Math.max(2, Math.ceil(dist / 120));
    let px = ax;
    let pz = az;
    for (let i = 1; i <= steps; i++) {
      const u = i / steps;
      const nx = ax + (bx - ax) * u;
      const nz = az + (bz - az) * u;
      // Check if segment crosses river -> mark as bridge!
      let crossesRiver = false;
      const subSteps = 12;
      for (let k = 0; k <= subSteps; k++) {
        const t = k / subSteps;
        const sx = clamp(Math.floor((px + (nx - px) * t) / cellSize), 0, gridWidth - 1);
        const sz = clamp(Math.floor((pz + (nz - pz) * t) / cellSize), 0, gridDepth - 1);
        if (isRiverMask[sz * gridWidth + sx]) crossesRiver = true;
      }
      starterRoads.push({ ax: px, az: pz, bx: nx, bz: nz, isBridge: crossesRiver });

      // Rasterize 28 m no-tree corridor along road
      const rSteps = Math.ceil(Math.hypot(nx - px, nz - pz) / 8);
      for (let k = 0; k <= rSteps; k++) {
        const t = k / Math.max(1, rSteps);
        const rx = px + (nx - px) * t;
        const rz = pz + (nz - pz) * t;
        const rcx = Math.floor(rx / cellSize);
        const rcz = Math.floor(rz / cellSize);
        for (let dz = -7; dz <= 7; dz++) {
          const zc = rcz + dz;
          if (zc < 0 || zc >= gridDepth) continue;
          for (let dx = -7; dx <= 7; dx++) {
            const xc = rcx + dx;
            if (xc < 0 || xc >= gridWidth) continue;
            roadMask[zc * gridWidth + xc] = 1;
          }
        }
      }
      px = nx;
      pz = nz;
    }
  };

  // Connect all 5 key facilities into one unified starter road network!
  addStarterRoadLink(dep.x, dep.z, city.x, city.z - city.footprintD * 0.5); // Depot <-> City North Ave
  addStarterRoadLink(city.x - city.footprintW * 0.5, city.z, ap.x + 210, ap.z); // City West <-> Airport
  addStarterRoadLink(city.x + city.footprintW * 0.5, city.z, pp.x - 95, pp.z); // City East <-> Power Plant
  addStarterRoadLink(pp.x + 95, pp.z, port.quayX - port.apronWidth * 0.6, port.z + 60); // Power Plant <-> Coastal Port

  // ============================================================================
  // STAGE 6: ORGANIC FORESTS (density noise, ragged edges, mixed tree sizes)
  // ============================================================================
  const fOffX = (rand() - 0.5) * 900;
  const fOffZ = (rand() - 0.5) * 900;
  const treeTmp: number[] = [];

  // Mark forest canopy biome via domain-warped density noise (no hard latitude/longitude cutoffs!)
  const forestDensity = new Float32Array(size);
  for (let cz = 0; cz < gridDepth; cz++) {
    const wz = (cz + 0.5) * cellSize;
    const row = cz * gridWidth;
    for (let cx = 0; cx < gridWidth; cx++) {
      const idx = row + cx;
      const b = biomes[idx];
      if (
        siteMask[idx] ||
        roadMask[idx] ||
        b === BIOME.SEA ||
        b === BIOME.RIVER ||
        b === BIOME.BEACH ||
        b === BIOME.WETLAND ||
        b === BIOME.SEA_CLIFF ||
        b === (BIOME_V2.FARMLAND as BiomeId) ||
        heights[idx] > 64 ||
        slopes[idx] > 6
      ) {
        continue;
      }
      const wx = (cx + 0.5) * cellSize;
      // Keep natural glade clearings open for forward radar placement
      let inClearing = false;
      for (let ci = 0; ci < cfg.jungleClearings.length; ci++) {
        const cl = cfg.jungleClearings[ci];
        const cdx = wx - cl.x;
        const cdz = wz - cl.z;
        if (cdx * cdx + cdz * cdz <= cl.radius * cl.radius * 0.72) {
          inClearing = true;
          break;
        }
      }
      if (inClearing) continue;

      const qx = wx + fOffX + (fbm(wx * 0.0016, wz * 0.0016, seed + 241, 2) - 0.5) * 340;
      const qz = wz + fOffZ + (fbm(wx * 0.0016 + 13.7, wz * 0.0016 + 4.3, seed + 251, 2) - 0.5) * 340;
      const macro = fbm(qx * 0.00085, qz * 0.00085, seed + 257, 2);
      const detail = fbm(wx * 0.0038, wz * 0.0038, seed + 263, 2);
      const dens = macro * 0.7 + detail * 0.3;
      forestDensity[idx] = dens;

      // Ragged threshold with stochastic edge feathering
      const edgeNoise = (hash2(cx, cz, seed + 269) - 0.5) * 0.1;
      if (dens + edgeNoise > 0.53) {
        biomes[idx] = BIOME.JUNGLE_CANOPY;
        losHeights[idx] = Math.min(255, heights[idx] + cfg.jungleCanopyHeight);
      }
    }
  }

  // Scatter mixed-size trees with wide non-lattice jitter (feathered fringe + dense interior)
  const treeCellStep = 7;
  for (let cz = 4; cz < gridDepth - 4; cz += treeCellStep) {
    for (let cx = 4; cx < gridWidth - 4; cx += treeCellStep) {
      const ox = Math.floor(hash2(cx, cz, seed + 301) * treeCellStep) - Math.floor(treeCellStep / 2);
      const oz = Math.floor(hash2(cx, cz, seed + 307) * treeCellStep) - Math.floor(treeCellStep / 2);
      const tx = cx + ox;
      const tz = cz + oz;
      if (tx < 2 || tz < 2 || tx >= gridWidth - 2 || tz >= gridDepth - 2) continue;
      const idx = tz * gridWidth + tx;
      if (siteMask[idx] || roadMask[idx]) continue;
      const dens = forestDensity[idx];
      if (dens < 0.45) continue;

      // Smooth probability ramp across ragged forest fringe (0.45 -> 0.62)
      const spawnProb = smoothstep(0.45, 0.62, dens) * 0.85;
      if (hash2(tx, tz, seed + 311) > spawnProb) continue;

      // Wide natural mix of saplings, medium trees, and tall old-growth canopy
      const sizeRoll = hash2(tx, tz, seed + 313);
      const sizeMult = 0.62 + sizeRoll * 0.98;
      const trunkH = (12 + hash2(tx, tz, seed + 317) * 14) * sizeMult;
      const crownR = (5.0 + hash2(tx, tz, seed + 331) * 6.5) * sizeMult;
      const variant = Math.floor(hash2(tx, tz, seed + 337) * 3);

      treeTmp.push(
        (tx + 0.5) * cellSize,
        heights[idx],
        (tz + 0.5) * cellSize,
        trunkH,
        crownR,
        variant,
      );
    }
  }
  const treeData = new Float32Array(treeTmp);
  const treeCount = treeTmp.length / TREE_STRIDE;

  // Scatter boulders on rocky mountain slopes & sea cliffs
  const rockTmp: number[] = [];
  for (let cz = 8; cz < gridDepth - 8; cz += 20) {
    for (let cx = 8; cx < gridWidth - 8; cx += 20) {
      if (hash2(cx, cz, seed + 401) > 0.34) continue;
      const idx = cz * gridWidth + cx;
      const b = biomes[idx];
      if ((b !== BIOME.MOUNTAIN && b !== BIOME.SEA_CLIFF) || siteMask[idx] || roadMask[idx]) continue;
      const sc = 4.5 + hash2(cx, cz, seed + 409) * 8.5;
      rockTmp.push(
        (cx + 0.5) * cellSize,
        heights[idx],
        (cz + 0.5) * cellSize,
        sc * (0.85 + hash2(cx, cz, seed + 419) * 0.55),
        sc * (0.55 + hash2(cx, cz, seed + 421) * 0.6),
        sc * (0.85 + hash2(cx, cz, seed + 431) * 0.55),
        hash2(cx, cz, seed + 433) * Math.PI * 2,
      );
    }
  }
  const rockData = new Float32Array(rockTmp);
  const rockCount = rockTmp.length / ROCK_STRIDE;

  const genMs = performance.now() - t0;

  return {
    width: W,
    depth: D,
    cellSize,
    gridWidth,
    gridDepth,
    seed,
    heights,
    losHeights,
    biomes,
    slopes,
    waterHeights,
    passes,
    river: mainRiver,
    riverBranches: riverBranchesV2.map((b) => b.samples),
    riverBranchesV2,
    seaCliffs,
    starterRoads,
    coastLineX,
    treeData,
    treeCount,
    rockData,
    rockCount,
    genMs,
  };
}
