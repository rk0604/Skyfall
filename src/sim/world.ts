import { CONFIG } from '../config';
import { sweptSphereHit } from './collision';
import { hasLineOfSight } from './los';
import { createWave, sampleRoute, type Missile } from './missiles';
import { heightAt, type Terrain } from './terrain';
import {
  addVec3,
  cloneVec3,
  distSqVec3,
  distVec3,
  dotVec3,
  normalizeVec3,
  scaleVec3,
  subVec3,
  vec3,
  type Vec3,
} from './vec3';

export type GamePhase = 'setup' | 'wave' | 'won' | 'lost';
export type UnitType = 'radar' | 'launcher';
export type InterceptorStatus = 'flying' | 'detonated' | 'expired';
export type ExplosionKind = 'intercept' | 'city' | 'dud';

export interface PlacedUnit {
  readonly id: number;
  readonly type: UnitType;
  /** Ground base position (y = terrain surface height). */
  readonly pos: Vec3;
  /** Eye / dish position for radars, or launch tube position for launchers. */
  readonly eyePos: Vec3;
  readonly range: number;
  readonly cost: number;
  ammo: number;
  readonly maxAmmo: number;
}

export interface Interceptor {
  readonly id: number;
  readonly launcherId: number;
  readonly targetMissileId: number;
  status: InterceptorStatus;
  pos: Vec3;
  prevPos: Vec3;
  dir: Vec3;
  speed: number;
  age: number;
  /** Last known position of the target missile (used if radar loses sight). */
  lastKnownPos: Vec3;
  /** True while the target missile is actively tracked by radar. */
  trackingTarget: boolean;
  /** Recent positions for rendering the exhaust trail. */
  readonly history: Vec3[];
}

export interface SimExplosion {
  readonly id: number;
  readonly pos: Vec3;
  readonly kind: ExplosionKind;
  readonly createdAt: number;
}

export interface SimWorld {
  readonly terrain: Terrain;
  phase: GamePhase;
  budget: number;
  units: PlacedUnit[];
  nextUnitId: number;
  time: number;
  paused: boolean;
  slowMo: boolean;
  /** When true, launchers automatically fire at tracked missiles entering range. */
  autoFire: boolean;
  autoFireTimer: number;
  missiles: Missile[];
  interceptors: Interceptor[];
  nextInterceptorId: number;
  interceptorsFired: number;
  explosions: SimExplosion[];
  nextExplosionId: number;
  cityHits: number;
}

export function createWorld(terrain: Terrain): SimWorld {
  return {
    terrain,
    phase: 'setup',
    budget: CONFIG.economy.startingBudget,
    units: [],
    nextUnitId: 1,
    time: 0,
    paused: false,
    slowMo: false,
    autoFire: false,
    autoFireTimer: 0,
    missiles: createWave(terrain),
    interceptors: [],
    nextInterceptorId: 1,
    interceptorsFired: 0,
    explosions: [],
    nextExplosionId: 1,
    cityHits: 0,
  };
}

export function unitCost(type: UnitType): number {
  return type === 'radar' ? CONFIG.radar.cost : CONFIG.launcher.cost;
}

export function unitRange(type: UnitType): number {
  return type === 'radar' ? CONFIG.radar.range : CONFIG.launcher.range;
}

export function cityHealth(world: SimWorld): number {
  return Math.max(0, CONFIG.city.maxHealth - world.cityHits);
}

export function canPlaceUnit(
  world: SimWorld,
  type: UnitType,
  x: number,
  z: number,
): { ok: boolean; reason?: string } {
  if (world.phase !== 'setup') return { ok: false, reason: 'Placements locked during wave' };
  if (world.budget < unitCost(type)) return { ok: false, reason: 'Not enough budget' };
  if (x < 2 || z < 2 || x > world.terrain.width - 2 || z > world.terrain.depth - 2) {
    return { ok: false, reason: 'Out of bounds' };
  }

  const cityDist = Math.hypot(x - CONFIG.city.x, z - CONFIG.city.z);
  if (cityDist < CONFIG.city.hitRadius + CONFIG.economy.cityNoBuildPadding) {
    return { ok: false, reason: 'Too close to city' };
  }

  for (const u of world.units) {
    if (Math.hypot(x - u.pos.x, z - u.pos.z) < CONFIG.economy.minUnitSpacing) {
      return { ok: false, reason: 'Too close to another unit' };
    }
  }

  return { ok: true };
}

