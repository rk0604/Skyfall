import * as THREE from 'three';
import { CONFIG } from '../config';
import { BIOME, type Terrain } from '../sim/terrain';

export interface OceanMesh {
  readonly group: THREE.Group;
  update(dtReal: number, paused: boolean, slowMo: boolean): void;
  setCoverageEnabled(enabled: boolean): void;
  dispose(): void;
}

const SHORE_MAX_CELLS = 24;
const SHORE_ORTHO = 3;
const SHORE_DIAG = 4;
const SHORE_MAX_RAW = SHORE_MAX_CELLS * SHORE_ORTHO;

/**
 * Lightweight 2-pass chamfer distance-to-land field (0 on land/river/port, 1..24 cells on sea).
 * Out-of-bounds edges are NOT treated as land so open-sea borders never generate false foam.
 */
function buildShoreDistanceTexture(terrain: Terrain): THREE.DataTexture {
  const gw = terrain.gridWidth;
  const gd = terrain.gridDepth;
  const biomes = terrain.biomes;
  const total = gw * gd;

  const dist = new Uint16Array(total);
  const initVal = SHORE_MAX_RAW + SHORE_ORTHO;
  for (let i = 0; i < total; i++) {
    dist[i] = biomes[i] === BIOME.SEA ? initVal : 0;
  }

  for (let z = 0; z < gd; z++) {
    const row = z * gw;
    for (let x = 0; x < gw; x++) {
      const idx = row + x;
      let d = dist[idx];
      if (d === 0) continue;
      if (x > 0) {
        const c = dist[idx - 1] + SHORE_ORTHO;
        if (c < d) d = c;
      }
      if (z > 0) {
        const c = dist[idx - gw] + SHORE_ORTHO;
        if (c < d) d = c;
        if (x > 0) {
          const cd = dist[idx - gw - 1] + SHORE_DIAG;
          if (cd < d) d = cd;
        }
        if (x + 1 < gw) {
          const cd = dist[idx - gw + 1] + SHORE_DIAG;
          if (cd < d) d = cd;
        }
      }
      dist[idx] = d;
    }
  }

  for (let z = gd - 1; z >= 0; z--) {
    const row = z * gw;
    for (let x = gw - 1; x >= 0; x--) {
      const idx = row + x;
      let d = dist[idx];
      if (d === 0) continue;
      if (x + 1 < gw) {
        const c = dist[idx + 1] + SHORE_ORTHO;
        if (c < d) d = c;
      }
      if (z + 1 < gd) {
        const c = dist[idx + gw] + SHORE_ORTHO;
        if (c < d) d = c;
        if (x + 1 < gw) {
          const cd = dist[idx + gw + 1] + SHORE_DIAG;
          if (cd < d) d = cd;
        }
        if (x > 0) {
          const cd = dist[idx + gw - 1] + SHORE_DIAG;
          if (cd < d) d = cd;
        }
      }
      dist[idx] = d;
    }
  }

  const bytes = new Uint8Array(total);
  const invMax = 255 / SHORE_MAX_RAW;
  for (let i = 0; i < total; i++) {
    const d = dist[i];
    bytes[i] = d >= SHORE_MAX_RAW ? 255 : Math.round(d * invMax);
  }

  const tex = new THREE.DataTexture(bytes, gw, gd, THREE.RedFormat, THREE.UnsignedByteType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Single merged water geometry bounded strictly to the playable theatre:
 * - Greedy-merged horizontal runs of `BIOME.SEA` inside `[0, terrain.width] x [0, terrain.depth]`.
 * - One 2-triangle quad covering the playable eastern naval sea `[terrain.width, seaMaxX] x [0, terrain.depth]`.
 * Zero outer horizon ocean waste -> massive fill-rate savings on Intel UHD.
 */
function buildPlayableOceanGeometry(terrain: Terrain, waterY: number): THREE.BufferGeometry {
  const gw = terrain.gridWidth;
  const gd = terrain.gridDepth;
  const cs = terrain.cellSize;
  const biomes = terrain.biomes;

  const positions: number[] = [];
  const indices: number[] = [];
  let vertCount = 0;

  const pushQuad = (x0: number, z0: number, x1: number, z1: number) => {
    positions.push(
      x0, waterY, z0,
      x1, waterY, z0,
      x0, waterY, z1,
      x1, waterY, z1,
    );
    indices.push(
      vertCount, vertCount + 2, vertCount + 1,
      vertCount + 1, vertCount + 2, vertCount + 3,
    );
    vertCount += 4;
  };

  for (let cz = 0; cz < gd; cz++) {
    const row = cz * gw;
    let cx = 0;
    while (cx < gw) {
      if (biomes[row + cx] !== BIOME.SEA) {
        cx++;
        continue;
      }
      let runEnd = cx + 1;
      while (runEnd < gw && biomes[row + runEnd] === BIOME.SEA) {
        runEnd++;
      }
      pushQuad(cx * cs, cz * cs, runEnd * cs, (cz + 1) * cs);
      cx = runEnd;
    }
  }

  // Playable eastern offshore sea extension (matches minimap & WaterNavGrid bounds).
  const seaMaxX = Math.max(terrain.width, CONFIG.naval.seaMaxX);
  if (seaMaxX > terrain.width) {
    pushQuad(terrain.width, 0, seaMaxX, terrain.depth);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setIndex(indices);
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return geom;
}

const OCEAN_VERTEX_SHADER = `
  varying vec3 vWorldPos;
  varying float vFogDepth;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vec4 mvPos = viewMatrix * wp;
    vFogDepth = -mvPos.z;
    gl_Position = projectionMatrix * mvPos;
  }
`;

/**
 * Ultra-lightweight 1-draw-call ocean strictly bounded to the playable `[0..seaMaxX] x [0..depth]` block:
 * - Only 2 sine calls per pixel (zero noise/hash/pow/normals) for maximum Intel UHD FPS.
 * - Clean shallow-to-deep ramp, subtle shoreline foam + 1 rolling surf band, zero seam at x=4000.
 * - Preserves tri-state radar coverage & sea-clutter hatching over `[0..terrain.width]`.
 */
export function buildOceanMesh(terrain: Terrain, coverageTexture: THREE.DataTexture): OceanMesh {
  const group = new THREE.Group();
  group.name = 'ocean-system';

  const waterY = CONFIG.terrain.seaLevel + 0.28;
  const shoreTex = buildShoreDistanceTexture(terrain);

  const uTime = { value: 0 };
  const uHasCoverage = { value: 0 };

  const geom = buildPlayableOceanGeometry(terrain, waterY);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime,
      uShoreTex: { value: shoreTex },
      uCoverageTex: { value: coverageTexture },
      uHasCoverage,
      uCellSize: { value: terrain.cellSize },
      uWorldSize: { value: new THREE.Vector2(terrain.width, terrain.depth) },
      uDeepColor: { value: new THREE.Color(0x085184) },
      uMidColor: { value: new THREE.Color(0x0c6fa3) },
      uShallowColor: { value: new THREE.Color(0x16a3b8) },
      uFoamColor: { value: new THREE.Color(0xeef8ff) },
      uFogColor: { value: new THREE.Color(CONFIG.render.skyColor) },
      uFogNear: { value: CONFIG.render.fogNear },
      uFogFar: { value: CONFIG.render.fogFar },
    },
    transparent: false,
    depthWrite: true,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    side: THREE.FrontSide,
    vertexShader: OCEAN_VERTEX_SHADER,
    fragmentShader: `
      uniform float uTime;
      uniform sampler2D uShoreTex;
      uniform sampler2D uCoverageTex;
      uniform float uHasCoverage;
      uniform float uCellSize;
      uniform vec2 uWorldSize;
      uniform vec3 uDeepColor;
      uniform vec3 uMidColor;
      uniform vec3 uShallowColor;
      uniform vec3 uFoamColor;
      uniform vec3 uFogColor;
      uniform float uFogNear;
      uniform float uFogFar;
      varying vec3 vWorldPos;
      varying float vFogDepth;

      void main() {
        float r1 = sin(vWorldPos.x * 0.018 + vWorldPos.z * 0.012 + uTime * 1.1);
        float r2 = sin(-vWorldPos.x * 0.011 + vWorldPos.z * 0.023 - uTime * 0.85);
        float ripple = 0.5 + 0.5 * (r1 * 0.6 + r2 * 0.4);

        vec2 shoreUv = clamp(vWorldPos.xz / uWorldSize, vec2(0.0), vec2(1.0));
        float insideMap = step(vWorldPos.x, uWorldSize.x);
        float shoreDist = mix(${SHORE_MAX_CELLS.toFixed(1)}, texture2D(uShoreTex, shoreUv).r * ${SHORE_MAX_CELLS.toFixed(1)}, insideMap);

        // Shallow turquoise near shore -> mid blue by shoreDist 16 -> gentle deeper offshore east of x=4000
        vec3 baseCol = mix(uShallowColor, uMidColor, smoothstep(0.0, 16.0, shoreDist));
        float eastT = smoothstep(0.0, 1600.0, max(0.0, vWorldPos.x - uWorldSize.x));
        baseCol = mix(baseCol, uDeepColor, eastT);
        vec3 col = baseCol * mix(0.95, 1.05, ripple);

        // Crisp shoreline edge foam + 1 subtle rolling surf line
        float edgeFoam = smoothstep(2.0, 0.0, shoreDist) * 0.65;
        float surfLine = smoothstep(0.76, 0.96, 0.5 + 0.5 * sin(shoreDist * 1.8 + uTime * 2.0))
          * smoothstep(6.0, 1.0, shoreDist)
          * 0.32;
        col = mix(col, uFoamColor, clamp(edgeFoam + surfLine, 0.0, 1.0));

        // Preserve tri-state radar coverage / sea-clutter shading uniformly across playable sea
        if (uHasCoverage > 0.5) {
          float cov = vWorldPos.x <= uWorldSize.x ? texture2D(uCoverageTex, shoreUv).r : 0.0;
          if (cov > 0.75) {
            col = mix(col, vec3(0.22, 0.78, 0.98), 0.24);
          } else if (cov > 0.25) {
            vec2 voxelCell = floor(vWorldPos.xz / uCellSize);
            float stripe = step(0.5, fract((voxelCell.x + voxelCell.y) * 0.125));
            col = mix(col, vec3(0.96, 0.72, 0.18), 0.16 + stripe * 0.12);
          } else {
            col *= 0.78;
          }
        }

        float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
        col = mix(col, uFogColor, fogFactor);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const oceanMesh = new THREE.Mesh(geom, mat);
  oceanMesh.name = 'ocean-water';
  oceanMesh.renderOrder = 1;
  oceanMesh.frustumCulled = true;
  group.add(oceanMesh);

  return {
    group,
    update(dtReal: number, paused: boolean, slowMo: boolean) {
      if (paused) return;
      const scale = slowMo ? CONFIG.sim.slowMoScale : 1;
      uTime.value += dtReal * scale;
    },
    setCoverageEnabled(enabled: boolean) {
      uHasCoverage.value = enabled ? 1 : 0;
    },
    dispose() {
      geom.dispose();
      mat.dispose();
      shoreTex.dispose();
    },
  };
}
