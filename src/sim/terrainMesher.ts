import { CONFIG } from '../config';
import { hash2 } from './rng';
import { BIOME } from './terrainTypes';

/** Mountain/alpine colour bands by column elevation (meters, 4000x4000 m scale). */
const MOUNTAIN_BANDS: { maxH: number; hex: number }[] = [
  { maxH: 16, hex: 0x7fae4e },
  { maxH: 32, hex: 0x6c9c42 },
  { maxH: 48, hex: 0x5d8a3a },
  { maxH: 72, hex: 0x7a7347 },
  { maxH: 100, hex: 0x8a7d6b },
  { maxH: 128, hex: 0x9a948c },
  { maxH: 999, hex: 0xeef2f5 }, // alpine snow
];

export const LOD_STEPS = [1, 2, 4] as const;

export interface ChunkLodData {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint16Array | Uint32Array;
  readonly triangleCount: number;
}

export interface ChunkMeshPayload {
  readonly chunkIndex: number;
  readonly x0: number;
  readonly z0: number;
  readonly cw: number;
  readonly cd: number;
  readonly centerX: number;
  readonly centerZ: number;
  readonly maxHeight: number;
  readonly lods: readonly [ChunkLodData, ChunkLodData, ChunkLodData];
}

export interface ChunkSpec {
  readonly chunkIndex: number;
  readonly x0: number;
  readonly z0: number;
  readonly cw: number;
  readonly cd: number;
}

function mountainBandHex(h: number): number {
  for (const b of MOUNTAIN_BANDS) if (h <= b.maxH) return b.hex;
  return MOUNTAIN_BANDS[MOUNTAIN_BANDS.length - 1].hex;
}

/** Enumerate all terrain chunk specs (~64 chunks on a 500x500 grid with 64-cell chunks). */
export function computeChunkSpecs(
  gridWidth: number,
  gridDepth: number,
  chunkCells = CONFIG.terrain.chunkCells,
): ChunkSpec[] {
  const specs: ChunkSpec[] = [];
  let idx = 0;
  for (let z0 = 0; z0 < gridDepth; z0 += chunkCells) {
    const cd = Math.min(chunkCells, gridDepth - z0);
    for (let x0 = 0; x0 < gridWidth; x0 += chunkCells) {
      const cw = Math.min(chunkCells, gridWidth - x0);
      specs.push({ chunkIndex: idx++, x0, z0, cw, cd });
    }
  }
  return specs;
}

/**
 * Bake per-column sRGB biome colour (RGB) plus linear baked voxel AO and static
 * mountain sun-occlusion shadow (A) into one RGBA Uint8Array. Zero runtime shadow-map cost!
 */