export function placeUnit(world: SimWorld, type: UnitType, x: number, z: number): PlacedUnit | null {
  const check = canPlaceUnit(world, type, x, z);
  if (!check.ok) return null;

  const groundY = heightAt(world.terrain, x, z);
  const cost = unitCost(type);
  const range = unitRange(type);
  const eyeOffset = type === 'radar' ? CONFIG.radar.dishHeight : 3.2;
  const maxAmmo = type === 'launcher' ? CONFIG.launcher.ammoPerLauncher : 0;

  const unit: PlacedUnit = {
    id: world.nextUnitId++,
    type,
    pos: vec3(x, groundY, z),
    eyePos: vec3(x, groundY + eyeOffset, z),
    range,
    cost,
    ammo: maxAmmo,
    maxAmmo,
  };

  world.units.push(unit);
  world.budget -= cost;
  return unit;
}

export function undoLastUnit(world: SimWorld): PlacedUnit | null {
  if (world.phase !== 'setup' || world.units.length === 0) return null;
  const removed = world.units.pop()!;
  world.budget += removed.cost;
  return removed;
}

/** Start (or replay) the wave using the currently placed units. */
export function startWave(world: SimWorld): boolean {
  if (world.phase === 'wave') return false;
  world.phase = 'wave';
  world.time = 0;
  world.cityHits = 0;
  world.paused = false;
  world.autoFireTimer = 0;
  world.missiles = createWave(world.terrain);
  world.interceptors = [];
  world.interceptorsFired = 0;
  world.explosions = [];
  for (const u of world.units) {
    if (u.type === 'launcher') u.ammo = u.maxAmmo;
  }
  return true;
}

/** Reset completely back to setup phase with full budget and no placed units. */
export function resetToSetup(world: SimWorld): void {
  world.phase = 'setup';
  world.budget = CONFIG.economy.startingBudget;
  world.units = [];
  world.nextUnitId = 1;
  world.time = 0;
  world.paused = false;
  world.slowMo = false;
  world.autoFireTimer = 0;
  world.cityHits = 0;
  world.missiles = createWave(world.terrain);
  world.interceptors = [];
  world.interceptorsFired = 0;
  world.explosions = [];
}

/** Total interceptors remaining across all placed launchers. */
export function totalAmmoRemaining(world: SimWorld): number {
  let sum = 0;
  for (const u of world.units) {
    if (u.type === 'launcher') sum += u.ammo;
  }
  return sum;
}

/** Check whether any placed radar currently has clear line of sight to `pos`. */
export function isPositionTracked(world: SimWorld, pos: Vec3): boolean {
  for (const u of world.units) {
    if (u.type !== 'radar') continue;
    if (hasLineOfSight(world.terrain, u.eyePos, pos, u.range)) {
      return true;
    }
  }
  return false;
}

/** Returns true if a flying interceptor is already chasing `missileId`. */
function hasActiveInterceptorFor(world: SimWorld, missileId: number): boolean {
  return world.interceptors.some(
    (ic) => ic.status === 'flying' && ic.targetMissileId === missileId,
  );
}

/**
 * Fire an interceptor at a tracked missile from the closest placed launcher
 * that has ammo and is within range of the missile.
 */
