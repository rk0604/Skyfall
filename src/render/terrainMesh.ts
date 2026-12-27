import * as THREE from 'three';
import { hash2 } from '../sim/rng';
import { heightAtCell, type Terrain } from '../sim/terrain';

/** Flat colour bands by column height. */
const BANDS: { maxH: number; color: number }[] = [
  { maxH: 3, color: 0x7fae4e }, // lowland grass
  { maxH: 5, color: 0x6c9c42 },
  { maxH: 7, color: 0x5d8a3a },
  { maxH: 11, color: 0x7a7347 }, // scrub
  { maxH: 17, color: 0x8a7d6b }, // rock
  { maxH: 24, color: 0x9a948c },
  { maxH: 999, color: 0xeef2f5 }, // snow
];

const CHUNK_SIZE = 32;

function bandColor(h: number): THREE.Color {
  for (const b of BANDS) if (h <= b.maxH) return new THREE.Color(b.color);
  return new THREE.Color(BANDS[BANDS.length - 1].color);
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
 * Bake a per-column world-space RGBA texture preserving every voxel's exact
 * colour and subtle jitter even after greedy meshing merges large flat regions.
 */
function buildTerrainColorTexture(t: Terrain): THREE.DataTexture {
  const data = new Uint8Array(t.width * t.depth * 4);
  const c = new THREE.Color();

  for (let cz = 0; cz < t.depth; cz++) {
    for (let cx = 0; cx < t.width; cx++) {
      const h = heightAtCell(t, cx, cz);
      c.copy(bandColor(h));
      c.offsetHSL(0, 0, (hash2(cx, cz, 99) - 0.5) * 0.06);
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
 * colours and optional baked radar coverage in world space.
 */
function createTerrainMaterial(
  t: Terrain,
  colorTex: THREE.DataTexture,
  coverageTex: THREE.DataTexture,
  uniformsOut: { uHasCoverage: { value: number } },
): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  mat.customProgramCacheKey = () => 'skyfall-voxel-terrain-v1';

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
          // Subtle cyan tint on radar-covered cells, slight dimming in blind spots.
          finalCol = mix(finalCol * 0.84, mix(finalCol, vec3(0.22, 0.74, 0.97), 0.22), cov);
        }
        diffuseColor.rgb *= finalCol;`,
      );
  };

  return mat;
}

/** Build one greedy-meshed chunk covering [x0..x0+w) x [z0..z0+d). */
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

      // Expand width along +X.
      let w = 1;
      while (lx + w < cw && !visited[lz * cw + (lx + w)] && heightAtCell(t, x0 + lx + w, z0 + lz) === h) {
        w++;
      }

      // Expand depth along +Z.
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
      // CCW when viewed from +Y.
      pushQuad(X0, h, Z0, X0, h, Z1, X1, h, Z1, X1, h, Z0, 0, 1, 0);
    }
  }

  // 2. Greedy-mesh +X and -X exposed cliff faces along Z strips.
  for (let lx = 0; lx < cw; lx++) {
    const cx = x0 + lx;

    // +X faces (cliff facing east)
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

    // -X faces (cliff facing west)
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

    // +Z faces (cliff facing south)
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

    // -Z faces (cliff facing north)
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
 * Builds the terrain as frustum-culled 32x32 greedy-meshed chunks containing
 * only exposed faces, with per-voxel colour variation via a world-space texture.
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
