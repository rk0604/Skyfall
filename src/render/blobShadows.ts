import * as THREE from 'three';
import { CONFIG } from '../config';
import { heightAt } from '../sim/terrain';
import type { SimWorld } from '../sim/world';

const MAX_BLOBS = 48;

/**
 * Cheap instanced blob shadows under all flying tracked missiles and
 * interceptors (1 draw call total, hidden automatically when zoomed out).
 */
export class BlobShadowView {
  readonly mesh: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();

  constructor() {
    const geom = new THREE.CircleGeometry(1, 12);
    geom.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x0b1215,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    });
    this.mesh = new THREE.InstancedMesh(geom, mat, MAX_BLOBS);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.count = 0;
    this.mesh.name = 'blob-shadows';
  }

  sync(world: SimWorld, alpha: number, cameraDistance: number): void {
    if (cameraDistance >= CONFIG.lod.hideBlobShadowsDist) {
      this.mesh.visible = false;
      this.mesh.count = 0;
      return;
    }

    let idx = 0;

    for (const m of world.missiles) {
      if (m.status !== 'flying' || !m.tracked || idx >= MAX_BLOBS) continue;
      const x = m.prevPos.x + (m.pos.x - m.prevPos.x) * alpha;
      const y = m.prevPos.y + (m.pos.y - m.prevPos.y) * alpha;
      const z = m.prevPos.z + (m.pos.z - m.prevPos.z) * alpha;
      const groundY = heightAt(world.terrain, x, z);
      const agl = Math.max(0, y - groundY);
      const radius = Math.max(2.6, 5.8 - agl * 0.03);

      this.dummy.position.set(x, groundY + 0.25, z);
      this.dummy.scale.set(radius, 1, radius);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(idx++, this.dummy.matrix);
    }

    for (const ic of world.interceptors) {
      if (ic.status !== 'flying' || idx >= MAX_BLOBS) continue;
      const x = ic.prevPos.x + (ic.pos.x - ic.prevPos.x) * alpha;
      const y = ic.prevPos.y + (ic.pos.y - ic.prevPos.y) * alpha;
      const z = ic.prevPos.z + (ic.pos.z - ic.prevPos.z) * alpha;
      const groundY = heightAt(world.terrain, x, z);
      const agl = Math.max(0, y - groundY);
      const radius = Math.max(1.8, 4.2 - agl * 0.025);

      this.dummy.position.set(x, groundY + 0.25, z);
      this.dummy.scale.set(radius, 1, radius);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(idx++, this.dummy.matrix);
    }

    this.mesh.count = idx;
    this.mesh.visible = idx > 0;
    if (idx > 0) this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