export function buildTerrainColorAoBytes(
  heights: Uint8Array,
  biomes: Uint8Array,
  gridWidth: number,
  gridDepth: number,
  cellSize: number,
  sunDir: { x: number; y: number; z: number } = CONFIG.render.sunDirection,
): Uint8Array {
  const data = new Uint8Array(gridWidth * gridDepth * 4);

  // Precompute normalized horizontal ray step toward sun & vertical rise per cell.
  const hLen = Math.hypot(sunDir.x, sunDir.z) || 1;
  const stepX = sunDir.x / hLen;
  const stepZ = sunDir.z / hLen;
  const risePerCell = (sunDir.y / hLen) * cellSize;
  const maxSunSteps = 44;

  let maxTerrainH = 0;
  for (let i = 0; i < heights.length; i++) {
    if (heights[i] > maxTerrainH) maxTerrainH = heights[i];
  }

  for (let cz = 0; cz < gridDepth; cz++) {
    const shoreX = 3240;
    const rowOff = cz * gridWidth;

    for (let cx = 0; cx < gridWidth; cx++) {
      const idx = rowOff + cx;
      const h = heights[idx];
      const b = biomes[idx];
      const wx = (cx + 0.5) * cellSize;
      const jitter = (hash2(cx, cz, 99) - 0.5) * 0.08;

      let hex: number;
      let jMult = 1.0;

      if (b === BIOME.SEA) {
        const distSea = Math.max(0, wx - shoreX);
        if (distSea < 64) hex = 0x67e8f9;
        else if (distSea < 240) hex = 0x0ea5e9;
        else if (distSea < 560) hex = 0x0284c7;
        else hex = 0x0369a1;
        jMult = 0.5;
      } else if (b === BIOME.RIVER) {
        // Deep pebbled riverbed underneath the scrolling flat river water mesh.
        hex = 0x165e73;
        jMult = 0.55;
      } else if (b === BIOME.BEACH) {
        hex = h <= 12 ? 0xf3dfa2 : 0xe9cf86;
        jMult = 0.7;
      } else if (b === BIOME.JUNGLE_CANOPY) {
        // Soft natural forest floor (no solid dark square carpet!)
        hex = 0x55843c;
      } else if (b === BIOME.JUNGLE_CLEARING) {
        hex = h > 36 ? 0x6f8c46 : 0x7fae4e;
      } else if (b === BIOME.FARMLAND) {
        // Subtle patchwork agricultural fields near the city & valley floor
        const fx = Math.floor(cx / 18);
        const fz = Math.floor(cz / 14);
        const patch = hash2(fx, fz, 77);
        hex =
          patch < 0.25
            ? 0x9bb352
            : patch < 0.5
              ? 0xb8b05c
              : patch < 0.75
                ? 0x7ca64e
                : 0x8f9c54;
        jMult = 0.4;
      } else if (b === BIOME.CITY) {
        hex = 0x7fae4e;
        jMult = 0.4;
      } else if (b === BIOME.AIRPORT_PAD) {
        hex = 0x7fae4e;
        jMult = 0.35;
      } else if (b === BIOME.POWER_PAD) {
        hex = 0x7fae4e;
        jMult = 0.35;
      } else if (b === BIOME.WETLAND) {
        // Low coastal wetland delta marshland & silty tidal islands.
        const mHash = hash2(cx >> 1, cz >> 1, 211);
        hex = mHash < 0.25 ? 0x2b6b68 : mHash < 0.62 ? 0x4d6b47 : 0x5c6848;
        jMult = 0.6;
      } else if (b === BIOME.SEA_CLIFF) {
        // Dramatic coastal headland sea cliffs (sheer slate & limestone rock strata + grassy brow).
        hex = h >= 68 ? 0x5e7d42 : h >= 44 ? 0x8c857b : 0x57534e;
        jMult = 0.7;
      } else {
        hex = mountainBandHex(h);
      }

      const mul = 1 + jitter * jMult;
      const r = Math.min(255, Math.max(0, Math.round(((hex >> 16) & 255) * mul)));
      const g = Math.min(255, Math.max(0, Math.round(((hex >> 8) & 255) * mul)));
      const bl = Math.min(255, Math.max(0, Math.round((hex & 255) * mul)));

      // 1. Voxel corner ambient occlusion from 8 neighbors.
      let occ = 0;
      if (b !== BIOME.SEA) {
        for (let dz = -1; dz <= 1; dz++) {
          const nz = cz + dz;
          if (nz < 0 || nz >= gridDepth) continue;
          const nRow = nz * gridWidth;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dz === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= gridWidth) continue;
            const diff = heights[nRow + nx] - h;
            if (diff > 0) occ += diff >= 4 ? 1.0 : 0.55;
          }
        }
      }
      const ao = Math.max(0.74, 1.0 - occ * 0.032);

      // 2. Static sun-occlusion raymarch across heightmap (zero runtime shadow cost).
      let sunLight = 1.0;
      if (b !== BIOME.SEA && h < maxTerrainH) {
        for (let s = 1; s <= maxSunSteps; s++) {
          const rayY = h + 0.5 + risePerCell * s;
          if (rayY > maxTerrainH) break;
          const sx = Math.floor(cx + 0.5 + stepX * s);
          const sz = Math.floor(cz + 0.5 + stepZ * s);
          if (sx < 0 || sz < 0 || sx >= gridWidth || sz >= gridDepth) break;
          const sh = heights[sz * gridWidth + sx];
          if (sh > rayY) {
            // Soft penumbra when barely grazing a ridge peak.
            sunLight = sh - rayY < 3.0 ? 0.82 : 0.68;
            break;
          }
        }
      }

      const out = idx * 4;
      data[out] = r;
      data[out + 1] = g;
      data[out + 2] = bl;
      data[out + 3] = Math.round(ao * sunLight * 255);
    }
  }

  return data;
}

