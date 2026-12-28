import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Missile } from '../sim/missiles';
import { getReactionProgress, type SimWorld } from '../sim/world';
import { getSharedUnitMaterial, getThreatGeometry } from './modelRegistry';

interface MissileMeshSlot {
  readonly mesh: THREE.Mesh;
  currentModelId: string;
}

const M = CONFIG.missiles;
const POOL_SIZE = 42;
const MAX_DODGE_PIPS = 2;
const LOCK_RING_SEGS = 24;
const LOCK_RING_RADIUS = 13.5;
const RETICLE_RADIUS = 9.0;

// Maximum batched line segments across all 42 active missiles:
//   Trails: 42 * (trailPoints - 1) segments -> 1 draw call
//   HUD overlay lines (diamond reticle 4 + lockTrack 24 + lockRing 24 + hunterLine 1 = 53/missile) -> 1 draw call
const MAX_TRAIL_SEGS = POOL_SIZE * (M.trailPoints - 1);
const MAX_HUD_SEGS = POOL_SIZE * (4 + LOCK_RING_SEGS * 2 + 1);

// Precomputed unit-circle points for lock rings (starting at 12 o'clock clockwise)
const RING_SIN = new Float32Array(LOCK_RING_SEGS + 1);
const RING_COS = new Float32Array(LOCK_RING_SEGS + 1);
for (let i = 0; i <= LOCK_RING_SEGS; i++) {
  const a = (i / LOCK_RING_SEGS) * Math.PI * 2;
  RING_SIN[i] = Math.sin(a) * LOCK_RING_RADIUS;
  RING_COS[i] = Math.cos(a) * LOCK_RING_RADIUS;
}

// Precomputed gradient RGB tables for default vs Avangard hypersonic plasma trails
function buildGradientTable(headHex: number, midHex: number, tailHex: number): Float32Array {
  const count = M.trailPoints;
  const out = new Float32Array(count * 3);
  const head = new THREE.Color(headHex);
  const mid = new THREE.Color(midHex);
  const tail = new THREE.Color(tailHex);
  const tmp = new THREE.Color();
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    if (t < 0.35) tmp.copy(head).lerp(mid, t / 0.35);
    else tmp.copy(mid).lerp(tail, Math.min(1, (t - 0.35) / 0.65));
    out[i * 3] = tmp.r;
    out[i * 3 + 1] = tmp.g;
    out[i * 3 + 2] = tmp.b;
  }
  return out;
}

const DEFAULT_TRAIL_RGB = buildGradientTable(0xffb703, 0xe5e5e5, 0xcbd5e1);
const PLASMA_TRAIL_RGB = buildGradientTable(0xffffff, 0x38bdf8, 0xf43f5e);

/**
 * High-performance pooled renderer for up to 42 tracked threats (Milestone 9A):
 * - All contrails (including Avangard plasma trails) batched into 1 `LineSegments` draw call
 * - All reticles, 8A countdown rings, and 8D hunter target-lock lines batched into 1 `LineSegments` draw call
 * - All 6C dodge pips batched into 1 `InstancedMesh` draw call
 * - Zero per-frame allocations!
 */
export class MissileView {
  readonly group = new THREE.Group();
  private readonly pool: MissileMeshSlot[] = [];

  private readonly trailPositions = new Float32Array(MAX_TRAIL_SEGS * 6);
  private readonly trailColors = new Float32Array(MAX_TRAIL_SEGS * 6);
  private readonly trailGeom: THREE.BufferGeometry;
  private readonly trailMat: THREE.LineBasicMaterial;
  private readonly trailLines: THREE.LineSegments;

  private readonly hudPositions = new Float32Array(MAX_HUD_SEGS * 6);
  private readonly hudColors = new Float32Array(MAX_HUD_SEGS * 6);
  private readonly hudGeom: THREE.BufferGeometry;
  private readonly hudMat: THREE.LineBasicMaterial;
  private readonly hudLines: THREE.LineSegments;

  private readonly dodgePipGeom: THREE.BufferGeometry;
  private readonly dodgePipMat: THREE.MeshBasicMaterial;
  private readonly dodgePipMesh: THREE.InstancedMesh;

  private readonly lookTarget = new THREE.Vector3();
  private readonly proj = new THREE.Vector3();
  private readonly camRight = new THREE.Vector3();
  private readonly camUp = new THREE.Vector3();
  private readonly dummy = new THREE.Object3D();
  private readonly tmpCol = new THREE.Color();

