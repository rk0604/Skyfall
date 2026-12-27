import * as THREE from 'three';
import { hash2 } from '../sim/rng';
import { heightAtCell, type Terrain } from '../sim/terrain';

/** Colour bands by height (top surface). */
const BANDS: { maxH: number; color: number }[] = [
  { maxH: 2, color: 0x7fae4e }, // lowland grass
  { maxH: 3, color: 0x6c9c42 },
  { maxH: 4, color: 0x5d8a3a },
  { maxH: 6, color: 0x7a7347 }, // scrub
  { maxH: 9, color: 0x8a7d6b }, // rock
  { maxH: 12, color: 0x9a948c },
  { maxH: 99, color: 0xeef2f5 }, // snow
];
const DIRT = new THREE.Color(0x6b5440);
const STONE = new THREE.Color(0x6e6a66);

function topColor(h: number): THREE.Color {
  for (const b of BANDS) if (h <= b.maxH) return new THREE.Color(b.color);
  return new THREE.Color(BANDS[BANDS.length - 1].color);
}

/**
 * Builds the terrain as a single InstancedMesh of unit cubes. Only cubes that
 * can be seen are emitted: the top cube of every column, plus side cubes down
 * to the lowest neighbouring column.
 */
export function buildTerrainMesh(t: Terrain): THREE.InstancedMesh {
  type Cube = { x: number; y: number; z: number; color: THREE.Color };
  const cubes: Cube[] = [];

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
      const jitter = (hash2(cx, cz, 99) - 0.5) * 0.08;
      for (let y = bottom; y < h; y++) {
        let color: THREE.Color;
        if (y === h - 1) {
          color = topColor(h);
        } else {
          color = (h - y > 3 ? STONE : DIRT).clone();
        }
        color.offsetHSL(0, 0, jitter + (hash2(cx, y, cz) - 0.5) * 0.03);
        cubes.push({ x: cx + 0.5, y: y + 0.5, z: cz + 0.5, color });
      }
    }
  }

  const geom = new THREE.BoxGeometry(1, 1, 1);
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const mesh = new THREE.InstancedMesh(geom, mat, cubes.length);
  const m = new THREE.Matrix4();
  cubes.forEach((c, i) => {
    m.makeTranslation(c.x, c.y, c.z);
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, c.color);
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = 'terrain';
  return mesh;
}
