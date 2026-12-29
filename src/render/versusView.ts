import * as THREE from 'three';
import { CONFIG } from '../config';
import type { VersusSide, VersusUnit, VersusUnitKind } from '../sim/versus/types';
import {
  getVisibleProjectilesForSide,
  getVisibleUnitIdsForSide,
  type VersusWorld,
} from '../sim/versus/versusWorld';

const MAX_UNITS = CONFIG.versus.pools.maxUnits;
const MAX_PROJS = CONFIG.versus.pools.maxProjectiles;
const MAX_HP_BOXES = MAX_UNITS * 2;
const MAX_ORDER_VERTS = 256;

const KIND_SCALE: Record<VersusUnitKind, [number, number, number]> = {
  capital: [160, 48, 160],
  airport: [220, 14, 90],
  port: [64, 20, 150],
  'power-plant': [84, 34, 84],
  depot: [54, 18, 54],
  'radar-search': [24, 36, 24],
  'radar-fc': [20, 42, 20],
  'radar-mobile': [18, 18, 28],
  'sam-short': [22, 16, 22],
  'sam-long': [26, 20, 26],
  'sam-high': [30, 22, 34],
  'strike-launcher': [28, 24, 42],
  rafale: [28, 8, 36],
  awacs: [48, 12, 42],
  'dd-small': [24, 18, 92],
  'dd-medium': [28, 22, 118],
  'dd-large': [34, 26, 144],
  carrier: [64, 28, 230],
};

/**
 * Strictly 4-draw-call Versus Mode renderer (InstancedMesh pools + batched LineSegments):
 * 1. `unitMesh` — all units visible to viewerSide
 * 2. `projMesh` — all projectiles visible to viewerSide
 * 3. `hpBarMesh` — crisp camera-facing billboard HP bars
 * 4. `orderLines` — selected group move/attack/patrol lines
 */
export class VersusView {
  readonly group = new THREE.Group();
  private readonly unitBox: THREE.BoxGeometry;
  private readonly unitMat: THREE.MeshLambertMaterial;
  private readonly unitMesh: THREE.InstancedMesh;
  private readonly projMat: THREE.MeshBasicMaterial;
  private readonly projMesh: THREE.InstancedMesh;
  private readonly hpBarMesh: THREE.InstancedMesh;
  private readonly orderLines: THREE.LineSegments;
  private readonly orderPosAttr: THREE.BufferAttribute;
  private readonly orderColAttr: THREE.BufferAttribute;

  private readonly visUnitIds: number[] = [];
  private readonly visProjIdxs: number[] = [];
  private readonly dummy = new THREE.Object3D();
  private readonly col = new THREE.Color();
  private readonly camRight = new THREE.Vector3();
  private readonly camFwd = new THREE.Vector3();
  private readonly projVec = new THREE.Vector3();

