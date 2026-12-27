import * as THREE from 'three';
import { hash2 } from '../sim/rng';
import { BIOME, biomeAtCell, coastlineX, heightAtCell, type Terrain } from '../sim/terrain';

/** Mountain/alpine colour bands by column height. */
const MOUNTAIN_BANDS: { maxH: number; color: number }[] = [
  { maxH: 4, color: 0x7fae4e },
  { maxH: 7, color: 0x6c9c42 },
  { maxH: 10, color: 0x5d8a3a },
  { maxH: 15, color: 0x7a7347 },
  { maxH: 22, color: 0x8a7d6b },
  { maxH: 28, color: 0x9a948c },
  { maxH: 999, color: 0xeef2f5 }, // alpine snow
];

// 48x48 chunks -> 6x6 = 36 chunks on 288x288 (keeps draw calls well under 100!).
const CHUNK_SIZE = 48;

function mountainBandColor(h: number): number {
  for (const b of MOUNTAIN_BANDS) if (h <= b.maxH) return b.color;
  return MOUNTAIN_BANDS[MOUNTAIN_BANDS.length - 1].color;
}

export interface TerrainChunkGroup {
  readonly group: THREE.Group;
  readonly material: THREE.MeshLambertMaterial;
  readonly colorTexture: THREE.DataTexture;
  readonly coverageTexture: THREE.DataTexture;
  readonly coverageData: Uint8Array;
  readonly chunkCount: number;
  readonly triangleCount: number;
  setCoverageEnabled(enabled: boolean): void;
  updateCoverage(data: Uint8Array): void;
  dispose(): void;
}

/**
 * Bake a per-column world-space sRGB texture preserving exact biome palettes
 * (alpine mountains, sunlit jungle clearings, deep jungle floor, golden beach
 * sand, turquoise-to-deep ocean) and subtle voxel jitter after greedy meshing.
 */
