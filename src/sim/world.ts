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
import { segmentHitsTerrain, sweptSphereHit } from './collision';
import { hasRadarDetection } from './los';
import { createWave, sampleRoute, type Missile } from './missiles';
import { mulberry32 } from './rng';
import { BIOME, biomeAt, heightAt, losHeightAt, type Terrain } from './terrain';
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
export type InterceptorStatus = 'flying' | 'detonated' | 'expired' | 'crashed';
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
  /** Limited fuel in seconds (flames out when <= 0). */
  fuelRemaining: number;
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
  terrain: Terrain;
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
  /** Deterministic seeded PRNG for repeatable runs (evasive dodge directions, etc.). */
  rng: () => number;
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
    rng: mulberry32(CONFIG.missiles.spawnSeed + 99),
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
 * Validate placement. Multiple radars and launchers are allowed as long as
 * budget, map bounds, city clearance, and unit spacing are satisfied.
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
  if (world.budget < cost) return { ok: false, reason: 'Not enough budget' };
  const edgePad = Math.max(4, world.terrain.cellSize * 2);
  if (
    x < edgePad ||
    z < edgePad ||
    x > world.terrain.width - edgePad ||
    z > world.terrain.depth - edgePad
  ) {
    return { ok: false, reason: 'Out of bounds' };
  }

  // Landscape placement rules: no units in open sea, rivers, or dense jungle canopy.
  const biome = biomeAt(world.terrain, x, z);
  if (biome === BIOME.SEA) {
    return { ok: false, reason: 'Cannot place in open sea' };
  }
  if (biome === BIOME.RIVER) {
    return { ok: false, reason: 'Cannot place in river' };
  }
  if (biome === BIOME.JUNGLE_CANOPY) {
    return { ok: false, reason: 'Dense jungle — place in a clearing' };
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
    eyePos: vec3(x, groundY + 7.5, z),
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

/** Remove a specific placed unit during setup and refund its cost. */
export function removeUnitById(world: SimWorld, unitId: number): PlacedUnit | null {
  if (world.phase !== 'setup') return null;
  const idx = world.units.findIndex((u) => u.id === unitId);
  if (idx === -1) return null;
  const [removed] = world.units.splice(idx, 1);
  world.budget += removed.cost;
  return removed;
}

/** Start (or redo) the wave using the currently placed units. */
export function startWave(world: SimWorld): boolean {
  world.phase = 'wave';
  world.time = 0;
  world.cityHits = 0;
  world.paused = false;
  world.autoFireTimer = 0;
  world.rng = mulberry32(CONFIG.missiles.spawnSeed + 99);
  world.missiles = createWave(world.terrain);
  world.interceptors = [];
  world.interceptorsFired = 0;
  world.explosions = [];
  for (const u of world.units) {
    if (u.type === 'launcher') u.ammo = u.maxAmmo;
  }
  if (ammoRemainingByVariant(world, world.selectedInterceptor) === 0) {
    const available = INTERCEPTOR_CATALOG.find((ic) => ammoRemainingByVariant(world, ic.id) > 0);
    if (available) world.selectedInterceptor = available.id;
  }
  return true;
}

/** Return to setup phase while preserving all currently placed units & remaining budget. */
export function returnToSetupKeepLayout(world: SimWorld): void {
  world.phase = 'setup';
  world.time = 0;
  world.paused = false;
  world.slowMo = false;
  world.autoFireTimer = 0;
  world.cityHits = 0;
  world.missiles = createWave(world.terrain);
  world.interceptors = [];
  world.interceptorsFired = 0;
  world.explosions = [];
  for (const u of world.units) {
    if (u.type === 'launcher') u.ammo = u.maxAmmo;
  }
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

/** Swap in a newly generated seeded terrain and reset the world cleanly to setup. */
export function replaceWorldTerrain(world: SimWorld, newTerrain: Terrain): void {
  world.terrain = newTerrain;
  resetToSetup(world);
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

export function isPositionTracked(world: SimWorld, pos: Vec3): boolean {
  return evaluateRadarTracking(world, pos).tracked;
}

function activeInterceptorsFor(world: SimWorld, missileId: number): Interceptor[] {
  return world.interceptors.filter(
    (ic) => ic.status === 'flying' && ic.targetMissileId === missileId,
  );
}

/**
 * Fire an interceptor at a tracked missile.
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
    // Check horizontal engagement range so high-altitude targets inside the ring are reachable.
    const dxL = u.eyePos.x - targetPos.x;
    const dzL = u.eyePos.z - targetPos.z;
    const dSq = dxL * dxL + dzL * dzL;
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
  const minUp = def.maxAltitude >= 60 ? 0.72 : 0.48;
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
    fuelRemaining: def.fuelSec,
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
 * Trigger a sideways evasive jink when a flying interceptor enters `dodgeTriggerDist`.
 * Uses seeded PRNG for repeatable runs while preferring the terrain-clear side.
 */
function maybeTriggerEvasiveDodge(world: SimWorld, m: Missile): void {
  if (m.def.maxDodges <= 0 || m.dodgesRemaining <= 0 || m.dodgeCooldown > 0) return;

  const triggerSq = m.def.dodgeTriggerDist * m.def.dodgeTriggerDist;
  let closestThreatIc: Interceptor | null = null;
  let closestDistSq = triggerSq;

  for (const ic of world.interceptors) {
    if (ic.status !== 'flying') continue;
    const dSq = distSqVec3(ic.pos, m.pos);
    if (dSq < closestDistSq) {
      // Only dodge interceptors actually closing toward this missile.
      const toMissile = subVec3(m.pos, ic.pos);
      if (dotVec3(ic.dir, toMissile) > 0) {
        closestDistSq = dSq;
        closestThreatIc = ic;
      }
    }
  }

  if (!closestThreatIc) return;

  // Lateral jink vector perpendicular to the incoming interceptor's horizontal approach.
  const ax = m.pos.x - closestThreatIc.pos.x;
  const az = m.pos.z - closestThreatIc.pos.z;
  const hLen = Math.hypot(ax, az) || 1;
  const leftX = -az / hLen;
  const leftZ = ax / hLen;

  // Check terrain clearance on left vs right side; fall back to seeded PRNG if both are clear.
  const probe = m.def.dodgeImpulse * 0.85;
  const leftClear =
    m.pos.y - heightAt(world.terrain, m.pos.x + leftX * probe, m.pos.z + leftZ * probe);
  const rightClear =
    m.pos.y - heightAt(world.terrain, m.pos.x - leftX * probe, m.pos.z - leftZ * probe);

  let sign: number;
  if (leftClear < 5.0 && rightClear >= 5.0) sign = -1;
  else if (rightClear < 5.0 && leftClear >= 5.0) sign = 1;
  else sign = world.rng() < 0.5 ? 1 : -1;

  const dur = Math.max(0.1, m.def.dodgeDurationSec);
  const lateralSpeed = m.def.dodgeImpulse / dur;
  m.dodgeVel = vec3(leftX * sign * lateralSpeed, 5.5, leftZ * sign * lateralSpeed);
  m.dodgeTimeLeft = dur;
  m.dodgesRemaining -= 1;
  m.dodgeCooldown = m.def.dodgeCooldownSec;
  m.speedMult *= 1 - m.def.dodgeSpeedLoss;
  m.speed = m.def.speed * m.speedMult;

  // Visible thruster puff at the moment of the jink.
  pushExplosion(world, m.pos, 'dud');
}

/**
 * Automated engagement: ignores revealed decoys, picks cheapest capable variant,
 * and fires a staggered 2nd shot on revealed evasive threats so auto-fire can beat them.
 */
function runAutoFire(world: SimWorld, dt: number): void {
  if (!world.autoFire) return;
  if (world.autoFireTimer > 0) {
    world.autoFireTimer = Math.max(0, world.autoFireTimer - dt);
    return;
  }

  const city = CONFIG.city;
  const candidates = world.missiles
    .filter((m) => {
      if (m.status !== 'flying' || !m.tracked || m.revealedDecoy) return false;
      const chasing = activeInterceptorsFor(world, m.id);
      if (chasing.length === 0) return true;
      // Allow a staggered 2nd interceptor against evasive threats with dodges left.
      if (m.def.maxDodges > 0 && m.dodgesRemaining > 0 && chasing.length === 1) {
        return chasing[0].age >= 0.65;
      }
      return false;
    })
    .sort((a, b) => {
      const da = (a.reportedPos.x - city.x) ** 2 + (a.reportedPos.z - city.z) ** 2;
      const db = (b.reportedPos.x - city.x) ** 2 + (b.reportedPos.z - city.z) ** 2;
      return da - db;
    });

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
  const maxMissileTrail = CONFIG.missiles.trailPoints;

  // 1. Advance incoming threats, evasive jinks, radar tracking & decoy/dodge reveal.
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
        m.history.length = 0;
        m.history.push(cloneVec3(s.pos));
        const det = evaluateRadarTracking(world, m.pos);
        m.tracked = det.tracked;
        if (det.tracked) m.lastScanTime = world.time;
      }
      continue;
    }

    m.prevPos = cloneVec3(m.pos);
    m.prevReportedPos = cloneVec3(m.reportedPos);

    if (m.dodgeCooldown > 0) {
      m.dodgeCooldown = Math.max(0, m.dodgeCooldown - dt);
    }

    // Check if an incoming interceptor triggers a sideways evasive jink.
    maybeTriggerEvasiveDodge(world, m);

    if (m.dodgeTimeLeft > 0) {
      const stepT = Math.min(dt, m.dodgeTimeLeft);
      m.dodgeOffset.x += m.dodgeVel.x * stepT;
      m.dodgeOffset.y += m.dodgeVel.y * stepT;
      m.dodgeOffset.z += m.dodgeVel.z * stepT;
      m.dodgeTimeLeft = Math.max(0, m.dodgeTimeLeft - dt);
    }

    m.distance += m.speed * dt;
    const reachedEnd = m.distance >= m.route.totalLength;
    const s = sampleRoute(m.route, Math.min(m.distance, m.route.totalLength));

    // Smoothly bleed lateral dodge offset back to zero during final terminal dive into the city.
    const distRemaining = Math.max(0, m.route.totalLength - m.distance);
    const diveFade = Math.min(1, distRemaining / (CONFIG.missiles.diveStartDistance * 1.4));
    const actualX = s.pos.x + m.dodgeOffset.x * diveFade;
    const actualZ = s.pos.z + m.dodgeOffset.z * diveFade;
    let actualY = s.pos.y + m.dodgeOffset.y * diveFade;

    // Keep evasive jinks safely clear of both terrain hillsides AND jungle tree canopies.
    const dCityHoriz = Math.hypot(actualX - city.x, actualZ - city.z);
    if (
      dCityHoriz >= city.hitRadius &&
      actualX >= 0 &&
      actualX < world.terrain.width &&
      actualZ >= 0 &&
      actualZ < world.terrain.depth
    ) {
      const minY = losHeightAt(world.terrain, actualX, actualZ) + 5.8;
      if (actualY < minY) actualY = minY;
    }

    m.pos = vec3(actualX, actualY, actualZ);
    const moveVec = subVec3(m.pos, m.prevPos);
    m.dir = distSqVec3(m.pos, m.prevPos) > 1e-8 ? normalizeVec3(moveVec) : s.dir;

    m.history.push(cloneVec3(m.pos));
    if (m.history.length > maxMissileTrail) {
      m.history.shift();
    }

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
        pushExplosion(world, m.pos, 'dud');
      }
      continue;
    }

    const wasTracked = m.tracked;
    const det = evaluateRadarTracking(world, m.pos);

    // Sea wave clutter: low threats skimming over open ocean require sustained radar LOS
    // to break through wave clutter (matches the amber-striped coverage zone on terrain).
    const overSeaLow =
      biomeAt(world.terrain, m.pos.x, m.pos.z) === BIOME.SEA &&
      m.pos.y < CONFIG.terrain.seaClutterMaxAlt;

    let effectiveTracked = det.tracked;
    if (det.tracked && overSeaLow) {
      m.seaClutterAccum += dt * det.decoyRevealMult;
      if (m.seaClutterAccum < CONFIG.terrain.seaClutterDelaySec) {
        effectiveTracked = false;
      }
    } else if (!det.tracked) {
      m.seaClutterAccum = Math.max(0, m.seaClutterAccum - dt * 0.5);
    } else {
      // Clear of sea clutter (above clutter ceiling or inland over beach/valley).
      m.seaClutterAccum = CONFIG.terrain.seaClutterDelaySec;
    }

    m.tracked = effectiveTracked;

    if (effectiveTracked) {
      if (!wasTracked || world.time - m.lastScanTime >= det.scanIntervalSec) {
        m.reportedPos = cloneVec3(m.pos);
        m.lastScanTime = world.time;
      }
      m.trackAccumSec += dt * det.decoyRevealMult;
      if (m.def.isDecoy && !m.revealedDecoy && m.trackAccumSec >= m.def.revealTrackTime) {
        m.revealedDecoy = true;
      }
      if (m.def.maxDodges > 0 && !m.dodgesRevealed && m.trackAccumSec >= m.def.dodgeRevealTrackTime) {
        m.dodgesRevealed = true;
      }
    }
  }

  // 2. Automated engagement (when enabled).
  runAutoFire(world, dt);

  // 3. Advance interceptors with limited fuel, max turn rate, terrain avoidance & swept terrain impact.
  const maxTrail = CONFIG.interceptors.trailPoints;

  for (const ic of world.interceptors) {
    if (ic.status !== 'flying') continue;

    ic.age += dt;
    ic.fuelRemaining -= dt;
    if (ic.fuelRemaining <= 0) {
      ic.status = 'expired';
      pushExplosion(world, ic.pos, 'dud');
      continue;
    }

    ic.prevPos = cloneVec3(ic.pos);

    const target = world.missiles.find((m) => m.id === ic.targetMissileId);
    if (target && target.status === 'flying' && target.tracked) {
      const ageSinceScan = Math.max(0, world.time - target.lastScanTime);
      const currentEst = addVec3(
        target.reportedPos,
        scaleVec3(target.dir, target.speed * ageSinceScan),
      );
      // Short lead-intercept prediction so tight physical hit radii collide nose-to-body cleanly.
      const distNow = distVec3(ic.pos, currentEst);
      const leadT = Math.min(0.65, distNow / (ic.speed + target.speed + 1));
      ic.lastKnownPos = addVec3(currentEst, scaleVec3(target.dir, target.speed * leadT));
      ic.trackingTarget = true;
    } else {
      ic.trackingTarget = false;
    }

    const toGoal = subVec3(ic.lastKnownPos, ic.pos);
    const distToGoal = distVec3(ic.pos, ic.lastKnownPos);
    let desiredDir = distToGoal > 1e-4 ? normalizeVec3(toGoal) : cloneVec3(ic.dir);

    // Terrain & tree-canopy avoidance lofting: climb over hills/ridges/canopy ahead.
    if (distToGoal > 18) {
      let needClimb = 0;
      for (const lookDist of [16, 32, 48]) {
        const lx = ic.pos.x + ic.dir.x * lookDist;
        const ly = ic.pos.y + ic.dir.y * lookDist;
        const lz = ic.pos.z + ic.dir.z * lookDist;
        if (lx >= 0 && lx < world.terrain.width && lz >= 0 && lz < world.terrain.depth) {
          const obsY = losHeightAt(world.terrain, lx, lz);
          const deficit = obsY + 10.0 - ly;
          if (deficit > needClimb) needClimb = deficit;
        }
      }
      if (needClimb > 0) {
        const climbBias = Math.min(2.2, needClimb * 0.14);
        desiredDir = normalizeVec3(vec3(desiredDir.x, desiredDir.y + climbBias, desiredDir.z));
      }
    }

    ic.dir = steerDirection(ic.dir, desiredDir, ic.def.turnRateRad * dt);
    ic.pos = addVec3(ic.pos, scaleVec3(ic.dir, ic.speed * dt));

    ic.history.push(cloneVec3(ic.pos));
    if (ic.history.length > maxTrail) {
      ic.history.shift();
    }

    // Swept missile hit check (tight physical body radii so explosions happen on actual contact).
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

    // Swept terrain collision check (Item 7: interceptors crash into mountains instead of flying through them).
    const terrainHit = segmentHitsTerrain(world.terrain, ic.prevPos, ic.pos);
    if (terrainHit.hit) {
      ic.status = 'crashed';
      ic.pos = cloneVec3(terrainHit.point);
      pushExplosion(world, terrainHit.point, 'intercept');
      continue;
    }

    const arrivedAtLastKnown =
      !ic.trackingTarget &&
      distVec3(ic.pos, ic.lastKnownPos) <= CONFIG.interceptors.lastKnownArriveRadius;

    if (arrivedAtLastKnown) {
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

export function isWaveComplete(world: SimWorld): boolean {
  return world.missiles.every((m) => m.status === 'impacted' || m.status === 'destroyed');
}
