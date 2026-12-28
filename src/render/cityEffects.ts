import * as THREE from 'three';
import { CONFIG } from '../config';
import type { CityDistrictState } from '../sim/world';

interface PlumeOrigin {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

const MAX_PLUMES = 4;
const PUFFS_PER_PLUME = 5;

/**
 * Renders rising dark voxel smoke plumes over damaged/ruined city districts as a
 * single InstancedMesh (1 draw call total, zero per-frame allocations).
 */
export class CityEffectsView {
  readonly group = new THREE.Group();
  private readonly mesh: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private readonly activeOrigins: PlumeOrigin[] = [];
  private elapsed = 0;
  private lastSignature = '';

  constructor() {
    this.group.name = 'city-effects';
    const total = MAX_PLUMES * PUFFS_PER_PLUME;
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

    const color = new THREE.Color();
    let idx = 0;
    for (let p = 0; p < MAX_PLUMES; p++) {
      for (let k = 0; k < PUFFS_PER_PLUME; k++) {
        const isEmber = k === 0;
        color.setHex(isEmber ? 0xff6b2b : k % 2 === 0 ? 0x2f343c : 0x4b5563);
        this.mesh.setColorAt(idx, color);
        idx++;
      }
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.group.add(this.mesh);
  }

  private rebuildOrigins(districts: readonly CityDistrictState[]): void {
    this.activeOrigins.length = 0;
    const gy = CONFIG.terrain.cityGroundHeight;
    for (let i = 0; i < districts.length; i++) {
      const d = districts[i];
      const dmg = Math.max(0, d.maxHp - d.hp);
      for (let k = 0; k < dmg && this.activeOrigins.length < MAX_PLUMES; k++) {
        const ox = k === 0 ? -12 : 16;
        const oz = k === 0 ? -8 : 14;
        const oy = d.id === 'downtown' ? 32 : 20;
        this.activeOrigins.push({ x: d.x + ox, y: gy + oy, z: d.z + oz });
      }
    }
  }

  update(districts: readonly CityDistrictState[], dtReal: number, paused: boolean): void {
    const sig = districts.map((d) => d.hp).join(',');
    if (sig !== this.lastSignature) {
      this.lastSignature = sig;
      this.rebuildOrigins(districts);
    }

    const activeCount = this.activeOrigins.length * PUFFS_PER_PLUME;
    this.mesh.count = activeCount;
    this.mesh.visible = activeCount > 0;
    if (activeCount === 0) return;

    if (!paused) this.elapsed += dtReal * 0.48;

    let idx = 0;
    for (let p = 0; p < this.activeOrigins.length; p++) {
      const origin = this.activeOrigins[p];
      for (let k = 0; k < PUFFS_PER_PLUME; k++) {
        const phase = k / PUFFS_PER_PLUME;
        const t = (this.elapsed + phase) % 1;
        const rise = t * 38;
        const driftX = Math.sin(t * Math.PI * 2 + p) * 4.2 + t * 6.0;
        const driftZ = Math.cos(t * Math.PI * 2 + p) * 3.0;

        this.dummy.position.set(origin.x + driftX, origin.y + rise, origin.z + driftZ);
        const scale = (2.8 + t * 6.2) * (1 - t * 0.45);
        this.dummy.scale.setScalar(Math.max(0.05, scale));
        this.dummy.rotation.set(t * 2, t * 3, 0);
        this.dummy.updateMatrix();
        this.mesh.setMatrixAt(idx, this.dummy.matrix);
        idx++;
      }
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
