import { CONFIG } from '../../config';
import { mulberry32 } from '../rng';
import {
  BIOME,
  ROCK_STRIDE,
  TREE_STRIDE,
  type RiverSample,
  type StarterRoadSegment,
  type Terrain,
  type TerrainPass,
} from '../terrainTypes';
import type { VersusSide } from './types';

export interface VersusBaseLayout {
  readonly side: VersusSide;
  readonly capital: { readonly x: number; readonly z: number };
  readonly airport: { readonly x: number; readonly z: number };
  readonly port: { readonly x: number; readonly z: number };
  readonly powerPlant: { readonly x: number; readonly z: number };
  readonly depot: { readonly x: number; readonly z: number };
  readonly starterRoads: readonly StarterRoadSegment[];
}

export interface VersusMapResult {
  readonly terrain: Terrain;
  readonly southBase: VersusBaseLayout;
  readonly northBase: VersusBaseLayout;
  readonly passes: readonly TerrainPass[];
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0 || 1e-6)));
  return t * t * (3 - 2 * t);
}

function hash2(x: number, z: number, seed: number): number {
  let n = Math.imul(x, 374761393) + Math.imul(z, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function valueNoise2D(x: number, z: number, seed: number): number {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const xf = x - xi;
  const zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = zf * zf * (3 - 2 * zf);

  const a = hash2(xi, zi, seed);
  const b = hash2(xi + 1, zi, seed);
  const c = hash2(xi, zi + 1, seed);
  const d = hash2(xi + 1, zi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function ridgedFbm(x: number, z: number, seed: number): number {
  const n1 = 1 - Math.abs(valueNoise2D(x, z, seed) * 2 - 1);
  const n2 = 1 - Math.abs(valueNoise2D(x * 2.03 + 11.7, z * 2.03 - 7.3, seed + 31) * 2 - 1);
  return n1 * n1 * 0.68 + n2 * n2 * 0.32;
}

function makeBaseLayout(side: VersusSide, depth: number): VersusBaseLayout {
  const sb = CONFIG.versus.map.southBase;
  const mz = (z: number) => (side === 'south' ? z : depth - z);
  const capital = { x: sb.capital.x, z: mz(sb.capital.z) };
  const airport = { x: sb.airport.x, z: mz(sb.airport.z) };
  const port = { x: sb.port.x, z: mz(sb.port.z) };
  const powerPlant = { x: sb.powerPlant.x, z: mz(sb.powerPlant.z) };
  const depot = { x: sb.depot.x, z: mz(sb.depot.z) };
  const passSpurZ = mz(2520);

  const starterRoads: StarterRoadSegment[] = [
    { ax: depot.x, az: depot.z, bx: capital.x, bz: capital.z, isBridge: false },
    { ax: capital.x, az: capital.z, bx: airport.x, bz: airport.z, isBridge: false },
    { ax: capital.x, az: capital.z, bx: powerPlant.x, bz: powerPlant.z, isBridge: false },
    { ax: powerPlant.x, az: powerPlant.z, bx: port.x - 45, bz: port.z, isBridge: false },
    { ax: depot.x, az: depot.z, bx: capital.x, bz: passSpurZ, isBridge: false },
  ];

  return { side, capital, airport, port, powerPlant, depot, starterRoads };
}

/**
 * Generate a strictly north/south-mirrored 4000x4000 m Versus map (pure TS, acyclic imports):
 * - Symmetric rolling ground & eastern coastline (with open sea >= x=3540 for both ports).
 * - Contested central mountain belt (z in [1620, 2380]) with 3 wide navigable passes.
 * - Monotonic downhill central river from western highlands to eastern sea delta.
 * - Flat blended base pads for Capital, Airport, Power Plant, Depot, and Coastal Port on both sides.
 * - Bit-for-bit mirrored heights, losHeights, biomes, waterHeights, slopes, trees, and rocks.
 */
export function generateVersusTerrain(seed: number = CONFIG.missiles.spawnSeed): VersusMapResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  const M = CONFIG.versus.map;
  const width = M.width;
  const depth = M.depth;
  const cs = M.cellSize;
  const gw = Math.round(width / cs);
  const gd = Math.round(depth / cs);
  const halfGd = gd >> 1;
  const baseElev = M.baseElevation;
  const seaLevel = CONFIG.terrain.seaLevel;
  const riverZ = M.riverCenterZ;
  const sb = M.southBase;

  const rng = mulberry32(seed ^ 0x51a7b3);

  const heights = new Uint8Array(gw * gd);
  const losHeights = new Uint8Array(gw * gd);
  const biomes = new Uint8Array(gw * gd);
  const waterHeights = new Float32Array(gw * gd);
  const slopes = new Uint8Array(gw * gd);
  const coastLineX = new Float32Array(gd);

  // 3 seeded navigable passes across the contested central mountain belt
  const passes: TerrainPass[] = [
    { x: 920 + (rng() - 0.5) * 240, z: riverZ, flatWidth: 170, halfWidth: 260 },
    { x: 2000 + (rng() - 0.5) * 280, z: riverZ, flatWidth: 170, halfWidth: 260 },
    { x: 2900 + (rng() - 0.5) * 240, z: riverZ, flatWidth: 170, halfWidth: 260 },
  ];

  // Stage 1: Symmetric eastern coastline (generate southern half, mirror to north)
  for (let cz = halfGd; cz < gd; cz++) {
    const wz = (cz + 0.5) * cs;
    const wave =
      Math.sin(wz * 0.0022 + seed * 0.13) * 58 +
      (valueNoise2D(wz * 0.0018, 3.7, seed + 17) - 0.5) * 110;
    let cx = 3495 + wave;
    // Gently pull coast flush to port quay around z = 3260
    const portDist = Math.abs(wz - sb.port.z);
    if (portDist < 260) {
      const k = 1 - smoothstep(100, 260, portDist);
      cx = cx * (1 - k) + 3490 * k;
    }
    cx = Math.max(3360, Math.min(3535, cx));
    coastLineX[cz] = cx;
    coastLineX[gd - 1 - cz] = cx;
  }

  // Build river sample list (western highlands -> eastern sea mouth)
  const riverStartX = 280;
  const riverEndX = coastLineX[halfGd] + 40;
  const riverSamples: RiverSample[] = [];
  const sampleCount = 40;
  for (let i = 0; i <= sampleCount; i++) {
    const t = i / sampleCount;
    const rx = riverStartX + (riverEndX - riverStartX) * t;
    riverSamples.push({
      x: rx,
      z: riverZ,
      width: 36 + t * 74,
      t,
    });
  }

  // Helper: monotonic river water height descending west -> east
  const riverWaterAt = (wx: number): number => {
    const t = Math.max(0, Math.min(1, (wx - riverStartX) / Math.max(1, riverEndX - riverStartX)));
    return baseElev * (1 - t) + (seaLevel + 0.5) * t;
  };

  // Precompute float heights on southern half for smooth pad blending
  const southF = new Float32Array(gw * halfGd);

  // Stage 2, 3, 4: Generate southern half (cz = halfGd .. gd-1)
  for (let cz = halfGd; cz < gd; cz++) {
    const wz = (cz + 0.5) * cs;
    const localRow = (cz - halfGd) * gw;
    const coastX = coastLineX[cz];
    const distFromCenterZ = Math.abs(wz - riverZ);

    // Central mountain belt envelope with gentle organic meander (breaks up pill shapes, keeps N/S mirror!)
    const beltWarp = (valueNoise2D(wz * 0.0021, 13.4, seed + 29) - 0.5) * 120;
    const beltEnv = 1 - smoothstep(140, 390, Math.abs(distFromCenterZ + beltWarp * 0.35));

    for (let cx = 0; cx < gw; cx++) {
      const wx = (cx + 0.5) * cs;

      // Sea east of coastline
      if (wx >= coastX) {
        const seaDist = wx - coastX;
        const depthH = Math.max(1, seaLevel - 2 - seaDist * 0.04);
        southF[localRow + cx] = depthH;
        continue;
      }

      // Gentle rolling plains across land
      const roll =
        (valueNoise2D(wx * 0.0014, wz * 0.0014, seed + 5) - 0.5) * 9.0 +
        (valueNoise2D(wx * 0.0038, wz * 0.0038, seed + 13) - 0.5) * 3.5;
      let h = baseElev + roll;

      // Taper smoothly toward beach near coast
      const inlandDist = coastX - wx;
      if (inlandDist < 110) {
        const beachT = smoothstep(0, 110, inlandDist);
        h = (seaLevel + 1.0) * (1 - beachT) + h * beachT;
      }

      // Contested central ridged mountain belt (carved cleanly at all 3 passes)
      if (beltEnv > 0.001 && wx > 160 && wx < 3280) {
        let passFactor = 1.0;
        for (let p = 0; p < passes.length; p++) {
          const pd = Math.abs(wx - passes[p].x);
          const f = smoothstep(passes[p].flatWidth * 0.5, passes[p].halfWidth, pd);
          if (f < passFactor) passFactor = f;
        }
        const westEastEnv = smoothstep(160, 440, wx) * (1 - smoothstep(3020, 3280, wx));
        const warpX = wx + (valueNoise2D(wx * 0.0024, wz * 0.0024, seed + 41) - 0.5) * 240;
        const warpZ = wz + (valueNoise2D(wx * 0.0024 + 9.2, wz * 0.0024 - 4.7, seed + 53) - 0.5) * 180;
        const ridge = ridgedFbm(warpX * 0.0031, warpZ * 0.0031, seed + 71);
        const spur = 0.72 + 0.52 * valueNoise2D(wx * 0.0046, wz * 0.0046, seed + 83);
        h += beltEnv * westEastEnv * passFactor * spur * (38 + ridge * 82);
      }

      // Flanking western hills for side radar-shadow flavour
      if (wx < 680) {
        const westEnv = 1 - smoothstep(220, 680, wx);
        const hill = ridgedFbm(wx * 0.0032, wz * 0.0032, seed + 97);
        h += westEnv * hill * 38;
      }

      // Central monotonic downhill river + sloped banks
      if (wx >= riverStartX - 30 && wx <= riverEndX) {
        const rt = Math.max(0, Math.min(1, (wx - riverStartX) / Math.max(1, riverEndX - riverStartX)));
        const halfRiverW = (36 + rt * 74) * 0.5;
        const bankOuter = halfRiverW + 40;
        if (distFromCenterZ < bankOuter) {
          const wy = riverWaterAt(wx);
          const bedY = Math.max(2, wy - 3.5);
          if (distFromCenterZ <= halfRiverW) {
            h = bedY;
          } else {
            const bankT = smoothstep(halfRiverW, bankOuter, distFromCenterZ);
            h = Math.max(bedY, wy + 1.2) * (1 - bankT) + h * bankT;
          }
        }
      }

      // Stage 4: Flatten all 5 southern base pads smoothly to baseElevation
      const capD = Math.hypot(wx - sb.capital.x, wz - sb.capital.z);
      if (capD < sb.capital.radius + 110) {
        const k = 1 - smoothstep(sb.capital.radius, sb.capital.radius + 110, capD);
        h = h * (1 - k) + baseElev * k;
      }

      const apDx = Math.max(0, Math.abs(wx - sb.airport.x) - sb.airport.halfW);
      const apDz = Math.max(0, Math.abs(wz - sb.airport.z) - sb.airport.halfD);
      const apD = Math.hypot(apDx, apDz);
      if (apD < 110) {
        const k = 1 - smoothstep(0, 110, apD);
        h = h * (1 - k) + baseElev * k;
      }

      const ppD = Math.hypot(wx - sb.powerPlant.x, wz - sb.powerPlant.z);
      if (ppD < sb.powerPlant.radius + 100) {
        const k = 1 - smoothstep(sb.powerPlant.radius, sb.powerPlant.radius + 100, ppD);
        h = h * (1 - k) + baseElev * k;
      }

      const depD = Math.hypot(wx - sb.depot.x, wz - sb.depot.z);
      if (depD < sb.depot.radius + 90) {
        const k = 1 - smoothstep(sb.depot.radius, sb.depot.radius + 90, depD);
        h = h * (1 - k) + baseElev * k;
      }

      const ptDx = Math.max(0, Math.abs(wx - (sb.port.x - 40)) - sb.port.halfW);
      const ptDz = Math.max(0, Math.abs(wz - sb.port.z) - sb.port.halfD);
      const ptD = Math.hypot(ptDx, ptDz);
      if (ptD < 80) {
        const k = 1 - smoothstep(0, 80, ptD);
        h = h * (1 - k) + baseElev * k;
      }

      southF[localRow + cx] = Math.max(1, Math.min(200, h));
    }
  }

  // Stage 5: Quantize heights, assign biomes on southern half, and bit-for-bit mirror to northern half
  const treeList: number[] = [];
  const rockList: number[] = [];
  const southBase = makeBaseLayout('south', depth);
  const northBase = makeBaseLayout('north', depth);

  const isNearPad = (wx: number, wz: number, pad: number): boolean => {
    if (Math.hypot(wx - sb.capital.x, wz - sb.capital.z) < sb.capital.radius + pad) return true;
    if (
      Math.abs(wx - sb.airport.x) < sb.airport.halfW + pad &&
      Math.abs(wz - sb.airport.z) < sb.airport.halfD + pad
    ) {
      return true;
    }
    if (Math.hypot(wx - sb.powerPlant.x, wz - sb.powerPlant.z) < sb.powerPlant.radius + pad) return true;
    if (Math.hypot(wx - sb.depot.x, wz - sb.depot.z) < sb.depot.radius + pad) return true;
    if (
      Math.abs(wx - (sb.port.x - 40)) < sb.port.halfW + pad &&
      Math.abs(wz - sb.port.z) < sb.port.halfD + pad
    ) {
      return true;
    }
    return false;
  };

  for (let cz = halfGd; cz < gd; cz++) {
    const wz = (cz + 0.5) * cs;
    const southRow = cz * gw;
    const northRow = (gd - 1 - cz) * gw;
    const localRow = (cz - halfGd) * gw;
    const coastX = coastLineX[cz];
    const distFromCenterZ = Math.abs(wz - riverZ);

    for (let cx = 0; cx < gw; cx++) {
      const wx = (cx + 0.5) * cs;
      const hFloat = southF[localRow + cx];
      const hInt = Math.round(hFloat);

      let biome: number = BIOME.JUNGLE_CLEARING;
      let wh = 0;

      if (wx >= coastX) {
        biome = BIOME.SEA;
        wh = seaLevel;
      } else {
        const rt = Math.max(0, Math.min(1, (wx - riverStartX) / Math.max(1, riverEndX - riverStartX)));
        const halfRiverW = (36 + rt * 74) * 0.5;
        const inRiver = wx >= riverStartX && wx <= riverEndX && distFromCenterZ <= halfRiverW;

        if (inRiver) {
          biome = BIOME.RIVER;
          wh = riverWaterAt(wx);
        } else if (coastX - wx < 54) {
          biome = BIOME.BEACH;
        } else if (Math.hypot(wx - sb.capital.x, wz - sb.capital.z) <= sb.capital.radius) {
          biome = BIOME.CITY;
        } else if (
          Math.abs(wx - sb.airport.x) <= sb.airport.halfW &&
          Math.abs(wz - sb.airport.z) <= sb.airport.halfD
        ) {
          biome = BIOME.AIRPORT_PAD;
        } else if (Math.hypot(wx - sb.powerPlant.x, wz - sb.powerPlant.z) <= sb.powerPlant.radius) {
          biome = BIOME.POWER_PAD;
        } else if (wx > coastX - 240 && distFromCenterZ < 170) {
          biome = BIOME.WETLAND;
        } else if (hInt >= 34) {
          biome = BIOME.MOUNTAIN;
        } else if (
          Math.hypot(wx - sb.capital.x, wz - sb.capital.z) +
            (valueNoise2D(wx * 0.0032, wz * 0.0032, seed + 157) - 0.5) * 320 <
          560 &&
          valueNoise2D(wx * 0.0045 + 3.1, wz * 0.0045 - 1.9, seed + 163) > 0.36
        ) {
          biome = BIOME.FARMLAND;
        } else {
          const forestN = valueNoise2D(wx * 0.0029, wz * 0.0029, seed + 131);
          if (forestN > 0.56 && !isNearPad(wx, wz, 48)) {
            biome = BIOME.JUNGLE_CANOPY;
          } else {
            biome = BIOME.JUNGLE_CLEARING;
          }
        }
      }

      const losH = biome === BIOME.JUNGLE_CANOPY ? Math.min(255, hInt + 18) : hInt;

      // Exact bit-for-bit write to both South and mirrored North rows
      const si = southRow + cx;
      const ni = northRow + cx;
      heights[si] = hInt;
      heights[ni] = hInt;
      losHeights[si] = losH;
      losHeights[ni] = losH;
      biomes[si] = biome;
      biomes[ni] = biome;
      waterHeights[si] = wh;
      waterHeights[ni] = wh;

      // Scatter mirrored trees in canopy (stride 9 cells -> lean instanced prop count for Intel UHD)
      if (
        biome === BIOME.JUNGLE_CANOPY &&
        cx % 9 === 0 &&
        cz % 9 === 0 &&
        distFromCenterZ > 85 &&
        !isNearPad(wx, wz, 60) &&
        hash2(cx, cz, seed + 211) > 0.34
      ) {
        const jx = wx + (hash2(cx, cz, seed + 223) - 0.5) * 14;
        const jz = wz + (hash2(cx, cz, seed + 227) - 0.5) * 14;
        const mz = depth - jz;
        const trunkH = 9 + hash2(cx, cz, seed + 229) * 8;
        const canopyR = 10 + hash2(cx, cz, seed + 233) * 8;
        const variant = Math.floor(hash2(cx, cz, seed + 239) * 3);
        treeList.push(jx, hInt, jz, trunkH, canopyR, variant);
        treeList.push(jx, hInt, mz, trunkH, canopyR, variant);
      }

      // Scatter mirrored boulders on mountain foothills
      if (
        biome === BIOME.MOUNTAIN &&
        cx % 14 === 0 &&
        cz % 14 === 0 &&
        hash2(cx, cz, seed + 307) > 0.55
      ) {
        const mz = depth - wz;
        const sx = 6 + hash2(cx, cz, seed + 311) * 7;
        const sy = 5 + hash2(cx, cz, seed + 313) * 6;
        const sz = 6 + hash2(cx, cz, seed + 317) * 7;
        const ry = hash2(cx, cz, seed + 331) * Math.PI * 2;
        rockList.push(wx, hInt, wz, sx, sy, sz, ry);
        rockList.push(wx, hInt, mz, sx, sy, sz, ry);
      }
    }
  }

  // Compute slopes on southern half and mirror
  for (let cz = halfGd; cz < gd; cz++) {
    const southRow = cz * gw;
    const northRow = (gd - 1 - cz) * gw;
    const czN = Math.max(0, cz - 1) * gw;
    const czS = Math.min(gd - 1, cz + 1) * gw;
    for (let cx = 0; cx < gw; cx++) {
      const cxW = Math.max(0, cx - 1);
      const cxE = Math.min(gw - 1, cx + 1);
      const dx = Math.abs(heights[southRow + cxE] - heights[southRow + cxW]);
      const dz = Math.abs(heights[czS + cx] - heights[czN + cx]);
      const sl = Math.min(255, Math.round((Math.max(dx, dz) / (cs * 2)) * 100));
      slopes[southRow + cx] = sl;
      slopes[northRow + cx] = sl;
    }
  }

  const treeData = new Float32Array(treeList);
  const rockData = new Float32Array(rockList);
  const genMs = (typeof performance !== 'undefined' ? performance.now() : 0) - t0;

  const terrain: Terrain = {
    width,
    depth,
    cellSize: cs,
    gridWidth: gw,
    gridDepth: gd,
    seed,
    heights,
    losHeights,
    biomes,
    passes,
    river: riverSamples,
    waterHeights,
    slopes,
    starterRoads: [...southBase.starterRoads, ...northBase.starterRoads],
    coastLineX,
    treeData,
    treeCount: Math.floor(treeData.length / TREE_STRIDE),
    rockData,
    rockCount: Math.floor(rockData.length / ROCK_STRIDE),
    genMs,
  };

  return { terrain, southBase, northBase, passes };
}
