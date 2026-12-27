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

  mesh(material?: THREE.Material): THREE.Mesh {
    const mesh = new THREE.Mesh(this.build(), material ?? new THREE.MeshLambertMaterial({ vertexColors: true }));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }
}

/**
 * The city: an original cluster of blocky towers with window strips,
 * a central spire and a ring of low blocks. Origin is the city centre on the
 * ground.
 */
export function buildCityModel(): THREE.Group {
  const group = new THREE.Group();
  const rand = mulberry32(42);
  const b = new VoxelBuilder();
  const walls = [0xd9d4c7, 0xc4ccd6, 0xb8b0a2, 0xe3dccb, 0xa9b4bf];
  const roof = 0x55606b;
  const win = 0xffd77a;

  // Plaza.
  b.box(0, 0.05, 0, 11, 0.1, 11, 0x8c8f93);

  const towers: [number, number, number, number, number][] = [
    // x, z, w, d, h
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
  for (const [x, z, w, d, h] of towers) {
    const wall = walls[Math.floor(rand() * walls.length)];
    b.box(x, h / 2, z, w, h, d, wall);
    b.box(x, h + 0.1, z, w * 0.9, 0.2, d * 0.9, roof);
    // Window strips on all four faces every other storey.
    for (let y = 0.8; y < h - 0.3; y += 0.9) {
      b.box(x, y, z + d / 2 + 0.02, w * 0.7, 0.25, 0.04, win);
      b.box(x, y, z - d / 2 - 0.02, w * 0.7, 0.25, 0.04, win);
      b.box(x + w / 2 + 0.02, y, z, 0.04, 0.25, d * 0.7, win);
      b.box(x - w / 2 - 0.02, y, z, 0.04, 0.25, d * 0.7, win);
    }
  }
  // Spire on the central tower.
  b.box(0, 7.6, 0, 0.5, 1.0, 0.5, 0xc4ccd6);
  b.box(0, 8.6, 0, 0.15, 1.2, 0.15, 0x9aa3ad);
  b.box(0, 9.25, 0, 0.25, 0.25, 0.25, 0xff4a3d);

  group.add(b.mesh());
  group.name = 'city';
  return group;
}

/**
 * Original voxel cruise missile, oriented with nose pointing along +Z.
 * Built from merged boxes with vertex colours.
 */
export function buildMissileModel(): THREE.Group {
  const group = new THREE.Group();
  const b = new VoxelBuilder();
  const body = 0x3b424c;
  const nose = 0xe63946;
  const stripe = 0xf4f1de;
  const wing = 0x5c6673;
  const tip = 0xd62828;
  const glow = 0xff9f1c;

  // Main fuselage along Z (length ~3.2)
  b.box(0, 0, -0.2, 0.55, 0.55, 2.2, body);
  // White band near nose for contrast against dark hills
  b.box(0, 0, 1.0, 0.52, 0.52, 0.35, stripe);
  // Stepped voxel warhead nose (+Z)
  b.box(0, 0, 1.35, 0.44, 0.44, 0.4, nose);
  b.box(0, 0, 1.7, 0.26, 0.26, 0.35, nose);

  // Swept mid-body wings
  b.box(-0.7, 0, 0.0, 0.9, 0.14, 0.7, wing);
  b.box(0.7, 0, 0.0, 0.9, 0.14, 0.7, wing);
  b.box(-1.2, 0, -0.25, 0.35, 0.14, 0.45, tip);
  b.box(1.2, 0, -0.25, 0.35, 0.14, 0.45, tip);

  // Tail stabilisers + dorsal fin
  b.box(0, 0.45, -1.05, 0.14, 0.55, 0.55, tip);
  b.box(-0.45, 0, -1.1, 0.5, 0.12, 0.4, wing);
  b.box(0.45, 0, -1.1, 0.5, 0.12, 0.4, wing);

  // Exhaust nozzle & bright core (-Z)
  b.box(0, 0, -1.45, 0.36, 0.36, 0.3, glow);

  const mesh = b.mesh();
  group.add(mesh);
  group.name = 'missile';
  return group;
}

/**
 * Original voxel radar tower with a rotating parabolic dish child (`userData.dish`).
 * Origin is at the ground base.
 */
export function buildRadarModel(): THREE.Group {
  const group = new THREE.Group();

  // Base + tower mast
  const base = new VoxelBuilder();
  base.box(0, 0.25, 0, 2.4, 0.5, 2.4, 0x5c6670); // concrete pad
  base.box(0, 0.85, 0, 1.5, 0.7, 1.5, 0x77838f); // equipment housing
  base.box(0, 2.0, 0, 0.75, 1.8, 0.75, 0x9aa5b1); // mast
  base.box(0, 3.05, 0, 1.0, 0.35, 1.0, 0x3b444f); // rotator collar
  group.add(base.mesh());

  // Rotating dish assembly
  const dish = new THREE.Group();
  dish.position.set(0, 3.6, 0);
  const d = new VoxelBuilder();
  const metal = 0xdbe4ee;
  const dark = 0x3d4856;
  const accent = 0x38bdf8;

  // Dish backing + stepped parabolic wings
  d.box(0, 0, -0.15, 0.9, 1.1, 0.25, dark);
  d.box(0, 0, 0.05, 1.0, 1.2, 0.2, metal);
  d.box(-0.7, 0, 0.25, 0.5, 1.05, 0.2, metal);
  d.box(0.7, 0, 0.25, 0.5, 1.05, 0.2, metal);
  d.box(-1.1, 0, 0.5, 0.35, 0.85, 0.2, accent);
  d.box(1.1, 0, 0.5, 0.35, 0.85, 0.2, accent);
  // Feed horn
  d.box(0, 0, 0.55, 0.18, 0.18, 0.75, dark);
  d.box(0, 0, 0.95, 0.32, 0.32, 0.24, accent);

  dish.add(d.mesh());
  group.add(dish);
  group.userData.dish = dish;
  group.name = 'radar';
  return group;
}

/**
 * Original voxel SAM interceptor launcher battery.
 * Origin is at the ground base.
 */
export function buildLauncherModel(): THREE.Group {
  const group = new THREE.Group();
  const b = new VoxelBuilder();
  const pad = 0x5c6670;
  const hull = 0x4f6d52;
  const trim = 0x2e3b31;
  const tube = 0xf1f5f9;
  const cap = 0x4ade80;

  // Heavy base pad + armoured chassis
  b.box(0, 0.25, 0, 3.0, 0.5, 3.0, pad);
  b.box(0, 0.85, 0, 2.2, 0.7, 2.4, hull);
  b.box(0, 1.35, 0, 1.4, 0.35, 1.4, trim);
  // Bright readiness accent stripe
  b.box(0, 0.9, 1.22, 1.6, 0.22, 0.08, cap);
  group.add(b.mesh());

  // Angled quad missile pod
  const pod = new THREE.Group();
  pod.position.set(0, 2.0, 0);
  pod.rotation.x = -Math.PI / 5; // tilted skyward towards north (-Z)
  const p = new VoxelBuilder();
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
  pod.add(p.mesh());
  group.add(pod);

  group.name = 'launcher';
  return group;
}

/**
 * Original voxel SAM interceptor missile, oriented with nose pointing along +Z.
 */
export function buildInterceptorModel(): THREE.Group {
  const group = new THREE.Group();
  const b = new VoxelBuilder();
  const body = 0xf1f5f9;
  const nose = 0x38bdf8;
  const fin = 0x0ea5e9;
  const glow = 0x7dd3fc;

  // Slim white fuselage along Z
  b.box(0, 0, 0, 0.38, 0.38, 1.9, body);
  // Cyan seeker nose (+Z)
  b.box(0, 0, 1.15, 0.28, 0.28, 0.45, nose);
  b.box(0, 0, 1.48, 0.16, 0.16, 0.26, nose);
  // Cruciform tail fins (-Z)
  b.box(0, 0, -0.78, 1.05, 0.1, 0.42, fin);
  b.box(0, 0, -0.78, 0.1, 1.05, 0.42, fin);
  // Bright thruster glow (-Z)
  b.box(0, 0, -1.08, 0.3, 0.3, 0.28, glow);

  group.add(b.mesh());
  group.name = 'interceptor';
  return group;
}