function buildTerrainColorTexture(t: Terrain): THREE.DataTexture {
  const data = new Uint8Array(t.width * t.depth * 4);
  const c = new THREE.Color();

  for (let cz = 0; cz < t.depth; cz++) {
    const shoreX = coastlineX(cz + 0.5);
    for (let cx = 0; cx < t.width; cx++) {
      const h = heightAtCell(t, cx, cz);
      const b = biomeAtCell(t, cx, cz);
      const jitter = (hash2(cx, cz, 99) - 0.5) * 0.055;

      if (b === BIOME.SEA) {
        // Shallow turquoise surf near shore blending into deep ocean blue.
        const distSea = Math.max(0, cx + 0.5 - shoreX);
        if (distSea < 5) c.setHex(0x67e8f9); // foamy surf edge
        else if (distSea < 18) c.setHex(0x0ea5e9);
        else if (distSea < 42) c.setHex(0x0284c7);
        else c.setHex(0x0369a1);
        c.offsetHSL(0, 0, jitter * 0.65);
      } else if (b === BIOME.BEACH) {
        c.setHex(h <= 2 ? 0xf3dfa2 : 0xe9cf86);
        c.offsetHSL(0, 0, jitter * 0.8);
      } else if (b === BIOME.JUNGLE_CANOPY) {
        c.setHex(0x2d5a27); // rich shaded jungle floor under canopy
        c.offsetHSL(0, 0, jitter);
      } else if (b === BIOME.JUNGLE_CLEARING) {
        c.setHex(h > 10 ? 0x6f7a52 : 0x7cb342); // bright sunlit clearing grass
        c.offsetHSL(0, 0, jitter);
      } else if (b === BIOME.CITY) {
        c.setHex(0x7ca655);
        c.offsetHSL(0, 0, jitter * 0.5);
      } else {
        c.setHex(mountainBandColor(h));
        c.offsetHSL(0, 0, jitter);
      }

      c.convertLinearToSRGB();
      const idx = (cz * t.width + cx) * 4;
      data[idx] = Math.round(Math.min(1, Math.max(0, c.r)) * 255);
      data[idx + 1] = Math.round(Math.min(1, Math.max(0, c.g)) * 255);
      data[idx + 2] = Math.round(Math.min(1, Math.max(0, c.b)) * 255);
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, t.width, t.depth, THREE.RGBAFormat);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function buildCoverageTexture(t: Terrain): { tex: THREE.DataTexture; data: Uint8Array } {
  const data = new Uint8Array(t.width * t.depth * 4);
  const tex = new THREE.DataTexture(data, t.width, t.depth, THREE.RGBAFormat);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return { tex, data };
}

/**
 * Cheap Lambert material patched via onBeforeCompile to sample per-voxel
 * colours and tri-state radar coverage (blind / sea-clutter / clear).
 */
function createTerrainMaterial(
  t: Terrain,
  colorTex: THREE.DataTexture,
  coverageTex: THREE.DataTexture,
  uniformsOut: { uHasCoverage: { value: number } },
): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  mat.customProgramCacheKey = () => 'skyfall-voxel-terrain-v2';

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTerrainColorTex = { value: colorTex };
    shader.uniforms.uCoverageTex = { value: coverageTex };
    shader.uniforms.uTerrainSize = { value: new THREE.Vector2(t.width, t.depth) };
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
        uniform vec2 uTerrainSize;
        uniform float uHasCoverage;
        varying vec3 vVoxelWorldPos;
        varying vec3 vVoxelWorldNormal;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec2 voxelCell = floor(vVoxelWorldPos.xz - vVoxelWorldNormal.xz * 0.05);
        vec2 voxelUv = (clamp(voxelCell, vec2(0.0), uTerrainSize - 1.0) + 0.5) / uTerrainSize;
        vec3 baseCol = texture2D(uTerrainColorTex, voxelUv).rgb;
        float isTop = step(0.5, vVoxelWorldNormal.y);
        float strata = 1.0 + (fract(sin(floor(vVoxelWorldPos.y) * 12.9898) * 43758.5453) - 0.5) * 0.07;
        float shade = mix(0.73 * strata, 1.0, isTop);
        vec3 finalCol = baseCol * shade;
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

function buildChunkGeometry(t: Terrain, x0: number, z0: number, cw: number, cd: number): THREE.BufferGeometry {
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

  // 1. Greedy-mesh top (+Y) faces within the chunk.
  const visited = new Uint8Array(cw * cd);
  for (let lz = 0; lz < cd; lz++) {
    for (let lx = 0; lx < cw; lx++) {
      if (visited[lz * cw + lx]) continue;
      const h = heightAtCell(t, x0 + lx, z0 + lz);

      let w = 1;
      while (lx + w < cw && !visited[lz * cw + (lx + w)] && heightAtCell(t, x0 + lx + w, z0 + lz) === h) {
        w++;
      }

      let d = 1;
      outer: while (lz + d < cd) {
        for (let k = 0; k < w; k++) {
          if (visited[(lz + d) * cw + (lx + k)] || heightAtCell(t, x0 + lx + k, z0 + lz + d) !== h) {
            break outer;
          }
        }
        d++;
      }

      for (let dz = 0; dz < d; dz++) {
        for (let dx = 0; dx < w; dx++) {
          visited[(lz + dz) * cw + (lx + dx)] = 1;
        }
      }

      const X0 = x0 + lx;
      const X1 = X0 + w;
      const Z0 = z0 + lz;
      const Z1 = Z0 + d;
      pushQuad(X0, h, Z0, X0, h, Z1, X1, h, Z1, X1, h, Z0, 0, 1, 0);
    }
  }

  // 2. Greedy-mesh +X and -X exposed cliff faces along Z strips.
  for (let lx = 0; lx < cw; lx++) {
    const cx = x0 + lx;

    let lz = 0;
    while (lz < cd) {
      const h = heightAtCell(t, cx, z0 + lz);
      const nh = heightAtCell(t, cx + 1, z0 + lz);
      if (h <= nh) {
        lz++;
        continue;
      }
      const bottom = nh;
      const top = h;
      let span = 1;
      while (
        lz + span < cd &&
        heightAtCell(t, cx, z0 + lz + span) === top &&
        heightAtCell(t, cx + 1, z0 + lz + span) === bottom
      ) {
        span++;
      }
      const X = cx + 1;
      const Z0 = z0 + lz;
      const Z1 = Z0 + span;
      pushQuad(X, bottom, Z1, X, bottom, Z0, X, top, Z0, X, top, Z1, 1, 0, 0);
      lz += span;
    }

    lz = 0;
    while (lz < cd) {
      const h = heightAtCell(t, cx, z0 + lz);
      const nh = heightAtCell(t, cx - 1, z0 + lz);
      if (h <= nh) {
        lz++;
        continue;
      }
      const bottom = nh;
      const top = h;
      let span = 1;
      while (
        lz + span < cd &&
        heightAtCell(t, cx, z0 + lz + span) === top &&
        heightAtCell(t, cx - 1, z0 + lz + span) === bottom
      ) {
        span++;
      }
      const X = cx;
      const Z0 = z0 + lz;
      const Z1 = Z0 + span;
      pushQuad(X, bottom, Z0, X, bottom, Z1, X, top, Z1, X, top, Z0, -1, 0, 0);
      lz += span;
    }
  }

  // 3. Greedy-mesh +Z and -Z exposed cliff faces along X strips.
  for (let lz = 0; lz < cd; lz++) {
    const cz = z0 + lz;

    let lx = 0;
    while (lx < cw) {
      const h = heightAtCell(t, x0 + lx, cz);
      const nh = heightAtCell(t, x0 + lx, cz + 1);
      if (h <= nh) {
        lx++;
        continue;
      }
      const bottom = nh;
      const top = h;
      let span = 1;
      while (
        lx + span < cw &&
        heightAtCell(t, x0 + lx + span, cz) === top &&
        heightAtCell(t, x0 + lx + span, cz + 1) === bottom
      ) {
        span++;
      }
      const X0 = x0 + lx;
      const X1 = X0 + span;
      const Z = cz + 1;
      pushQuad(X0, bottom, Z, X1, bottom, Z, X1, top, Z, X0, top, Z, 0, 0, 1);
      lx += span;
    }

    lx = 0;
    while (lx < cw) {
      const h = heightAtCell(t, x0 + lx, cz);
      const nh = heightAtCell(t, x0 + lx, cz - 1);
      if (h <= nh) {
        lx++;
        continue;
      }
      const bottom = nh;
      const top = h;
      let span = 1;
      while (
        lx + span < cw &&
        heightAtCell(t, x0 + lx + span, cz) === top &&
        heightAtCell(t, x0 + lx + span, cz - 1) === bottom
      ) {
        span++;
      }
      const X0 = x0 + lx;
      const X1 = X0 + span;
      const Z = cz;
      pushQuad(X1, bottom, Z, X0, bottom, Z, X0, top, Z, X1, top, Z, 0, 0, -1);
      lx += span;
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setIndex(indices);
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Builds the terrain as frustum-culled greedy-meshed chunks containing only
 * exposed faces, with per-voxel biome colours and radar coverage via texture.
 */
export function buildTerrainChunks(t: Terrain): TerrainChunkGroup {
  const group = new THREE.Group();
  group.name = 'terrain-chunks';

  const colorTexture = buildTerrainColorTexture(t);
  const { tex: coverageTexture, data: coverageData } = buildCoverageTexture(t);
  const uniforms = { uHasCoverage: { value: 0 } };
  const material = createTerrainMaterial(t, colorTexture, coverageTexture, uniforms);

  const geometries: THREE.BufferGeometry[] = [];
  let triangleCount = 0;

  for (let z0 = 0; z0 < t.depth; z0 += CHUNK_SIZE) {
    const cd = Math.min(CHUNK_SIZE, t.depth - z0);
    for (let x0 = 0; x0 < t.width; x0 += CHUNK_SIZE) {
      const cw = Math.min(CHUNK_SIZE, t.width - x0);
      const geom = buildChunkGeometry(t, x0, z0, cw, cd);
      geometries.push(geom);
      triangleCount += (geom.index ? geom.index.count : 0) / 3;

      const mesh = new THREE.Mesh(geom, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;
      mesh.name = `terrain-${x0}-${z0}`;
      group.add(mesh);
    }
  }

  return {
    group,
    material,
    colorTexture,
    coverageTexture,
    coverageData,
    chunkCount: geometries.length,
    triangleCount,
    setCoverageEnabled(enabled: boolean) {
      uniforms.uHasCoverage.value = enabled ? 1 : 0;
    },
    updateCoverage(mask: Uint8Array) {
      const n = Math.min(mask.length, t.width * t.depth);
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
      for (const g of geometries) g.dispose();
      material.dispose();
      colorTexture.dispose();
      coverageTexture.dispose();
    },
  };
}
