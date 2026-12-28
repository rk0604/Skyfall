import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Missile } from '../sim/missiles';
import { getReactionProgress, type SimWorld } from '../sim/world';
import { getSharedUnitMaterial, getThreatGeometry } from './modelRegistry';

interface MissileSlot {
  readonly mesh: THREE.Mesh;
  readonly trail: THREE.Line;
  readonly trailPositions: Float32Array;
  readonly reticle: THREE.LineLoop;
  readonly reticleMat: THREE.LineBasicMaterial;
  readonly lockTrack: THREE.LineLoop;
  readonly lockRing: THREE.Line;
  readonly lockRingGeom: THREE.BufferGeometry;
  readonly lockRingMat: THREE.LineBasicMaterial;
  readonly hunterLine: THREE.Line;
  readonly hunterLinePositions: Float32Array;
  readonly dodgePips: THREE.Mesh[];
  currentModelId: string;
  isPlasmaTrail: boolean;
}

const M = CONFIG.missiles;
const POOL_SIZE = 42;
const MAX_DODGE_PIPS = 2;
const LOCK_RING_SEGS = 28;
const LOCK_RING_RADIUS = 13.5;

function createSharedReticleGeometry(): THREE.BufferGeometry {
  const s = 9.0;
  const pts = [
    new THREE.Vector3(0, s, 0),
    new THREE.Vector3(s, 0, 0),
    new THREE.Vector3(0, -s, 0),
    new THREE.Vector3(-s, 0, 0),
  ];
  return new THREE.BufferGeometry().setFromPoints(pts);
}

/** Build a circular ring starting at 12 o'clock (+Y) and sweeping clockwise. */
function createLockRingGeometry(closedLoop: boolean): THREE.BufferGeometry {
  const pts: THREE.Vector3[] = [];
  const count = closedLoop ? LOCK_RING_SEGS : LOCK_RING_SEGS + 1;
  for (let i = 0; i < count; i++) {
    const a = (i / LOCK_RING_SEGS) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.sin(a) * LOCK_RING_RADIUS, Math.cos(a) * LOCK_RING_RADIUS, 0));
  }
  return new THREE.BufferGeometry().setFromPoints(pts);
}

function createSharedTrailColors(headHex = 0xffb703, midHex = 0xe5e5e5, tailHex = 0xe5e5e5): THREE.BufferAttribute {
  const count = M.trailPoints;
  const trailColors = new Float32Array(count * 3);
  const head = new THREE.Color(headHex);
  const mid = new THREE.Color(midHex);
  const tail = new THREE.Color(tailHex);
  const tmp = new THREE.Color();
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    if (t < 0.35) {
      tmp.copy(head).lerp(mid, t / 0.35);
    } else {
      tmp.copy(mid).lerp(tail, Math.min(1, (t - 0.35) / 0.65));
    }
    trailColors[i * 3] = tmp.r;
    trailColors[i * 3 + 1] = tmp.g;
    trailColors[i * 3 + 2] = tmp.b;
  }
  return new THREE.BufferAttribute(trailColors, 3);
}

/**
 * Pooled renderer for tracked threats (supporting all data-driven variants and
 * `.vox` overrides), accurate jink contrails, target/decoy reticles, and 3D
 * remaining-dodge pips above revealed evasive missiles.
 */
export class MissileView {
  readonly group = new THREE.Group();
  private readonly pool: MissileSlot[] = [];
  private readonly reticleGeom: THREE.BufferGeometry;
  private readonly lockTrackGeom: THREE.BufferGeometry;
  private readonly lockTrackMat: THREE.LineBasicMaterial;
  private readonly dodgePipGeom: THREE.BufferGeometry;
  private readonly dodgePipMat: THREE.MeshBasicMaterial;
  private readonly trailMat: THREE.LineBasicMaterial;
  private readonly plasmaTrailMat: THREE.LineBasicMaterial;
  private readonly hunterLineMat: THREE.LineBasicMaterial;
  private readonly defaultTrailColors: THREE.BufferAttribute;
  private readonly plasmaTrailColors: THREE.BufferAttribute;
  private readonly lookTarget = new THREE.Vector3();
  private readonly proj = new THREE.Vector3();
  private readonly camRight = new THREE.Vector3();
  private readonly camUp = new THREE.Vector3();

