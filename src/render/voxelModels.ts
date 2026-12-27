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
