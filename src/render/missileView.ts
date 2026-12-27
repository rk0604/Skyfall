import * as THREE from 'three';
import { CONFIG } from '../config';
import { sampleRoute, type Missile } from '../sim/missiles';
import type { SimWorld } from '../sim/world';
import { getSharedUnitMaterial, getThreatGeometry } from './modelRegistry';

interface MissileSlot {
  readonly mesh: THREE.Mesh;
  readonly trail: THREE.Line;
  readonly trailPositions: Float32Array;
  readonly reticle: THREE.LineLoop;
  readonly reticleMat: THREE.LineBasicMaterial;
  currentModelId: string;
}

const M = CONFIG.missiles;
const POOL_SIZE = 16;

function createSharedReticleGeometry(): THREE.BufferGeometry {
  const s = 3.8;
  const pts = [
    new THREE.Vector3(0, s, 0),
    new THREE.Vector3(s, 0, 0),
    new THREE.Vector3(0, -s, 0),
    new THREE.Vector3(-s, 0, 0),
  ];
  return new THREE.BufferGeometry().setFromPoints(pts);
}

function createSharedTrailColors(): THREE.BufferAttribute {
  const count = M.trailPoints;
  const trailColors = new Float32Array(count * 3);
  const head = new THREE.Color(0xffb703);
  const tail = new THREE.Color(0xe5e5e5);
  const tmp = new THREE.Color();
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    tmp.copy(head).lerp(tail, Math.min(1, t * 1.4));
    trailColors[i * 3] = tmp.r;
    trailColors[i * 3 + 1] = tmp.g;
    trailColors[i * 3 + 2] = tmp.b;
  }
  return new THREE.BufferAttribute(trailColors, 3);
}

/**
 * Pooled renderer for tracked threats (supporting all data-driven threat
 * variants and `.vox` overrides), exhaust trails, and target/decoy reticles.
 */
export class MissileView {
  readonly group = new THREE.Group();
  private readonly pool: MissileSlot[] = [];
  private readonly reticleGeom: THREE.BufferGeometry;
  private readonly trailMat: THREE.LineBasicMaterial;
  private readonly lookTarget = new THREE.Vector3();
  private readonly proj = new THREE.Vector3();

  constructor() {
    this.group.name = 'missiles';
    this.reticleGeom = createSharedReticleGeometry();
    const sharedColors = createSharedTrailColors();
    this.trailMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.78,
    });

    const defaultGeom = getThreatGeometry('threat-cruise');
    const sharedMat = getSharedUnitMaterial();

    for (let i = 0; i < POOL_SIZE; i++) {
      const mesh = new THREE.Mesh(defaultGeom, sharedMat);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.visible = false;

      const trailPositions = new Float32Array(M.trailPoints * 3);
      const trailGeom = new THREE.BufferGeometry();
      trailGeom.setAttribute('position', new THREE.BufferAttribute(trailPositions, 3));
      trailGeom.setAttribute('color', sharedColors);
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

      this.group.add(mesh, trail, reticle);
      this.pool.push({
        mesh,
        trail,
        trailPositions,
        reticle,
        reticleMat,
        currentModelId: 'threat-cruise',
      });
    }
  }

  sync(world: SimWorld, alpha: number, camera: THREE.Camera, hoveredMissileId: number | null): void {
    let used = 0;

    for (const m of world.missiles) {
      if (m.status !== 'flying' || !m.tracked) continue;
      if (used >= this.pool.length) break;
      const slot = this.pool[used++];
      slot.mesh.visible = true;
      slot.trail.visible = true;
      slot.reticle.visible = true;
      this.updateSlot(slot, m, alpha, camera, m.id === hoveredMissileId);
    }

    for (let i = used; i < this.pool.length; i++) {
      const slot = this.pool[i];
      if (slot.mesh.visible) {
        slot.mesh.visible = false;
        slot.trail.visible = false;
        slot.reticle.visible = false;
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
    alpha: number,
    camera: THREE.Camera,
    hovered: boolean,
  ): void {
    // Swap shared geometry reference if this slot renders a different threat variant.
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

    // Reticle colour: revealed decoy turns muted amber-grey; real threats are bright red (yellow on hover).
    slot.reticle.position.set(x, y, z);
    slot.reticle.quaternion.copy(camera.quaternion);
    slot.reticle.scale.setScalar(hovered ? 1.45 : m.revealedDecoy ? 0.85 : 1.0);
    const baseHex = m.revealedDecoy ? 0x9ca3af : 0xff4d4f;
    slot.reticleMat.color.setHex(hovered ? 0xffe066 : baseHex);
    slot.reticleMat.opacity = hovered ? 1.0 : m.revealedDecoy ? 0.55 : 0.84;

    const count = M.trailPoints;
    const stepLen = 0.85;
    const stepBack = Math.max(0, m.distance - m.speed * CONFIG.sim.fixedDt * (1 - alpha));
    const arr = slot.trailPositions;
    arr[0] = x;
    arr[1] = y;
    arr[2] = z;
    for (let i = 1; i < count; i++) {
      const d = Math.max(0, stepBack - i * stepLen);
      const p = sampleRoute(m.route, d).pos;
      arr[i * 3] = p.x;
      arr[i * 3 + 1] = p.y;
      arr[i * 3 + 2] = p.z;
    }
    (slot.trail.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  dispose(): void {
    this.reticleGeom.dispose();
    this.trailMat.dispose();
    for (const slot of this.pool) {
      slot.trail.geometry.dispose();
      slot.reticleMat.dispose();
    }
  }
}
