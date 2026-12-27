import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Terrain } from '../sim/terrain';
import type {
  TerrainChunkWorkerRequest,
  TerrainChunkWorkerResponse,
} from '../sim/terrainChunkWorker';
import {
  buildChunkPayload,
  buildTerrainColorAoBytes,
  computeChunkSpecs,
  type ChunkLodData,
  type ChunkMeshPayload,
  type ChunkSpec,
} from '../sim/terrainMesher';

export interface TerrainChunkEntry {
  readonly mesh: THREE.Mesh;
  readonly lods: readonly [THREE.BufferGeometry, THREE.BufferGeometry, THREE.BufferGeometry];
  readonly centerX: number;
  readonly centerZ: number;
  readonly halfHeight: number;
  activeLod: 0 | 1 | 2;
}

export interface TerrainChunkGroup {
  readonly group: THREE.Group;
  readonly material: THREE.MeshLambertMaterial;
  readonly colorTexture: THREE.DataTexture;
  readonly coverageTexture: THREE.DataTexture;
  readonly coverageData: Uint8Array;
  readonly chunkCount: number;
  readonly lod0Triangles: number;
  readonly lod1Triangles: number;
  readonly lod2Triangles: number;
  /** Update per-chunk LOD selection from camera world position (with hysteresis). */
  updateLod(cameraPos: THREE.Vector3): { lod0: number; lod1: number; lod2: number };
  setCoverageEnabled(enabled: boolean): void;
  updateCoverage(data: Uint8Array): void;
  dispose(): void;
}

function createGeometryFromLodData(data: ChunkLodData): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  geom.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return geom;
}

function buildCoverageTexture(t: Terrain): { tex: THREE.DataTexture; data: Uint8Array } {
  const data = new Uint8Array(t.gridWidth * t.gridDepth * 4);
  const tex = new THREE.DataTexture(data, t.gridWidth, t.gridDepth, THREE.RGBAFormat);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return { tex, data };
}

/**
 * Cheap Lambert material patched via onBeforeCompile to sample:
 *   - per-column sRGB biome colour (colorTex.rgb)
 *   - baked voxel AO + static mountain sun-occlusion shadow (colorTex.a)
 *   - tri-state radar coverage (blind / sea-clutter / clear)
 * Works seamlessly across LOD0 (2m), LOD1 (4m), and LOD2 (8m) without losing
 * individual 2m voxel colour variation!
 */