export function fireInterceptor(
  world: SimWorld,
  missileId: number,
): { ok: boolean; interceptor?: Interceptor; reason?: string } {
  if (world.phase !== 'wave') return { ok: false, reason: 'Wave not active' };

  const target = world.missiles.find((m) => m.id === missileId);
  if (!target || target.status !== 'flying' || !target.tracked) {
    return { ok: false, reason: 'Target not tracked' };
  }

  let bestLauncher: PlacedUnit | null = null;
  let bestDistSq = Infinity;
  let anyHasAmmo = false;

  for (const u of world.units) {
    if (u.type !== 'launcher') continue;
    if (u.ammo <= 0) continue;
    anyHasAmmo = true;
    const dSq = distSqVec3(u.eyePos, target.pos);
    if (dSq <= u.range * u.range && dSq < bestDistSq) {
      bestDistSq = dSq;
      bestLauncher = u;
    }
  }

  if (!bestLauncher) {
    return {
      ok: false,
      reason: anyHasAmmo ? 'Target out of launcher range' : 'No interceptors left',
    };
  }

  bestLauncher.ammo -= 1;
  world.interceptorsFired += 1;
  const startPos = cloneVec3(bestLauncher.eyePos);
  const toTarget = normalizeVec3(subVec3(target.pos, startPos));
  const launchDir = normalizeVec3(vec3(toTarget.x, Math.max(0.45, toTarget.y + 0.35), toTarget.z));

  const interceptor: Interceptor = {
    id: world.nextInterceptorId++,
    launcherId: bestLauncher.id,
    targetMissileId: target.id,
    status: 'flying',
    pos: cloneVec3(startPos),
    prevPos: cloneVec3(startPos),
    dir: launchDir,
    speed: CONFIG.interceptors.speed,
    age: 0,
    lastKnownPos: cloneVec3(target.pos),
    trackingTarget: true,
    history: [cloneVec3(startPos)],
  };

  world.interceptors.push(interceptor);
  return { ok: true, interceptor };
}

function pushExplosion(world: SimWorld, pos: Vec3, kind: ExplosionKind): void {
  world.explosions.push({
    id: world.nextExplosionId++,
    pos: cloneVec3(pos),
    kind,
    createdAt: world.time,
  });
}

/** Rotate unit direction `cur` toward unit direction `desired` by at most `maxAngle` rad. */
function steerDirection(cur: Vec3, desired: Vec3, maxAngle: number): Vec3 {
  const d = Math.max(-1, Math.min(1, dotVec3(cur, desired)));
  const angle = Math.acos(d);
  if (angle <= maxAngle || angle < 1e-5) {
    return cloneVec3(desired);
  }
  const t = maxAngle / angle;
  const sinA = Math.sin(angle);
  const w0 = Math.sin((1 - t) * angle) / sinA;
  const w1 = Math.sin(t * angle) / sinA;
  return normalizeVec3(addVec3(scaleVec3(cur, w0), scaleVec3(desired, w1)));
}

/** Automated engagement: pick the highest-priority tracked missile not yet engaged. */
function runAutoFire(world: SimWorld, dt: number): void {
  if (!world.autoFire) return;
  if (world.autoFireTimer > 0) {
    world.autoFireTimer = Math.max(0, world.autoFireTimer - dt);
    return;
  }

  const city = CONFIG.city;
  // Sort tracked, unengaged missiles by proximity to the city (closest threat first).
  const candidates = world.missiles
    .filter((m) => m.status === 'flying' && m.tracked && !hasActiveInterceptorFor(world, m.id))
    .sort((a, b) => {
      const da = (a.pos.x - city.x) ** 2 + (a.pos.z - city.z) ** 2;
      const db = (b.pos.x - city.x) ** 2 + (b.pos.z - city.z) ** 2;
      return da - db;
    });

  for (const m of candidates) {
    const res = fireInterceptor(world, m.id);
    if (res.ok) {
      world.autoFireTimer = CONFIG.interceptors.autoFireCooldown;
      break;
    }
  }
}

