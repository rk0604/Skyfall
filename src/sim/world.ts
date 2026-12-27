import { CONFIG } from '../config';
import { hasLineOfSight } from './los';
import { createWave, sampleRoute, type Missile } from './missiles';
import { heightAt, type Terrain } from './terrain';
import { cloneVec3, vec3, type Vec3 } from './vec3';

export type GamePhase = 'setup' | 'wave';
export type UnitType = 'radar' | 'launcher';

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
  missiles: Missile[];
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
    missiles: createWave(terrain),
    cityHits: 0,
  };
}

export function unitCost(type: UnitType): number {
  return type === 'radar' ? CONFIG.radar.cost : CONFIG.launcher.cost;
}

export function unitRange(type: UnitType): number {
  return type === 'radar' ? CONFIG.radar.range : CONFIG.launcher.range;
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
  const eyeOffset = type === 'radar' ? CONFIG.radar.dishHeight : 3.0;

  const unit: PlacedUnit = {
    id: world.nextUnitId++,
    type,
    pos: vec3(x, groundY, z),
    eyePos: vec3(x, groundY + eyeOffset, z),
    range,
    cost,
    ammo: type === 'launcher' ? CONFIG.launcher.ammoPerLauncher : 0,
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

export function startWave(world: SimWorld): boolean {
  if (world.phase !== 'setup') return false;
  world.phase = 'wave';
  world.time = 0;
  world.cityHits = 0;
  world.paused = false;
  world.missiles = createWave(world.terrain);
  return true;
}

export function resetToSetup(world: SimWorld): void {
  world.phase = 'setup';
  world.budget = CONFIG.economy.startingBudget;
  world.units = [];
  world.nextUnitId = 1;
  world.time = 0;
  world.paused = false;
  world.slowMo = false;
  world.cityHits = 0;
  world.missiles = createWave(world.terrain);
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

/** Advance simulation by one fixed timestep `dt` (seconds). */
export function stepWorld(world: SimWorld, dt: number): void {
  if (world.paused || world.phase !== 'wave') return;
  world.time += dt;

  const city = CONFIG.city;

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

    // Advance along route.
    m.prevPos = cloneVec3(m.pos);
    m.distance += m.speed * dt;

    if (m.distance >= m.route.totalLength) {
      const end = sampleRoute(m.route, m.route.totalLength);
      m.pos = end.pos;
      m.dir = end.dir;
      m.status = 'impacted';
      m.tracked = false;
      world.cityHits += 1;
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
      continue;
    }

    m.tracked = isPositionTracked(world, m.pos);
  }
}

/** Returns true when all missiles in the wave have either impacted or been destroyed. */
export function isWaveComplete(world: SimWorld): boolean {
  return world.missiles.every((m) => m.status === 'impacted' || m.status === 'destroyed');
}
