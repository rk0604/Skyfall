import * as THREE from 'three';
import { CONFIG } from '../config';

interface PuffState {
  readonly plumeIndex: number;
  readonly phase: number;
  readonly originX: number;
  readonly originY: number;
  readonly originZ: number;
}

const PLUME_OFFSETS: [number, number, number][] = [
  [-5.2, 11.5, -2.5],
  [5.0, 13.0, -3.2],
  [-3.2, 9.5, 5.2],
  [0.2, 17.5, 0.2],
];

const PUFFS_PER_PLUME = 5;

/**
 * Renders rising dark voxel smoke plumes over the city as a single InstancedMesh
 * (1 draw call total, zero per-frame allocations).
 */
export class CityEffectsView {
  readonly group = new THREE.Group();
  private readonly mesh: THREE.InstancedMesh;
  private readonly puffs: PuffState[] = [];
  private readonly dummy = new THREE.Object3D();
  private elapsed = 0;

  constructor() {
    this.group.name = 'city-effects';
    const total = PLUME_OFFSETS.length * PUFFS_PER_PLUME;
    const geom = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.mesh = new THREE.InstancedMesh(geom, mat, total);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.count = 0;

    const cx = CONFIG.city.x;
    const cz = CONFIG.city.z;
    const gy = CONFIG.terrain.cityGroundHeight;
    const color = new THREE.Color();

    let idx = 0;
    for (let p = 0; p < PLUME_OFFSETS.length; p++) {
      const [ox, oy, oz] = PLUME_OFFSETS[p];
      for (let k = 0; k < PUFFS_PER_PLUME; k++) {
        const isEmber = k === 0;
        color.setHex(isEmber ? 0xff6b2b : k % 2 === 0 ? 0x2f343c : 0x4b5563);
        this.mesh.setColorAt(idx, color);
        this.puffs.push({
          plumeIndex: p,
          phase: k / PUFFS_PER_PLUME,
          originX: cx + ox,
          originY: gy + oy,
          originZ: cz + oz,
        });
        idx++;
      }
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.group.add(this.mesh);
  }

  update(cityHits: number, dtReal: number, paused: boolean): void {
    const activePlumes = Math.min(PLUME_OFFSETS.length, cityHits);
    const activeCount = activePlumes * PUFFS_PER_PLUME;
    this.mesh.count = activeCount;
    this.mesh.visible = activeCount > 0;
    if (activeCount === 0) return;

    if (!paused) this.elapsed += dtReal * 0.48;

    for (let i = 0; i < activeCount; i++) {
      const puff = this.puffs[i];
      const t = (this.elapsed + puff.phase) % 1;
      const rise = t * 14;
      const driftX = Math.sin(t * Math.PI * 2 + puff.plumeIndex) * 1.4 + t * 2.2;
      const driftZ = Math.cos(t * Math.PI * 2 + puff.plumeIndex) * 1.0;

      this.dummy.position.set(puff.originX + driftX, puff.originY + rise, puff.originZ + driftZ);
      const scale = (1.0 + t * 2.4) * (1 - t * 0.45);
      this.dummy.scale.setScalar(Math.max(0.05, scale));
      this.dummy.rotation.set(t * 2, t * 3, 0);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
