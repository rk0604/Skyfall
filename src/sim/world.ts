import { CONFIG } from '../config';
import {
  getInterceptorDef,
  getRadarDef,
  INTERCEPTOR_CATALOG,
  type InterceptorDef,
  type InterceptorVariantId,
  type RadarDef,
  type RadarVariantId,
} from './catalog';
import { sweptSphereHit } from './collision';
import { hasRadarDetection } from './los';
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
  /** Data-driven variant ID (RadarVariantId for radars, InterceptorVariantId for launchers). */
  readonly variantId: RadarVariantId | InterceptorVariantId;
  readonly radarDef?: RadarDef;
  readonly interceptorDef?: InterceptorDef;
  /** Ground base position (y = terrain surface height). */
  readonly pos: Vec3;
  /** Eye / dish position for radars, or launch tube position for launchers. */
  readonly eyePos: Vec3;
  readonly range: number;
  readonly cost: number;
  /** Horizontal facing angle in radians (0 = North / -Z). Used by narrow-FOV radars. */
  readonly facingRad: number;
  readonly fovDeg: number;
  ammo: number;
  readonly maxAmmo: number;
}

export interface Interceptor {
  readonly id: number;
  readonly variantId: InterceptorVariantId;
  readonly def: InterceptorDef;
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
  /** Active interceptor variant selected with keys 1-3 for manual firing. */
  selectedInterceptor: InterceptorVariantId;
  time: number;
  paused: boolean;
  slowMo: boolean;
  /** When true, launchers automatically fire at tracked real threats entering range. */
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
    selectedInterceptor: 'long',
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

export function unitCost(
  type: UnitType,
  variantId?: RadarVariantId | InterceptorVariantId,
): number {
  if (type === 'radar') return getRadarDef((variantId as RadarVariantId) ?? 'search').cost;
  return getInterceptorDef((variantId as InterceptorVariantId) ?? 'long').cost;
}

export function unitRange(
  type: UnitType,
  variantId?: RadarVariantId | InterceptorVariantId,
): number {
  if (type === 'radar') return getRadarDef((variantId as RadarVariantId) ?? 'search').range;
  return getInterceptorDef((variantId as InterceptorVariantId) ?? 'long').range;
}

export function cityHealth(world: SimWorld): number {
  return Math.max(0, CONFIG.city.maxHealth - world.cityHits);
}

/**
 * Validate placement. For radars, since the player picks ONE radar before the
 * wave, replacing an existing radar refunds its cost before checking budget
 * and ignores spacing against the radar being replaced.
 */
export function canPlaceUnit(
  world: SimWorld,
  type: UnitType,
  x: number,
  z: number,
  variantId?: RadarVariantId | InterceptorVariantId,
): { ok: boolean; reason?: string } {
  if (world.phase !== 'setup') return { ok: false, reason: 'Placements locked during wave' };

  const cost = unitCost(type, variantId);
  const existingRadar = type === 'radar' ? world.units.find((u) => u.type === 'radar') : undefined;
  const effectiveBudget = world.budget + (existingRadar ? existingRadar.cost : 0);

  if (effectiveBudget < cost) return { ok: false, reason: 'Not enough budget' };
  if (x < 2 || z < 2 || x > world.terrain.width - 2 || z > world.terrain.depth - 2) {
    return { ok: false, reason: 'Out of bounds' };
  }

  const cityDist = Math.hypot(x - CONFIG.city.x, z - CONFIG.city.z);
  if (cityDist < CONFIG.city.hitRadius + CONFIG.economy.cityNoBuildPadding) {
    return { ok: false, reason: 'Too close to city' };
  }

  for (const u of world.units) {
    if (existingRadar && u.id === existingRadar.id) continue;
    if (Math.hypot(x - u.pos.x, z - u.pos.z) < CONFIG.economy.minUnitSpacing) {
      return { ok: false, reason: 'Too close to another unit' };
    }
  }

  return { ok: true };
}

export function placeUnit(
  world: SimWorld,
  type: UnitType,
  x: number,
  z: number,
  variantId?: RadarVariantId | InterceptorVariantId,
  facingRad = 0,
): PlacedUnit | null {
  const check = canPlaceUnit(world, type, x, z, variantId);
  if (!check.ok) return null;

  const groundY = heightAt(world.terrain, x, z);

  if (type === 'radar') {
    // One radar per round: replace any existing radar and refund its cost first.
    const existingIdx = world.units.findIndex((u) => u.type === 'radar');
    if (existingIdx !== -1) {
      world.budget += world.units[existingIdx].cost;
      world.units.splice(existingIdx, 1);
    }

    const rId = (variantId as RadarVariantId) ?? 'search';
    const def = getRadarDef(rId);
    const unit: PlacedUnit = {
      id: world.nextUnitId++,
      type: 'radar',
      variantId: rId,
      radarDef: def,
      pos: vec3(x, groundY, z),
      eyePos: vec3(x, groundY + def.dishHeight, z),
      range: def.range,
      cost: def.cost,
      facingRad,
      fovDeg: def.fovDeg,
      ammo: 0,
      maxAmmo: 0,
    };
    world.units.push(unit);
    world.budget -= def.cost;
    return unit;
  }

  const icId = (variantId as InterceptorVariantId) ?? 'long';
  const def = getInterceptorDef(icId);
  const unit: PlacedUnit = {
    id: world.nextUnitId++,
    type: 'launcher',
    variantId: icId,
    interceptorDef: def,
    pos: vec3(x, groundY, z),
    eyePos: vec3(x, groundY + 3.4, z),
    range: def.range,
    cost: def.cost,
    facingRad: 0,
    fovDeg: 360,
    ammo: def.ammoPerLauncher,
    maxAmmo: def.ammoPerLauncher,
  };
  world.units.push(unit);
  world.budget -= def.cost;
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
  // Ensure selectedInterceptor defaults to a variant the player actually brought.
  if (ammoRemainingByVariant(world, world.selectedInterceptor) === 0) {
    const available = INTERCEPTOR_CATALOG.find((ic) => ammoRemainingByVariant(world, ic.id) > 0);
    if (available) world.selectedInterceptor = available.id;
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

/** Interceptors remaining for a specific interceptor variant. */
export function ammoRemainingByVariant(world: SimWorld, variantId: InterceptorVariantId): number {
  let sum = 0;
  for (const u of world.units) {
    if (u.type === 'launcher' && u.variantId === variantId) sum += u.ammo;
  }
  return sum;
}

/** Evaluate radar detection against `pos`, returning best scan interval and decoy reveal speed. */
function evaluateRadarTracking(
  world: SimWorld,
  pos: Vec3,
): { tracked: boolean; scanIntervalSec: number; decoyRevealMult: number } {
  let tracked = false;
  let bestScan = Infinity;
  let bestReveal = 0;

  for (const u of world.units) {
    if (u.type !== 'radar' || !u.radarDef) continue;
    if (hasRadarDetection(world.terrain, u.eyePos, pos, u.range, u.facingRad, u.fovDeg)) {
      tracked = true;
      if (u.radarDef.scanIntervalSec < bestScan) bestScan = u.radarDef.scanIntervalSec;
      if (u.radarDef.decoyRevealMult > bestReveal) bestReveal = u.radarDef.decoyRevealMult;
    }
  }

  return { tracked, scanIntervalSec: bestScan, decoyRevealMult: bestReveal };
}

/** Check whether any placed radar currently detects `pos`. */
export function isPositionTracked(world: SimWorld, pos: Vec3): boolean {
  return evaluateRadarTracking(world, pos).tracked;
}

function hasActiveInterceptorFor(world: SimWorld, missileId: number): boolean {
  return world.interceptors.some(
    (ic) => ic.status === 'flying' && ic.targetMissileId === missileId,
  );
}

/**
 * Fire an interceptor at a tracked missile.
 * If `preferredVariant` is supplied, fires from the closest eligible launcher of
 * that type (respecting range & altitude ceiling).
 */
export function fireInterceptor(
  world: SimWorld,
  missileId: number,
  preferredVariant?: InterceptorVariantId,
): { ok: boolean; interceptor?: Interceptor; reason?: string } {
  if (world.phase !== 'wave') return { ok: false, reason: 'Wave not active' };

  const target = world.missiles.find((m) => m.id === missileId);
  if (!target || target.status !== 'flying' || !target.tracked) {
    return { ok: false, reason: 'Target not tracked' };
  }

  const targetPos = target.reportedPos;
  let bestLauncher: PlacedUnit | null = null;
  let bestDistSq = Infinity;
  let anyMatchingType = false;
  let anyHasAmmo = false;
  let blockedByAlt = false;

  for (const u of world.units) {
    if (u.type !== 'launcher' || !u.interceptorDef) continue;
    if (preferredVariant && u.variantId !== preferredVariant) continue;
    anyMatchingType = true;
    if (u.ammo <= 0) continue;
    anyHasAmmo = true;
    if (targetPos.y > u.interceptorDef.maxAltitude) {
      blockedByAlt = true;
      continue;
    }
    const dSq = distSqVec3(u.eyePos, targetPos);
    if (dSq <= u.range * u.range && dSq < bestDistSq) {
      bestDistSq = dSq;
      bestLauncher = u;
    }
  }

  if (!bestLauncher || !bestLauncher.interceptorDef) {
    const label = preferredVariant ? getInterceptorDef(preferredVariant).shortName : 'Interceptor';
    if (!anyMatchingType) return { ok: false, reason: `No ${label} launcher placed` };
    if (!anyHasAmmo) return { ok: false, reason: `No ${label} interceptors left` };
    if (blockedByAlt) {
      const maxAlt = preferredVariant ? getInterceptorDef(preferredVariant).maxAltitude : 0;
      return { ok: false, reason: `Target too high for ${label} (max ${maxAlt}m)` };
    }
    return { ok: false, reason: `Target out of ${label} range` };
  }

  const def = bestLauncher.interceptorDef;
  bestLauncher.ammo -= 1;
  world.interceptorsFired += 1;

  const startPos = cloneVec3(bestLauncher.eyePos);
  const toTarget = normalizeVec3(subVec3(targetPos, startPos));
  // Steep loft for high-altitude systems, angled boost for lower-tier batteries.
  const minUp = def.maxAltitude >= 60 ? 0.72 : 0.45;
  const launchDir = normalizeVec3(vec3(toTarget.x, Math.max(minUp, toTarget.y + 0.35), toTarget.z));

  const interceptor: Interceptor = {
    id: world.nextInterceptorId++,
    variantId: def.id,
    def,
    launcherId: bestLauncher.id,
    targetMissileId: target.id,
    status: 'flying',
    pos: cloneVec3(startPos),
    prevPos: cloneVec3(startPos),
    dir: launchDir,
    speed: def.speed,
    age: 0,
    lastKnownPos: cloneVec3(targetPos),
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

/**
 * Automated engagement: ignores revealed decoys and picks the cheapest
 * interceptor variant in range & altitude envelope for the closest threat.
 */
function runAutoFire(world: SimWorld, dt: number): void {
  if (!world.autoFire) return;
  if (world.autoFireTimer > 0) {
    world.autoFireTimer = Math.max(0, world.autoFireTimer - dt);
    return;
  }

  const city = CONFIG.city;
  const candidates = world.missiles
    .filter(
      (m) =>
        m.status === 'flying' &&
        m.tracked &&
        !m.revealedDecoy &&
        !hasActiveInterceptorFor(world, m.id),
    )
    .sort((a, b) => {
      const da = (a.reportedPos.x - city.x) ** 2 + (a.reportedPos.z - city.z) ** 2;
      const db = (b.reportedPos.x - city.x) ** 2 + (b.reportedPos.z - city.z) ** 2;
      return da - db;
    });

  // Prefer cheapest interceptor variant first so THAAD isn't wasted on low cruise missiles.
  const variantsByCost = [...INTERCEPTOR_CATALOG].sort((a, b) => a.cost - b.cost);

  for (const m of candidates) {
    for (const icDef of variantsByCost) {
      const res = fireInterceptor(world, m.id, icDef.id);
      if (res.ok) {
        world.autoFireTimer = CONFIG.interceptors.autoFireCooldown;
        return;
      }
    }
  }
}

/** Advance simulation by one fixed timestep `dt` (seconds). */
export function stepWorld(world: SimWorld, dt: number): void {
  if (world.paused || world.phase !== 'wave') return;
  world.time += dt;

  const city = CONFIG.city;

  // 1. Advance incoming threats & evaluate radar tracking / scan updates / decoy reveal.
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
        m.reportedPos = cloneVec3(s.pos);
        m.prevReportedPos = cloneVec3(s.pos);
        const det = evaluateRadarTracking(world, m.pos);
        m.tracked = det.tracked;
        if (det.tracked) m.lastScanTime = world.time;
      }
      continue;
    }

    m.prevPos = cloneVec3(m.pos);
    m.prevReportedPos = cloneVec3(m.reportedPos);
    m.distance += m.speed * dt;

    const reachedEnd = m.distance >= m.route.totalLength;
    const s = sampleRoute(m.route, Math.min(m.distance, m.route.totalLength));
    m.pos = s.pos;
    m.dir = s.dir;

    const dx = m.pos.x - city.x;
    const dz = m.pos.z - city.z;
    const dy = m.pos.y - CONFIG.missiles.targetY;
    const hitCity =
      reachedEnd || dx * dx + dy * dy + dz * dz <= city.hitRadius * city.hitRadius * 0.25;

    if (hitCity) {
      m.status = 'impacted';
      m.tracked = false;
      if (m.def.damage > 0) {
        world.cityHits += m.def.damage;
        pushExplosion(world, m.pos, 'city');
      } else {
        // Decoy fizzles harmlessly over the city.
        pushExplosion(world, m.pos, 'dud');
      }
      continue;
    }

    const wasTracked = m.tracked;
    const det = evaluateRadarTracking(world, m.pos);
    m.tracked = det.tracked;

    if (det.tracked) {
      if (!wasTracked || world.time - m.lastScanTime >= det.scanIntervalSec) {
        m.reportedPos = cloneVec3(m.pos);
        m.lastScanTime = world.time;
      }
      m.trackAccumSec += dt * det.decoyRevealMult;
      if (m.def.isDecoy && !m.revealedDecoy && m.trackAccumSec >= m.def.revealTrackTime) {
        m.revealedDecoy = true;
      }
    }
  }

  // 2. Automated engagement (when enabled).
  runAutoFire(world, dt);

  // 3. Advance interceptors & run swept hit detection using per-variant stats.
  const maxTrail = CONFIG.interceptors.trailPoints;

  for (const ic of world.interceptors) {
    if (ic.status !== 'flying') continue;

    ic.age += dt;
    ic.prevPos = cloneVec3(ic.pos);

    const target = world.missiles.find((m) => m.id === ic.targetMissileId);
    if (target && target.status === 'flying' && target.tracked) {
      // Extrapolate from last radar sweep along reported heading (accurate on steady targets,
      // slightly degraded on weaving gliders when tracked only by a slow Search radar).
      const ageSinceScan = Math.max(0, world.time - target.lastScanTime);
      const predicted = addVec3(
        target.reportedPos,
        scaleVec3(target.dir, target.speed * ageSinceScan),
      );
      ic.lastKnownPos = predicted;
      ic.trackingTarget = true;
    } else {
      ic.trackingTarget = false;
    }

    const toGoal = subVec3(ic.lastKnownPos, ic.pos);
    const distToGoal = distVec3(ic.pos, ic.lastKnownPos);
    if (distToGoal > 1e-4) {
      const desiredDir = normalizeVec3(toGoal);
      ic.dir = steerDirection(ic.dir, desiredDir, ic.def.turnRateRad * dt);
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
      const combinedRadius = ic.def.hitRadius + m.def.hitRadius;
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
      pushExplosion(world, hitPoint, hitMissile.def.isDecoy ? 'dud' : 'intercept');
      continue;
    }

    const arrivedAtLastKnown =
      !ic.trackingTarget &&
      distVec3(ic.pos, ic.lastKnownPos) <= CONFIG.interceptors.lastKnownArriveRadius;

    if (ic.age >= ic.def.maxFlightTime || arrivedAtLastKnown) {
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

  const keepAfter = world.time - CONFIG.explosions.duration - 0.5;
  if (world.explosions.length > 0) {
    world.explosions = world.explosions.filter((e) => e.createdAt >= keepAfter);
  }
}

/** Returns true when all threats in the wave have either impacted or been destroyed. */
export function isWaveComplete(world: SimWorld): boolean {
  return world.missiles.every((m) => m.status === 'impacted' || m.status === 'destroyed');
}
