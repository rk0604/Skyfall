import * as THREE from 'three';
import { CONFIG } from '../config';
import { mulberry32 } from '../sim/rng';
import type { ExplosionKind, Interceptor, SimWorld } from '../sim/world';
import { getInterceptorGeometry, getSharedUnitMaterial } from './modelRegistry';

interface InterceptorSlot {
  readonly mesh: THREE.Mesh;
  readonly trail: THREE.Line;
  readonly trailPositions: Float32Array;
  readonly trailMat: THREE.LineBasicMaterial;
  currentModelId: string;
}

interface DebrisPreset {
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
  readonly rx: number;
  readonly ry: number;
  readonly rz: number;
  readonly scale: number;
  readonly colorIndex: number;
}

const IC = CONFIG.interceptors;
const EX = CONFIG.explosions;
const IC_POOL_SIZE = 36;
const MAX_PLUME_CUBES = IC_POOL_SIZE * 14;
const MAX_EXPLOSIONS = 32;
const MAX_DEBRIS = MAX_EXPLOSIONS * EX.particleCount;

const PALETTES: Record<ExplosionKind, THREE.Color[]> = {
  city: [0xff3b30, 0xff7b00, 0xffbe0b, 0x3a3a3a].map((c) => new THREE.Color(c)),
  intercept: [0xfff3b0, 0xff9f1c, 0xff5400, 0x38bdf8, 0x4b5563].map((c) => new THREE.Color(c)),
  dud: [0xbae6fd, 0x94a3b8].map((c) => new THREE.Color(c)),
};

const FLASH_COLORS: Record<ExplosionKind, THREE.Color> = {
  city: new THREE.Color(0xff5a1f),
  intercept: new THREE.Color(0xfff3b0),
  dud: new THREE.Color(0xbae6fd),
};

const DEBRIS_TEMPLATES: DebrisPreset[][] = Array.from({ length: 8 }, (_, variant) => {
  const rand = mulberry32((variant + 1) * 7919 + 13);
  const list: DebrisPreset[] = [];
  for (let i = 0; i < EX.particleCount; i++) {
    const theta = rand() * Math.PI * 2;
    const phi = Math.acos(2 * rand() - 1);
    const speed = 0.45 + 0.75 * rand();
    list.push({
      vx: Math.sin(phi) * Math.cos(theta) * speed,
      vy: Math.cos(phi) * speed + 0.22,
      vz: Math.sin(phi) * Math.sin(theta) * speed,
      rx: (rand() - 0.5) * 9,
      ry: (rand() - 0.5) * 9,
      rz: (rand() - 0.5) * 9,
      scale: 0.55 + 0.75 * rand(),
      colorIndex: i,
    });
  }
  return list;
});

/**
 * Pooled renderer for all interceptor variants, variant-tinted exhaust trails,
 * and 2-draw-call instanced voxel explosions.
 */
export class InterceptorView {
  readonly group = new THREE.Group();
  private readonly icPool: InterceptorSlot[] = [];
  private readonly plumeMesh: THREE.InstancedMesh;
  private readonly flashMesh: THREE.InstancedMesh;
  private readonly debrisMesh: THREE.InstancedMesh;
  private readonly lookTarget = new THREE.Vector3();
  private readonly dummy = new THREE.Object3D();
  private readonly tmpCol = new THREE.Color();
  private readonly hotCore = new THREE.Color(0xfffbeb);

  constructor() {
    this.group.name = 'interceptors';

    const defaultGeom = getInterceptorGeometry('ic-long');
    const sharedMat = getSharedUnitMaterial();

    for (let i = 0; i < IC_POOL_SIZE; i++) {
      const mesh = new THREE.Mesh(defaultGeom, sharedMat);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = false;
      mesh.visible = false;

      const trailPositions = new Float32Array(IC.trailPoints * 3);
      const trailGeom = new THREE.BufferGeometry();
      trailGeom.setAttribute('position', new THREE.BufferAttribute(trailPositions, 3));
      const trailMat = new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.9,
      });
      const trail = new THREE.Line(trailGeom, trailMat);
      trail.frustumCulled = false;
      trail.visible = false;

