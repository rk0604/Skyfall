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
  FARMLAND: 11,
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

export interface SeaCliffZone {
  readonly zCenter: number;
  readonly halfLenZ: number;
  readonly depthInland: number;
  readonly height: number;
}

export interface StarterRoadSegment {
  readonly ax: number;
  readonly az: number;
  readonly bx: number;
  readonly bz: number;
  readonly isBridge: boolean;
}

export interface RiverBranchV2 {
  readonly kind: 'main' | 'tributary' | 'delta';
  readonly samples: readonly (RiverSample & { readonly waterY: number })[];
}

export interface Terrain {
  readonly width: number;
  readonly depth: number;
  readonly cellSize: number;
  readonly gridWidth: number;
  readonly gridDepth: number;
  readonly seed: number;
  readonly heights: Uint8Array;
  readonly losHeights: Uint8Array;
  readonly biomes: Uint8Array;
  readonly passes: readonly TerrainPass[];
  readonly river: readonly RiverSample[];
  readonly riverBranches?: readonly (readonly RiverSample[])[];
  readonly riverBranchesV2?: readonly RiverBranchV2[];
  readonly seaCliffs?: readonly SeaCliffZone[];
  readonly waterHeights?: Float32Array;
  readonly slopes?: Uint8Array;
  readonly starterRoads?: readonly StarterRoadSegment[];
  readonly coastLineX?: Float32Array;
  readonly treeData: Float32Array;
  readonly treeCount: number;
  readonly rockData: Float32Array;
  readonly rockCount: number;
  readonly genMs?: number;
}
