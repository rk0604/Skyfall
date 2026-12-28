import { CONFIG } from '../config';
import type { TerrainGenWorkerResponse } from './terrainGenWorker';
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
import { generateTerrainV2 } from './terrainV2';
import type { Vec3 } from './vec3';

export {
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
};

type TerrainConfig = typeof CONFIG.terrain;
type CityConfig = typeof CONFIG.city;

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

/** Approximate coastline world X coordinate (or exact per-row shoreline when a Terrain is passed). */
export function coastlineX(z: number, cfgOrTerrain: TerrainConfig | Terrain = CONFIG.terrain): number {
  if ('coastLineX' in cfgOrTerrain && cfgOrTerrain.coastLineX) {
    const cz = Math.min(
      cfgOrTerrain.gridDepth - 1,
      Math.max(0, Math.floor(z / cfgOrTerrain.cellSize)),
    );
    return cfgOrTerrain.coastLineX[cz];
  }
  return 3240;
}

/** Synchronous 7-stage deterministic terrain generation (used by tests & worker fallback). */
export function generateTerrain(
  cfg: TerrainConfig = CONFIG.terrain,
  city: CityConfig = CONFIG.city,
  seedOverride?: number,
): Terrain {
  return generateTerrainV2(cfg, city, seedOverride);
}

let terrainGenWorker: Worker | null = null;
let terrainGenReqId = 0;

/**
 * Off-thread Web Worker terrain generator (zero main-thread freeze during boot or New Map!).
 * Falls back cleanly to synchronous `generateTerrain()` when Web Workers aren't available.
 */
export async function generateTerrainAsync(
  seed: number = CONFIG.terrain.seed,
): Promise<Terrain> {
  if (typeof Worker === 'undefined') {
    return generateTerrain(CONFIG.terrain, CONFIG.city, seed);
  }
  try {
    if (!terrainGenWorker) {
      terrainGenWorker = new Worker(new URL('./terrainGenWorker.ts', import.meta.url), {
        type: 'module',
      });
    }
    const reqId = ++terrainGenReqId;
    return await new Promise<Terrain>((resolve, reject) => {
      const worker = terrainGenWorker!;
      const onMessage = (e: MessageEvent<TerrainGenWorkerResponse>) => {
        if (e.data.requestId !== reqId) return;
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        const d = e.data;
        resolve({
          width: d.width,
          depth: d.depth,
          cellSize: d.cellSize,
          gridWidth: d.gridWidth,
          gridDepth: d.gridDepth,
          seed: d.seed,
          heights: d.heights,
          losHeights: d.losHeights,
          biomes: d.biomes,
          slopes: d.slopes,
          waterHeights: d.waterHeights,
          coastLineX: d.coastLineX,
          passes: d.passes,
          river: d.river,
          riverBranches: d.riverBranches,
          riverBranchesV2: d.riverBranchesV2,
          seaCliffs: d.seaCliffs,
          starterRoads: d.starterRoads,
          treeData: d.treeData,
          treeCount: d.treeCount,
          rockData: d.rockData,
          rockCount: d.rockCount,
          genMs: d.genMs,
        });
      };
      const onError = (err: ErrorEvent) => {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        reject(err);
      };
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);
      worker.postMessage({ requestId: reqId, seed });
    });
  } catch {
    return generateTerrain(CONFIG.terrain, CONFIG.city, seed);
  }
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
