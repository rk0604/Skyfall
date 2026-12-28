import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Terrain } from '../sim/terrain';

export interface RiverWaterMesh {
  readonly mesh: THREE.Mesh;
  update(dtReal: number, paused: boolean, slowMo: boolean): void;
  dispose(): void;
}

/**
 * Builds a single flat ribbon mesh following the carved river channel from the
 * mountains to the eastern sea, shaded with a cheap UV-scrolling ripple shader
 * (1 draw call, ~168 triangles, no fluid simulation or reflections).
 */
export function buildRiverWaterMesh(terrain: Terrain): RiverWaterMesh {
  const branches =
    terrain.riverBranches && terrain.riverBranches.length > 0
      ? terrain.riverBranches
      : [terrain.river];
  const waterY = CONFIG.terrain.riverWaterY;

  const positions: number[] = [];
  const uvs: number[] = [];
  const progress: number[] = [];
  const indices: number[] = [];

  for (let bIdx = 0; bIdx < branches.length; bIdx++) {
    const pts = branches[bIdx];
    if (pts.length < 2) continue;
    const vertStart = positions.length / 3;
    let cumDist = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (i > 0) {
        cumDist += Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z);
      }

      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      const tx = next.x - prev.x;
      const tz = next.z - prev.z;
      const len = Math.hypot(tx, tz) || 1;
      const nx = -tz / len;
      const nz = tx / len;

      // Tuck ribbon slightly inside the voxel banks so jagged voxel edges clip cleanly.
      const bankTuck = terrain.cellSize >= 4 ? 10.0 : 5.0;
      const uvTile = terrain.cellSize >= 4 ? 110 : 34;
      const halfW = p.width * 0.5 + bankTuck;
      const lx = p.x - nx * halfW;
      const lz = p.z - nz * halfW;
      const rx = p.x + nx * halfW;
      const rz = p.z + nz * halfW;

      positions.push(lx, waterY, lz, rx, waterY, rz);
      uvs.push(0, cumDist / uvTile, 1, cumDist / uvTile);
      progress.push(p.t, p.t);

      if (i < pts.length - 1) {
        const base = vertStart + i * 2;
        indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
      }
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setAttribute('aProgress', new THREE.Float32BufferAttribute(progress, 1));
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
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.FrontSide,
    vertexShader: `
      attribute float aProgress;
      varying vec2 vUv;
      varying float vProgress;
      varying float vFogDepth;
      void main() {
        vUv = uv;
        vProgress = aProgress;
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
      varying float vProgress;
      varying float vFogDepth;

      void main() {
        // Cheap downstream scrolling current ripples (no reflections / no fluid sim).
        float flow1 = sin((vUv.y - uTime) * 6.28318 + sin(vUv.x * 12.566) * 0.45);
        float flow2 = sin((vUv.y * 1.9 - uTime * 1.55) * 6.28318 - vUv.x * 9.42);
        float ripple = 0.5 + 0.5 * (flow1 * 0.6 + flow2 * 0.4);

        float bankEdge = abs(vUv.x - 0.5) * 2.0;
        float foam = smoothstep(0.66, 0.92, bankEdge) * (0.45 + 0.55 * ripple);
        float glint = smoothstep(0.76, 0.96, ripple) * (1.0 - bankEdge * 0.5) * 0.34;

        vec3 col = mix(uDeepColor, uShallowColor, 0.32 + ripple * 0.48);
        col = mix(col, uFoamColor, clamp(foam * 0.46 + glint, 0.0, 0.72));

        // Feather river mouth gently into the eastern ocean surf.
        float mouthFade = 1.0 - smoothstep(0.84, 0.99, vProgress);
        float headFade = smoothstep(0.0, 0.03, vProgress);
        float alpha = 0.88 * mouthFade * headFade;

        float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
        col = mix(col, uFogColor, fogFactor);
        gl_FragColor = vec4(col, alpha);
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
