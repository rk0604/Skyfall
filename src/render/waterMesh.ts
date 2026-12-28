import * as THREE from 'three';
import { CONFIG } from '../config';
import { BIOME, type Terrain } from '../sim/terrain';

export interface RiverWaterMesh {
  readonly mesh: THREE.Mesh;
  update(dtReal: number, paused: boolean, slowMo: boolean): void;
  dispose(): void;
}

/**
 * Builds a single zero-artifact downhill river water surface mesh directly from
 * `BIOME.RIVER` cells and their monotonic `waterHeights` (1 draw call total,
 * cheap UV-scrolling ripple shader, ZERO overlapping ribbon triangles or blue
 * shards at tributary confluences and delta splits!).
 */
export function buildRiverWaterMesh(terrain: Terrain): RiverWaterMesh {
  const gw = terrain.gridWidth;
  const gd = terrain.gridDepth;
  const cs = terrain.cellSize;
  const biomes = terrain.biomes;
  const heights = terrain.heights;
  const waterH = terrain.waterHeights;
  const fallbackY = CONFIG.terrain.riverWaterY;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // Greedy-merge horizontal runs of contiguous river cells at the same quantized water level
  // to keep triangle count tiny (~2-5k tris across the entire 4000x4000 m river + delta!).
  const uvTile = cs >= 4 ? 96 : 32;
  let vertCount = 0;

  for (let cz = 0; cz < gd; cz++) {
    const row = cz * gw;
    let cx = 0;
    while (cx < gw) {
      const idx = row + cx;
      if (biomes[idx] !== BIOME.RIVER) {
        cx++;
        continue;
      }
      const wyRaw = waterH && waterH[idx] > 0 ? waterH[idx] : fallbackY;
      // Sit smoothly above the carved riverbed and neatly tucked below the sloped banks
      const wy = Math.round(Math.max(heights[idx] + 1.2, wyRaw) * 2) * 0.5;

      let runEnd = cx + 1;
      while (runEnd < gw && biomes[row + runEnd] === BIOME.RIVER) {
        const nIdx = row + runEnd;
        const nRaw = waterH && waterH[nIdx] > 0 ? waterH[nIdx] : fallbackY;
        const nWy = Math.round(Math.max(heights[nIdx] + 1.2, nRaw) * 2) * 0.5;
        if (Math.abs(nWy - wy) > 0.25) break;
        runEnd++;
      }

      const x0 = cx * cs;
      const x1 = runEnd * cs;
      const z0 = cz * cs;
      const z1 = (cz + 1) * cs;

      positions.push(
        x0, wy, z0,
        x1, wy, z0,
        x0, wy, z1,
        x1, wy, z1,
      );
      uvs.push(
        x0 / uvTile, z0 / uvTile,
        x1 / uvTile, z0 / uvTile,
        x0 / uvTile, z1 / uvTile,
        x1 / uvTile, z1 / uvTile,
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
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeBoundingBox();
  geom.computeBoundingSphere();

  const uniforms = {
    uTime: { value: 0 },
    uDeepColor: { value: new THREE.Color(0x0ea5e9) },
    uShallowColor: { value: new THREE.Color(0x38bdf8) },
    uFoamColor: { value: new THREE.Color(0xe0f2fe) },
    uFogColor: { value: new THREE.Color(CONFIG.render.skyColor) },
    uFogNear: { value: CONFIG.render.fogNear },
    uFogFar: { value: CONFIG.render.fogFar },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    side: THREE.FrontSide,
    vertexShader: `
      varying vec2 vUv;
      varying float vFogDepth;
      void main() {
        vUv = uv;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        vFogDepth = -mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uDeepColor;
      uniform vec3 uShallowColor;
      uniform vec3 uFoamColor;
      uniform vec3 uFogColor;
      uniform float uFogNear;
      uniform float uFogFar;
      varying vec2 vUv;
      varying float vFogDepth;

      void main() {
        // Cheap downstream-flowing current ripples (zero reflections, zero fluid sim).
        float flow1 = sin((vUv.x - uTime * 1.1 + vUv.y * 0.45) * 6.28318);
        float flow2 = sin((vUv.x * 1.7 - uTime * 1.55 - vUv.y * 0.85) * 6.28318);
        float ripple = 0.5 + 0.5 * (flow1 * 0.6 + flow2 * 0.4);

        vec3 col = mix(uDeepColor, uShallowColor, 0.35 + ripple * 0.45);
        col = mix(col, uFoamColor, smoothstep(0.76, 0.98, ripple) * 0.28);

        float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
        col = mix(col, uFogColor, fogFactor);
        gl_FragColor = vec4(col, 0.86);
      }
    `,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = true;
  mesh.renderOrder = 2;
  mesh.name = 'river-water';

  return {
    mesh,
    update(dtReal: number, paused: boolean, slowMo: boolean) {
      if (paused) return;
      const scale = slowMo ? CONFIG.sim.slowMoScale : 1;
      uniforms.uTime.value += dtReal * scale * CONFIG.terrain.river.scrollSpeed;
    },
    dispose() {
      geom.dispose();
      mat.dispose();
    },
  };
}
