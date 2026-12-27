import * as THREE from 'three';
import { CONFIG } from '../config';
import { mulberry32 } from '../sim/rng';
import type { ExplosionKind, Interceptor, SimExplosion, SimWorld } from '../sim/world';
import { buildInterceptorModel } from './voxelModels';

interface InterceptorVisual {
  readonly id: number;
  readonly mesh: THREE.Group;
  readonly trail: THREE.Line;
  readonly trailPositions: Float32Array;
}

interface ExplosionParticle {
  readonly mesh: THREE.Mesh;
  readonly vel: THREE.Vector3;
  readonly spin: THREE.Vector3;
  readonly baseScale: number;
}

interface ExplosionVisual {
  readonly id: number;
  readonly createdAt: number;
  readonly kind: ExplosionKind;
  readonly root: THREE.Group;
  readonly flash: THREE.Mesh;
  readonly particles: ExplosionParticle[];
}

const IC = CONFIG.interceptors;
const EX = CONFIG.explosions;
const sharedCubeGeom = new THREE.BoxGeometry(1, 1, 1);
const sharedFlashGeom = new THREE.SphereGeometry(1, 14, 10);

/**
 * Renders active SAM interceptors, their glowing cyan exhaust trails, and
 * voxel burst explosions on mid-air intercepts and city impacts.
 */
export class InterceptorView {
  readonly group = new THREE.Group();
  private readonly icVisuals = new Map<number, InterceptorVisual>();
  private readonly exVisuals = new Map<number, ExplosionVisual>();
  private readonly lookTarget = new THREE.Vector3();

  constructor() {
    this.group.name = 'interceptors';
  }

  sync(world: SimWorld, alpha: number): void {
    this.syncInterceptors(world, alpha);
    this.syncExplosions(world);
  }

  private syncInterceptors(world: SimWorld, alpha: number): void {
    const activeIds = new Set<number>();

    for (const ic of world.interceptors) {
      if (ic.status !== 'flying') continue;
      activeIds.add(ic.id);

      let vis = this.icVisuals.get(ic.id);
      if (!vis) {
        vis = this.createInterceptorVisual(ic.id);
        this.icVisuals.set(ic.id, vis);
      }

      const x = ic.prevPos.x + (ic.pos.x - ic.prevPos.x) * alpha;
      const y = ic.prevPos.y + (ic.pos.y - ic.prevPos.y) * alpha;
      const z = ic.prevPos.z + (ic.pos.z - ic.prevPos.z) * alpha;

      vis.mesh.position.set(x, y, z);
      this.lookTarget.set(x + ic.dir.x, y + ic.dir.y, z + ic.dir.z);
      vis.mesh.lookAt(this.lookTarget);

      this.updateTrail(vis, ic, x, y, z);
    }

    for (const [id, vis] of this.icVisuals) {
      if (!activeIds.has(id)) {
        this.group.remove(vis.mesh, vis.trail);
        vis.trail.geometry.dispose();
        (vis.trail.material as THREE.Material).dispose();
        this.icVisuals.delete(id);
      }
    }
  }