function createTerrainMaterial(
  t: Terrain,
  colorTex: THREE.DataTexture,
  coverageTex: THREE.DataTexture,
  uniformsOut: { uHasCoverage: { value: number } },
): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  mat.customProgramCacheKey = () => 'skyfall-voxel-terrain-v3-2m-ao';

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTerrainColorTex = { value: colorTex };
    shader.uniforms.uCoverageTex = { value: coverageTex };
    shader.uniforms.uGridSize = { value: new THREE.Vector2(t.gridWidth, t.gridDepth) };
    shader.uniforms.uCellSize = { value: t.cellSize };
    shader.uniforms.uHasCoverage = uniformsOut.uHasCoverage;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vVoxelWorldPos;
        varying vec3 vVoxelWorldNormal;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vVoxelWorldPos = position;
        vVoxelWorldNormal = normal;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uTerrainColorTex;
        uniform sampler2D uCoverageTex;
        uniform vec2 uGridSize;
        uniform float uCellSize;
        uniform float uHasCoverage;
        varying vec3 vVoxelWorldPos;
        varying vec3 vVoxelWorldNormal;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec2 voxelCell = floor((vVoxelWorldPos.xz - vVoxelWorldNormal.xz * 0.05) / uCellSize);
        vec2 voxelUv = (clamp(voxelCell, vec2(0.0), uGridSize - 1.0) + 0.5) / uGridSize;
        vec4 baseSample = texture2D(uTerrainColorTex, voxelUv);
        vec3 baseCol = baseSample.rgb;
        float bakedLight = baseSample.a;
        float isTop = step(0.5, vVoxelWorldNormal.y);
        float strata = 1.0 + (fract(sin(floor(vVoxelWorldPos.y / uCellSize) * 12.9898) * 43758.5453) - 0.5) * 0.08;
        float faceShade = mix(0.74 * strata * mix(0.84, 1.0, bakedLight), bakedLight, isTop);
        vec3 finalCol = baseCol * faceShade;
        if (uHasCoverage > 0.5) {
          float cov = texture2D(uCoverageTex, voxelUv).r;
          if (cov > 0.75) {
            // Clear radar coverage
            finalCol = mix(finalCol, vec3(0.22, 0.78, 0.98), 0.22);
          } else if (cov > 0.25) {
            // Sea wave-clutter zone (delayed low-altitude detection)
            float stripe = step(0.5, fract((voxelCell.x + voxelCell.y) * 0.125));
            finalCol = mix(finalCol, vec3(0.96, 0.72, 0.18), 0.16 + stripe * 0.12);
          } else {
            // Radar blind spot (behind mountain ridges or inside jungle canopy)
            finalCol *= 0.80;
          }
        }
        diffuseColor.rgb *= finalCol;`,
      );
  };

  return mat;
}

function assembleChunkGroup(
  t: Terrain,
  colorBytes: Uint8Array,
  payloads: ChunkMeshPayload[],
): TerrainChunkGroup {
  const group = new THREE.Group();
  group.name = 'terrain-chunks';

  const colorTexture = new THREE.DataTexture(
    colorBytes,
    t.gridWidth,
    t.gridDepth,
    THREE.RGBAFormat,
  );
  colorTexture.magFilter = THREE.NearestFilter;
  colorTexture.minFilter = THREE.NearestFilter;
  colorTexture.generateMipmaps = false;
  colorTexture.colorSpace = THREE.SRGBColorSpace;
  colorTexture.needsUpdate = true;

  const { tex: coverageTexture, data: coverageData } = buildCoverageTexture(t);
  const uniforms = { uHasCoverage: { value: 0 } };
  const material = createTerrainMaterial(t, colorTexture, coverageTexture, uniforms);

  const entries: TerrainChunkEntry[] = [];
  let lod0Triangles = 0;
  let lod1Triangles = 0;
  let lod2Triangles = 0;

  for (const p of payloads) {
    const g0 = createGeometryFromLodData(p.lods[0]);
    const g1 = createGeometryFromLodData(p.lods[1]);
    const g2 = createGeometryFromLodData(p.lods[2]);
    lod0Triangles += p.lods[0].triangleCount;
    lod1Triangles += p.lods[1].triangleCount;
    lod2Triangles += p.lods[2].triangleCount;

    // Start on LOD1 so initial frame is immediately fast before first updateLod.
    const mesh = new THREE.Mesh(g1, material);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = true;
    mesh.name = `terrain-${p.x0}-${p.z0}`;
    group.add(mesh);

    entries.push({
      mesh,
      lods: [g0, g1, g2],
      centerX: p.centerX,
      centerZ: p.centerZ,
      halfHeight: p.maxHeight * 0.5,
      activeLod: 1,
    });
  }

  return {
    group,
    material,
    colorTexture,
    coverageTexture,
    coverageData,
    chunkCount: entries.length,
    lod0Triangles,
    lod1Triangles,
    lod2Triangles,
    updateLod(cameraPos: THREE.Vector3) {
      const d1 = CONFIG.lod.chunkLod1Dist;
      const d2 = CONFIG.lod.chunkLod2Dist;
      const hyst = CONFIG.lod.chunkHysteresis;
      let c0 = 0;
      let c1 = 0;
      let c2 = 0;

      for (const e of entries) {
        const dx = cameraPos.x - e.centerX;
        const dy = cameraPos.y - e.halfHeight;
        const dz = cameraPos.z - e.centerZ;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

        let nextLod: 0 | 1 | 2 = e.activeLod;
        if (e.activeLod === 0) {
          if (dist > d2 + hyst) nextLod = 2;
          else if (dist > d1 + hyst) nextLod = 1;
        } else if (e.activeLod === 1) {
          if (dist < d1 - hyst) nextLod = 0;
          else if (dist > d2 + hyst) nextLod = 2;
        } else {
          if (dist < d1 - hyst) nextLod = 0;
          else if (dist < d2 - hyst) nextLod = 1;
        }

        if (nextLod !== e.activeLod) {
          e.activeLod = nextLod;
          e.mesh.geometry = e.lods[nextLod];
        }
        if (e.activeLod === 0) c0++;
        else if (e.activeLod === 1) c1++;
        else c2++;
      }

      return { lod0: c0, lod1: c1, lod2: c2 };
    },
    setCoverageEnabled(enabled: boolean) {
      uniforms.uHasCoverage.value = enabled ? 1 : 0;
    },
    updateCoverage(mask: Uint8Array) {
      const n = Math.min(mask.length, t.gridWidth * t.gridDepth);
      for (let i = 0; i < n; i++) {
        const v = mask[i];
        coverageData[i * 4] = v;
        coverageData[i * 4 + 1] = v;
        coverageData[i * 4 + 2] = v;
        coverageData[i * 4 + 3] = 255;
      }
      coverageTexture.needsUpdate = true;
    },
    dispose() {
      for (const e of entries) {
        e.lods[0].dispose();
        e.lods[1].dispose();
        e.lods[2].dispose();
      }
      material.dispose();
      colorTexture.dispose();
      coverageTexture.dispose();
    },
  };
}

/** Synchronous fallback chunk builder (used if Web Workers are unavailable). */
export function buildTerrainChunksSync(t: Terrain): TerrainChunkGroup {
  const colorBytes = buildTerrainColorAoBytes(
    t.heights,
    t.biomes,
    t.gridWidth,
    t.gridDepth,
    t.cellSize,
    CONFIG.render.sunDirection,
  );
  const specs = computeChunkSpecs(t.gridWidth, t.gridDepth, CONFIG.terrain.chunkCells);
  const payloads = specs.map((s) =>
    buildChunkPayload(t.heights, t.gridWidth, t.gridDepth, t.cellSize, s),
  );
  return assembleChunkGroup(t, colorBytes, payloads);
}

/**
 * Build all 64 3-LOD greedy-meshed terrain chunks and baked color/AO/shadow
 * texture asynchronously across a Web Worker pool, reporting live progress for
 * the loading bar.
 */
export async function buildTerrainChunksAsync(
  t: Terrain,
  onProgress?: (fraction: number, statusText: string) => void,
): Promise<TerrainChunkGroup> {
  if (typeof Worker === 'undefined') {
    onProgress?.(0.5, 'Building terrain chunks...');
    const group = buildTerrainChunksSync(t);
    onProgress?.(1, 'Ready');
    return group;
  }

  const specs = computeChunkSpecs(t.gridWidth, t.gridDepth, CONFIG.terrain.chunkCells);
  const totalChunks = specs.length;
  const workerCount = Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) - 1));
  const workers: Worker[] = [];

  try {
    for (let i = 0; i < workerCount; i++) {
      workers.push(
        new Worker(new URL('../sim/terrainChunkWorker.ts', import.meta.url), {
          type: 'module',
        }),
      );
    }
  } catch {
    workers.forEach((w) => w.terminate());
    onProgress?.(0.5, 'Building terrain chunks...');
    const group = buildTerrainChunksSync(t);
    onProgress?.(1, 'Ready');
    return group;
  }

  onProgress?.(0.08, `Meshing ${totalChunks} chunks (3 LODs) + lighting...`);

  const payloads: ChunkMeshPayload[] = new Array(totalChunks);
  let colorBytes: Uint8Array | null = null;
  let chunksCompleted = 0;
  let colorDone = false;

  const emitProgress = () => {
    const frac = 0.08 + (chunksCompleted / totalChunks) * 0.78 + (colorDone ? 0.12 : 0);
    onProgress?.(
      Math.min(0.98, frac),
      `Meshing terrain chunks (${chunksCompleted} / ${totalChunks})...`,
    );
  };

  // Partition chunks evenly across worker pool.
  const buckets: ChunkSpec[][] = Array.from({ length: workerCount }, () => []);
  specs.forEach((s, i) => buckets[i % workerCount].push(s));

  const promises: Promise<void>[] = [];

  // Worker 0 also bakes the color + AO + static sun-shadow RGBA texture.
  const colorPromise = new Promise<void>((resolve, reject) => {
    const w = workers[0];
    const handler = (e: MessageEvent<TerrainChunkWorkerResponse>) => {
      if (e.data.kind === 'colorAoDone') {
        w.removeEventListener('message', handler);
        colorBytes = e.data.rgba;
        colorDone = true;
        emitProgress();
        resolve();
      }
    };
    w.addEventListener('message', handler);
    w.addEventListener('error', (err) => reject(err), { once: true });
    const req: TerrainChunkWorkerRequest = {
      kind: 'buildColorAo',
      requestId: 1,
      heights: t.heights,
      biomes: t.biomes,
      gridWidth: t.gridWidth,
      gridDepth: t.gridDepth,
      cellSize: t.cellSize,
      sunDirection: CONFIG.render.sunDirection,
    };
    w.postMessage(req);
  });
  promises.push(colorPromise);

  // All workers mesh their assigned chunk slices in parallel.
  for (let wi = 0; wi < workerCount; wi++) {
    const bucket = buckets[wi];
    if (bucket.length === 0) continue;
    const w = workers[wi];
    const p = new Promise<void>((resolve, reject) => {
      const handler = (e: MessageEvent<TerrainChunkWorkerResponse>) => {
        if (e.data.kind === 'chunksBatch') {
          for (const c of e.data.chunks) {
            payloads[c.chunkIndex] = c;
          }
          chunksCompleted += e.data.chunks.length;
          emitProgress();
        } else if (e.data.kind === 'chunksDone') {
          w.removeEventListener('message', handler);
          resolve();
        }
      };
      w.addEventListener('message', handler);
      w.addEventListener('error', (err) => reject(err), { once: true });
      const req: TerrainChunkWorkerRequest = {
        kind: 'buildChunks',
        requestId: wi + 10,
        heights: t.heights,
        gridWidth: t.gridWidth,
        gridDepth: t.gridDepth,
        cellSize: t.cellSize,
        specs: bucket,
      };
      w.postMessage(req);
    });
    promises.push(p);
  }

  try {
    await Promise.all(promises);
  } finally {
    workers.forEach((w) => w.terminate());
  }

  onProgress?.(0.99, 'Uploading chunk buffers to GPU...');
  const group = assembleChunkGroup(
    t,
    colorBytes ??
      buildTerrainColorAoBytes(
        t.heights,
        t.biomes,
        t.gridWidth,
        t.gridDepth,
        t.cellSize,
        CONFIG.render.sunDirection,
      ),
    payloads,
  );
  onProgress?.(1, 'Ready');
  return group;
}
