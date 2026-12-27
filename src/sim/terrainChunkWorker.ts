import {
  buildChunkPayload,
  buildTerrainColorAoBytes,
  type ChunkMeshPayload,
  type ChunkSpec,
} from './terrainMesher';

export type TerrainChunkWorkerRequest =
  | {
      readonly kind: 'buildColorAo';
      readonly requestId: number;
      readonly heights: Uint8Array;
      readonly biomes: Uint8Array;
      readonly gridWidth: number;
      readonly gridDepth: number;
      readonly cellSize: number;
      readonly sunDirection: { x: number; y: number; z: number };
    }
  | {
      readonly kind: 'buildChunks';
      readonly requestId: number;
      readonly heights: Uint8Array;
      readonly gridWidth: number;
      readonly gridDepth: number;
      readonly cellSize: number;
      readonly specs: ChunkSpec[];
    };

export type TerrainChunkWorkerResponse =
  | {
      readonly kind: 'colorAoDone';
      readonly requestId: number;
      readonly rgba: Uint8Array;
    }
  | {
      readonly kind: 'chunksBatch';
      readonly requestId: number;
      readonly chunks: ChunkMeshPayload[];
      readonly doneInWorker: number;
      readonly totalInWorker: number;
    }
  | {
      readonly kind: 'chunksDone';
      readonly requestId: number;
    };

const workerSelf = self as unknown as Worker;

self.onmessage = (e: MessageEvent<TerrainChunkWorkerRequest>) => {
  const msg = e.data;

  if (msg.kind === 'buildColorAo') {
    const rgba = buildTerrainColorAoBytes(
      msg.heights,
      msg.biomes,
      msg.gridWidth,
      msg.gridDepth,
      msg.cellSize,
      msg.sunDirection,
    );
    const resp: TerrainChunkWorkerResponse = {
      kind: 'colorAoDone',
      requestId: msg.requestId,
      rgba,
    };
    workerSelf.postMessage(resp, [rgba.buffer]);
    return;
  }

  if (msg.kind === 'buildChunks') {
    const { requestId, heights, gridWidth, gridDepth, cellSize, specs } = msg;
    const total = specs.length;
    const batchSize = 4;
    let batch: ChunkMeshPayload[] = [];
    let transfers: Transferable[] = [];

    const flush = (doneCount: number) => {
      if (batch.length === 0) return;
      const resp: TerrainChunkWorkerResponse = {
        kind: 'chunksBatch',
        requestId,
        chunks: batch,
        doneInWorker: doneCount,
        totalInWorker: total,
      };
      workerSelf.postMessage(resp, transfers);
      batch = [];
      transfers = [];
    };

    for (let i = 0; i < total; i++) {
      const payload = buildChunkPayload(heights, gridWidth, gridDepth, cellSize, specs[i]);
      batch.push(payload);
      for (const lod of payload.lods) {
        transfers.push(lod.positions.buffer, lod.normals.buffer, lod.indices.buffer);
      }
      if (batch.length >= batchSize || i === total - 1) {
        flush(i + 1);
      }
    }

    const doneResp: TerrainChunkWorkerResponse = { kind: 'chunksDone', requestId };
    workerSelf.postMessage(doneResp);
  }
};