      this.group.add(mesh, trail);
      this.icPool.push({ mesh, trail, trailPositions, trailMat, currentModelId: 'ic-long' });
    }

    const flashGeom = new THREE.SphereGeometry(1, 10, 8);
    const flashMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.flashMesh = new THREE.InstancedMesh(flashGeom, flashMat, MAX_EXPLOSIONS);
    this.flashMesh.frustumCulled = false;
    this.flashMesh.count = 0;

    const debrisGeom = new THREE.BoxGeometry(1, 1, 1);
    const debrisMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.debrisMesh = new THREE.InstancedMesh(debrisGeom, debrisMat, MAX_DEBRIS);
    this.debrisMesh.frustumCulled = false;
    this.debrisMesh.count = 0;

    // Bold glowing voxel exhaust plume cubes trailing every flying interceptor (1 draw call).
    const plumeGeom = new THREE.BoxGeometry(1, 1, 1);
    const plumeMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.plumeMesh = new THREE.InstancedMesh(plumeGeom, plumeMat, MAX_PLUME_CUBES);
    this.plumeMesh.frustumCulled = false;
    this.plumeMesh.count = 0;

    this.group.add(this.plumeMesh, this.flashMesh, this.debrisMesh);
  }

  sync(world: SimWorld, alpha: number): void {
    this.syncInterceptors(world, alpha);
    this.syncExplosions(world);
  }

  private syncInterceptors(world: SimWorld, alpha: number): void {
    let used = 0;
    let plumeIdx = 0;

    for (const ic of world.interceptors) {
      if (ic.status !== 'flying') continue;
      if (used >= this.icPool.length) break;

      const slot = this.icPool[used++];
      slot.mesh.visible = true;
      slot.trail.visible = true;

      if (slot.currentModelId !== ic.def.modelId) {
        slot.mesh.geometry = getInterceptorGeometry(ic.def.modelId);
        slot.currentModelId = ic.def.modelId;
      }
      slot.mesh.scale.setScalar(ic.def.modelScale);
      slot.trailMat.color.setHex(ic.def.trailHeadHex);

      const x = ic.prevPos.x + (ic.pos.x - ic.prevPos.x) * alpha;
      const y = ic.prevPos.y + (ic.pos.y - ic.prevPos.y) * alpha;
      const z = ic.prevPos.z + (ic.pos.z - ic.prevPos.z) * alpha;

      slot.mesh.position.set(x, y, z);
      this.lookTarget.set(x + ic.dir.x, y + ic.dir.y, z + ic.dir.z);
      slot.mesh.lookAt(this.lookTarget);

      this.updateTrail(slot, ic, x, y, z);

      // Emit bright glowing exhaust cubes along the interceptor's wake so it stands out clearly.
      const hist = ic.history;
      const samples = Math.min(12, hist.length);
      for (let s = 0; s < samples && plumeIdx < MAX_PLUME_CUBES; s++) {
        const hi = Math.max(0, hist.length - 1 - s * 2);
        const p = s === 0 ? { x, y, z } : hist[hi];
        const frac = s / Math.max(1, samples - 1);
        const size = (2.8 - frac * 1.7) * (ic.def.modelScale / 4.8);
        this.dummy.position.set(p.x, p.y, p.z);
        this.dummy.rotation.set(frac * 2, frac * 3, 0);
        this.dummy.scale.setScalar(Math.max(0.75, size));
        this.dummy.updateMatrix();
        this.plumeMesh.setMatrixAt(plumeIdx, this.dummy.matrix);
        this.tmpCol.setHex(ic.def.trailHeadHex).lerp(this.hotCore, Math.max(0, 1 - frac * 1.6));
        this.plumeMesh.setColorAt(plumeIdx, this.tmpCol);
        plumeIdx++;
      }
    }

    for (let i = used; i < this.icPool.length; i++) {
      const slot = this.icPool[i];
      if (slot.mesh.visible) {
        slot.mesh.visible = false;
        slot.trail.visible = false;
      }
    }

    this.plumeMesh.count = plumeIdx;
    this.plumeMesh.visible = plumeIdx > 0;
    if (plumeIdx > 0) {
      this.plumeMesh.instanceMatrix.needsUpdate = true;
      if (this.plumeMesh.instanceColor) this.plumeMesh.instanceColor.needsUpdate = true;
    }
  }

  private updateTrail(slot: InterceptorSlot, ic: Interceptor, x: number, y: number, z: number): void {
    const count = IC.trailPoints;
    const hist = ic.history;
    const arr = slot.trailPositions;
    arr[0] = x;
    arr[1] = y;
    arr[2] = z;
    for (let i = 1; i < count; i++) {
      const idx = Math.max(0, hist.length - 1 - i);
      const p = hist[idx] ?? ic.pos;
      arr[i * 3] = p.x;
      arr[i * 3 + 1] = p.y;
      arr[i * 3 + 2] = p.z;
    }
    (slot.trail.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  private syncExplosions(world: SimWorld): void {
    let flashCount = 0;
    let debrisCount = 0;

    for (const ex of world.explosions) {
      const dur = ex.kind === 'city' ? EX.cityDuration : EX.duration;
      const age = world.time - ex.createdAt;
      if (age < 0 || age > dur) continue;

      const t = age / dur;
      const easeOut = 1 - (1 - t) * (1 - t);

      if (t < 0.65 && flashCount < MAX_EXPLOSIONS) {
        const maxFlash = ex.kind === 'city' ? 68.0 : ex.kind === 'intercept' ? 18.0 : 8.0;
        const flashScale = (2.4 + maxFlash * Math.min(1, t * 2.2)) * Math.max(0, 1 - t * 1.48);
        if (flashScale > 0.1) {
          this.dummy.position.set(ex.pos.x, ex.pos.y, ex.pos.z);
          this.dummy.rotation.set(0, 0, 0);
          this.dummy.scale.setScalar(flashScale);
          this.dummy.updateMatrix();
          this.flashMesh.setMatrixAt(flashCount, this.dummy.matrix);
          this.flashMesh.setColorAt(flashCount, FLASH_COLORS[ex.kind]);
          flashCount++;
        }
      }

      const template = DEBRIS_TEMPLATES[ex.id % DEBRIS_TEMPLATES.length];
      const palette = PALETTES[ex.kind];
      const count = ex.kind === 'dud' ? Math.floor(EX.particleCount / 2) : EX.particleCount;
      const speedScale = ex.kind === 'city' ? 115 : ex.kind === 'intercept' ? 42 : 16;
      const sizeMult = ex.kind === 'city' ? 7.8 : 3.2;

      for (let i = 0; i < count && debrisCount < MAX_DEBRIS; i++) {
        const p = template[i];
        this.dummy.position.set(
          ex.pos.x + p.vx * speedScale * easeOut,
          ex.pos.y + p.vy * speedScale * easeOut - 8.5 * t * t,
          ex.pos.z + p.vz * speedScale * easeOut,
        );
        this.dummy.rotation.set(p.rx * age, p.ry * age, p.rz * age);
        const s = Math.max(0.01, sizeMult * p.scale * (1 - t));
        this.dummy.scale.setScalar(s);
        this.dummy.updateMatrix();
        this.debrisMesh.setMatrixAt(debrisCount, this.dummy.matrix);
        this.debrisMesh.setColorAt(debrisCount, palette[p.colorIndex % palette.length]);
        debrisCount++;
      }
    }

    this.flashMesh.count = flashCount;
    this.flashMesh.visible = flashCount > 0;
    if (flashCount > 0) {
      this.flashMesh.instanceMatrix.needsUpdate = true;
      if (this.flashMesh.instanceColor) this.flashMesh.instanceColor.needsUpdate = true;
    }

    this.debrisMesh.count = debrisCount;
    this.debrisMesh.visible = debrisCount > 0;
    if (debrisCount > 0) {
      this.debrisMesh.instanceMatrix.needsUpdate = true;
      if (this.debrisMesh.instanceColor) this.debrisMesh.instanceColor.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const slot of this.icPool) {
      slot.trail.geometry.dispose();
      slot.trailMat.dispose();
    }
    this.plumeMesh.geometry.dispose();
    (this.plumeMesh.material as THREE.Material).dispose();
    this.flashMesh.geometry.dispose();
    (this.flashMesh.material as THREE.Material).dispose();
    this.debrisMesh.geometry.dispose();
    (this.debrisMesh.material as THREE.Material).dispose();
  }
}