  constructor() {
    this.group.name = 'missiles';

    const defaultGeom = getThreatGeometry('threat-cruise');
    const sharedMat = getSharedUnitMaterial();

    for (let i = 0; i < POOL_SIZE; i++) {
      const mesh = new THREE.Mesh(defaultGeom, sharedMat);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.group.add(mesh);
      this.pool.push({ mesh, currentModelId: 'threat-cruise' });
    }

    // 1. Single batched LineSegments for ALL missile trails (1 draw call)
    this.trailGeom = new THREE.BufferGeometry();
    this.trailGeom.setAttribute('position', new THREE.BufferAttribute(this.trailPositions, 3));
    this.trailGeom.setAttribute('color', new THREE.BufferAttribute(this.trailColors, 3));
    this.trailGeom.setDrawRange(0, 0);
    this.trailMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.88,
    });
    this.trailLines = new THREE.LineSegments(this.trailGeom, this.trailMat);
    this.trailLines.frustumCulled = false;
    this.group.add(this.trailLines);

    // 2. Single batched LineSegments for ALL reticles, countdown rings & hunter target lines (1 draw call)
    this.hudGeom = new THREE.BufferGeometry();
    this.hudGeom.setAttribute('position', new THREE.BufferAttribute(this.hudPositions, 3));
    this.hudGeom.setAttribute('color', new THREE.BufferAttribute(this.hudColors, 3));
    this.hudGeom.setDrawRange(0, 0);
    this.hudMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      depthTest: false,
    });
    this.hudLines = new THREE.LineSegments(this.hudGeom, this.hudMat);
    this.hudLines.frustumCulled = false;
    this.hudLines.renderOrder = 20;
    this.group.add(this.hudLines);

    // 3. Single InstancedMesh for ALL evasive dodge pips (1 draw call)
    this.dodgePipGeom = new THREE.OctahedronGeometry(2.0, 0);
    this.dodgePipMat = new THREE.MeshBasicMaterial({
      color: 0xfacc15,
      depthTest: false,
    });
    this.dodgePipMesh = new THREE.InstancedMesh(
      this.dodgePipGeom,
      this.dodgePipMat,
      POOL_SIZE * MAX_DODGE_PIPS,
    );
    this.dodgePipMesh.frustumCulled = false;
    this.dodgePipMesh.renderOrder = 21;
    this.dodgePipMesh.count = 0;
    this.group.add(this.dodgePipMesh);
  }

  sync(
    world: SimWorld,
    alpha: number,
    camera: THREE.Camera,
    cameraDistance: number,
    hoveredMissileId: number | null,
  ): void {
    this.camRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    this.camUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
    const rxX = this.camRight.x;
    const rxY = this.camRight.y;
    const rxZ = this.camRight.z;
    const upX = this.camUp.x;
    const upY = this.camUp.y;
    const upZ = this.camUp.z;
    const zoomScale = Math.max(0.85, cameraDistance / 420);

    let used = 0;
    let trailVerts = 0;
    let hudVerts = 0;
    let pipIdx = 0;

    const pushHudSeg = (
      ax: number, ay: number, az: number,
      bx: number, by: number, bz: number,
      r: number, g: number, b: number,
    ) => {
      if (hudVerts + 2 > MAX_HUD_SEGS * 2) return;
      const o = hudVerts * 3;
      this.hudPositions[o] = ax;
      this.hudPositions[o + 1] = ay;
      this.hudPositions[o + 2] = az;
      this.hudPositions[o + 3] = bx;
      this.hudPositions[o + 4] = by;
      this.hudPositions[o + 5] = bz;
      this.hudColors[o] = r;
      this.hudColors[o + 1] = g;
      this.hudColors[o + 2] = b;
      this.hudColors[o + 3] = r;
      this.hudColors[o + 4] = g;
      this.hudColors[o + 5] = b;
      hudVerts += 2;
    };

    for (const m of world.missiles) {
      if (m.status !== 'flying' || !m.tracked) continue;
      if (used >= this.pool.length) break;

      const slot = this.pool[used++];
      slot.mesh.visible = true;
      if (slot.currentModelId !== m.def.modelId) {
        slot.mesh.geometry = getThreatGeometry(m.def.modelId);
        slot.currentModelId = m.def.modelId;
      }
      slot.mesh.scale.setScalar(m.def.modelScale);

      const x = m.prevPos.x + (m.pos.x - m.prevPos.x) * alpha;
      const y = m.prevPos.y + (m.pos.y - m.prevPos.y) * alpha;
      const z = m.prevPos.z + (m.pos.z - m.prevPos.z) * alpha;

      slot.mesh.position.set(x, y, z);
      this.lookTarget.set(x + m.dir.x, y + m.dir.y, z + m.dir.z);
      slot.mesh.lookAt(this.lookTarget);

      // 1. Batched trail segments
      const hist = m.history;
      const rgb = m.def.isHypersonic ? PLASMA_TRAIL_RGB : DEFAULT_TRAIL_RGB;
      const maxPts = Math.min(M.trailPoints, hist.length + 1);
      let px = x;
      let py = y;
      let pz = z;
      for (let i = 1; i < maxPts; i++) {
        if (trailVerts + 2 > MAX_TRAIL_SEGS * 2) break;
        const hIdx = Math.max(0, hist.length - 1 - i);
        const p = hist[hIdx] ?? m.pos;
        const o = trailVerts * 3;
        this.trailPositions[o] = px;
        this.trailPositions[o + 1] = py;
        this.trailPositions[o + 2] = pz;
        this.trailPositions[o + 3] = p.x;
        this.trailPositions[o + 4] = p.y;
        this.trailPositions[o + 5] = p.z;
        const c0 = (i - 1) * 3;
        const c1 = i * 3;
        this.trailColors[o] = rgb[c0];
        this.trailColors[o + 1] = rgb[c0 + 1];
        this.trailColors[o + 2] = rgb[c0 + 2];
        this.trailColors[o + 3] = rgb[c1];
        this.trailColors[o + 4] = rgb[c1 + 1];
        this.trailColors[o + 5] = rgb[c1 + 2];
        trailVerts += 2;
        px = p.x;
        py = p.y;
        pz = p.z;
      }

      // 2. Batched diamond reticle + 8A reaction countdown ring
      const hovered = m.id === hoveredMissileId;
      const rx = getReactionProgress(m, world.selectedInterceptor);
      const locking = !rx.ready && !m.revealedDecoy;
      const hyperBoost = m.def.isHypersonic ? 1.22 + Math.sin(world.time * 14) * 0.12 : 1.0;
      const retScale = zoomScale * hyperBoost * (hovered ? 1.45 : m.revealedDecoy ? 0.85 : 1.0);
      const rSize = RETICLE_RADIUS * retScale;

      const baseHex = m.revealedDecoy
        ? 0x9ca3af
        : m.def.isHypersonic
          ? Math.sin(world.time * 12) > 0
            ? 0x38bdf8
            : 0xf43f5e
          : locking
            ? 0xfbbf24
            : m.def.maxDodges > 0
              ? 0xf97316
              : 0xff4d4f;
      this.tmpCol.setHex(hovered ? (locking ? 0xfde047 : 0xffe066) : baseHex);

      // 4 diamond corners in billboard plane
      const topX = x + upX * rSize;
      const topY = y + upY * rSize;
      const topZ = z + upZ * rSize;
      const rightX = x + rxX * rSize;
      const rightY = y + rxY * rSize;
      const rightZ = z + rxZ * rSize;
      const botX = x - upX * rSize;
      const botY = y - upY * rSize;
      const botZ = z - upZ * rSize;
      const leftX = x - rxX * rSize;
      const leftY = y - rxY * rSize;
      const leftZ = z - rxZ * rSize;

      pushHudSeg(topX, topY, topZ, rightX, rightY, rightZ, this.tmpCol.r, this.tmpCol.g, this.tmpCol.b);
      pushHudSeg(rightX, rightY, rightZ, botX, botY, botZ, this.tmpCol.r, this.tmpCol.g, this.tmpCol.b);
      pushHudSeg(botX, botY, botZ, leftX, leftY, leftZ, this.tmpCol.r, this.tmpCol.g, this.tmpCol.b);
      pushHudSeg(leftX, leftY, leftZ, topX, topY, topZ, this.tmpCol.r, this.tmpCol.g, this.tmpCol.b);

      if (locking) {
        const ringScale = zoomScale * (hovered ? 1.2 : 1.0);
        const remFrac = Math.max(0, Math.min(1, 1 - rx.fraction));
        const activeSegs = Math.max(1, Math.ceil(remFrac * LOCK_RING_SEGS));
        this.tmpCol.setHex(world.selectedInterceptor === 'high' ? 0xe879f9 : 0xfbbf24);
        const lr = this.tmpCol.r;
        const lg = this.tmpCol.g;
        const lb = this.tmpCol.b;

        for (let s = 0; s < activeSegs; s++) {
          const sx0 = RING_SIN[s] * ringScale;
          const cy0 = RING_COS[s] * ringScale;
          const sx1 = RING_SIN[s + 1] * ringScale;
          const cy1 = RING_COS[s + 1] * ringScale;
          pushHudSeg(
            x + rxX * sx0 + upX * cy0,
            y + rxY * sx0 + upY * cy0,
            z + rxZ * sx0 + upZ * cy0,
            x + rxX * sx1 + upX * cy1,
            y + rxY * sx1 + upY * cy1,
            z + rxZ * sx1 + upZ * cy1,
            lr,
            lg,
            lb,
          );
        }
      }

      // 3. 8D: Hunter target-lock line to aimed radar/launcher
      if (m.targetKind === 'unit' && m.targetPos) {
        pushHudSeg(x, y, z, m.targetPos.x, m.targetPos.y + 12, m.targetPos.z, 1.0, 0.23, 0.19);
      }

      // 4. Instanced dodge pips above reticle
      const showDodges = m.dodgesRevealed ? Math.min(MAX_DODGE_PIPS, m.dodgesRemaining) : 0;
      for (let k = 0; k < showDodges && pipIdx < POOL_SIZE * MAX_DODGE_PIPS; k++) {
        const spacing = 5.2 * zoomScale;
        const offsetX = (k - (showDodges - 1) * 0.5) * spacing;
        const upDist = 13.5 * zoomScale;
        this.dummy.position.set(
          x + upX * upDist + rxX * offsetX,
          y + upY * upDist + rxY * offsetX,
          z + upZ * upDist + rxZ * offsetX,
        );
        this.dummy.quaternion.copy(camera.quaternion);
        this.dummy.scale.setScalar(zoomScale);
        this.dummy.updateMatrix();
        this.dodgePipMesh.setMatrixAt(pipIdx++, this.dummy.matrix);
      }
    }

    for (let i = used; i < this.pool.length; i++) {
      if (this.pool[i].mesh.visible) this.pool[i].mesh.visible = false;
    }

    this.trailGeom.setDrawRange(0, trailVerts);
    this.trailLines.visible = trailVerts > 0;
    if (trailVerts > 0) {
      (this.trailGeom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.trailGeom.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    }

    this.hudGeom.setDrawRange(0, hudVerts);
    this.hudLines.visible = hudVerts > 0;
    if (hudVerts > 0) {
      (this.hudGeom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.hudGeom.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    }

    this.dodgePipMesh.count = pipIdx;
    this.dodgePipMesh.visible = pipIdx > 0;
    if (pipIdx > 0) {
      this.dodgePipMesh.instanceMatrix.needsUpdate = true;
    }
  }

  pickTrackedMissile(
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    dom: HTMLElement,
    world: SimWorld,
    alpha: number,
    maxPx: number = CONFIG.missiles.clickPickRadiusPx,
  ): Missile | null {
    const rect = dom.getBoundingClientRect();
    let best: Missile | null = null;
    let bestDistSq = maxPx * maxPx;

    for (const m of world.missiles) {
      if (m.status !== 'flying' || !m.tracked) continue;
      const x = m.prevPos.x + (m.pos.x - m.prevPos.x) * alpha;
      const y = m.prevPos.y + (m.pos.y - m.prevPos.y) * alpha;
      const z = m.prevPos.z + (m.pos.z - m.prevPos.z) * alpha;

      this.proj.set(x, y, z).project(camera);
      if (this.proj.z > 1) continue;

      const sx = rect.left + (this.proj.x * 0.5 + 0.5) * rect.width;
      const sy = rect.top + (-this.proj.y * 0.5 + 0.5) * rect.height;
      const dx = sx - clientX;
      const dy = sy - clientY;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = m;
      }
    }
    return best;
  }

  dispose(): void {
    this.trailGeom.dispose();
    this.trailMat.dispose();
    this.hudGeom.dispose();
    this.hudMat.dispose();
    this.dodgePipGeom.dispose();
    this.dodgePipMat.dispose();
  }
}
