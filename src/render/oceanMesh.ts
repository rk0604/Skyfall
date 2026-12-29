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

  // Forward pass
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

  // Backward pass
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

/** Merge the 4 non-overlapping outer ocean border planes framing [0, width] x [0, depth] into 1 mesh. */
function buildOuterOceanGeometry(width: number, depth: number, seaY: number, pad: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  let vertCount = 0;

  const pushRect = (x0: number, z0: number, x1: number, z1: number) => {
    positions.push(
      x0, seaY, z0,
      x1, seaY, z0,
      x0, seaY, z1,
      x1, seaY, z1,
    );
    // CCW winding for +Y upward normal
    indices.push(
      vertCount, vertCount + 2, vertCount + 1,
      vertCount + 1, vertCount + 2, vertCount + 3,
    );
    vertCount += 4;
  };

  // North, South, West, East outer bands (never overlap terrain chunks)
  pushRect(-pad, -pad, width + pad, 0);
  pushRect(-pad, depth, width + pad, depth + pad);
  pushRect(-pad, 0, 0, depth);
  pushRect(width, 0, width + pad, depth);

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setIndex(indices);
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return geom;
}

/** Greedy-merge horizontal runs of BIOME.SEA cells into a single lightweight overlay geometry. */
function buildCoastalSeaGeometry(terrain: Terrain, overlayY: number): THREE.BufferGeometry {
  const gw = terrain.gridWidth;
  const gd = terrain.gridDepth;
  const cs = terrain.cellSize;
  const biomes = terrain.biomes;

  const positions: number[] = [];
  const indices: number[] = [];
  let vertCount = 0;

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

      const x0 = cx * cs;
      const x1 = runEnd * cs;
      const z0 = cz * cs;
      const z1 = (cz + 1) * cs;

      positions.push(
        x0, overlayY, z0,
        x1, overlayY, z0,
        x0, overlayY, z1,
        x1, overlayY, z1,
      );
      indices.push(
        vertCount, vertCount + 2, vertCount + 1,
        vertCount + 1, vertCount + 2, vertCount + 3,
      );
      vertCount += 4;
      cx = runEnd;
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setIndex(indices);
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return geom;
}

// Shared world-space organic 2D value-noise wave field, finite-difference normals,
// soft sun glint, sky Fresnel & sparse organic whitecaps.
// Evaluated identically in both outer and coastal shaders so waves cross x = terrain.width seamlessly.
const SHARED_WAVE_GLSL = `
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform vec3 uDeepColor;
  uniform vec3 uMidColor;
  uniform vec3 uShallowColor;
  uniform vec3 uFoamColor;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  uniform vec2 uWorldSize;

  varying vec3 vWorldPos;
  varying float vFogDepth;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float waveHeight(vec2 p, float detailFade) {
    // Two scrolling, differently rotated organic value-noise octaves (zero grid/stripe artifacts)
    vec2 p1 = mat2(0.86, 0.51, -0.51, 0.86) * p * 0.0085 + vec2(uTime * 0.14, uTime * 0.09);
    float swell = vnoise(p1);

    vec2 p2 = mat2(0.58, -0.81, 0.81, 0.58) * p * 0.024 + vec2(-uTime * 0.23, uTime * 0.17);
    float chop = vnoise(p2);

    return mix(swell, swell * 0.62 + chop * 0.38, detailFade);
  }

  struct WaveSample {
    vec3 normal;
    float height;
    float whitecap;
    float spec;
    float sheen;
    float fresnel;
  };

  WaveSample evalOcean(vec3 worldPos, float fogDepth) {
    vec2 p = worldPos.xz;
    // Fade fine chop smoothly at extreme zoom to avoid aliasing shimmer on Intel UHD
    float detailFade = 1.0 - smoothstep(2200.0, 6200.0, fogDepth);

    float eps = 3.5;
    float h = waveHeight(p, detailFade);
    float hx = waveHeight(p + vec2(eps, 0.0), detailFade);
    float hz = waveHeight(p + vec2(0.0, eps), detailFade);

    float slopeScale = 2.6 + detailFade * 2.2;
    vec3 n = normalize(vec3((h - hx) * slopeScale, 1.0, (h - hz) * slopeScale));

    vec3 viewDir = normalize(cameraPosition - worldPos);
    vec3 halfVec = normalize(uSunDir + viewDir);
    float ndh = max(dot(n, halfVec), 0.0);
    float spec = pow(ndh, 42.0) * (0.4 + 0.6 * detailFade);
    float sheen = pow(ndh, 9.0) * 0.16;
    float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);

    // Sparse organic whitecaps only where both wave height and secondary breakup noise peak
    vec2 capUv = mat2(0.76, -0.65, 0.65, 0.76) * p * 0.045 + vec2(uTime * 0.18, -uTime * 0.13);
    float capN = vnoise(capUv);
    float whitecap = smoothstep(0.72, 0.95, h * 0.65 + capN * 0.35) * (0.25 + 0.75 * detailFade);

    WaveSample ws;
    ws.normal = n;
    ws.height = h;
    ws.whitecap = whitecap;
    ws.spec = spec;
    ws.sheen = sheen;
    ws.fresnel = fresnel;
    return ws;
  }
`;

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
 * Upgraded seamless opaque ocean renderer (2 draw calls total, replacing the 4 flat border planes):
 * 1. `ocean-outer`: merged 8-tri opaque border ocean starting at `uMidColor` along map edges
 *    and deepening smoothly offshore to `uDeepColor` with organic value-noise waves.
 * 2. `ocean-coastal`: greedy-merged opaque surface over `BIOME.SEA` cells running the EXACT
 *    same wave shader, color palette, and tone-mapping/sRGB output as `ocean-outer` (zero seam
 *    at x = terrain.width!), plus crisp organic rolling shoreline surf foam and the shared
 *    tri-state radar coverage / sea-clutter shading.
 */
