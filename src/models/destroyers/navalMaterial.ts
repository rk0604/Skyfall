import * as THREE from 'three';
import {
  type MovingPartControl,
  type S400ModelRig,
  type VoxelPrimitive,
} from '../s400/voxelEngine';

/** Semantic color roles baked into BufferGeometry material groups (zero new geometry per scheme). */
export const NAVAL_ROLE = {
  HULL: 0,
  SUPER: 1,
  DECK: 2,
  LOWER_HULL: 3,
  DARK_METAL: 4,
  GLASS: 5,
  RADAR_FACE: 6,
  MARKING_WHITE: 7,
  MARKING_YELLOW: 8,
} as const;

export const NAVAL_ROLE_COUNT = 9;

export type NavalSchemeId = 'haze-grey' | 'light-grey' | 'dark-stealth' | 'blue-grey';
export type LowerHullColorId = 'red' | 'black';

export interface NavalSchemeSpec {
  readonly id: NavalSchemeId;
  readonly label: string;
  readonly hull: number;
  readonly super: number;
  readonly deck: number;
  readonly radarFace: number;
}

export const NAVAL_SCHEMES: readonly NavalSchemeSpec[] = [
  {
    id: 'haze-grey',
    label: 'Haze Grey',
    hull: 0x86929e,
    super: 0x97a3af,
    deck: 0x444c55,
    radarFace: 0xb6c0ca,
  },
  {
    id: 'light-grey',
    label: 'Light Grey',
    hull: 0xaab4be,
    super: 0xbbc5ce,
    deck: 0x4e5660,
    radarFace: 0xd0d8e0,
  },
  {
    id: 'dark-stealth',
    label: 'Dark Stealth Grey',
    hull: 0x56606b,
    super: 0x65707b,
    deck: 0x343b42,
    radarFace: 0x7c8792,
  },
  {
    id: 'blue-grey',
    label: 'Blue-Grey',
    hull: 0x677d91,
    super: 0x798fa3,
    deck: 0x3d4854,
    radarFace: 0x9bb0c2,
  },
];

const LOWER_HULL_HEX: Record<LowerHullColorId, number> = {
  red: 0x7c2f2f,
  black: 0x1d2228,
};

const schemeMaterialCache = new Map<string, THREE.MeshLambertMaterial[]>();
const allNavalMaterials: THREE.MeshLambertMaterial[] = [];

/**
 * Return a cached array of 9 shared MeshLambertMaterials for a (scheme, lowerHull) pair.
 * Swapping a destroyer's color scheme only swaps `mesh.material` — zero new geometry created.
 */
export function getNavalSchemeMaterials(
  schemeId: NavalSchemeId = 'haze-grey',
  lowerHull: LowerHullColorId = 'red',
): THREE.MeshLambertMaterial[] {
  const key = `${schemeId}:${lowerHull}`;
  let mats = schemeMaterialCache.get(key);
  if (!mats) {
    const spec = NAVAL_SCHEMES.find((s) => s.id === schemeId) ?? NAVAL_SCHEMES[0];
    const colors: number[] = [
      spec.hull, // 0: HULL
      spec.super, // 1: SUPER
      spec.deck, // 2: DECK
      LOWER_HULL_HEX[lowerHull], // 3: LOWER_HULL
      0x2b3138, // 4: DARK_METAL
      0x18232e, // 5: GLASS
      spec.radarFace, // 6: RADAR_FACE
      0xebf0f5, // 7: MARKING_WHITE
      0xe6b83a, // 8: MARKING_YELLOW
    ];
    mats = colors.map((color) => {
      const m = new THREE.MeshLambertMaterial({ color });
      allNavalMaterials.push(m);
      return m;
    });
    schemeMaterialCache.set(key, mats);
  }
  return mats;
}

/** Toggle wireframe across all cached naval scheme materials. */
export function setNavalWireframe(enabled: boolean): void {
  for (const m of allNavalMaterials) {
    m.wireframe = enabled;
  }
}

const roleGeometryCache = new Map<string, THREE.BufferGeometry>();

/**
 * Build & cache a single greedy-meshed BufferGeometry with hidden faces removed
 * and material groups keyed by NAVAL_ROLE (0..8), enabling zero-geometry colour swaps.
 */
