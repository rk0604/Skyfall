import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mulberry32 } from '../sim/rng';

/**
 * Helper for building small voxel models out of boxes. All boxes are merged
 * into one BufferGeometry with per-vertex colours, so each model is one draw.
 */
export class VoxelBuilder {
  private parts: THREE.BufferGeometry[] = [];

  /** Add a box centred at (x, y, z) with size (sx, sy, sz). */
  box(x: number, y: number, z: number, sx: number, sy: number, sz: number, color: number): this {
    const g = new THREE.BoxGeometry(sx, sy, sz);
    g.translate(x, y, z);
    const c = new THREE.Color(color);
    const n = g.attributes.position.count;
    const colors = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.parts.push(g);
    return this;
  }

  /** Add a unit-grid voxel at integer coordinates scaled by `s`. */
  voxel(ix: number, iy: number, iz: number, color: number, s = 1): this {
    return this.box((ix + 0.5) * s, (iy + 0.5) * s, (iz + 0.5) * s, s, s, s, color);
  }

  build(): THREE.BufferGeometry {
    const merged = mergeGeometries(this.parts, false);
    this.parts.forEach((p) => p.dispose());
    this.parts = [];
    return merged;
  }

  mesh(material?: THREE.Material, castShadow = true, receiveShadow = true): THREE.Mesh {
    const mesh = new THREE.Mesh(this.build(), material ?? getSharedVoxelMaterial());
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    return mesh;
  }
}

// Cached shared material & geometries so spawning/resetting units never leaks GPU buffers.
let sharedVoxelMat: THREE.MeshLambertMaterial | null = null;
function getSharedVoxelMaterial(): THREE.MeshLambertMaterial {
  if (!sharedVoxelMat) {
    sharedVoxelMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  }
  return sharedVoxelMat;
}

const geomCache = new Map<string, THREE.BufferGeometry>();
function cachedGeometry(key: string, buildFn: () => THREE.BufferGeometry): THREE.BufferGeometry {
  let g = geomCache.get(key);
  if (!g) {
    g = buildFn();
    geomCache.set(key, g);
  }
  return g;
}

/**
 * The city: built with instanced building towers and window strips so
 * repeated architectural blocks share one unit-box geometry.
 */
export function buildCityModel(): THREE.Group {
  const group = new THREE.Group();
  const rand = mulberry32(42);
  const walls = [0xd9d4c7, 0xc4ccd6, 0xb8b0a2, 0xe3dccb, 0xa9b4bf];
  const roofCol = new THREE.Color(0x55606b);
  const winCol = new THREE.Color(0xffd77a);

  const towers: [number, number, number, number, number][] = [
    [0, 0, 1.6, 1.6, 7],
    [-2.6, -1.2, 1.4, 1.8, 4.5],
    [2.4, -1.6, 1.8, 1.4, 5.5],
    [-1.6, 2.4, 2.0, 1.4, 3.5],
    [2.2, 2.2, 1.4, 1.4, 4],
    [-3.8, 1.6, 1.2, 1.2, 2.5],
    [3.9, 0.6, 1.2, 1.6, 3],
    [0.4, -3.6, 1.6, 1.2, 3],
    [-3.2, -3.4, 1.2, 1.2, 2],
    [3.6, -3.6, 1.0, 1.0, 2.2],
    [0.6, 3.9, 1.4, 1.0, 2],
  ];

  const entries: { pos: [number, number, number]; scale: [number, number, number]; color: THREE.Color }[] = [];
  entries.push({ pos: [0, 0.05, 0], scale: [11, 0.1, 11], color: new THREE.Color(0x8c8f93) });

  for (const [x, z, w, d, h] of towers) {
    const wall = new THREE.Color(walls[Math.floor(rand() * walls.length)]);
    entries.push({ pos: [x, h / 2, z], scale: [w, h, d], color: wall });
    entries.push({ pos: [x, h + 0.1, z], scale: [w * 0.9, 0.2, d * 0.9], color: roofCol });
    for (let y = 0.8; y < h - 0.3; y += 0.9) {
      entries.push({ pos: [x, y, z + d / 2 + 0.02], scale: [w * 0.7, 0.25, 0.04], color: winCol });
      entries.push({ pos: [x, y, z - d / 2 - 0.02], scale: [w * 0.7, 0.25, 0.04], color: winCol });
      entries.push({ pos: [x + w / 2 + 0.02, y, z], scale: [0.04, 0.25, d * 0.7], color: winCol });
      entries.push({ pos: [x - w / 2 - 0.02, y, z], scale: [0.04, 0.25, d * 0.7], color: winCol });
    }
  }
  entries.push({ pos: [0, 7.6, 0], scale: [0.5, 1.0, 0.5], color: new THREE.Color(0xc4ccd6) });
  entries.push({ pos: [0, 8.6, 0], scale: [0.15, 1.2, 0.15], color: new THREE.Color(0x9aa3ad) });
  entries.push({ pos: [0, 9.25, 0], scale: [0.25, 0.25, 0.25], color: new THREE.Color(0xff4a3d) });

  const geom = cachedGeometry('unit-box', () => new THREE.BoxGeometry(1, 1, 1));
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const inst = new THREE.InstancedMesh(geom, mat, entries.length);
  const dummy = new THREE.Object3D();
  entries.forEach((e, i) => {
    dummy.position.set(e.pos[0], e.pos[1], e.pos[2]);
    dummy.scale.set(e.scale[0], e.scale[1], e.scale[2]);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
    inst.setColorAt(i, e.color);
  });
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  inst.castShadow = true;
  inst.receiveShadow = true;

  group.add(inst);
  group.name = 'city';
  return group;
}