/** Advance simulation by one fixed timestep `dt` (seconds). */
export function stepWorld(world: SimWorld, dt: number): void {
  if (world.paused || world.phase !== 'wave') return;
  world.time += dt;

  const city = CONFIG.city;

  // 1. Advance incoming missiles.
  for (const m of world.missiles) {
    if (m.status === 'impacted' || m.status === 'destroyed') {
      m.tracked = false;
      continue;
    }

    if (m.status === 'pending') {
      if (world.time >= m.spawnTime) {
        m.status = 'flying';
        const s = sampleRoute(m.route, 0);
        m.pos = cloneVec3(s.pos);
        m.prevPos = cloneVec3(s.pos);
        m.dir = cloneVec3(s.dir);
        m.tracked = isPositionTracked(world, m.pos);
      }
      continue;
    }

    m.prevPos = cloneVec3(m.pos);
    m.distance += m.speed * dt;

    if (m.distance >= m.route.totalLength) {
      const end = sampleRoute(m.route, m.route.totalLength);
      m.pos = end.pos;
      m.dir = end.dir;
      m.status = 'impacted';
      m.tracked = false;
      world.cityHits += 1;
      pushExplosion(world, m.pos, 'city');
      continue;
    }

    const s = sampleRoute(m.route, m.distance);
    m.pos = s.pos;
    m.dir = s.dir;

    const dx = m.pos.x - city.x;
    const dz = m.pos.z - city.z;
    const dy = m.pos.y - CONFIG.missiles.targetY;
    if (dx * dx + dy * dy + dz * dz <= city.hitRadius * city.hitRadius * 0.25) {
      m.status = 'impacted';
      m.tracked = false;
      world.cityHits += 1;
      pushExplosion(world, m.pos, 'city');
      continue;
    }

    m.tracked = isPositionTracked(world, m.pos);
  }

  // 2. Automated engagement (when enabled).
  runAutoFire(world, dt);

  // 3. Advance interceptors & run swept hit detection.
  const combinedRadius = CONFIG.interceptors.hitRadius + CONFIG.missiles.hitRadius;
  const maxTurn = CONFIG.interceptors.turnRateRad * dt;
  const maxTrail = CONFIG.interceptors.trailPoints;

  for (const ic of world.interceptors) {
    if (ic.status !== 'flying') continue;

    ic.age += dt;
    ic.prevPos = cloneVec3(ic.pos);

    const target = world.missiles.find((m) => m.id === ic.targetMissileId);
    if (target && target.status === 'flying' && target.tracked) {
      ic.lastKnownPos = cloneVec3(target.pos);
      ic.trackingTarget = true;
    } else {
      ic.trackingTarget = false;
    }

    const toGoal = subVec3(ic.lastKnownPos, ic.pos);
    const distToGoal = distVec3(ic.pos, ic.lastKnownPos);
    if (distToGoal > 1e-4) {
      const desiredDir = normalizeVec3(toGoal);
      ic.dir = steerDirection(ic.dir, desiredDir, maxTurn);
    }

    ic.pos = addVec3(ic.pos, scaleVec3(ic.dir, ic.speed * dt));

    ic.history.push(cloneVec3(ic.pos));
    if (ic.history.length > maxTrail) {
      ic.history.shift();
    }

    let hitMissile: Missile | null = null;
    let hitPoint: Vec3 | null = null;
    for (const m of world.missiles) {
      if (m.status !== 'flying') continue;
      const res = sweptSphereHit(ic.prevPos, ic.pos, m.prevPos, m.pos, combinedRadius);
      if (res.hit) {
        hitMissile = m;
        hitPoint = res.point;
        break;
      }
    }

    if (hitMissile && hitPoint) {
      hitMissile.status = 'destroyed';
      hitMissile.tracked = false;
      ic.status = 'detonated';
      ic.pos = cloneVec3(hitPoint);
      pushExplosion(world, hitPoint, 'intercept');
      continue;
    }

    const arrivedAtLastKnown =
      !ic.trackingTarget &&
      distVec3(ic.pos, ic.lastKnownPos) <= CONFIG.interceptors.lastKnownArriveRadius;

    if (ic.age >= CONFIG.interceptors.maxFlightTime || arrivedAtLastKnown) {
      ic.status = 'expired';
      pushExplosion(world, ic.pos, 'dud');
    }
  }

  // 4. Check win / lose conditions.
  if (world.cityHits >= CONFIG.city.maxHealth) {
    world.phase = 'lost';
  } else if (isWaveComplete(world)) {
    world.phase = 'won';
  }

  // Prune finished explosions older than their render duration.
  const keepAfter = world.time - CONFIG.explosions.duration - 0.5;
  if (world.explosions.length > 0) {
    world.explosions = world.explosions.filter((e) => e.createdAt >= keepAfter);
  }
}

/** Returns true when all missiles in the wave have either impacted or been destroyed. */
export function isWaveComplete(world: SimWorld): boolean {
  return world.missiles.every((m) => m.status === 'impacted' || m.status === 'destroyed');
}
