import * as THREE from 'three';

/** Shared S-400 model scale: 1 voxel = 0.2 m. */
export const VOXEL_SIZE = 0.2;

export type Axis = 'x' | 'y' | 'z';

/** Axis-aligned solid box in integer voxel coordinates. */
export interface VoxelBoxSpec {
  readonly kind: 'box';
  /** Inclusive minimum voxel coordinate [ix, iy, iz]. */
  readonly min: readonly [number, number, number];
  /** Extent in voxels [sx, sy, sz] (all >= 1). */
  readonly size: readonly [number, number, number];
  readonly color: number;
}

/**
 * Stepped voxel cylinder aligned to an axis.
 * Rasterized onto the integer voxel grid so adjacent rings/caps fuse cleanly
 * with zero hidden internal faces.
 */
export interface VoxelCylinderSpec {
  readonly kind: 'cylinder';
  /** Center of the cylinder cross-section along the two perpendicular axes, and start index along the length axis. */
  readonly center: readonly [number, number, number];
  readonly axis: Axis;
  /** Radius in voxels (e.g. 2.5 => 5-voxel diameter, 4 => 8-voxel diameter). */
  readonly radius: number;
  /** Length in voxels along `axis` starting at `center[axis]`. */
  readonly length: number;
  readonly color: number;
  /** Optional hollow inner radius (in voxels) for rims/collars. */
  readonly innerRadius?: number;
}

export type VoxelPrimitive = VoxelBoxSpec | VoxelCylinderSpec;

export interface MovingPartControl {
  readonly name: string;
  readonly label: string;
  readonly object: THREE.Object3D;
  readonly property: 'rotationX' | 'rotationY' | 'positionY';
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly defaultValue: number;
  readonly unit: string;
  apply(value: number): void;
}

export interface S400ModelRig {
  readonly id: string;
  readonly name: string;
  readonly root: THREE.Group;
  readonly parts: Record<string, THREE.Object3D>;
  readonly controls: readonly MovingPartControl[];
  readonly triangleCount: number;
}

let sharedS400Material: THREE.MeshLambertMaterial | null = null;

/** Single shared Lambert vertex-color material matching Skyfall's voxel art style. */
export function getSharedS400Material(): THREE.MeshLambertMaterial {
  if (!sharedS400Material) {
    sharedS400Material = new THREE.MeshLambertMaterial({ vertexColors: true });
  }
  return sharedS400Material;
}

const geometryCache = new Map<string, THREE.BufferGeometry>();

/** Cache merged part geometries so multiple instances share one GPU buffer. */
export function getCachedVoxelGeometry(
  cacheKey: string,
  primitivesFn: () => readonly VoxelPrimitive[],
  voxelSize = VOXEL_SIZE,
): THREE.BufferGeometry {
  let geom = geometryCache.get(cacheKey);
  if (!geom) {
    geom = buildVoxelPartGeometry(primitivesFn(), voxelSize);
    geometryCache.set(cacheKey, geom);
  }
  return geom;
}

/** Count triangles across all meshes in an Object3D hierarchy. */
export function countTriangles(root: THREE.Object3D): number {
  let tris = 0;
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      const geom = obj.geometry as THREE.BufferGeometry;
      if (geom.index) {
        tris += geom.index.count / 3;
      } else if (geom.attributes.position) {
        tris += geom.attributes.position.count / 3;
      }
    }
  });
  return Math.round(tris);
}

/**
 * Rasterize boxes and stepped cylinders directly into a flat Int32Array grid
 * (zero string allocations), remove all hidden faces between touching voxels,
 * and greedy-mesh coplanar same-color quads into one merged BufferGeometry.
 */