/**
 * Build one greedy-meshed LOD level (`step` ∈ {1, 2, 4}) for a terrain chunk
 * with crack-proof vertical skirts along all 4 chunk boundaries.
 */
export function buildChunkLodGeometryData(
  heights: Uint8Array,
  gridWidth: number,
  gridDepth: number,
  cellSize: number,
  x0: number,
  z0: number,
  cw: number,
  cd: number,
  step: number,
): ChunkLodData {
  const gw = Math.ceil(cw / step);
  const gd = Math.ceil(cd / step);
  const stride = gw + 2;
  const grid = new Uint8Array(stride * (gd + 2));

  const sampleRaw = (cx: number, cz: number): number => {
    if (cx < 0 || cz < 0 || cx >= gridWidth || cz >= gridDepth) return 0;
    return heights[cz * gridWidth + cx];
  };

  // Sample (gw+2)x(gd+2) padded supercell grid (1-supercell halo on all sides).
  for (let lz = -1; lz <= gd; lz++) {
    const gz0 = z0 + lz * step;
    const rowOff = (lz + 1) * stride;
    for (let lx = -1; lx <= gw; lx++) {
      const gx0 = x0 + lx * step;
      if (step === 1) {
        grid[rowOff + (lx + 1)] = sampleRaw(gx0, gz0);
      } else {
        let sum = 0;
        let count = 0;
        const gz1 = Math.min(gridDepth, gz0 + step);
        const gx1 = Math.min(gridWidth, gx0 + step);
        const sz0 = Math.max(0, gz0);
        const sx0 = Math.max(0, gx0);
        for (let cz = sz0; cz < gz1; cz++) {
          const r = cz * gridWidth;
          for (let cx = sx0; cx < gx1; cx++) {
            sum += heights[r + cx];
            count++;
          }
        }
        if (count === 0) {
          grid[rowOff + (lx + 1)] = 0;
        } else {
          const q = Math.round(sum / count / cellSize) * cellSize;
          grid[rowOff + (lx + 1)] = Math.max(cellSize, q);
        }
      }
    }
  }

  const hAt = (lx: number, lz: number): number => grid[(lz + 1) * stride + (lx + 1)];

  /**
   * Minimum raw height across the 4-cell LOD2 neighborhood straddling a boundary
   * edge, minus 2 m. Dropping boundary faces down to this floor seals all LOD0/1/2
   * chunk transitions with zero visible cracks.
   */
  const borderSkirtFloor = (cxMin: number, cxMax: number, czMin: number, czMax: number): number => {
    let minH = 255;
    for (let cz = czMin; cz <= czMax; cz++) {
      for (let cx = cxMin; cx <= cxMax; cx++) {
        const v = sampleRaw(cx, cz);
        if (v < minH) minH = v;
      }
    }
    return Math.max(0, minH - cellSize);
  };

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  let vertCount = 0;

  const pushQuad = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    nx: number, ny: number, nz: number,
  ) => {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz);
    normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz, nx, ny, nz);
    indices.push(vertCount, vertCount + 1, vertCount + 2, vertCount, vertCount + 2, vertCount + 3);
    vertCount += 4;
  };

  const cellWorldX = (lx: number) => Math.min(x0 + cw, x0 + lx * step) * cellSize;
  const cellWorldZ = (lz: number) => Math.min(z0 + cd, z0 + lz * step) * cellSize;

  // 1. Greedy-mesh top (+Y) faces.
  const visited = new Uint8Array(gw * gd);
  for (let lz = 0; lz < gd; lz++) {
    for (let lx = 0; lx < gw; lx++) {
      if (visited[lz * gw + lx]) continue;
      const h = hAt(lx, lz);

      let w = 1;
      while (lx + w < gw && !visited[lz * gw + (lx + w)] && hAt(lx + w, lz) === h) {
        w++;
      }

      let d = 1;
      outer: while (lz + d < gd) {
        for (let k = 0; k < w; k++) {
          if (visited[(lz + d) * gw + (lx + k)] || hAt(lx + k, lz + d) !== h) {
            break outer;
          }
        }
        d++;
      }

      for (let dz = 0; dz < d; dz++) {
        for (let dx = 0; dx < w; dx++) {
          visited[(lz + dz) * gw + (lx + dx)] = 1;
        }
      }

      const X0 = cellWorldX(lx);
      const X1 = cellWorldX(lx + w);
      const Z0 = cellWorldZ(lz);
      const Z1 = cellWorldZ(lz + d);
      pushQuad(X0, h, Z0, X0, h, Z1, X1, h, Z1, X1, h, Z0, 0, 1, 0);
    }
  }

  // Precompute bottom floor for each outer border supercell so skirts merge greedily too.
  const posXBorderFloor = new Uint8Array(gd);
  const negXBorderFloor = new Uint8Array(gd);
  for (let lz = 0; lz < gd; lz++) {
    const cz0 = z0 + lz * step;
    const cz1 = Math.min(z0 + cd - 1, cz0 + step - 1);
    const exPos = x0 + cw;
    posXBorderFloor[lz] =
      exPos >= gridWidth
        ? 0
        : borderSkirtFloor(exPos - 4, exPos + 3, Math.max(0, cz0 - 2), Math.min(gridDepth - 1, cz1 + 2));
    negXBorderFloor[lz] =
      x0 <= 0
        ? 0
        : borderSkirtFloor(x0 - 4, x0 + 3, Math.max(0, cz0 - 2), Math.min(gridDepth - 1, cz1 + 2));
  }

  const posZBorderFloor = new Uint8Array(gw);
  const negZBorderFloor = new Uint8Array(gw);
  for (let lx = 0; lx < gw; lx++) {
    const cx0 = x0 + lx * step;
    const cx1 = Math.min(x0 + cw - 1, cx0 + step - 1);
    const ezPos = z0 + cd;
    posZBorderFloor[lx] =
      ezPos >= gridDepth
        ? 0
        : borderSkirtFloor(Math.max(0, cx0 - 2), Math.min(gridWidth - 1, cx1 + 2), ezPos - 4, ezPos + 3);
    negZBorderFloor[lx] =
      z0 <= 0
        ? 0
        : borderSkirtFloor(Math.max(0, cx0 - 2), Math.min(gridWidth - 1, cx1 + 2), z0 - 4, z0 + 3);
  }

  // 2. Greedy-mesh +X and -X cliff faces (with skirts on outer chunk boundaries).
  for (let lx = 0; lx < gw; lx++) {
    const isPosBorder = lx === gw - 1;
    const isNegBorder = lx === 0;

    // +X faces
    let lz = 0;
    while (lz < gd) {
      const top = hAt(lx, lz);
      const nh = hAt(lx + 1, lz);
      const bottom = isPosBorder ? Math.min(nh, posXBorderFloor[lz]) : nh;
      if (top <= bottom) {
        lz++;
        continue;
      }
      let span = 1;
      while (lz + span < gd) {
        const t2 = hAt(lx, lz + span);
        const n2 = hAt(lx + 1, lz + span);
        const b2 = isPosBorder ? Math.min(n2, posXBorderFloor[lz + span]) : n2;
        if (t2 !== top || b2 !== bottom) break;
        span++;
      }
      const X = cellWorldX(lx + 1);
      const Z0 = cellWorldZ(lz);
      const Z1 = cellWorldZ(lz + span);
      pushQuad(X, bottom, Z1, X, bottom, Z0, X, top, Z0, X, top, Z1, 1, 0, 0);
      lz += span;
    }

    // -X faces
    lz = 0;
    while (lz < gd) {
      const top = hAt(lx, lz);
      const nh = hAt(lx - 1, lz);
      const bottom = isNegBorder ? Math.min(nh, negXBorderFloor[lz]) : nh;
      if (top <= bottom) {
        lz++;
        continue;
      }
      let span = 1;
      while (lz + span < gd) {
        const t2 = hAt(lx, lz + span);
        const n2 = hAt(lx - 1, lz + span);
        const b2 = isNegBorder ? Math.min(n2, negXBorderFloor[lz + span]) : n2;
        if (t2 !== top || b2 !== bottom) break;
        span++;
      }
      const X = cellWorldX(lx);
      const Z0 = cellWorldZ(lz);
      const Z1 = cellWorldZ(lz + span);
      pushQuad(X, bottom, Z0, X, bottom, Z1, X, top, Z1, X, top, Z0, -1, 0, 0);
      lz += span;
    }
  }

  // 3. Greedy-mesh +Z and -Z cliff faces (with skirts on outer chunk boundaries).
  for (let lz = 0; lz < gd; lz++) {
    const isPosBorder = lz === gd - 1;
    const isNegBorder = lz === 0;

    // +Z faces
    let lx = 0;
    while (lx < gw) {
      const top = hAt(lx, lz);
      const nh = hAt(lx, lz + 1);
      const bottom = isPosBorder ? Math.min(nh, posZBorderFloor[lx]) : nh;
      if (top <= bottom) {
        lx++;
        continue;
      }
      let span = 1;
      while (lx + span < gw) {
        const t2 = hAt(lx + span, lz);
        const n2 = hAt(lx + span, lz + 1);
        const b2 = isPosBorder ? Math.min(n2, posZBorderFloor[lx + span]) : n2;
        if (t2 !== top || b2 !== bottom) break;
        span++;
      }
      const X0 = cellWorldX(lx);
      const X1 = cellWorldX(lx + span);
      const Z = cellWorldZ(lz + 1);
      pushQuad(X0, bottom, Z, X1, bottom, Z, X1, top, Z, X0, top, Z, 0, 0, 1);
      lx += span;
    }

    // -Z faces
    lx = 0;
    while (lx < gw) {
      const top = hAt(lx, lz);
      const nh = hAt(lx, lz - 1);
      const bottom = isNegBorder ? Math.min(nh, negZBorderFloor[lx]) : nh;
      if (top <= bottom) {
        lx++;
        continue;
      }
      let span = 1;
      while (lx + span < gw) {
        const t2 = hAt(lx + span, lz);
        const n2 = hAt(lx + span, lz - 1);
        const b2 = isNegBorder ? Math.min(n2, negZBorderFloor[lx + span]) : n2;
        if (t2 !== top || b2 !== bottom) break;
        span++;
      }
      const X0 = cellWorldX(lx);
      const X1 = cellWorldX(lx + span);
      const Z = cellWorldZ(lz);
      pushQuad(X1, bottom, Z, X0, bottom, Z, X0, top, Z, X1, top, Z, 0, 0, -1);
      lx += span;
    }
  }

  const posArr = new Float32Array(positions);
  const normArr = new Float32Array(normals);
  const idxArr = vertCount <= 65535 ? new Uint16Array(indices) : new Uint32Array(indices);
  return {
    positions: posArr,
    normals: normArr,
    indices: idxArr,
    triangleCount: indices.length / 3,
  };
}

