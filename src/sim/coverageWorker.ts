import { computeCoverageMask, type CoverageRadarInput } from './coverage';
import type { Terrain } from './terrain';

export interface CoverageWorkerRequest {
  readonly requestId: number;
  readonly width: number;
  readonly depth: number;
  readonly cellSize: number;
  readonly gridWidth: number;
  readonly gridDepth: number;
  readonly heights: Uint8Array;
  readonly losHeights: Uint8Array;
  readonly biomes: Uint8Array;
  readonly radars: CoverageRadarInput[];
  readonly flightAltitude: number;
}

export interface CoverageWorkerResponse {
  readonly requestId: number;
  readonly mask: Uint8Array;
}

const EMPTY_F32 = new Float32Array(0);

self.onmessage = (e: MessageEvent<CoverageWorkerRequest>) => {
  const {
    requestId,
    width,
    depth,
    cellSize,
    gridWidth,
    gridDepth,
    heights,
    losHeights,
    biomes,
    radars,
    flightAltitude,
  } = e.data;
  const terrain: Terrain = {
    width,
    depth,
    cellSize,
    gridWidth,
    gridDepth,
    seed: 0,
    heights,
    losHeights,
    biomes,
    passes: [],
    river: [],
    treeData: EMPTY_F32,
    treeCount: 0,
    rockData: EMPTY_F32,
    rockCount: 0,
  };
  const mask = computeCoverageMask(terrain, radars, flightAltitude);
  const response: CoverageWorkerResponse = { requestId, mask };
  (self as unknown as Worker).postMessage(response, [mask.buffer]);
};