export function buildOceanMesh(terrain: Terrain, coverageTexture: THREE.DataTexture): OceanMesh {
  const group = new THREE.Group();
  group.name = 'ocean-system';

  const seaY = CONFIG.terrain.seaLevel;
  const oceanPad = Math.max(4500, terrain.width * 4.5);
  const sunDir = new THREE.Vector3(
    CONFIG.render.sunDirection.x,
    CONFIG.render.sunDirection.y,
    CONFIG.render.sunDirection.z,
  ).normalize();

  const shoreTex = buildShoreDistanceTexture(terrain);

  const uTime = { value: 0 };
  const uHasCoverage = { value: 0 };
  const deepColor = new THREE.Color(0x084c7c);
  const midColor = new THREE.Color(0x0c6fa3);
  const shallowColor = new THREE.Color(0x16a3b8);
  const foamColor = new THREE.Color(0xeef8ff);
  const fogColor = new THREE.Color(CONFIG.render.skyColor);
  const worldSize = new THREE.Vector2(terrain.width, terrain.depth);

  const sharedUniforms = () => ({
    uTime,
    uSunDir: { value: sunDir },
    uDeepColor: { value: deepColor },
    uMidColor: { value: midColor },
    uShallowColor: { value: shallowColor },
    uFoamColor: { value: foamColor },
    uFogColor: { value: fogColor },
    uFogNear: { value: CONFIG.render.fogNear },
    uFogFar: { value: CONFIG.render.fogFar },
    uWorldSize: { value: worldSize },
  });

  // 1. Merged outer offshore ocean (opaque, 1 draw call, 8 tris)
  const outerGeom = buildOuterOceanGeometry(terrain.width, terrain.depth, seaY, oceanPad);
  const outerMat = new THREE.ShaderMaterial({
    uniforms: sharedUniforms(),
    depthWrite: true,
    side: THREE.FrontSide,
    vertexShader: OCEAN_VERTEX_SHADER,
    fragmentShader: `
      ${SHARED_WAVE_GLSL}
      void main() {
        WaveSample ws = evalOcean(vWorldPos, vFogDepth);

        // Start cleanly at uMidColor along edgeDist == 0 (matching ocean-coastal) and deepen offshore
        vec2 clamped = clamp(vWorldPos.xz, vec2(0.0), uWorldSize);
        float edgeDist = length(vWorldPos.xz - clamped);
        float deepT = smoothstep(0.0, 2400.0, edgeDist);

        vec3 baseCol = mix(uMidColor, uDeepColor, deepT);
        baseCol = mix(baseCol * 0.90, baseCol * 1.12, ws.height);

        // Sun sheen, gentle specular glints, sparse organic whitecaps & Fresnel sky tint
        vec3 col = baseCol + vec3(0.45, 0.72, 0.90) * ws.sheen;
        col = mix(col, uFoamColor, ws.whitecap * 0.28);
        col += vec3(1.0, 0.96, 0.88) * ws.spec * 0.65;
        col = mix(col, uFogColor, ws.fresnel * 0.40);

        float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
        col = mix(col, uFogColor, fogFactor);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const outerMesh = new THREE.Mesh(outerGeom, outerMat);
  outerMesh.name = 'ocean-outer';
  outerMesh.frustumCulled = false;

  // 2. Opaque coastal ocean + organic shoreline surf foam + radar coverage overlay (1 draw call)
  const coastalGeom = buildCoastalSeaGeometry(terrain, seaY + 0.28);
  const coastalMat = new THREE.ShaderMaterial({
    uniforms: {
      ...sharedUniforms(),
      uShoreTex: { value: shoreTex },
      uCoverageTex: { value: coverageTexture },
      uHasCoverage,
      uCellSize: { value: terrain.cellSize },
    },
    transparent: false,
    depthWrite: true,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    side: THREE.FrontSide,
    vertexShader: OCEAN_VERTEX_SHADER,
    fragmentShader: `
      uniform sampler2D uShoreTex;
      uniform sampler2D uCoverageTex;
      uniform float uHasCoverage;
      uniform float uCellSize;
      ${SHARED_WAVE_GLSL}
      void main() {
        WaveSample ws = evalOcean(vWorldPos, vFogDepth);

        vec2 shoreUv = clamp(vWorldPos.xz / uWorldSize, vec2(0.0), vec2(1.0));
        float shoreDist = texture2D(uShoreTex, shoreUv).r * ${SHORE_MAX_CELLS.toFixed(1)};

        // Shallow turquoise near coast -> exact uMidColor by shoreDist >= 16 (seamless with ocean-outer!)
        float coastT = smoothstep(0.0, 16.0, shoreDist);
        vec3 baseCol = mix(uShallowColor, uMidColor, coastT);
        baseCol = mix(baseCol * 0.90, baseCol * 1.12, ws.height);

        vec3 col = baseCol + vec3(0.45, 0.72, 0.90) * ws.sheen;
        col = mix(col, uFoamColor, ws.whitecap * 0.28);
        col += vec3(1.0, 0.96, 0.88) * ws.spec * 0.65;
        col = mix(col, uFogColor, ws.fresnel * 0.40);

        // Organic noise-perturbed shoreline surf foam & two shoreward-rolling wave crests
        float j = (vnoise(vWorldPos.xz * 0.025 + vec2(uTime * 0.15)) - 0.5) * 1.4;
        float edgeFoam = smoothstep(1.9, 0.0, shoreDist + j * 0.45) * 0.88;
        float surfWave = 0.5 + 0.5 * sin((shoreDist + j) * 1.9 + uTime * 2.4);
        float surfBand = smoothstep(0.56, 0.92, surfWave)
          * smoothstep(7.5, 1.2, shoreDist)
          * smoothstep(0.15, 0.9, shoreDist);
        float foam = clamp(edgeFoam + surfBand * 0.72, 0.0, 1.0);
        col = mix(col, uFoamColor, foam);

        // Reapply tri-state radar coverage / sea-clutter shading (matches terrainMesh.ts)
        if (uHasCoverage > 0.5) {
          float cov = texture2D(uCoverageTex, shoreUv).r;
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
  const coastalMesh = new THREE.Mesh(coastalGeom, coastalMat);
  coastalMesh.name = 'ocean-coastal';
  coastalMesh.renderOrder = 1;
  coastalMesh.frustumCulled = true;

  group.add(outerMesh, coastalMesh);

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
      outerGeom.dispose();
      outerMat.dispose();
      coastalGeom.dispose();
      coastalMat.dispose();
      shoreTex.dispose();
    },
  };
}