  constructor() {
    this.group.name = 'versus-view';
    this.group.visible = false;

    this.unitBox = new THREE.BoxGeometry(1, 1, 1);
    this.unitMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.unitMesh = new THREE.InstancedMesh(this.unitBox, this.unitMat, MAX_UNITS);
    this.unitMesh.frustumCulled = false;
    this.unitMesh.count = 0;

    this.projMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.projMesh = new THREE.InstancedMesh(this.unitBox, this.projMat, MAX_PROJS);
    this.projMesh.frustumCulled = false;
    this.projMesh.count = 0;

    this.hpBarMesh = new THREE.InstancedMesh(this.unitBox, this.projMat, MAX_HP_BOXES);
    this.hpBarMesh.frustumCulled = false;
    this.hpBarMesh.count = 0;

    const posBuf = new Float32Array(MAX_ORDER_VERTS * 3);
    const colBuf = new Float32Array(MAX_ORDER_VERTS * 3);
    this.orderPosAttr = new THREE.BufferAttribute(posBuf, 3);
    this.orderColAttr = new THREE.BufferAttribute(colBuf, 3);
    const lineGeom = new THREE.BufferGeometry();
    lineGeom.setAttribute('position', this.orderPosAttr);
    lineGeom.setAttribute('color', this.orderColAttr);
    lineGeom.setDrawRange(0, 0);
    this.orderLines = new THREE.LineSegments(
      lineGeom,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85 }),
    );
    this.orderLines.frustumCulled = false;

    this.group.add(this.unitMesh, this.projMesh, this.hpBarMesh, this.orderLines);
  }

  private colorForUnit(u: VersusUnit, selected: boolean): number {
    if (selected) return 0xfef08a;
    if (u.owner === 'south') {
      if (u.kind === 'capital') return 0x38bdf8;
      if (u.kind === 'strike-launcher') return 0xf59e0b;
      if (u.domain === 'air') return 0x4ade80;
      if (u.domain === 'sea') return 0x0ea5e9;
      if (u.kind.startsWith('radar')) return 0x67e8f9;
      return 0x22c55e;
    }
    if (u.kind === 'capital') return 0xef4444;
    if (u.kind === 'strike-launcher') return 0xf97316;
    if (u.domain === 'air') return 0xfb7185;
    if (u.domain === 'sea') return 0xdc2626;
    if (u.kind.startsWith('radar')) return 0xfca5a5;
    return 0xb91c1c;
  }

  sync(
    world: VersusWorld,
    viewerSide: VersusSide,
    alpha: number,
    selectedIds: ReadonlySet<number>,
    camera: THREE.Camera,
  ): void {
    this.camRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    this.camFwd.set(0, 0, -1).applyQuaternion(camera.quaternion);

    getVisibleUnitIdsForSide(world, viewerSide, this.visUnitIds);
    getVisibleProjectilesForSide(world, viewerSide, this.visProjIdxs);

    let unitIdx = 0;
    let barIdx = 0;
    let lineVerts = 0;
    const posArr = this.orderPosAttr.array as Float32Array;
    const colArr = this.orderColAttr.array as Float32Array;

    for (let i = 0; i < this.visUnitIds.length && unitIdx < MAX_UNITS; i++) {
      const u = world.units.getById(this.visUnitIds[i]);
      if (!u) continue;
      const [sx, sy, sz] = KIND_SCALE[u.kind];
      const x = u.prevPos.x + (u.pos.x - u.prevPos.x) * alpha;
      const y = u.prevPos.y + (u.pos.y - u.prevPos.y) * alpha + sy * 0.5;
      const z = u.prevPos.z + (u.pos.z - u.prevPos.z) * alpha;

      this.dummy.position.set(x, y, z);
      this.dummy.rotation.set(0, u.headingRad, 0);
      this.dummy.scale.set(sx, sy, sz);
      this.dummy.updateMatrix();
      this.unitMesh.setMatrixAt(unitIdx, this.dummy.matrix);
      this.col.setHex(this.colorForUnit(u, selectedIds.has(u.id)));
      this.unitMesh.setColorAt(unitIdx, this.col);
      unitIdx++;

      // Billboard HP bars for capitals, bases, ships, and damaged/selected units
      const showBar =
        u.hp < u.maxHp ||
        u.kind === 'capital' ||
        u.domain === 'sea' ||
        selectedIds.has(u.id);
      if (showBar && barIdx + 2 <= MAX_HP_BOXES) {
        const barW = Math.max(26, Math.min(130, sx * 0.8));
        const barY = y + sy * 0.5 + 14;
        const frac = Math.max(0.05, u.hp / Math.max(1, u.maxHp));
        const fillW = barW * frac;

        this.dummy.position.set(x, barY, z);
        this.dummy.quaternion.copy(camera.quaternion);
        this.dummy.scale.set(barW + 3, 4.5, 0.5);
        this.dummy.updateMatrix();
        this.hpBarMesh.setMatrixAt(barIdx, this.dummy.matrix);
        this.col.setHex(0x0f172a);
        this.hpBarMesh.setColorAt(barIdx, this.col);
        barIdx++;

        const shift = -(barW - fillW) * 0.5;
        this.dummy.position.set(
          x + this.camRight.x * shift - this.camFwd.x * 0.9,
          barY + this.camRight.y * shift - this.camFwd.y * 0.9,
          z + this.camRight.z * shift - this.camFwd.z * 0.9,
        );
        this.dummy.quaternion.copy(camera.quaternion);
        this.dummy.scale.set(fillW, 3.2, 0.5);
        this.dummy.updateMatrix();
        this.hpBarMesh.setMatrixAt(barIdx, this.dummy.matrix);
        this.col.setHex(u.owner === 'south' ? 0x38bdf8 : 0xef4444);
        this.hpBarMesh.setColorAt(barIdx, this.col);
        barIdx++;
      }

      // Order lines for selected friendly group
      if (selectedIds.has(u.id) && u.orderKind !== 'idle' && lineVerts + 2 <= MAX_ORDER_VERTS) {
        posArr[lineVerts * 3] = x;
        posArr[lineVerts * 3 + 1] = Math.max(18, y);
        posArr[lineVerts * 3 + 2] = z;
        posArr[(lineVerts + 1) * 3] = u.orderPos.x;
        posArr[(lineVerts + 1) * 3 + 1] = Math.max(18, u.orderPos.y + 8);
        posArr[(lineVerts + 1) * 3 + 2] = u.orderPos.z;
        const isAtk = u.orderKind === 'attack-unit' || u.orderKind === 'attack-pos';
        this.col.setHex(isAtk ? 0xf97316 : 0x38bdf8);
        for (let v = 0; v < 2; v++) {
          colArr[(lineVerts + v) * 3] = this.col.r;
          colArr[(lineVerts + v) * 3 + 1] = this.col.g;
          colArr[(lineVerts + v) * 3 + 2] = this.col.b;
        }
        lineVerts += 2;
      }
    }

    let projIdx = 0;
    for (let i = 0; i < this.visProjIdxs.length && projIdx < MAX_PROJS; i++) {
      const p = world.projectiles.items[this.visProjIdxs[i]];
      if (!p || !p.active) continue;
      const px = p.prevPos.x + (p.pos.x - p.prevPos.x) * alpha;
      const py = p.prevPos.y + (p.pos.y - p.prevPos.y) * alpha;
      const pz = p.prevPos.z + (p.pos.z - p.prevPos.z) * alpha;
      const yaw = Math.atan2(p.vel.x, p.vel.z);
      const isStrike = p.kind === 'strike';
      this.dummy.position.set(px, py, pz);
      this.dummy.rotation.set(0, yaw, 0);
      this.dummy.scale.set(isStrike ? 7 : 4, isStrike ? 7 : 4, isStrike ? 30 : 16);
      this.dummy.updateMatrix();
      this.projMesh.setMatrixAt(projIdx, this.dummy.matrix);
      this.col.setHex(
        isStrike
          ? p.owner === 'south'
            ? 0xfacc15
            : 0xf43f5e
          : p.owner === 'south'
            ? 0x67e8f9
            : 0xfb923c,
      );
      this.projMesh.setColorAt(projIdx, this.col);
      projIdx++;
    }

    this.unitMesh.count = unitIdx;
    this.unitMesh.visible = unitIdx > 0;
    this.unitMesh.instanceMatrix.needsUpdate = true;
    if (this.unitMesh.instanceColor) this.unitMesh.instanceColor.needsUpdate = true;

    this.projMesh.count = projIdx;
    this.projMesh.visible = projIdx > 0;
    this.projMesh.instanceMatrix.needsUpdate = true;
    if (this.projMesh.instanceColor) this.projMesh.instanceColor.needsUpdate = true;

    this.hpBarMesh.count = barIdx;
    this.hpBarMesh.visible = barIdx > 0;
    this.hpBarMesh.instanceMatrix.needsUpdate = true;
    if (this.hpBarMesh.instanceColor) this.hpBarMesh.instanceColor.needsUpdate = true;

    this.orderPosAttr.needsUpdate = true;
    this.orderColAttr.needsUpdate = true;
    this.orderLines.geometry.setDrawRange(0, lineVerts);
    this.orderLines.visible = lineVerts > 0;
  }

  pickVisibleUnit(
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    dom: HTMLElement,
    world: VersusWorld,
    viewerSide: VersusSide,
    alpha: number,
    maxPx = 42,
  ): VersusUnit | null {
    const rect = dom.getBoundingClientRect();
    getVisibleUnitIdsForSide(world, viewerSide, this.visUnitIds);
    let best: VersusUnit | null = null;
    let bestDistSq = maxPx * maxPx;

    for (let i = 0; i < this.visUnitIds.length; i++) {
      const u = world.units.getById(this.visUnitIds[i]);
      if (!u) continue;
      const x = u.prevPos.x + (u.pos.x - u.prevPos.x) * alpha;
      const y = u.prevPos.y + (u.pos.y - u.prevPos.y) * alpha + 16;
      const z = u.prevPos.z + (u.pos.z - u.prevPos.z) * alpha;
      this.projVec.set(x, y, z).project(camera);
      if (this.projVec.z > 1) continue;
      const sx = rect.left + (this.projVec.x * 0.5 + 0.5) * rect.width;
      const sy = rect.top + (-this.projVec.y * 0.5 + 0.5) * rect.height;
      const dSq = (sx - clientX) ** 2 + (sy - clientY) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = u;
      }
    }
    return best;
  }

  dispose(): void {
    this.unitBox.dispose();
    this.unitMat.dispose();
    this.projMat.dispose();
    this.orderLines.geometry.dispose();
    (this.orderLines.material as THREE.Material).dispose();
  }
}
