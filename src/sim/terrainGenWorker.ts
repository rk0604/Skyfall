import { CONFIG } from '../config';
import { generateTerrainV2 } from './terrainV2';

export interface TerrainGenWorkerRequest {
  readonly requestId: number;
  readonly seed: number;
}

export interface TerrainGenWorkerResponse {
  readonly requestId: number;
  readonly seed: number;
  readonly width: number;
  readonly depth: number;
  readonly cellSize: number;
  readonly gridWidth: number;
  readonly gridDepth: number;
  readonly heights: Uint8Array;
  readonly losHeights: Uint8Array;
  readonly biomes: Uint8Array;
  readonly slopes: Uint8Array;
  readonly waterHeights: Float32Array;
  readonly coastLineX: Float32Array;
  readonly passes: ReturnType<typeof generateTerrainV2>['passes'];
  readonly river: ReturnType<typeof generateTerrainV2>['river'];
  readonly riverBranches: ReturnType<typeof generateTerrainV2>['riverBranches'];
  readonly riverBranchesV2: ReturnType<typeof generateTerrainV2>['riverBranchesV2'];
  readonly seaCliffs: ReturnType<typeof generateTerrainV2>['seaCliffs'];
  readonly starterRoads: ReturnType<typeof generateTerrainV2>['starterRoads'];
  readonly treeData: Float32Array;
  readonly treeCount: number;
  readonly rockData: Float32Array;
  readonly rockCount: number;
  readonly genMs: number;
}

const workerSelf = self as unknown as Worker;

self.onmessage = (e: MessageEvent<TerrainGenWorkerRequest>) => {
  const { requestId, seed } = e.data;
  const t = generateTerrainV2(CONFIG.terrain, CONFIG.city, seed);

  const resp: TerrainGenWorkerResponse = {
    requestId,
    seed: t.seed,
    width: t.width,
    depth: t.depth,
    cellSize: t.cellSize,
    gridWidth: t.gridWidth,
    gridDepth: t.gridDepth,
    heights: t.heights,
    losHeights: t.losHeights,
    biomes: t.biomes,
    slopes: t.slopes,
    waterHeights: t.waterHeights,
    coastLineX: t.coastLineX,
    passes: t.passes,
    river: t.river,
    riverBranches: t.riverBranches,
    riverBranchesV2: t.riverBranchesV2,
    seaCliffs: t.seaCliffs,
    starterRoads: t.starterRoads,
    treeData: t.treeData,
    treeCount: t.treeCount,
    rockData: t.rockData,
    rockCount: t.rockCount,
    genMs: t.genMs,
  };

  workerSelf.postMessage(resp, [
    t.heights.buffer,
    t.losHeights.buffer,
    t.biomes.buffer,
    t.slopes.buffer,
    t.waterHeights.buffer,
    t.coastLineX.buffer,
    t.treeData.buffer,
    t.rockData.buffer,
  ]);
};