/** Build all 3 LODs (2m, 4m, 8m) for one terrain chunk. */
export function buildChunkPayload(
  heights: Uint8Array,
  gridWidth: number,
  gridDepth: number,
  cellSize: number,
  spec: ChunkSpec,
): ChunkMeshPayload {
  const { chunkIndex, x0, z0, cw, cd } = spec;
  let maxHeight = 0;
  for (let cz = z0; cz < z0 + cd; cz++) {
    const r = cz * gridWidth;
    for (let cx = x0; cx < x0 + cw; cx++) {
      const h = heights[r + cx];
      if (h > maxHeight) maxHeight = h;
    }
  }

  const lod0 = buildChunkLodGeometryData(heights, gridWidth, gridDepth, cellSize, x0, z0, cw, cd, LOD_STEPS[0]);
  const lod1 = buildChunkLodGeometryData(heights, gridWidth, gridDepth, cellSize, x0, z0, cw, cd, LOD_STEPS[1]);
  const lod2 = buildChunkLodGeometryData(heights, gridWidth, gridDepth, cellSize, x0, z0, cw, cd, LOD_STEPS[2]);

  return {
    chunkIndex,
    x0,
    z0,
    cw,
    cd,
    centerX: (x0 + cw * 0.5) * cellSize,
    centerZ: (z0 + cd * 0.5) * cellSize,
    maxHeight,
    lods: [lod0, lod1, lod2],
  };
}