export function buildVoxelPartGeometry(
  primitives: readonly VoxelPrimitive[],
  voxelSize = VOXEL_SIZE,
): THREE.BufferGeometry {
  if (primitives.length === 0) {
    return new THREE.BufferGeometry();
  }

  // Pass 1: tight integer bounding box without allocating any temporary objects/strings.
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
  const grid = new Int32Array(dxLen * dyLen * dzLen);
  grid.fill(-1);

  const setVoxel = (ix: number, iy: number, iz: number, color: number): void => {
    const gx = ix - minX;
    const gy = iy - minY;
    const gz = iz - minZ;
    if (gx >= 0 && gy >= 0 && gz >= 0 && gx < dxLen && gy < dyLen && gz < dzLen) {
      grid[gx + dxLen * (gy + dyLen * gz)] = color;
    }
  };

  // Pass 2: rasterize directly into flat Int32Array.
  for (const prim of primitives) {
    if (prim.kind === 'box') {
      const [x0, y0, z0] = prim.min;
      const [sx, sy, sz] = prim.size;
      for (let x = x0; x < x0 + sx; x++) {
        for (let y = y0; y < y0 + sy; y++) {
          for (let z = z0; z < z0 + sz; z++) {
            setVoxel(x, y, z, prim.color);
          }
        }
      }
    } else {
      const [cx, cy, cz] = prim.center;
      const r2 = prim.radius * prim.radius;
      const ir2 = prim.innerRadius ? prim.innerRadius * prim.innerRadius : -1;
      const span = Math.ceil(prim.radius);

      if (prim.axis === 'x') {
        const start = Math.floor(cx);
        const end = start + prim.length;
        const fy = Math.floor(cy);
        const fz = Math.floor(cz);
        for (let dy = -span; dy <= span; dy++) {
          const iy = fy + dy;
          const oy = iy + 0.5 - cy;
          for (let dz = -span; dz <= span; dz++) {
            const iz = fz + dz;
            const oz = iz + 0.5 - cz;
            const dist2 = oy * oy + oz * oz;
            if (dist2 <= r2 && dist2 >= ir2) {
              for (let x = start; x < end; x++) setVoxel(x, iy, iz, prim.color);
            }
          }
        }
      } else if (prim.axis === 'y') {
        const start = Math.floor(cy);
        const end = start + prim.length;
        const fx = Math.floor(cx);
        const fz = Math.floor(cz);
        for (let dx = -span; dx <= span; dx++) {
          const ix = fx + dx;
          const ox = ix + 0.5 - cx;
          for (let dz = -span; dz <= span; dz++) {
            const iz = fz + dz;
            const oz = iz + 0.5 - cz;
            const dist2 = ox * ox + oz * oz;
            if (dist2 <= r2 && dist2 >= ir2) {
              for (let y = start; y < end; y++) setVoxel(ix, y, iz, prim.color);
            }
          }
        }
      } else {
        const start = Math.floor(cz);
        const end = start + prim.length;
        const fx = Math.floor(cx);
        const fy = Math.floor(cy);
        for (let dx = -span; dx <= span; dx++) {
          const ix = fx + dx;
          const ox = ix + 0.5 - cx;
          for (let dy = -span; dy <= span; dy++) {
            const iy = fy + dy;
            const oy = iy + 0.5 - cy;
            const dist2 = ox * ox + oy * oy;
            if (dist2 <= r2 && dist2 >= ir2) {
              for (let z = start; z < end; z++) setVoxel(ix, iy, z, prim.color);
            }
          }
        }
      }
    }
  }

  const getCell = (x: number, y: number, z: number): number => {
    if (x < 0 || y < 0 || z < 0 || x >= dxLen || y >= dyLen || z >= dzLen) {
      return -1;
    }
    return grid[x + dxLen * (y + dyLen * z)];
  };

  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const tmpColor = new THREE.Color();

  // Pass 3: 3D greedy mesher across all 6 face directions (culls all hidden faces).
  for (let d = 0; d < 3; d++) {
    const u = (d + 1) % 3;
    const v = (d + 2) % 3;
    const x = [0, 0, 0];
    const q = [0, 0, 0];
    q[d] = 1;

    const mask = new Int32Array(dims[u] * dims[v]);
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
          const c = mask[n];
          const sign = maskSign[n];
          if (sign !== 0) {
            let w = 1;
            while (i + w < dims[u] && mask[n + w] === c && maskSign[n + w] === sign) {
              w++;
            }
            let h = 1;
            outer: while (j + h < dims[v]) {
              for (let k = 0; k < w; k++) {
                const mIdx = n + k + h * dims[u];
                if (mask[mIdx] !== c || maskSign[mIdx] !== sign) {
                  break outer;
                }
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

            tmpColor.setHex(c);
            for (let k = 0; k < 4; k++) colors.push(tmpColor.r, tmpColor.g, tmpColor.b);

            if (sign > 0) {
              indices.push(baseVert, baseVert + 1, baseVert + 2, baseVert, baseVert + 2, baseVert + 3);
            } else {
              indices.push(baseVert, baseVert + 2, baseVert + 1, baseVert, baseVert + 3, baseVert + 2);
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

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.setIndex(indices);
  geom.computeBoundingSphere();
  geom.computeBoundingBox();
  return geom;
}

/** Convenience helper for declarative box data. */
export function box(
  minX: number,
  minY: number,
  minZ: number,
  sx: number,
  sy: number,
  sz: number,
  color: number,
): VoxelBoxSpec {
  return { kind: 'box', min: [minX, minY, minZ], size: [sx, sy, sz], color };
}

/** Convenience helper for declarative stepped cylinder data. */
export function cyl(
  cx: number,
  cy: number,
  cz: number,
  axis: Axis,
  radius: number,
  length: number,
  color: number,
  innerRadius?: number,
): VoxelCylinderSpec {
  return { kind: 'cylinder', center: [cx, cy, cz], axis, radius, length, color, innerRadius };
}
