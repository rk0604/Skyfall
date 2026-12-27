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

function bandColor(h: number): THREE.Color {
  for (const b of BANDS) if (h <= b.maxH) return new THREE.Color(b.color);
  return new THREE.Color(BANDS[BANDS.length - 1].color);
}

/**
 * Unit box spanning y ∈ [0, 1] with vertex colours that darken the sides and
 * bottom. Combined with the per-instance colour this gives cheap voxel shading.
 */
function columnGeometry(): THREE.BoxGeometry {
  const g = new THREE.BoxGeometry(1, 1, 1);
  g.translate(0, 0.5, 0);
  const normals = g.attributes.normal;
  const colors = new Float32Array(normals.count * 3);
  for (let i = 0; i < normals.count; i++) {
    const ny = normals.getY(i);
    const shade = ny > 0.5 ? 1 : ny < -0.5 ? 0.45 : 0.72;
    colors[i * 3] = colors[i * 3 + 1] = colors[i * 3 + 2] = shade;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

/**
 * Builds the terrain as one InstancedMesh with one instance per voxel column.
 * Each instance is a unit box stretched from the lowest neighbouring column up
 * to the column's top, so the stepped voxel silhouette is kept while the
 * instance count stays at width × depth.
 */
export function buildTerrainMesh(t: Terrain): THREE.InstancedMesh {
  const count = t.width * t.depth;
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const mesh = new THREE.InstancedMesh(columnGeometry(), mat, count);
  const m = new THREE.Matrix4();
  let i = 0;
  for (let cz = 0; cz < t.depth; cz++) {
    for (let cx = 0; cx < t.width; cx++) {
      const h = heightAtCell(t, cx, cz);
      const lowestNeighbour = Math.min(
        heightAtCell(t, cx - 1, cz),
        heightAtCell(t, cx + 1, cz),
        heightAtCell(t, cx, cz - 1),
        heightAtCell(t, cx, cz + 1),
      );
      const bottom = Math.max(0, Math.min(h - 1, lowestNeighbour));
      m.makeScale(1, h - bottom, 1);
      m.setPosition(cx + 0.5, bottom, cz + 0.5);
      mesh.setMatrixAt(i, m);
      const c = bandColor(h);
      c.offsetHSL(0, 0, (hash2(cx, cz, 99) - 0.5) * 0.06);
      mesh.setColorAt(i, c);
      i++;
    }
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = 'terrain';
  return mesh;
}