  private createInterceptorVisual(id: number): InterceptorVisual {
    const mesh = buildInterceptorModel();
    mesh.scale.setScalar(IC.modelScale);

    const count = IC.trailPoints;
    const trailPositions = new Float32Array(count * 3);
    const trailColors = new Float32Array(count * 3);
    const head = new THREE.Color(0x38bdf8);
    const tail = new THREE.Color(0xe0f2fe);
    const tmp = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      tmp.copy(head).lerp(tail, t);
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
      opacity: 0.9,
    });
    const trail = new THREE.Line(geom, mat);
    trail.frustumCulled = false;

    this.group.add(mesh, trail);
    return { id, mesh, trail, trailPositions };
  }

  private updateTrail(vis: InterceptorVisual, ic: Interceptor, x: number, y: number, z: number): void {
    const count = IC.trailPoints;
    const hist = ic.history;
    const arr = vis.trailPositions;
    for (let i = 0; i < count; i++) {
      if (i === 0) {
        arr[0] = x;
        arr[1] = y;
        arr[2] = z;
      } else {
        const idx = Math.max(0, hist.length - 1 - i);
        const p = hist[idx] ?? ic.pos;
        arr[i * 3] = p.x;
        arr[i * 3 + 1] = p.y;
        arr[i * 3 + 2] = p.z;
      }
    }
    const posAttr = vis.trail.geometry.getAttribute('position') as THREE.BufferAttribute;
    posAttr.needsUpdate = true;
  }

  private syncExplosions(world: SimWorld): void {
    const liveIds = new Set<number>();

    for (const ex of world.explosions) {
      const age = world.time - ex.createdAt;
      if (age < 0 || age > EX.duration) continue;
      liveIds.add(ex.id);

      let vis = this.exVisuals.get(ex.id);
      if (!vis) {
        vis = this.createExplosionVisual(ex);
        this.exVisuals.set(ex.id, vis);
      }

      const t = age / EX.duration; // 0..1
      const easeOut = 1 - (1 - t) * (1 - t);

      // Expanding, fading core flash
      const maxFlash = ex.kind === 'city' ? 5.5 : ex.kind === 'intercept' ? 4.2 : 2.0;
      const flashScale = 0.6 + maxFlash * Math.min(1, t * 2.4);
      vis.flash.scale.setScalar(flashScale);
      const flashMat = vis.flash.material as THREE.MeshBasicMaterial;
      flashMat.opacity = Math.max(0, 1 - t * 2.1);

      // Bursting voxel debris cubes
      for (const p of vis.particles) {
        p.mesh.position.set(
          p.vel.x * easeOut,
          p.vel.y * easeOut - 3.5 * t * t,
          p.vel.z * easeOut,
        );
        p.mesh.rotation.set(p.spin.x * age, p.spin.y * age, p.spin.z * age);
        const s = Math.max(0.01, p.baseScale * (1 - t));
        p.mesh.scale.setScalar(s);
      }
    }

    for (const [id, vis] of this.exVisuals) {
      if (!liveIds.has(id)) {
        this.group.remove(vis.root);
        (vis.flash.material as THREE.Material).dispose();
        for (const p of vis.particles) {
          (p.mesh.material as THREE.Material).dispose();
        }
        this.exVisuals.delete(id);
      }
    }
  }

  private createExplosionVisual(ex: SimExplosion): ExplosionVisual {
    const root = new THREE.Group();
    root.position.set(ex.pos.x, ex.pos.y, ex.pos.z);

    const flashColor = ex.kind === 'city' ? 0xff5a1f : ex.kind === 'intercept' ? 0xfff3b0 : 0xbae6fd;
    const flashMat = new THREE.MeshBasicMaterial({
      color: flashColor,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    const flash = new THREE.Mesh(sharedFlashGeom, flashMat);
    root.add(flash);

    const palette =
      ex.kind === 'city'
        ? [0xff3b30, 0xff7b00, 0xffbe0b, 0x3a3a3a]
        : ex.kind === 'intercept'
          ? [0xfff3b0, 0xff9f1c, 0xff5400, 0x38bdf8, 0x4b5563]
          : [0xbae6fd, 0x94a3b8];

    const rand = mulberry32(ex.id * 7919 + 13);
    const count = ex.kind === 'dud' ? Math.floor(EX.particleCount / 2) : EX.particleCount;
    const speedScale = ex.kind === 'city' ? 11 : ex.kind === 'intercept' ? 9.5 : 4.5;
    const particles: ExplosionParticle[] = [];

    for (let i = 0; i < count; i++) {
      // Uniform-ish random sphere direction
      const theta = rand() * Math.PI * 2;
      const phi = Math.acos(2 * rand() - 1);
      const speed = speedScale * (0.45 + 0.75 * rand());
      const vel = new THREE.Vector3(
        Math.sin(phi) * Math.cos(theta) * speed,
        Math.cos(phi) * speed + 2.0,
        Math.sin(phi) * Math.sin(theta) * speed,
      );
      const spin = new THREE.Vector3((rand() - 0.5) * 9, (rand() - 0.5) * 9, (rand() - 0.5) * 9);
      const color = palette[Math.floor(rand() * palette.length)];
      const mat = new THREE.MeshBasicMaterial({ color });
      const mesh = new THREE.Mesh(sharedCubeGeom, mat);
      const baseScale = (ex.kind === 'city' ? 1.2 : 0.95) * (0.55 + 0.75 * rand());
      root.add(mesh);
      particles.push({ mesh, vel, spin, baseScale });
    }

    this.group.add(root);
    return {
      id: ex.id,
      createdAt: ex.createdAt,
      kind: ex.kind,
      root,
      flash,
      particles,
    };
  }
}
