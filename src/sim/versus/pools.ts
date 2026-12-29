import { CONFIG } from '../../config';
import type { VersusProjectile, VersusUnit } from './types';

function createEmptyUnit(): VersusUnit {
  return {
    active: false,
    id: -1,
    owner: 'south',
    domain: 'static',
    kind: 'capital',
    pos: { x: 0, y: 0, z: 0 },
    prevPos: { x: 0, y: 0, z: 0 },
    headingRad: 0,
    speed: 0,
    maxSpeed: 0,
    hp: 0,
    maxHp: 1,
    radius: 10,
    sensorRange: 0,
    eyeHeight: 0,
    ammo: 0,
    maxAmmo: 0,
    reloadTimer: 0,
    weaponCooldown: 0,
    orderKind: 'idle',
    orderTargetId: -1,
    orderPos: { x: 0, y: 0, z: 0 },
    detectedBySouth: false,
    detectedByNorth: false,
  };
}

function createEmptyProjectile(): VersusProjectile {
  return {
    active: false,
    id: -1,
    owner: 'south',
    sourceUnitId: -1,
    kind: 'sam',
    pos: { x: 0, y: 0, z: 0 },
    prevPos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    speed: 0,
    damage: 1,
    targetUnitId: -1,
    targetProjId: -1,
    targetPos: { x: 0, y: 0, z: 0 },
    age: 0,
    maxAge: 10,
    hitRadius: 10,
    detectedBySouth: false,
    detectedByNorth: false,
  };
}

/**
 * Fixed-capacity pooled unit storage with O(1) ID -> slot lookup (`Int32Array`).
 * Reuses unit objects and `Vec3` fields in place for zero GC churn per tick.
 */
export class UnitPool {
  readonly items: VersusUnit[];
  readonly capacity: number;
  private idToSlot: Int32Array;
  private cursor = 0;
  private nextId = 1;
  activeCount = 0;

  constructor(capacity: number = CONFIG.versus.pools.maxUnits, initialIdCap = 1024) {
    this.capacity = capacity;
    this.items = Array.from({ length: capacity }, createEmptyUnit);
    this.idToSlot = new Int32Array(initialIdCap);
    this.idToSlot.fill(-1);
  }

  private ensureIdSlot(id: number): void {
    if (id < this.idToSlot.length) return;
    let nextCap = this.idToSlot.length * 2;
    while (nextCap <= id) nextCap *= 2;
    const next = new Int32Array(nextCap);
    next.fill(-1);
    next.set(this.idToSlot);
    this.idToSlot = next;
  }

  alloc(): VersusUnit | null {
    const cap = this.capacity;
    for (let attempt = 0; attempt < cap; attempt++) {
      const slot = this.cursor;
      this.cursor = (this.cursor + 1) % cap;
      const u = this.items[slot];
      if (!u.active) {
        const id = this.nextId++;
        this.ensureIdSlot(id);
        this.idToSlot[id] = slot;
        u.active = true;
        u.id = id;
        u.speed = 0;
        u.reloadTimer = 0;
        u.weaponCooldown = 0;
        u.orderKind = 'idle';
        u.orderTargetId = -1;
        u.detectedBySouth = false;
        u.detectedByNorth = false;
        this.activeCount++;
        return u;
      }
    }
    return null;
  }

  release(u: VersusUnit): void {
    if (!u.active) return;
    if (u.id >= 0 && u.id < this.idToSlot.length) {
      this.idToSlot[u.id] = -1;
    }
    u.active = false;
    u.id = -1;
    u.orderTargetId = -1;
    this.activeCount = Math.max(0, this.activeCount - 1);
  }

  getById(id: number): VersusUnit | null {
    if (id < 0 || id >= this.idToSlot.length) return null;
    const slot = this.idToSlot[id];
    if (slot < 0) return null;
    const u = this.items[slot];
    return u.active && u.id === id ? u : null;
  }

  reset(): void {
    for (let i = 0; i < this.capacity; i++) {
      this.items[i].active = false;
      this.items[i].id = -1;
    }
    this.idToSlot.fill(-1);
    this.cursor = 0;
    this.nextId = 1;
    this.activeCount = 0;
  }
}

/**
 * Fixed-capacity pooled projectile storage (SAMs, strike missiles, shells, AAMs).
 * Reuses structs and `Vec3` fields in place for zero GC allocations per tick.
 */
export class ProjectilePool {
  readonly items: VersusProjectile[];
  readonly capacity: number;
  private cursor = 0;
  private nextId = 1;
  activeCount = 0;

  constructor(capacity: number = CONFIG.versus.pools.maxProjectiles) {
    this.capacity = capacity;
    this.items = Array.from({ length: capacity }, createEmptyProjectile);
  }

  alloc(): VersusProjectile | null {
    const cap = this.capacity;
    for (let attempt = 0; attempt < cap; attempt++) {
      const slot = this.cursor;
      this.cursor = (this.cursor + 1) % cap;
      const p = this.items[slot];
      if (!p.active) {
        p.active = true;
        p.id = this.nextId++;
        p.age = 0;
        p.targetUnitId = -1;
        p.targetProjId = -1;
        p.detectedBySouth = false;
        p.detectedByNorth = false;
        this.activeCount++;
        return p;
      }
    }
    return null;
  }

  release(p: VersusProjectile): void {
    if (!p.active) return;
    p.active = false;
    p.id = -1;
    p.targetUnitId = -1;
    p.targetProjId = -1;
    p.detectedBySouth = false;
    p.detectedByNorth = false;
    this.activeCount = Math.max(0, this.activeCount - 1);
  }

  reset(): void {
    for (let i = 0; i < this.capacity; i++) {
      this.items[i].active = false;
      this.items[i].id = -1;
    }
    this.cursor = 0;
    this.nextId = 1;
    this.activeCount = 0;
  }
}
