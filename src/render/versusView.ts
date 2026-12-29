import * as THREE from 'three';
import { CONFIG } from '../config';
import type { VersusOrderKind, VersusSide, VersusUnitKind } from '../sim/versus/types';
import type { GuestMirror } from '../sim/versus/versusSync';
import {
  getVisibleProjectilesForSide,
  getVisibleUnitIdsForSide,
  type VersusWorld,
} from '../sim/versus/versusWorld';

const MAX_SUB_BOXES = 1024; // multi-part voxel silhouettes in 1 single InstancedMesh draw call!
const MAX_PROJS = CONFIG.versus.pools.maxProjectiles;
const MAX_HP_BOXES = CONFIG.versus.pools.maxUnits * 2;
const MAX_ORDER_VERTS = 256;

interface RenderUnitEntry {
  id: number;
  owner: VersusSide;
  kind: VersusUnitKind;
  x: number;
  y: number;
  z: number;
  heading: number;
  hp: number;
  maxHp: number;
  orderKind: VersusOrderKind;
  ox: number;
  oz: number;
}

/**
 * Strictly 4-draw-call Versus Mode renderer with crisp multi-part voxel silhouettes:
 * 1. `unitMesh` — multi-part voxel bases, radars, SAMs, Strike TELs, jets, AWACS, ships
 * 2. `projMesh` — visible strike missiles, SAMs, shells, AAMs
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
  private readonly qRot = new THREE.Quaternion();
  private readonly yAxis = new THREE.Vector3(0, 1, 0);
  private readonly localOff = new THREE.Vector3();
  private readonly col = new THREE.Color();
  private readonly camRight = new THREE.Vector3();
  private readonly camFwd = new THREE.Vector3();
  private readonly projVec = new THREE.Vector3();

  private boxIdx = 0;

  constructor() {
    this.group.name = 'versus-view';
    this.group.visible = false;

    this.unitBox = new THREE.BoxGeometry(1, 1, 1);
    this.unitMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.unitMesh = new THREE.InstancedMesh(this.unitBox, this.unitMat, MAX_SUB_BOXES);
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

  private pushPart(
    ux: number, uy: number, uz: number, heading: number,
    lx: number, ly: number, lz: number,
    sx: number, sy: number, sz: number,
    hex: number,
  ): void {
    if (this.boxIdx >= MAX_SUB_BOXES) return;
    this.qRot.setFromAxisAngle(this.yAxis, heading);
    this.localOff.set(lx, ly, lz).applyQuaternion(this.qRot);
    this.dummy.position.set(ux + this.localOff.x, uy + this.localOff.y, uz + this.localOff.z);
    this.dummy.quaternion.copy(this.qRot);
    this.dummy.scale.set(sx, sy, sz);
    this.dummy.updateMatrix();
    this.unitMesh.setMatrixAt(this.boxIdx, this.dummy.matrix);
    this.col.setHex(hex);
    this.unitMesh.setColorAt(this.boxIdx, this.col);
    this.boxIdx++;
  }

  private emitUnitModel(u: RenderUnitEntry, selected: boolean): number {
    const isS = u.owner === 'south';
    const accent = selected ? 0xfef08a : isS ? 0x38bdf8 : 0xef4444;
    const hull = selected ? 0xfef08a : isS ? 0x64748b : 0x3f3f46;
    const deck = isS ? 0x475569 : 0x27272a;
    const x = u.x;
    const y = u.y;
    const z = u.z;
    const h = u.heading;

    switch (u.kind) {
      case 'capital':
        // 6-part voxel skyline cluster on plaza slab
        this.pushPart(x, y, z, h, 0, 4, 0, 210, 8, 210, 0x334155);
        this.pushPart(x, y, z, h, 0, 46, 0, 44, 82, 44, accent);
        this.pushPart(x, y, z, h, -58, 30, -48, 38, 52, 38, 0x94a3b8);
        this.pushPart(x, y, z, h, 58, 28, -42, 40, 48, 34, 0x64748b);
        this.pushPart(x, y, z, h, -50, 24, 52, 34, 40, 40, 0x71717a);
        this.pushPart(x, y, z, h, 54, 34, 48, 38, 60, 38, isS ? 0x93c5fd : 0xfca5a5);
        return 90;
      case 'airport':
        // Runway + center stripe + terminal + tower
        this.pushPart(x, y, z, h, 0, 2, 0, 380, 4, 68, 0x1e293b);
        this.pushPart(x, y, z, h, 0, 4.4, 0, 330, 1, 5, 0xe2e8f0);
        this.pushPart(x, y, z, h, -45, 14, -56, 120, 24, 38, 0xcbd5e1);
        this.pushPart(x, y, z, h, 48, 28, -56, 20, 52, 20, accent);
        return 56;
      case 'port':
        // Quay slab + 2 gantry cranes + containers
        this.pushPart(x, y, z, h, 0, 5, 0, 88, 10, 210, 0x64748b);
        this.pushPart(x, y, z, h, 24, 28, -52, 28, 44, 14, 0xfacc15);
        this.pushPart(x, y, z, h, 24, 28, 52, 28, 44, 14, 0xfacc15);
        this.pushPart(x, y, z, h, -16, 15, -18, 28, 12, 54, 0xe11d48);
        this.pushPart(x, y, z, h, -16, 15, 42, 28, 12, 42, 0x0ea5e9);
        return 52;
      case 'power-plant':
        // Twin cooling towers + turbine hall
        this.pushPart(x, y, z, h, 0, 4, 0, 145, 8, 115, 0x334155);
        this.pushPart(x, y, z, h, -34, 30, -18, 34, 52, 34, 0xd6d3d1);
        this.pushPart(x, y, z, h, 34, 30, -18, 34, 52, 34, 0xd6d3d1);
        this.pushPart(x, y, z, h, 0, 18, 34, 88, 28, 32, accent);
        return 58;
      case 'depot':
        this.pushPart(x, y, z, h, 0, 10, 0, 62, 18, 44, 0x94a3b8);
        this.pushPart(x, y, z, h, -20, 14, -30, 18, 22, 18, 0xf59e0b);
        return 30;
      case 'radar-search':
      case 'radar-fc':
      case 'radar-mobile':
        this.pushPart(x, y, z, h, 0, 8, 0, 26, 14, 32, hull);
        this.pushPart(x, y, z, h, 0, 26, 0, 8, 26, 8, 0x94a3b8);
        this.pushPart(x, y, z, h, 0, 40, 0, u.kind === 'radar-fc' ? 18 : 34, 12, 6, accent);
        return 48;
      case 'strike-launcher':
        this.pushPart(x, y, z, h, 0, 8, 0, 30, 14, 52, hull);
        this.pushPart(x, y, z, h, -8, 22, -6, 10, 18, 36, 0xf59e0b);
        this.pushPart(x, y, z, h, 8, 22, -6, 10, 18, 36, accent);
        return 36;
      case 'sam-short':
      case 'sam-long':
      case 'sam-high': {
        const s = u.kind === 'sam-high' ? 1.25 : u.kind === 'sam-long' ? 1.05 : 0.85;
        this.pushPart(x, y, z, h, 0, 7 * s, 0, 24 * s, 12 * s, 38 * s, hull);
        this.pushPart(x, y, z, h, 0, 20 * s, -4 * s, 16 * s, 16 * s, 26 * s, accent);
        return 32 * s;
      }
      case 'rafale':
        // Fuselage + delta wings + tail fin
        this.pushPart(x, y, z, h, 0, 0, 0, 10, 6, 46, isS ? 0xe2e8f0 : 0x475569);
        this.pushPart(x, y, z, h, 0, -1, -6, 40, 2, 22, accent);
        this.pushPart(x, y, z, h, 0, 6, -16, 3, 12, 12, accent);
        return 18;
      case 'awacs':
        // Airliner fuselage + swept wings + elevated rotodome
        this.pushPart(x, y, z, h, 0, 0, 0, 12, 10, 64, 0xf1f5f9);
        this.pushPart(x, y, z, h, 0, -2, -2, 68, 3, 16, 0xcbd5e1);
        this.pushPart(x, y, z, h, 0, 11, -6, 26, 5, 26, accent);
        return 22;
      case 'carrier':
        // Broad deck + starboard island + faction bow stripe
        this.pushPart(x, y, z, h, 0, 9, 0, 68, 16, 248, deck);
        this.pushPart(x, y, z, h, 22, 26, -34, 16, 28, 44, hull);
        this.pushPart(x, y, z, h, 0, 18, 96, 52, 3, 20, accent);
        return 46;
      default: {
        // Small / Medium / Large Destroyers
        const s = u.kind === 'dd-large' ? 1.25 : u.kind === 'dd-medium' ? 1.0 : 0.8;
        this.pushPart(x, y, z, h, 0, 7 * s, 0, 26 * s, 14 * s, 118 * s, hull);
        this.pushPart(x, y, z, h, 0, 19 * s, -6 * s, 18 * s, 14 * s, 38 * s, deck);
        this.pushPart(x, y, z, h, 0, 16 * s, 32 * s, 10 * s, 8 * s, 16 * s, accent);
        return 32 * s;
      }
    }
  }

  private finalizeFrame(
    renderUnits: RenderUnitEntry[],
    selectedIds: ReadonlySet<number>,
    camera: THREE.Camera,
  ): void {
    this.boxIdx = 0;
    let barIdx = 0;
    let lineVerts = 0;
    const posArr = this.orderPosAttr.array as Float32Array;
    const colArr = this.orderColAttr.array as Float32Array;

    for (let i = 0; i < renderUnits.length; i++) {
      const u = renderUnits[i];
      const topH = this.emitUnitModel(u, selectedIds.has(u.id));

      const showBar =
        u.hp < u.maxHp ||
        u.kind === 'capital' ||
        u.kind === 'carrier' ||
        selectedIds.has(u.id);
      if (showBar && barIdx + 2 <= MAX_HP_BOXES) {
        const barW = u.kind === 'capital' ? 120 : u.kind === 'carrier' ? 88 : 42;
        const barY = u.y + topH + 14;
        const frac = Math.max(0.05, u.hp / Math.max(1, u.maxHp));
        const fillW = barW * frac;

        this.dummy.position.set(u.x, barY, u.z);
        this.dummy.quaternion.copy(camera.quaternion);
        this.dummy.scale.set(barW + 3, 4.5, 0.5);
        this.dummy.updateMatrix();
        this.hpBarMesh.setMatrixAt(barIdx, this.dummy.matrix);
        this.col.setHex(0x0f172a);
        this.hpBarMesh.setColorAt(barIdx, this.col);
        barIdx++;

        const shift = -(barW - fillW) * 0.5;
        this.dummy.position.set(
          u.x + this.camRight.x * shift - this.camFwd.x * 0.9,
          barY + this.camRight.y * shift - this.camFwd.y * 0.9,
          u.z + this.camRight.z * shift - this.camFwd.z * 0.9,
        );
        this.dummy.quaternion.copy(camera.quaternion);
        this.dummy.scale.set(fillW, 3.2, 0.5);
        this.dummy.updateMatrix();
        this.hpBarMesh.setMatrixAt(barIdx, this.dummy.matrix);
        this.col.setHex(u.owner === 'south' ? 0x38bdf8 : 0xef4444);
        this.hpBarMesh.setColorAt(barIdx, this.col);
        barIdx++;
      }

      if (selectedIds.has(u.id) && u.orderKind !== 'idle' && lineVerts + 2 <= MAX_ORDER_VERTS) {
        posArr[lineVerts * 3] = u.x;
        posArr[lineVerts * 3 + 1] = Math.max(18, u.y + 18);
        posArr[lineVerts * 3 + 2] = u.z;
        posArr[(lineVerts + 1) * 3] = u.ox;
        posArr[(lineVerts + 1) * 3 + 1] = 24;
        posArr[(lineVerts + 1) * 3 + 2] = u.oz;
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

    this.unitMesh.count = this.boxIdx;
    this.unitMesh.visible = this.boxIdx > 0;
    this.unitMesh.instanceMatrix.needsUpdate = true;
    if (this.unitMesh.instanceColor) this.unitMesh.instanceColor.needsUpdate = true;

    this.hpBarMesh.count = barIdx;
    this.hpBarMesh.visible = barIdx > 0;
    this.hpBarMesh.instanceMatrix.needsUpdate = true;
    if (this.hpBarMesh.instanceColor) this.hpBarMesh.instanceColor.needsUpdate = true;

    this.orderPosAttr.needsUpdate = true;
    this.orderColAttr.needsUpdate = true;
    this.orderLines.geometry.setDrawRange(0, lineVerts);
    this.orderLines.visible = lineVerts > 0;
  }

  private readonly scratchEntries: RenderUnitEntry[] = [];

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

    this.scratchEntries.length = 0;
    for (let i = 0; i < this.visUnitIds.length; i++) {
      const u = world.units.getById(this.visUnitIds[i]);
      if (!u) continue;
      this.scratchEntries.push({
        id: u.id,
        owner: u.owner,
        kind: u.kind,
        x: u.prevPos.x + (u.pos.x - u.prevPos.x) * alpha,
        y: u.prevPos.y + (u.pos.y - u.prevPos.y) * alpha,
        z: u.prevPos.z + (u.pos.z - u.prevPos.z) * alpha,
        heading: u.headingRad,
        hp: u.hp,
        maxHp: u.maxHp,
        orderKind: u.orderKind,
        ox: u.orderPos.x,
        oz: u.orderPos.z,
      });
    }
    this.finalizeFrame(this.scratchEntries, selectedIds, camera);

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
        isStrike ? (p.owner === 'south' ? 0xfacc15 : 0xf43f5e) : p.owner === 'south' ? 0x67e8f9 : 0xfb923c,
      );
      this.projMesh.setColorAt(projIdx, this.col);
      projIdx++;
    }
    this.projMesh.count = projIdx;
    this.projMesh.visible = projIdx > 0;
    this.projMesh.instanceMatrix.needsUpdate = true;
    if (this.projMesh.instanceColor) this.projMesh.instanceColor.needsUpdate = true;
  }

  /** Render smoothed GuestMirror state received from Host over 1v1 PeerJS. */
  syncFromMirror(
    mirror: GuestMirror,
    selectedIds: ReadonlySet<number>,
    camera: THREE.Camera,
  ): void {
    this.camRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    this.camFwd.set(0, 0, -1).applyQuaternion(camera.quaternion);

    this.scratchEntries.length = 0;
    for (const su of mirror.units.values()) {
      this.scratchEntries.push({
        id: su.rec.id,
        owner: su.rec.owner,
        kind: su.rec.kind,
        x: su.rx,
        y: su.ry,
        z: su.rz,
        heading: su.rHeading,
        hp: su.rec.hp,
        maxHp: su.rec.maxHp,
        orderKind: su.rec.orderKind,
        ox: su.rec.ox,
        oz: su.rec.oz,
      });
    }
    this.finalizeFrame(this.scratchEntries, selectedIds, camera);

    let projIdx = 0;
    for (const sp of mirror.projs.values()) {
      if (projIdx >= MAX_PROJS) break;
      const yaw = Math.atan2(sp.rec.vx, sp.rec.vz);
      const isStrike = sp.rec.kind === 'strike';
      this.dummy.position.set(sp.rx, sp.ry, sp.rz);
      this.dummy.rotation.set(0, yaw, 0);
      this.dummy.scale.set(isStrike ? 7 : 4, isStrike ? 7 : 4, isStrike ? 30 : 16);
      this.dummy.updateMatrix();
      this.projMesh.setMatrixAt(projIdx, this.dummy.matrix);
      this.col.setHex(
        isStrike ? (sp.rec.owner === 'south' ? 0xfacc15 : 0xf43f5e) : sp.rec.owner === 'south' ? 0x67e8f9 : 0xfb923c,
      );
      this.projMesh.setColorAt(projIdx, this.col);
      projIdx++;
    }
    this.projMesh.count = projIdx;
    this.projMesh.visible = projIdx > 0;
    this.projMesh.instanceMatrix.needsUpdate = true;
    if (this.projMesh.instanceColor) this.projMesh.instanceColor.needsUpdate = true;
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
  ): { id: number; owner: VersusSide; kind: VersusUnitKind } | null {
    const rect = dom.getBoundingClientRect();
    getVisibleUnitIdsForSide(world, viewerSide, this.visUnitIds);
    let best: { id: number; owner: VersusSide; kind: VersusUnitKind } | null = null;
    let bestDistSq = maxPx * maxPx;

    for (let i = 0; i < this.visUnitIds.length; i++) {
      const u = world.units.getById(this.visUnitIds[i]);
      if (!u) continue;
      const x = u.prevPos.x + (u.pos.x - u.prevPos.x) * alpha;
      const y = u.prevPos.y + (u.pos.y - u.prevPos.y) * alpha + 18;
      const z = u.prevPos.z + (u.pos.z - u.prevPos.z) * alpha;
      this.projVec.set(x, y, z).project(camera);
      if (this.projVec.z > 1) continue;
      const sx = rect.left + (this.projVec.x * 0.5 + 0.5) * rect.width;
      const sy = rect.top + (-this.projVec.y * 0.5 + 0.5) * rect.height;
      const dSq = (sx - clientX) ** 2 + (sy - clientY) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = { id: u.id, owner: u.owner, kind: u.kind };
      }
    }
    return best;
  }

  pickMirrorUnit(
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    dom: HTMLElement,
    mirror: GuestMirror,
    maxPx = 42,
  ): { id: number; owner: VersusSide; kind: VersusUnitKind } | null {
    const rect = dom.getBoundingClientRect();
    let best: { id: number; owner: VersusSide; kind: VersusUnitKind } | null = null;
    let bestDistSq = maxPx * maxPx;

    for (const su of mirror.units.values()) {
      this.projVec.set(su.rx, su.ry + 18, su.rz).project(camera);
      if (this.projVec.z > 1) continue;
      const sx = rect.left + (this.projVec.x * 0.5 + 0.5) * rect.width;
      const sy = rect.top + (-this.projVec.y * 0.5 + 0.5) * rect.height;
      const dSq = (sx - clientX) ** 2 + (sy - clientY) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = { id: su.rec.id, owner: su.rec.owner, kind: su.rec.kind };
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
