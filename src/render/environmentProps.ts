import * as THREE from 'three';
import type { Terrain } from '../sim/terrain';

const CANOPY_PALETTE = [0x1f6b32, 0x2a7d3d, 0x358c44].map((c) => new THREE.Color(c));
const TRUNK_COLOR = new THREE.Color(0x5c4028);
const ROCK_COLORS = [0x78716c, 0x8a837c, 0x6b6762].map((c) => new THREE.Color(c));

/**
 * Builds instanced jungle canopy trees (2 draw calls: trunks + 2-tier crowns)
 * and instanced mountain/coastal boulders (1 draw call) from deterministic
 * terrain data. Zero per-frame cost; static shadows bake once.
 */
export function buildEnvironmentProps(terrain: Terrain): THREE.Group {
  const group = new THREE.Group();
  group.name = 'environment-props';

  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const lambert = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const dummy = new THREE.Object3D();

  // 1. Jungle tree trunks (1 draw call)
  if (terrain.trees.length > 0) {
    const trunks = new THREE.InstancedMesh(unitBox, lambert, terrain.trees.length);
    for (let i = 0; i < terrain.trees.length; i++) {
      const t = terrain.trees[i];
      dummy.position.set(t.x, t.y + t.trunkHeight * 0.5, t.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(0.95, t.trunkHeight, 0.95);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      trunks.setColorAt(i, TRUNK_COLOR);
    }
    trunks.instanceMatrix.needsUpdate = true;
    if (trunks.instanceColor) trunks.instanceColor.needsUpdate = true;
    trunks.castShadow = true;
    trunks.receiveShadow = false;
    group.add(trunks);

    // 2. Jungle tree 2-tier voxel canopies (1 draw call total for all crowns)
    const crowns = new THREE.InstancedMesh(unitBox, lambert, terrain.trees.length * 2);
    for (let i = 0; i < terrain.trees.length; i++) {
      const t = terrain.trees[i];
      const baseCol = CANOPY_PALETTE[t.variant % CANOPY_PALETTE.length];
      const r = t.canopyRadius;

      // Lower wide canopy layer
      dummy.position.set(t.x, t.y + t.trunkHeight + 1.1, t.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(r * 2.1, 2.5, r * 2.1);
      dummy.updateMatrix();
      crowns.setMatrixAt(i * 2, dummy.matrix);
      crowns.setColorAt(i * 2, baseCol);

      // Upper stepped crown cap
      dummy.position.set(t.x, t.y + t.trunkHeight + 2.9, t.z);
      dummy.scale.set(r * 1.35, 1.8, r * 1.35);
      dummy.updateMatrix();
      crowns.setMatrixAt(i * 2 + 1, dummy.matrix);
      crowns.setColorAt(i * 2 + 1, baseCol);
    }
    crowns.instanceMatrix.needsUpdate = true;
    if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
    crowns.castShadow = true;
    crowns.receiveShadow = true;
    group.add(crowns);
  }

  // 3. Mountain & beach boulders (1 draw call)
  if (terrain.rocks.length > 0) {
    const rocks = new THREE.InstancedMesh(unitBox, lambert, terrain.rocks.length);
    for (let i = 0; i < terrain.rocks.length; i++) {
      const r = terrain.rocks[i];
      dummy.position.set(r.x, r.y + r.scaleY * 0.4, r.z);
      dummy.rotation.set(0, r.rotY, 0);
      dummy.scale.set(r.scaleX, r.scaleY, r.scaleZ);
      dummy.updateMatrix();
      rocks.setMatrixAt(i, dummy.matrix);
      rocks.setColorAt(i, ROCK_COLORS[i % ROCK_COLORS.length]);
    }
    rocks.instanceMatrix.needsUpdate = true;
    if (rocks.instanceColor) rocks.instanceColor.needsUpdate = true;
    rocks.castShadow = true;
    rocks.receiveShadow = true;
    group.add(rocks);
  }

  return group;
}
