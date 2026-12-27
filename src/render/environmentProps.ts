import * as THREE from 'three';
import { CONFIG } from '../config';
import { ROCK_STRIDE, TREE_STRIDE, type Terrain } from '../sim/terrain';

const CANOPY_PALETTE = [0x1f6b32, 0x2a7d3d, 0x358c44].map((c) => new THREE.Color(c));
const TRUNK_COLOR = new THREE.Color(0x5c4028);
const ROCK_COLORS = [0x78716c, 0x8a837c, 0x6b6762].map((c) => new THREE.Color(c));

export interface EnvironmentPropsGroup {
  readonly group: THREE.Group;
  updateLod(cameraDistance: number): void;
  dispose(): void;
}

/**
 * Builds instanced jungle canopy trees (trunks + 2-tier crowns) and instanced
 * mountain/coastal boulders from flat typed arrays. Automatically hides small
 * details (rocks + trunks) when zoomed out for peak Intel UHD performance.
 */
export function buildEnvironmentProps(terrain: Terrain): EnvironmentPropsGroup {
  const group = new THREE.Group();
  group.name = 'environment-props';

  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const lambert = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const dummy = new THREE.Object3D();

  let trunksMesh: THREE.InstancedMesh | null = null;
  let crownsMesh: THREE.InstancedMesh | null = null;
  let rocksMesh: THREE.InstancedMesh | null = null;

  // 1. Jungle trees from packed Float32Array (stride = TREE_STRIDE)
  const treeCount = terrain.treeCount;
  if (treeCount > 0) {
    const td = terrain.treeData;

    trunksMesh = new THREE.InstancedMesh(unitBox, lambert, treeCount);
    crownsMesh = new THREE.InstancedMesh(unitBox, lambert, treeCount * 2);

    for (let i = 0; i < treeCount; i++) {
      const o = i * TREE_STRIDE;
      const x = td[o];
      const y = td[o + 1];
      const z = td[o + 2];
      const trunkH = td[o + 3];
      const r = td[o + 4];
      const variant = td[o + 5] | 0;

      // Trunk
      dummy.position.set(x, y + trunkH * 0.5, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(2.0, trunkH, 2.0);
      dummy.updateMatrix();
      trunksMesh.setMatrixAt(i, dummy.matrix);
      trunksMesh.setColorAt(i, TRUNK_COLOR);

      const baseCol = CANOPY_PALETTE[variant % CANOPY_PALETTE.length];

      // Lower wide canopy layer
      dummy.position.set(x, y + trunkH + 2.4, z);
      dummy.scale.set(r * 2.15, 5.4, r * 2.15);
      dummy.updateMatrix();
      crownsMesh.setMatrixAt(i * 2, dummy.matrix);
      crownsMesh.setColorAt(i * 2, baseCol);

      // Upper stepped crown cap
      dummy.position.set(x, y + trunkH + 6.2, z);
      dummy.scale.set(r * 1.38, 3.8, r * 1.38);
      dummy.updateMatrix();
      crownsMesh.setMatrixAt(i * 2 + 1, dummy.matrix);
      crownsMesh.setColorAt(i * 2 + 1, baseCol);
    }

    trunksMesh.instanceMatrix.needsUpdate = true;
    if (trunksMesh.instanceColor) trunksMesh.instanceColor.needsUpdate = true;
    trunksMesh.castShadow = false;
    trunksMesh.receiveShadow = false;

    crownsMesh.instanceMatrix.needsUpdate = true;
    if (crownsMesh.instanceColor) crownsMesh.instanceColor.needsUpdate = true;
    crownsMesh.castShadow = false;
    crownsMesh.receiveShadow = false;

    group.add(trunksMesh, crownsMesh);
  }

  // 2. Mountain & beach boulders from packed Float32Array (stride = ROCK_STRIDE)
  const rockCount = terrain.rockCount;
  if (rockCount > 0) {
    const rd = terrain.rockData;
    rocksMesh = new THREE.InstancedMesh(unitBox, lambert, rockCount);
    for (let i = 0; i < rockCount; i++) {
      const o = i * ROCK_STRIDE;
      const x = rd[o];
      const y = rd[o + 1];
      const z = rd[o + 2];
      const sx = rd[o + 3];
      const sy = rd[o + 4];
      const sz = rd[o + 5];
      const rotY = rd[o + 6];

      dummy.position.set(x, y + sy * 0.4, z);
      dummy.rotation.set(0, rotY, 0);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      rocksMesh.setMatrixAt(i, dummy.matrix);
      rocksMesh.setColorAt(i, ROCK_COLORS[i % ROCK_COLORS.length]);
    }
    rocksMesh.instanceMatrix.needsUpdate = true;
    if (rocksMesh.instanceColor) rocksMesh.instanceColor.needsUpdate = true;
    rocksMesh.castShadow = false;
    rocksMesh.receiveShadow = false;
    group.add(rocksMesh);
  }

  return {
    group,
    updateLod(cameraDistance: number) {
      const showSmall = cameraDistance < CONFIG.lod.hideSmallPropsDist;
      if (rocksMesh) rocksMesh.visible = showSmall;
      if (trunksMesh) trunksMesh.visible = showSmall;
    },
    dispose() {
      unitBox.dispose();
      lambert.dispose();
    },
  };
}
