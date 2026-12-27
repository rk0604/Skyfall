import * as THREE from 'three';
import { CONFIG } from '../config';

interface SmokePuff {
  readonly mesh: THREE.Mesh;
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

/**
 * Renders rising dark voxel smoke plumes over the city as it takes hits
 * (1 plume per hit up to 4).
 */
export class CityEffectsView {
  readonly group = new THREE.Group();
  private readonly puffs: SmokePuff[] = [];
  private elapsed = 0;

  constructor() {
    this.group.name = 'city-effects';
    const geom = new THREE.BoxGeometry(1, 1, 1);
    const cx = CONFIG.city.x;
    const cz = CONFIG.city.z;
    const gy = CONFIG.terrain.cityGroundHeight;

    const puffsPerPlume = 5;
    for (let p = 0; p < PLUME_OFFSETS.length; p++) {
      const [ox, oy, oz] = PLUME_OFFSETS[p];
      for (let k = 0; k < puffsPerPlume; k++) {
        const isEmber = k === 0;
        const mat = new THREE.MeshBasicMaterial({
          color: isEmber ? 0xff6b2b : k % 2 === 0 ? 0x2f343c : 0x4b5563,
          transparent: true,
          opacity: 0.75,
        });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.visible = false;
        this.group.add(mesh);
        this.puffs.push({
          mesh,
          plumeIndex: p,
          phase: k / puffsPerPlume,
          originX: cx + ox,
          originY: gy + oy,
          originZ: cz + oz,
        });
      }
    }
  }

  update(cityHits: number, dtReal: number, paused: boolean): void {
    if (!paused) this.elapsed += dtReal * 0.48;

    for (const puff of this.puffs) {
      const active = puff.plumeIndex < cityHits;
      puff.mesh.visible = active;
      if (!active) continue;

      const t = (this.elapsed + puff.phase) % 1;
      const rise = t * 14;
      const driftX = Math.sin(t * Math.PI * 2 + puff.plumeIndex) * 1.4 + t * 2.2;
      const driftZ = Math.cos(t * Math.PI * 2 + puff.plumeIndex) * 1.0;

      puff.mesh.position.set(puff.originX + driftX, puff.originY + rise, puff.originZ + driftZ);
      const scale = 1.0 + t * 2.4;
      puff.mesh.scale.setScalar(scale);
      puff.mesh.rotation.set(t * 2, t * 3, 0);
      const mat = puff.mesh.material as THREE.MeshBasicMaterial;
      mat.opacity = (1 - t) * 0.72;
    }
  }
}
