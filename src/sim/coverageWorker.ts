import { computeCoverageMask, type CoverageRadarInput } from './coverage';
import type { Terrain } from './terrain';

export interface CoverageWorkerRequest {
  readonly requestId: number;
  readonly width: number;
  readonly depth: number;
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

self.onmessage = (e: MessageEvent<CoverageWorkerRequest>) => {
  const { requestId, width, depth, heights, losHeights, biomes, radars, flightAltitude } = e.data;
  const terrain: Terrain = { width, depth, heights, losHeights, biomes, trees: [], rocks: [] };
  const mask = computeCoverageMask(terrain, radars, flightAltitude);
  const response: CoverageWorkerResponse = { requestId, mask };
  (self as unknown as Worker).postMessage(response, [mask.buffer]);
};
