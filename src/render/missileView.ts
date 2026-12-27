import * as THREE from 'three';
import { CONFIG } from '../config';
import { sampleRoute, type Missile } from '../sim/missiles';
import type { SimWorld } from '../sim/world';
import { buildMissileModel } from './voxelModels';

interface MissileVisual {
  readonly id: number;
  readonly mesh: THREE.Group;
  readonly trail: THREE.Line;
  readonly trailPositions: Float32Array;
  readonly reticle: THREE.LineLoop;
}

const M = CONFIG.missiles;

function buildReticle(): THREE.LineLoop {
  const s = 3.8;
  const pts = [
    new THREE.Vector3(0, s, 0),
    new THREE.Vector3(s, 0, 0),
    new THREE.Vector3(0, -s, 0),
    new THREE.Vector3(-s, 0, 0),
  ];
  const geom = new THREE.BufferGeometry().setFromPoints(pts);
  const mat = new THREE.LineBasicMaterial({
    color: 0xff4d4f,
    transparent: true,
    opacity: 0.88,
    depthTest: false,
  });
  const loop = new THREE.LineLoop(geom, mat);
  loop.renderOrder = 20;
  return loop;
}

/**
 * Renders tracked missiles, their exhaust trails, and crisp target reticles.
 */
export class MissileView {
  readonly group = new THREE.Group();
  private readonly visuals = new Map<number, MissileVisual>();
  private readonly lookTarget = new THREE.Vector3();
  private readonly proj = new THREE.Vector3();

  constructor() {
    this.group.name = 'missiles';
  }

  sync(world: SimWorld, alpha: number, camera: THREE.Camera, hoveredMissileId: number | null): void {
    const activeIds = new Set<number>();

    for (const m of world.missiles) {
      activeIds.add(m.id);
      let vis = this.visuals.get(m.id);
      if (!vis) {
        vis = this.createVisual(m.id);
        this.visuals.set(m.id, vis);
      }

      const visible = m.status === 'flying' && m.tracked;
      vis.mesh.visible = visible;
      vis.trail.visible = visible;
      vis.reticle.visible = visible;
      if (!visible) continue;

      this.updateVisual(vis, m, alpha, camera, m.id === hoveredMissileId);
    }

    for (const [id, vis] of this.visuals) {
      if (!activeIds.has(id)) {
        this.group.remove(vis.mesh, vis.trail, vis.reticle);
        vis.trail.geometry.dispose();
        (vis.trail.material as THREE.Material).dispose();
        vis.reticle.geometry.dispose();
        (vis.reticle.material as THREE.Material).dispose();
        this.visuals.delete(id);
      }
    }
  }

  /**
   * Screen-space pick for a tracked missile within `maxPx` pixels of the cursor.
   * Generous hit area makes clicking fast-moving missiles on a trackpad feel good.
   */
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
      if (this.proj.z > 1) continue; // behind camera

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

  private createVisual(id: number): MissileVisual {
    const mesh = buildMissileModel();
    mesh.scale.setScalar(M.modelScale);
    mesh.visible = false;

    const count = M.trailPoints;
    const trailPositions = new Float32Array(count * 3);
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

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(trailPositions, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(trailColors, 3));
    const mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.78,
    });
    const trail = new THREE.Line(geom, mat);
    trail.frustumCulled = false;
    trail.visible = false;

    const reticle = buildReticle();
    reticle.visible = false;

    this.group.add(mesh, trail, reticle);
    return { id, mesh, trail, trailPositions, reticle };
  }

  private updateVisual(
    vis: MissileVisual,
    m: Missile,
    alpha: number,
    camera: THREE.Camera,
    hovered: boolean,
  ): void {
    const x = m.prevPos.x + (m.pos.x - m.prevPos.x) * alpha;
    const y = m.prevPos.y + (m.pos.y - m.prevPos.y) * alpha;
    const z = m.prevPos.z + (m.pos.z - m.prevPos.z) * alpha;

    vis.mesh.position.set(x, y, z);
    this.lookTarget.set(x + m.dir.x, y + m.dir.y, z + m.dir.z);
    vis.mesh.lookAt(this.lookTarget);

    // Billboarded target diamond reticle
    vis.reticle.position.set(x, y, z);
    vis.reticle.quaternion.copy(camera.quaternion);
    vis.reticle.scale.setScalar(hovered ? 1.45 : 1.0);
    const rMat = vis.reticle.material as THREE.LineBasicMaterial;
    rMat.color.setHex(hovered ? 0xffe066 : 0xff4d4f);
    rMat.opacity = hovered ? 1.0 : 0.82;

    const count = M.trailPoints;
    const stepLen = 0.85;
    const stepBack = Math.max(0, m.distance - m.speed * CONFIG.sim.fixedDt * (1 - alpha));
    const arr = vis.trailPositions;
    for (let i = 0; i < count; i++) {
      const d = Math.max(0, stepBack - i * stepLen);
      const p = i === 0 ? { x, y, z } : sampleRoute(m.route, d).pos;
      arr[i * 3] = p.x;
      arr[i * 3 + 1] = p.y;
      arr[i * 3 + 2] = p.z;
    }
    const posAttr = vis.trail.geometry.getAttribute('position') as THREE.BufferAttribute;
    posAttr.needsUpdate = true;
  }
}
