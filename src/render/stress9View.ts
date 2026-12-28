import * as THREE from 'three';
import type { Stress9Scenario } from '../sim/stress9';

/**
 * 9A Instanced Stress Placeholder Renderer:
 * Draws 12 enemy jets, 8 friendly jets + 1 AWACS, 3 ships + 3 moving cranes,
 * and 175 bigger-city district buildings in only 4 draw calls total!
 */
export class Stress9View {
  readonly group = new THREE.Group();
  private readonly unitBox: THREE.BoxGeometry;
  private readonly lambertMat: THREE.MeshLambertMaterial;
  private readonly enemyJetsMesh: THREE.InstancedMesh;
  private readonly friendlyAirMesh: THREE.InstancedMesh;
  private readonly portMesh: THREE.InstancedMesh;
  private readonly bigCityMesh: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private readonly col = new THREE.Color();
  private cityBuilt = false;

  constructor() {
    this.group.name = 'stress9-placeholders';
    this.group.visible = false;

    this.unitBox = new THREE.BoxGeometry(1, 1, 1);
    this.lambertMat = new THREE.MeshLambertMaterial({ color: 0xffffff });

    this.enemyJetsMesh = new THREE.InstancedMesh(this.unitBox, this.lambertMat, 16);
    this.friendlyAirMesh = new THREE.InstancedMesh(this.unitBox, this.lambertMat, 16);
    this.portMesh = new THREE.InstancedMesh(this.unitBox, this.lambertMat, 16);
    this.bigCityMesh = new THREE.InstancedMesh(this.unitBox, this.lambertMat, 220);

    for (const m of [this.enemyJetsMesh, this.friendlyAirMesh, this.portMesh, this.bigCityMesh]) {
      m.frustumCulled = false;
      m.castShadow = false;
      m.receiveShadow = false;
      m.count = 0;
      this.group.add(m);
    }
  }

  sync(stress: Stress9Scenario): void {
    this.group.visible = stress.active;
    if (!stress.active) return;

    if (!this.cityBuilt) {
      this.cityBuilt = true;
      const blocks = stress.cityBlocks;
      const n = Math.min(220, blocks.length);
      for (let i = 0; i < n; i++) {
        const b = blocks[i];
        this.dummy.position.set(b.x, b.y, b.z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(b.sx, b.sy, b.sz);
        this.dummy.updateMatrix();
        this.bigCityMesh.setMatrixAt(i, this.dummy.matrix);
        this.col.setHex(b.colorHex);
        this.bigCityMesh.setColorAt(i, this.col);
      }
      this.bigCityMesh.count = n;
      this.bigCityMesh.instanceMatrix.needsUpdate = true;
      if (this.bigCityMesh.instanceColor) this.bigCityMesh.instanceColor.needsUpdate = true;
    }

    let eIdx = 0;
    let fIdx = 0;
    let pIdx = 0;

    for (let i = 0; i < stress.activeAgents.length; i++) {
      const a = stress.activeAgents[i];
      const yaw = Math.atan2(a.dir.x, a.dir.z);
      this.dummy.position.set(a.pos.x, a.pos.y, a.pos.z);
      this.dummy.rotation.set(0, yaw, 0);

      if (a.side === 'enemy' && eIdx < 16) {
        this.dummy.scale.set(16, 4.5, 22);
        this.dummy.updateMatrix();
        this.enemyJetsMesh.setMatrixAt(eIdx, this.dummy.matrix);
        this.col.setHex(0xef4444);
        this.enemyJetsMesh.setColorAt(eIdx, this.col);
        eIdx++;
      } else if ((a.side === 'friendly' || a.side === 'awacs') && fIdx < 16) {
        const isAwacs = a.side === 'awacs';
        this.dummy.scale.set(isAwacs ? 36 : 14, isAwacs ? 8 : 4.5, isAwacs ? 38 : 18);
        this.dummy.updateMatrix();
        this.friendlyAirMesh.setMatrixAt(fIdx, this.dummy.matrix);
        this.col.setHex(isAwacs ? 0x38bdf8 : 0x4ade80);
        this.friendlyAirMesh.setColorAt(fIdx, this.col);
        fIdx++;
      } else if (a.side === 'ship' && pIdx < 16) {
        this.dummy.scale.set(22, 14, 72);
        this.dummy.updateMatrix();
        this.portMesh.setMatrixAt(pIdx, this.dummy.matrix);
        this.col.setHex(0xd97706);
        this.portMesh.setColorAt(pIdx, this.col);
        pIdx++;
      }
    }

    for (let i = 0; i < stress.cranes.length && pIdx < 16; i++) {
      const c = stress.cranes[i];
      this.dummy.position.set(c.x + Math.sin(c.phase) * 14, c.y + 18, c.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(12, 36, 16);
      this.dummy.updateMatrix();
      this.portMesh.setMatrixAt(pIdx, this.dummy.matrix);
      this.col.setHex(0xfacc15);
      this.portMesh.setColorAt(pIdx, this.col);
      pIdx++;
    }

    this.enemyJetsMesh.count = eIdx;
    this.enemyJetsMesh.instanceMatrix.needsUpdate = true;
    if (this.enemyJetsMesh.instanceColor) this.enemyJetsMesh.instanceColor.needsUpdate = true;

    this.friendlyAirMesh.count = fIdx;
    this.friendlyAirMesh.instanceMatrix.needsUpdate = true;
    if (this.friendlyAirMesh.instanceColor) this.friendlyAirMesh.instanceColor.needsUpdate = true;

    this.portMesh.count = pIdx;
    this.portMesh.instanceMatrix.needsUpdate = true;
    if (this.portMesh.instanceColor) this.portMesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.unitBox.dispose();
    this.lambertMat.dispose();
  }
}