/**
 * Original voxel cruise missile, oriented with nose pointing along +Z.
 * Reuses a single cached BufferGeometry + Lambert material.
 */
export function buildMissileModel(): THREE.Group {
  const geom = cachedGeometry('missile', () => {
    const b = new VoxelBuilder();
    const body = 0x3b424c;
    const nose = 0xe63946;
    const stripe = 0xf4f1de;
    const wing = 0x5c6673;
    const tip = 0xd62828;
    const glow = 0xff9f1c;

    b.box(0, 0, -0.2, 0.55, 0.55, 2.2, body);
    b.box(0, 0, 1.0, 0.52, 0.52, 0.35, stripe);
    b.box(0, 0, 1.35, 0.44, 0.44, 0.4, nose);
    b.box(0, 0, 1.7, 0.26, 0.26, 0.35, nose);
    b.box(-0.7, 0, 0.0, 0.9, 0.14, 0.7, wing);
    b.box(0.7, 0, 0.0, 0.9, 0.14, 0.7, wing);
    b.box(-1.2, 0, -0.25, 0.35, 0.14, 0.45, tip);
    b.box(1.2, 0, -0.25, 0.35, 0.14, 0.45, tip);
    b.box(0, 0.45, -1.05, 0.14, 0.55, 0.55, tip);
    b.box(-0.45, 0, -1.1, 0.5, 0.12, 0.4, wing);
    b.box(0.45, 0, -1.1, 0.5, 0.12, 0.4, wing);
    b.box(0, 0, -1.45, 0.36, 0.36, 0.3, glow);
    return b.build();
  });

  const group = new THREE.Group();
  const mesh = new THREE.Mesh(geom, getSharedVoxelMaterial());
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  group.add(mesh);
  group.name = 'missile';
  return group;
}

/**
 * Original voxel radar tower with a rotating parabolic dish child (`userData.dish`).
 */
export function buildRadarModel(castShadow = true): THREE.Group {
  const baseGeom = cachedGeometry('radar-base', () => {
    const base = new VoxelBuilder();
    base.box(0, 0.25, 0, 2.4, 0.5, 2.4, 0x5c6670);
    base.box(0, 0.85, 0, 1.5, 0.7, 1.5, 0x77838f);
    base.box(0, 2.0, 0, 0.75, 1.8, 0.75, 0x9aa5b1);
    base.box(0, 3.05, 0, 1.0, 0.35, 1.0, 0x3b444f);
    return base.build();
  });

  const dishGeom = cachedGeometry('radar-dish', () => {
    const d = new VoxelBuilder();
    const metal = 0xdbe4ee;
    const dark = 0x3d4856;
    const accent = 0x38bdf8;
    d.box(0, 0, -0.15, 0.9, 1.1, 0.25, dark);
    d.box(0, 0, 0.05, 1.0, 1.2, 0.2, metal);
    d.box(-0.7, 0, 0.25, 0.5, 1.05, 0.2, metal);
    d.box(0.7, 0, 0.25, 0.5, 1.05, 0.2, metal);
    d.box(-1.1, 0, 0.5, 0.35, 0.85, 0.2, accent);
    d.box(1.1, 0, 0.5, 0.35, 0.85, 0.2, accent);
    d.box(0, 0, 0.55, 0.18, 0.18, 0.75, dark);
    d.box(0, 0, 0.95, 0.32, 0.32, 0.24, accent);
    return d.build();
  });

  const mat = getSharedVoxelMaterial();
  const group = new THREE.Group();
  const baseMesh = new THREE.Mesh(baseGeom, mat);
  baseMesh.castShadow = castShadow;
  baseMesh.receiveShadow = castShadow;
  group.add(baseMesh);

  const dish = new THREE.Group();
  dish.position.set(0, 3.6, 0);
  const dishMesh = new THREE.Mesh(dishGeom, mat);
  dishMesh.castShadow = castShadow;
  dishMesh.receiveShadow = false;
  dish.add(dishMesh);

  group.add(dish);
  group.userData.dish = dish;
  group.name = 'radar';
  return group;
}