export function getCachedNavalGeometry(
  cacheKey: string,
  primitivesFn: () => readonly VoxelPrimitive[],
  voxelSize: number,
): THREE.BufferGeometry {
  let geom = roleGeometryCache.get(cacheKey);
  if (!geom) {
    geom = buildRoleMeshedGeometry(primitivesFn(), voxelSize);
    roleGeometryCache.set(cacheKey, geom);
  }
  return geom;
}

export function buildRoleMeshedGeometry(
  primitives: readonly VoxelPrimitive[],
  voxelSize: number,
): THREE.BufferGeometry {
  if (primitives.length === 0) return new THREE.BufferGeometry();

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (const prim of primitives) {
    if (prim.kind === 'box') {
      const [x0, y0, z0] = prim.min;
      const [sx, sy, sz] = prim.size;
      if (x0 < minX) minX = x0;
      if (y0 < minY) minY = y0;
      if (z0 < minZ) minZ = z0;
      if (x0 + sx - 1 > maxX) maxX = x0 + sx - 1;
      if (y0 + sy - 1 > maxY) maxY = y0 + sy - 1;
      if (z0 + sz - 1 > maxZ) maxZ = z0 + sz - 1;
    } else {
      const [cx, cy, cz] = prim.center;
      const span = Math.ceil(prim.radius);
      const fx = Math.floor(cx);
      const fy = Math.floor(cy);
      const fz = Math.floor(cz);
      if (prim.axis === 'x') {
        if (fx < minX) minX = fx;
        if (fx + prim.length - 1 > maxX) maxX = fx + prim.length - 1;
        if (fy - span < minY) minY = fy - span;
        if (fy + span > maxY) maxY = fy + span;
        if (fz - span < minZ) minZ = fz - span;
        if (fz + span > maxZ) maxZ = fz + span;
      } else if (prim.axis === 'y') {
        if (fx - span < minX) minX = fx - span;
        if (fx + span > maxX) maxX = fx + span;
        if (fy < minY) minY = fy;
        if (fy + prim.length - 1 > maxY) maxY = fy + prim.length - 1;
        if (fz - span < minZ) minZ = fz - span;
        if (fz + span > maxZ) maxZ = fz + span;
      } else {
        if (fx - span < minX) minX = fx - span;
        if (fx + span > maxX) maxX = fx + span;
        if (fy - span < minY) minY = fy - span;
        if (fy + span > maxY) maxY = fy + span;
        if (fz < minZ) minZ = fz;
        if (fz + prim.length - 1 > maxZ) maxZ = fz + prim.length - 1;
      }
    }
  }

  const dxLen = maxX - minX + 1;
  const dyLen = maxY - minY + 1;
  const dzLen = maxZ - minZ + 1;
  const dims = [dxLen, dyLen, dzLen];
  const origin = [minX, minY, minZ];
  const grid = new Int8Array(dxLen * dyLen * dzLen);
  grid.fill(-1);

  const setCell = (ix: number, iy: number, iz: number, role: number): void => {
    const gx = ix - minX;
    const gy = iy - minY;
    const gz = iz - minZ;
    if (gx >= 0 && gy >= 0 && gz >= 0 && gx < dxLen && gy < dyLen && gz < dzLen) {
      grid[gx + dxLen * (gy + dyLen * gz)] = role;
    }
  };

  for (const prim of primitives) {
    if (prim.kind === 'box') {
      const [x0, y0, z0] = prim.min;
      const [sx, sy, sz] = prim.size;
      for (let x = x0; x < x0 + sx; x++) {
        for (let y = y0; y < y0 + sy; y++) {
          for (let z = z0; z < z0 + sz; z++) {
            setCell(x, y, z, prim.color);
          }
        }
      }
    } else {
      const [cx, cy, cz] = prim.center;
      const r2 = prim.radius * prim.radius;
      const span = Math.ceil(prim.radius);
      const fx = Math.floor(cx);
      const fy = Math.floor(cy);
      const fz = Math.floor(cz);
      if (prim.axis === 'y') {
        for (let dx = -span; dx <= span; dx++) {
          const ix = fx + dx;
          const ox = ix + 0.5 - cx;
          for (let dz = -span; dz <= span; dz++) {
            const iz = fz + dz;
            const oz = iz + 0.5 - cz;
            if (ox * ox + oz * oz <= r2) {
              for (let y = fy; y < fy + prim.length; y++) setCell(ix, y, iz, prim.color);
            }
          }
        }
      } else if (prim.axis === 'z') {
        for (let dx = -span; dx <= span; dx++) {
          const ix = fx + dx;
          const ox = ix + 0.5 - cx;
          for (let dy = -span; dy <= span; dy++) {
            const iy = fy + dy;
            const oy = iy + 0.5 - cy;
            if (ox * ox + oy * oy <= r2) {
              for (let z = fz; z < fz + prim.length; z++) setCell(ix, iy, z, prim.color);
            }
          }
        }
      } else {
        for (let dy = -span; dy <= span; dy++) {
          const iy = fy + dy;
          const oy = iy + 0.5 - cy;
          for (let dz = -span; dz <= span; dz++) {
            const iz = fz + dz;
            const oz = iz + 0.5 - cz;
            if (oy * oy + oz * oz <= r2) {
              for (let x = fx; x < fx + prim.length; x++) setCell(x, iy, iz, prim.color);
            }
          }
        }
      }
    }
  }

  const getCell = (x: number, y: number, z: number): number => {
    if (x < 0 || y < 0 || z < 0 || x >= dxLen || y >= dyLen || z >= dzLen) return -1;
    return grid[x + dxLen * (y + dyLen * z)];
  };

  const positions: number[] = [];
  const normals: number[] = [];
  const indicesByRole: number[][] = Array.from({ length: NAVAL_ROLE_COUNT }, () => []);

  for (let d = 0; d < 3; d++) {
    const u = (d + 1) % 3;
    const v = (d + 2) % 3;
    const x = [0, 0, 0];
    const q = [0, 0, 0];
    q[d] = 1;

    const mask = new Int8Array(dims[u] * dims[v]);
    const maskSign = new Int8Array(dims[u] * dims[v]);

    for (x[d] = -1; x[d] < dims[d]; ) {
      let n = 0;
      for (x[v] = 0; x[v] < dims[v]; x[v]++) {
        for (x[u] = 0; x[u] < dims[u]; x[u]++) {
          const a = getCell(x[0], x[1], x[2]);
          const b = getCell(x[0] + q[0], x[1] + q[1], x[2] + q[2]);
          if (a !== -1 && b === -1) {
            mask[n] = a;
            maskSign[n] = 1;
          } else if (a === -1 && b !== -1) {
            mask[n] = b;
            maskSign[n] = -1;
          } else {
            mask[n] = -1;
            maskSign[n] = 0;
          }
          n++;
        }
      }

      x[d]++;
      n = 0;

      for (let j = 0; j < dims[v]; j++) {
        for (let i = 0; i < dims[u]; ) {
          const role = mask[n];
          const sign = maskSign[n];
          if (sign !== 0) {
            let w = 1;
            while (i + w < dims[u] && mask[n + w] === role && maskSign[n + w] === sign) w++;
            let h = 1;
            outer: while (j + h < dims[v]) {
              for (let k = 0; k < w; k++) {
                const mIdx = n + k + h * dims[u];
                if (mask[mIdx] !== role || maskSign[mIdx] !== sign) break outer;
              }
              h++;
            }

            x[u] = i;
            x[v] = j;
            const du = [0, 0, 0];
            const dv = [0, 0, 0];
            du[u] = w;
            dv[v] = h;

            const baseVert = positions.length / 3;
            positions.push(
              (origin[0] + x[0]) * voxelSize,
              (origin[1] + x[1]) * voxelSize,
              (origin[2] + x[2]) * voxelSize,
              (origin[0] + x[0] + du[0]) * voxelSize,
              (origin[1] + x[1] + du[1]) * voxelSize,
              (origin[2] + x[2] + du[2]) * voxelSize,
              (origin[0] + x[0] + du[0] + dv[0]) * voxelSize,
              (origin[1] + x[1] + du[1] + dv[1]) * voxelSize,
              (origin[2] + x[2] + du[2] + dv[2]) * voxelSize,
              (origin[0] + x[0] + dv[0]) * voxelSize,
              (origin[1] + x[1] + dv[1]) * voxelSize,
              (origin[2] + x[2] + dv[2]) * voxelSize,
            );

            const nx = d === 0 ? sign : 0;
            const ny = d === 1 ? sign : 0;
            const nz = d === 2 ? sign : 0;
            for (let k = 0; k < 4; k++) normals.push(nx, ny, nz);

            const bucket = indicesByRole[role] ?? indicesByRole[0];
            if (sign > 0) {
              bucket.push(baseVert, baseVert + 1, baseVert + 2, baseVert, baseVert + 2, baseVert + 3);
            } else {
              bucket.push(baseVert, baseVert + 2, baseVert + 1, baseVert, baseVert + 3, baseVert + 2);
            }

            for (let l = 0; l < h; l++) {
              for (let k = 0; k < w; k++) {
                const mIdx = n + k + l * dims[u];
                mask[mIdx] = -1;
                maskSign[mIdx] = 0;
              }
            }

            i += w;
            n += w;
          } else {
            i++;
            n++;
          }
        }
      }
    }
  }

  const allIndices: number[] = [];
  const geom = new THREE.BufferGeometry();
  for (let role = 0; role < NAVAL_ROLE_COUNT; role++) {
    const bucket = indicesByRole[role];
    if (bucket.length > 0) {
      const start = allIndices.length;
      for (let i = 0; i < bucket.length; i++) allIndices.push(bucket[i]);
      geom.addGroup(start, bucket.length, role);
    }
  }

  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setIndex(allIndices);
  geom.computeBoundingSphere();
  geom.computeBoundingBox();
  return geom;
}

