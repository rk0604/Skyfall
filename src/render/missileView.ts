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
}

const M = CONFIG.missiles;

/**
 * Renders active missiles and their exhaust trails, interpolating smoothly
 * between fixed simulation steps.
 */
export class MissileView {
  readonly group = new THREE.Group();
  private readonly visuals = new Map<number, MissileVisual>();
  private readonly lookTarget = new THREE.Vector3();

  constructor() {
    this.group.name = 'missiles';
  }

  sync(world: SimWorld, alpha: number): void {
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
      if (!visible) continue;

      this.updateVisual(vis, m, alpha);
    }

    // Remove visuals for missiles no longer in world (e.g. after resetWave).
    for (const [id, vis] of this.visuals) {
      if (!activeIds.has(id)) {
        this.group.remove(vis.mesh);
        this.group.remove(vis.trail);
        vis.trail.geometry.dispose();
        (vis.trail.material as THREE.Material).dispose();
        this.visuals.delete(id);
      }
    }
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
      opacity: 0.75,
    });
    const trail = new THREE.Line(geom, mat);
    trail.frustumCulled = false;
    trail.visible = false;

    this.group.add(mesh, trail);
    return { id, mesh, trail, trailPositions };
  }

  private updateVisual(vis: MissileVisual, m: Missile, alpha: number): void {
    const x = m.prevPos.x + (m.pos.x - m.prevPos.x) * alpha;
    const y = m.prevPos.y + (m.pos.y - m.prevPos.y) * alpha;
    const z = m.prevPos.z + (m.pos.z - m.prevPos.z) * alpha;

    vis.mesh.position.set(x, y, z);
    this.lookTarget.set(x + m.dir.x, y + m.dir.y, z + m.dir.z);
    vis.mesh.lookAt(this.lookTarget);

    // Sample trail backwards along the route from current interpolated distance.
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