/**
 * Original voxel SAM interceptor launcher battery.
 */
export function buildLauncherModel(castShadow = true): THREE.Group {
  const hullGeom = cachedGeometry('launcher-hull', () => {
    const b = new VoxelBuilder();
    const pad = 0x5c6670;
    const hull = 0x4f6d52;
    const trim = 0x2e3b31;
    const cap = 0x4ade80;
    b.box(0, 0.25, 0, 3.0, 0.5, 3.0, pad);
    b.box(0, 0.85, 0, 2.2, 0.7, 2.4, hull);
    b.box(0, 1.35, 0, 1.4, 0.35, 1.4, trim);
    b.box(0, 0.9, 1.22, 1.6, 0.22, 0.08, cap);
    return b.build();
  });

  const podGeom = cachedGeometry('launcher-pod', () => {
    const p = new VoxelBuilder();
    const trim = 0x2e3b31;
    const tube = 0xf1f5f9;
    const cap = 0x4ade80;
    p.box(0, 0, 0, 1.9, 1.05, 2.1, trim);
    const offsets: [number, number][] = [
      [-0.48, 0.26],
      [0.48, 0.26],
      [-0.48, -0.26],
      [0.48, -0.26],
    ];
    for (const [ox, oy] of offsets) {
      p.box(ox, oy, 0, 0.44, 0.44, 2.4, tube);
      p.box(ox, oy, -1.22, 0.4, 0.4, 0.18, cap);
    }
    return p.build();
  });

  const mat = getSharedVoxelMaterial();
  const group = new THREE.Group();
  const hullMesh = new THREE.Mesh(hullGeom, mat);
  hullMesh.castShadow = castShadow;
  hullMesh.receiveShadow = castShadow;
  group.add(hullMesh);

  const pod = new THREE.Group();
  pod.position.set(0, 2.0, 0);
  pod.rotation.x = -Math.PI / 5;
  const podMesh = new THREE.Mesh(podGeom, mat);
  podMesh.castShadow = castShadow;
  podMesh.receiveShadow = false;
  pod.add(podMesh);

  group.add(pod);
  group.name = 'launcher';
  return group;
}

/**
 * Original voxel SAM interceptor missile, oriented with nose pointing along +Z.
 */
export function buildInterceptorModel(): THREE.Group {
  const geom = cachedGeometry('interceptor', () => {
    const b = new VoxelBuilder();
    const body = 0xf1f5f9;
    const nose = 0x38bdf8;
    const fin = 0x0ea5e9;
    const glow = 0x7dd3fc;

    b.box(0, 0, 0, 0.38, 0.38, 1.9, body);
    b.box(0, 0, 1.15, 0.28, 0.28, 0.45, nose);
    b.box(0, 0, 1.48, 0.16, 0.16, 0.26, nose);
    b.box(0, 0, -0.78, 1.05, 0.1, 0.42, fin);
    b.box(0, 0, -0.78, 0.1, 1.05, 0.42, fin);
    b.box(0, 0, -1.08, 0.3, 0.3, 0.28, glow);
    return b.build();
  });

  const group = new THREE.Group();
  const mesh = new THREE.Mesh(geom, getSharedVoxelMaterial());
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  group.add(mesh);
  group.name = 'interceptor';
  return group;
}