  constructor() {
    this.group.name = 'missiles';
    this.reticleGeom = createSharedReticleGeometry();
    this.lockTrackGeom = createLockRingGeometry(true);
    this.lockTrackMat = new THREE.LineBasicMaterial({
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.35,
      depthTest: false,
    });
    this.dodgePipGeom = new THREE.OctahedronGeometry(2.0, 0);
    this.dodgePipMat = new THREE.MeshBasicMaterial({
      color: 0xfacc15,
      depthTest: false,
    });
    this.defaultTrailColors = createSharedTrailColors(0xffb703, 0xe5e5e5, 0xcbd5e1);
    this.plasmaTrailColors = createSharedTrailColors(0xffffff, 0x38bdf8, 0xf43f5e);
    this.trailMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.78,
    });
    this.plasmaTrailMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.98,
    });
    this.hunterLineMat = new THREE.LineBasicMaterial({
      color: 0xff3b30,
      transparent: true,
      opacity: 0.78,
      depthTest: false,
    });

    const defaultGeom = getThreatGeometry('threat-cruise');
    const sharedMat = getSharedUnitMaterial();

    for (let i = 0; i < POOL_SIZE; i++) {
      const mesh = new THREE.Mesh(defaultGeom, sharedMat);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = false;
      mesh.visible = false;

      const trailPositions = new Float32Array(M.trailPoints * 3);
      const trailGeom = new THREE.BufferGeometry();
      trailGeom.setAttribute('position', new THREE.BufferAttribute(trailPositions, 3));
      trailGeom.setAttribute('color', this.defaultTrailColors);
      const trail = new THREE.Line(trailGeom, this.trailMat);
      trail.frustumCulled = false;
      trail.visible = false;

      const reticleMat = new THREE.LineBasicMaterial({
        color: 0xff4d4f,
        transparent: true,
        opacity: 0.88,
        depthTest: false,
      });
      const reticle = new THREE.LineLoop(this.reticleGeom, reticleMat);
      reticle.renderOrder = 20;
      reticle.visible = false;

      // 8A: Reaction-time countdown ring (faint full track + sweeping countdown arc)
      const lockTrack = new THREE.LineLoop(this.lockTrackGeom, this.lockTrackMat);
      lockTrack.renderOrder = 19;
      lockTrack.visible = false;

      const lockRingGeom = createLockRingGeometry(false);
      const lockRingMat = new THREE.LineBasicMaterial({
        color: 0xfbbf24,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
      });
      const lockRing = new THREE.Line(lockRingGeom, lockRingMat);
      lockRing.renderOrder = 21;
      lockRing.visible = false;

      // 8D: Target-lock line showing which radar/launcher a tracked Launcher Hunter is aiming at.
      const hunterLinePositions = new Float32Array(6);
      const hunterLineGeom = new THREE.BufferGeometry();
      hunterLineGeom.setAttribute('position', new THREE.BufferAttribute(hunterLinePositions, 3));
      const hunterLine = new THREE.Line(hunterLineGeom, this.hunterLineMat);
      hunterLine.frustumCulled = false;
      hunterLine.renderOrder = 18;
      hunterLine.visible = false;

      const dodgePips: THREE.Mesh[] = [];
      for (let k = 0; k < MAX_DODGE_PIPS; k++) {
        const pip = new THREE.Mesh(this.dodgePipGeom, this.dodgePipMat);
        pip.renderOrder = 21;
        pip.visible = false;
        this.group.add(pip);
        dodgePips.push(pip);
      }

      this.group.add(mesh, trail, reticle, lockTrack, lockRing, hunterLine);
      this.pool.push({
        mesh,
        trail,
        trailPositions,
        reticle,
        reticleMat,
        lockTrack,
        lockRing,
        lockRingGeom,
        lockRingMat,
        hunterLine,
        hunterLinePositions,
        dodgePips,
        currentModelId: 'threat-cruise',
        isPlasmaTrail: false,
      });
    }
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
    const zoomScale = Math.max(0.85, cameraDistance / 420);

    let used = 0;
    for (const m of world.missiles) {
      if (m.status !== 'flying' || !m.tracked) continue;
      if (used >= this.pool.length) break;
      const slot = this.pool[used++];
      slot.mesh.visible = true;
      slot.trail.visible = true;
      slot.reticle.visible = true;
      this.updateSlot(slot, m, world, alpha, camera, zoomScale, m.id === hoveredMissileId);
    }

    for (let i = used; i < this.pool.length; i++) {
      const slot = this.pool[i];
      if (slot.mesh.visible) {
        slot.mesh.visible = false;
        slot.trail.visible = false;
        slot.reticle.visible = false;
        slot.lockTrack.visible = false;
        slot.lockRing.visible = false;
        slot.hunterLine.visible = false;
        for (const pip of slot.dodgePips) pip.visible = false;
      }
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

  private updateSlot(
    slot: MissileSlot,
    m: Missile,
    world: SimWorld,
    alpha: number,
    camera: THREE.Camera,
    zoomScale: number,
    hovered: boolean,
  ): void {
    if (slot.currentModelId !== m.def.modelId) {
      slot.mesh.geometry = getThreatGeometry(m.def.modelId);
      slot.currentModelId = m.def.modelId;
    }
    const wantPlasma = m.def.isHypersonic;
    if (slot.isPlasmaTrail !== wantPlasma) {
      slot.isPlasmaTrail = wantPlasma;
      slot.trail.geometry.setAttribute(
        'color',
        wantPlasma ? this.plasmaTrailColors : this.defaultTrailColors,
      );
      slot.trail.material = wantPlasma ? this.plasmaTrailMat : this.trailMat;
    }
    slot.mesh.scale.setScalar(m.def.modelScale);

    const x = m.prevPos.x + (m.pos.x - m.prevPos.x) * alpha;
    const y = m.prevPos.y + (m.pos.y - m.prevPos.y) * alpha;
    const z = m.prevPos.z + (m.pos.z - m.prevPos.z) * alpha;

    slot.mesh.position.set(x, y, z);
    this.lookTarget.set(x + m.dir.x, y + m.dir.y, z + m.dir.z);
    slot.mesh.lookAt(this.lookTarget);

    // 8A: Reaction-time countdown ring for the currently selected launcher variant.
    const rx = getReactionProgress(m, world.selectedInterceptor);
    const locking = !rx.ready && !m.revealedDecoy;

    slot.reticle.position.set(x, y, z);
    slot.reticle.quaternion.copy(camera.quaternion);
    const hyperBoost = m.def.isHypersonic ? 1.22 + Math.sin(world.time * 14) * 0.12 : 1.0;
    slot.reticle.scale.setScalar(
      zoomScale * hyperBoost * (hovered ? 1.45 : m.revealedDecoy ? 0.85 : 1.0),
    );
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
    slot.reticleMat.color.setHex(hovered ? (locking ? 0xfde047 : 0xffe066) : baseHex);
    slot.reticleMat.opacity = hovered ? 1.0 : m.revealedDecoy ? 0.55 : locking ? 0.72 : 0.92;

    if (locking) {
      const remFrac = Math.max(0, Math.min(1, 1 - rx.fraction));
      const drawCount = Math.max(2, Math.ceil(remFrac * LOCK_RING_SEGS) + 1);
      const ringScale = zoomScale * (hovered ? 1.2 : 1.0);
      slot.lockTrack.visible = true;
      slot.lockTrack.position.set(x, y, z);
      slot.lockTrack.quaternion.copy(camera.quaternion);
      slot.lockTrack.scale.setScalar(ringScale);

      slot.lockRing.visible = true;
      slot.lockRing.position.set(x, y, z);
      slot.lockRing.quaternion.copy(camera.quaternion);
      slot.lockRing.scale.setScalar(ringScale);
      slot.lockRingGeom.setDrawRange(0, drawCount);
      // Purple-tinted amber for 2 s S-400 High-Alt lock, bright amber for 1 s Short/Long lock.
      slot.lockRingMat.color.setHex(
        world.selectedInterceptor === 'high' ? 0xe879f9 : 0xfbbf24,
      );
    } else {
      slot.lockTrack.visible = false;
      slot.lockRing.visible = false;
    }

    // 8D: Show target-lock line from tracked Launcher Hunter to the specific radar/launcher it is aiming at.
    if (m.targetKind === 'unit' && m.targetPos) {
      const lp = slot.hunterLinePositions;
      lp[0] = x;
      lp[1] = y;
      lp[2] = z;
      lp[3] = m.targetPos.x;
      lp[4] = m.targetPos.y + 12;
      lp[5] = m.targetPos.z;
      (slot.hunterLine.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      slot.hunterLine.visible = true;
    } else {
      slot.hunterLine.visible = false;
    }

    // Show remaining dodge pips above reticle once tracked long enough.
    const showDodges = m.dodgesRevealed ? Math.min(MAX_DODGE_PIPS, m.dodgesRemaining) : 0;
    for (let k = 0; k < MAX_DODGE_PIPS; k++) {
      const pip = slot.dodgePips[k];
      pip.visible = k < showDodges;
      if (pip.visible) {
        const spacing = 5.2 * zoomScale;
        const offsetX = (k - (showDodges - 1) * 0.5) * spacing;
        const upDist = 13.5 * zoomScale;
        pip.position.set(
          x + this.camUp.x * upDist + this.camRight.x * offsetX,
          y + this.camUp.y * upDist + this.camRight.y * offsetX,
          z + this.camUp.z * upDist + this.camRight.z * offsetX,
        );
        pip.scale.setScalar(zoomScale);
        pip.quaternion.copy(camera.quaternion);
      }
    }

    // Use recorded missile history so evasive sideways jinks show crisply in the trail.
    const count = M.trailPoints;
    const hist = m.history;
    const arr = slot.trailPositions;
    arr[0] = x;
    arr[1] = y;
    arr[2] = z;
    for (let i = 1; i < count; i++) {
      const idx = Math.max(0, hist.length - 1 - i);
      const p = hist[idx] ?? m.pos;
      arr[i * 3] = p.x;
      arr[i * 3 + 1] = p.y;
      arr[i * 3 + 2] = p.z;
    }
    (slot.trail.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  dispose(): void {
    this.reticleGeom.dispose();
    this.lockTrackGeom.dispose();
    this.lockTrackMat.dispose();
    this.dodgePipGeom.dispose();
    this.dodgePipMat.dispose();
    this.trailMat.dispose();
    this.plasmaTrailMat.dispose();
    this.hunterLineMat.dispose();
    for (const slot of this.pool) {
      slot.trail.geometry.dispose();
      slot.reticleMat.dispose();
      slot.lockRingGeom.dispose();
      slot.lockRingMat.dispose();
      slot.hunterLine.geometry.dispose();
    }
  }
}