export interface DestroyerState {
  scheme: NavalSchemeId;
  lowerHull: LowerHullColorId;
  turretYawDeg: number; // -120..+120 deg
  radarDeg: number; // 0..360 deg
  ciwsYawDeg: number; // -180..+180 deg
  vlsOpen: number; // 0..1 hatch open
}

export interface DestroyerModelRig extends S400ModelRig {
  readonly state: DestroyerState;
  readonly launchPoints: Record<string, THREE.Object3D>;
  setColorScheme(scheme: NavalSchemeId, lowerHull?: LowerHullColorId): void;
  setDestroyerState(partial: Partial<DestroyerState>): void;
}

/** Helper: create a named missile launch point Object3D at (x, y, z) meters. */
export function createLaunchPoint(name: string, x: number, y: number, z: number): THREE.Object3D {
  const pt = new THREE.Object3D();
  pt.name = name;
  pt.position.set(x, y, z);
  return pt;
}

/** Helper: build standard destroyer interactive sliders for model-viewer.html. */
export function buildDestroyerControls(
  rigParts: {
    turret: THREE.Object3D;
    radar: THREE.Object3D;
    ciws: THREE.Object3D;
    vls: THREE.Object3D;
  },
  state: DestroyerState,
  setDestroyerState: (partial: Partial<DestroyerState>) => void,
): MovingPartControl[] {
  return [
    {
      name: 'turretYawDeg',
      label: 'Main Gun Turret Yaw',
      object: rigParts.turret,
      property: 'rotationY',
      min: -120,
      max: 120,
      step: 5,
      defaultValue: state.turretYawDeg,
      unit: '°',
      apply(v: number) {
        setDestroyerState({ turretYawDeg: v });
      },
    },
    {
      name: 'radarDeg',
      label: 'Search Radar Spin',
      object: rigParts.radar,
      property: 'rotationY',
      min: 0,
      max: 360,
      step: 5,
      defaultValue: state.radarDeg,
      unit: '°',
      apply(v: number) {
        setDestroyerState({ radarDeg: v });
      },
    },
    {
      name: 'ciwsYawDeg',
      label: 'Close-In Gun (CIWS) Yaw',
      object: rigParts.ciws,
      property: 'rotationY',
      min: -180,
      max: 180,
      step: 5,
      defaultValue: state.ciwsYawDeg,
      unit: '°',
      apply(v: number) {
        setDestroyerState({ ciwsYawDeg: v });
      },
    },
    {
      name: 'vlsOpen',
      label: 'Missile Cell Hatches (0=Closed, 1=Open)',
      object: rigParts.vls,
      property: 'rotationX',
      min: 0,
      max: 1,
      step: 0.05,
      defaultValue: state.vlsOpen,
      unit: '',
      apply(v: number) {
        setDestroyerState({ vlsOpen: v });
      },
    },
  ];
}
