import { CONFIG } from '../../config';
import { hasLineOfSight } from '../los';
import { mulberry32 } from '../rng';
import { SpatialGrid } from '../spatialGrid';
import { BIOME, biomeAt, heightAt, type Terrain } from '../terrain';
import type { Vec3 } from '../vec3';
import type { CommandResult, VersusCommand } from './commands';
import { ProjectilePool, UnitPool } from './pools';
import {
  opposingSide,
  type UnitDomain,
  type VersusCapGroup,
  type VersusPhase,
  type VersusSide,
  type VersusSideState,
  type VersusUnit,
  type VersusUnitKind,
  type VersusUnitSpec,
} from './types';
import type { VersusBaseLayout, VersusMapResult } from './versusTerrain';

export interface VersusWorld {
  readonly terrain: Terrain;
  readonly seed: number;
  readonly rng: () => number;
  readonly units: UnitPool;
  readonly projectiles: ProjectilePool;
  readonly grid: SpatialGrid;
  readonly south: VersusSideState;
  readonly north: VersusSideState;
  readonly queryScratch: number[];
  readonly sensorScratch: number[];
  readonly eyeA: Vec3;
  readonly eyeB: Vec3;
  readonly maxX: number;
  readonly maxZ: number;
  phase: VersusPhase;
  time: number;
  tickCount: number;
  sensorAccum: number;
  commandsApplied: number;
}

function getUnitSpec(kind: VersusUnitKind): VersusUnitSpec {
  return CONFIG.versus.unitSpecs[kind] as VersusUnitSpec;
}

function groundOrSeaY(terrain: Terrain, domain: UnitDomain, x: number, z: number): number {
  if (domain === 'air') return 185;
  if (domain === 'sea') return CONFIG.terrain.seaLevel;
  if (x >= 0 && x < terrain.width && z >= 0 && z < terrain.depth) {
    return heightAt(terrain, x, z);
  }
  return CONFIG.terrain.seaLevel;
}

function countSideCapGroup(world: VersusWorld, side: VersusSide, capGroup: VersusCapGroup): number {
  if (capGroup === 'none') return 0;
  const items = world.units.items;
  let count = 0;
  for (let i = 0; i < items.length; i++) {
    const u = items[i];
    if (!u.active || u.owner !== side) continue;
    if (getUnitSpec(u.kind).capGroup === capGroup) count++;
  }
  return count;
}

function isTargetDomainAllowed(allowed: readonly UnitDomain[], domain: UnitDomain): boolean {
  for (let i = 0; i < allowed.length; i++) {
    if (allowed[i] === domain) return true;
  }
  return false;
}

function isDetectedBy(u: VersusUnit, side: VersusSide): boolean {
  return side === 'south' ? u.detectedBySouth : u.detectedByNorth;
}

/**
 * Create a pure headless Versus simulation state backed by fixed-capacity object pools
 * and a zero-allocation typed-array `SpatialGrid`.
 */
export function createVersusWorld(
  terrain: Terrain,
  seed: number = CONFIG.missiles.spawnSeed,
): VersusWorld {
  const maxX = Math.max(terrain.width, CONFIG.naval.seaMaxX);
  const maxZ = terrain.depth;
  return {
    terrain,
    seed,
    rng: mulberry32(seed),
    units: new UnitPool(CONFIG.versus.pools.maxUnits),
    projectiles: new ProjectilePool(CONFIG.versus.pools.maxProjectiles),
    grid: new SpatialGrid(maxX, maxZ, CONFIG.versus.spatialGridCells, 1024),
    south: {
      side: 'south',
      budget: CONFIG.versus.startingBudget,
      incomePerSec: CONFIG.versus.baseIncomePerSec,
      portTimer: 0,
      portPayouts: 0,
      capitalUnitId: -1,
      airportUnitId: -1,
      portUnitId: -1,
      powerUnitId: -1,
      depotUnitId: -1,
      unitsDestroyed: 0,
      unitsLost: 0,
    },
    north: {
      side: 'north',
      budget: CONFIG.versus.startingBudget,
      incomePerSec: CONFIG.versus.baseIncomePerSec,
      portTimer: 0,
      portPayouts: 0,
      capitalUnitId: -1,
      airportUnitId: -1,
      portUnitId: -1,
      powerUnitId: -1,
      depotUnitId: -1,
      unitsDestroyed: 0,
      unitsLost: 0,
    },
    queryScratch: [],
    sensorScratch: [],
    eyeA: { x: 0, y: 0, z: 0 },
    eyeB: { x: 0, y: 0, z: 0 },
    maxX,
    maxZ,
    phase: 'playing',
    time: 0,
    tickCount: 0,
    sensorAccum: 0,
    commandsApplied: 0,
  };
}

export function getSideState(world: VersusWorld, side: VersusSide): VersusSideState {
  return side === 'south' ? world.south : world.north;
}

/**
 * Spawn a unit directly (used by map initialization, tests, and validated `BUILD_UNIT` commands).
 */
export function spawnVersusUnit(
  world: VersusWorld,
  owner: VersusSide,
  kind: VersusUnitKind,
  x: number,
  z: number,
  facingRad = owner === 'south' ? Math.PI : 0,
): VersusUnit | null {
  const u = world.units.alloc();
  if (!u) return null;
  const spec = getUnitSpec(kind);
  const y = groundOrSeaY(world.terrain, spec.domain, x, z);

  u.owner = owner;
  u.domain = spec.domain;
  u.kind = kind;
  u.pos.x = x;
  u.pos.y = y;
  u.pos.z = z;
  u.prevPos.x = x;
  u.prevPos.y = y;
  u.prevPos.z = z;
  u.headingRad = facingRad;
  u.speed = 0;
  u.maxSpeed = spec.speed;
  u.hp = spec.maxHp;
  u.maxHp = spec.maxHp;
  u.radius = spec.radius;
  u.sensorRange = spec.sensorRange;
  u.eyeHeight = spec.eyeHeight;
  u.ammo = spec.weapon ? spec.weapon.maxAmmo : 0;
  u.maxAmmo = spec.weapon ? spec.weapon.maxAmmo : 0;
  u.weaponCooldown = 0;
  u.orderKind = 'idle';
  u.orderTargetId = -1;
  u.orderPos.x = x;
  u.orderPos.y = y;
  u.orderPos.z = z;
  u.detectedBySouth = owner === 'south';
  u.detectedByNorth = owner === 'north';

  const sideSt = getSideState(world, owner);
  if (kind === 'capital') sideSt.capitalUnitId = u.id;
  else if (kind === 'airport') sideSt.airportUnitId = u.id;
  else if (kind === 'port') sideSt.portUnitId = u.id;
  else if (kind === 'power-plant') sideSt.powerUnitId = u.id;
  else if (kind === 'depot') sideSt.depotUnitId = u.id;
  return u;
}

/**
 * Spawn all 5 symmetric base structures (Capital, Airport, Port, Power Plant, Depot)
 * for both South and North from a generated `VersusMapResult`.
 */
export function initializeVersusBases(world: VersusWorld, map: VersusMapResult): void {
  const spawnBase = (layout: VersusBaseLayout) => {
    const facing = layout.side === 'south' ? Math.PI : 0;
    spawnVersusUnit(world, layout.side, 'capital', layout.capital.x, layout.capital.z, facing);
    spawnVersusUnit(world, layout.side, 'airport', layout.airport.x, layout.airport.z, facing);
    spawnVersusUnit(world, layout.side, 'port', layout.port.x, layout.port.z, facing);
    spawnVersusUnit(world, layout.side, 'power-plant', layout.powerPlant.x, layout.powerPlant.z, facing);
    spawnVersusUnit(world, layout.side, 'depot', layout.depot.x, layout.depot.z, facing);
  };
  spawnBase(map.southBase);
  spawnBase(map.northBase);
}

/**
 * Validate and apply a serializable command identically for local player, AI, and remote guest.
 */
export function applyVersusCommand(world: VersusWorld, cmd: VersusCommand): CommandResult {
  if (world.phase !== 'playing') {
    return { ok: false, reason: 'Match has ended' };
  }

  const sideState = getSideState(world, cmd.side);

  switch (cmd.type) {
    case 'BUILD_UNIT': {
      const spec = getUnitSpec(cmd.kind);
      if (spec.cost <= 0) {
        return { ok: false, reason: 'Cannot build base infrastructure' };
      }
      const maxAllowX = spec.domain === 'sea' || spec.domain === 'air' ? world.maxX : world.terrain.width;
      if (cmd.x < 0 || cmd.z < 0 || cmd.x > maxAllowX || cmd.z > world.maxZ) {
        return { ok: false, reason: 'Placement out of bounds' };
      }
      if (sideState.budget < spec.cost) {
        return { ok: false, reason: `Insufficient funds (need $${spec.cost})` };
      }
      // 11C Territory & facility build guards
      if (spec.domain === 'static') {
        if (cmd.side === 'south' && cmd.z < 2040) {
          return { ok: false, reason: 'Static buildings must be placed on South half (z >= 2040)' };
        }
        if (cmd.side === 'north' && cmd.z > 1960) {
          return { ok: false, reason: 'Static buildings must be placed on North half (z <= 1960)' };
        }
        if (cmd.x < world.terrain.width && biomeAt(world.terrain, cmd.x, cmd.z) === BIOME.SEA) {
          return { ok: false, reason: 'Cannot build static units in the sea' };
        }
      } else if (spec.domain === 'air') {
        const ap = world.units.getById(sideState.airportUnitId);
        if (!ap || ap.owner !== cmd.side) {
          return { ok: false, reason: 'Airbase destroyed — cannot launch new aircraft' };
        }
      } else if (spec.domain === 'sea') {
        const inSea =
          cmd.x >= 3540 ||
          (cmd.x < world.terrain.width && biomeAt(world.terrain, cmd.x, cmd.z) === BIOME.SEA);
        if (!inSea) {
          return { ok: false, reason: 'Ships must be deployed in navigable sea' };
        }
      }
      if (spec.capGroup !== 'none') {
        const cap = CONFIG.versus.caps[spec.capGroup];
        if (countSideCapGroup(world, cmd.side, spec.capGroup) >= cap) {
          return { ok: false, reason: `Cap reached for ${spec.capGroup} (${cap})` };
        }
      }
      const unit = spawnVersusUnit(
        world,
        cmd.side,
        cmd.kind,
        cmd.x,
        cmd.z,
        cmd.facingRad ?? (cmd.side === 'south' ? Math.PI : 0),
      );
      if (!unit) {
        return { ok: false, reason: 'Unit pool full' };
      }
      sideState.budget -= spec.cost;
      world.commandsApplied++;
      return { ok: true, unitId: unit.id };
    }

    case 'MOVE_GROUP':
    case 'SET_PATROL': {
      let affected = 0;
      for (let i = 0; i < cmd.unitIds.length; i++) {
        const u = world.units.getById(cmd.unitIds[i]);
        if (!u || u.owner !== cmd.side || u.domain === 'static') continue;
        const maxAllowX = u.domain === 'sea' || u.domain === 'air' ? world.maxX : world.terrain.width;
        const gx = Math.max(0, Math.min(maxAllowX, cmd.x));
        const gz = Math.max(0, Math.min(world.maxZ, cmd.z));
        u.orderKind = cmd.type === 'MOVE_GROUP' ? 'move' : 'patrol';
        u.orderTargetId = -1;
        u.orderPos.x = gx;
        u.orderPos.y = groundOrSeaY(world.terrain, u.domain, gx, gz);
        u.orderPos.z = gz;
        affected++;
      }
      if (affected === 0) {
        return { ok: false, reason: 'No valid mobile friendly units selected' };
      }
      world.commandsApplied++;
      return { ok: true, affected };
    }

    case 'ATTACK_UNIT': {
      const target = world.units.getById(cmd.targetUnitId);
      if (!target) return { ok: false, reason: 'Target not found' };
      if (target.owner === cmd.side) {
        return { ok: false, reason: 'Friendly fire blocked' };
      }
      if (!isDetectedBy(target, cmd.side)) {
        return { ok: false, reason: 'Target not detected by sensors' };
      }
      let affected = 0;
      for (let i = 0; i < cmd.unitIds.length; i++) {
        const u = world.units.getById(cmd.unitIds[i]);
        if (!u || u.owner !== cmd.side) continue;
        const spec = getUnitSpec(u.kind);
        if (!spec.weapon) continue;
        if (!isTargetDomainAllowed(spec.weapon.targetDomains, target.domain)) continue;
        u.orderKind = 'attack-unit';
        u.orderTargetId = target.id;
        u.orderPos.x = target.pos.x;
        u.orderPos.y = target.pos.y;
        u.orderPos.z = target.pos.z;
        affected++;
      }
      if (affected === 0) {
        return { ok: false, reason: 'No compatible armed friendly units selected' };
      }
      world.commandsApplied++;
      return { ok: true, affected };
    }

    case 'ATTACK_POS': {
      let affected = 0;
      for (let i = 0; i < cmd.unitIds.length; i++) {
        const u = world.units.getById(cmd.unitIds[i]);
        if (!u || u.owner !== cmd.side) continue;
        if (!getUnitSpec(u.kind).weapon) continue;
        const gx = Math.max(0, Math.min(world.maxX, cmd.x));
        const gz = Math.max(0, Math.min(world.maxZ, cmd.z));
        u.orderKind = 'attack-pos';
        u.orderTargetId = -1;
        u.orderPos.x = gx;
        u.orderPos.y = groundOrSeaY(world.terrain, 'ground', gx, gz);
        u.orderPos.z = gz;
        affected++;
      }
      if (affected === 0) {
        return { ok: false, reason: 'No armed friendly units selected' };
      }
      world.commandsApplied++;
      return { ok: true, affected };
    }

    case 'STOP_GROUP': {
      let affected = 0;
      for (let i = 0; i < cmd.unitIds.length; i++) {
        const u = world.units.getById(cmd.unitIds[i]);
        if (!u || u.owner !== cmd.side) continue;
        u.orderKind = 'idle';
        u.orderTargetId = -1;
        u.speed = 0;
        affected++;
      }
      if (affected === 0) {
        return { ok: false, reason: 'No friendly units selected' };
      }
      world.commandsApplied++;
      return { ok: true, affected };
    }

    case 'SELL_UNIT': {
      const u = world.units.getById(cmd.unitId);
      if (!u || u.owner !== cmd.side) {
        return { ok: false, reason: 'Unit not owned by side' };
      }
      const spec = getUnitSpec(u.kind);
      if (spec.cost <= 0 || u.kind === 'capital') {
        return { ok: false, reason: 'Cannot sell base infrastructure' };
      }
      sideState.budget += Math.floor(spec.cost * 0.75);
      world.units.release(u);
      world.commandsApplied++;
      return { ok: true, unitId: cmd.unitId };
    }
  }
}

/** Populate `outIds` with all active friendly units + enemy units detected by `side` (zero allocations). */
export function getVisibleUnitIdsForSide(
  world: VersusWorld,
  side: VersusSide,
  outIds: number[],
): number {
  outIds.length = 0;
  const items = world.units.items;
  let count = 0;
  for (let i = 0; i < items.length; i++) {
    const u = items[i];
    if (!u.active) continue;
    if (u.owner === side || isDetectedBy(u, side)) {
      outIds.push(u.id);
      count++;
    }
  }
  return count;
}

/** Populate `outIndices` with pool indices of projectiles visible to `side` (zero allocations). */
export function getVisibleProjectilesForSide(
  world: VersusWorld,
  side: VersusSide,
  outIndices: number[],
): number {
  outIndices.length = 0;
  const projs = world.projectiles.items;
  let count = 0;
  for (let i = 0; i < projs.length; i++) {
    const p = projs[i];
    if (!p.active) continue;
    if (p.owner === side || (side === 'south' ? p.detectedBySouth : p.detectedByNorth)) {
      outIndices.push(i);
      count++;
    }
  }
  return count;
}

/** Inline zero-allocation swept sphere-vs-sphere distance check (returns true on hit). */
function sweptHitScalar(
  ax0: number, ay0: number, az0: number,
  ax1: number, ay1: number, az1: number,
  bx0: number, by0: number, bz0: number,
  bx1: number, by1: number, bz1: number,
  combinedRadius: number,
): boolean {
  const vax = ax1 - ax0;
  const vay = ay1 - ay0;
  const vaz = az1 - az0;
  const vbx = bx1 - bx0;
  const vby = by1 - by0;
  const vbz = bz1 - bz0;
  const vx = vax - vbx;
  const vy = vay - vby;
  const vz = vaz - vbz;
  const p0x = ax0 - bx0;
  const p0y = ay0 - by0;
  const p0z = az0 - bz0;

  const vDotV = vx * vx + vy * vy + vz * vz;
  let t = 0;
  if (vDotV > 1e-12) {
    t = -(p0x * vx + p0y * vy + p0z * vz) / vDotV;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }

  const dx = p0x + vx * t;
  const dy = p0y + vy * t;
  const dz = p0z + vz * t;
  return dx * dx + dy * dy + dz * dz <= combinedRadius * combinedRadius;
}

function updateSensorsAndGrid(world: VersusWorld): void {
  const items = world.units.items;
  const grid = world.grid;
  grid.clear();

  for (let i = 0; i < items.length; i++) {
    const u = items[i];
    if (!u.active) continue;
    u.detectedBySouth = u.owner === 'south';
    u.detectedByNorth = u.owner === 'north';
    grid.insert(u.id, u.pos.x, u.pos.z);
  }

  const scratch = world.sensorScratch;
  const eyeA = world.eyeA;
  const eyeB = world.eyeB;
  const projs = world.projectiles.items;

  // Reset hostile strike missile detection flags before 10 Hz sensor sweep
  for (let i = 0; i < projs.length; i++) {
    const p = projs[i];
    if (!p.active) continue;
    p.detectedBySouth = p.owner === 'south';
    p.detectedByNorth = p.owner === 'north';
  }

  for (let i = 0; i < items.length; i++) {
    const obs = items[i];
    if (!obs.active || obs.sensorRange <= 0) continue;

    scratch.length = 0;
    grid.queryRadius(obs.pos.x, obs.pos.z, obs.sensorRange, scratch);
    eyeA.x = obs.pos.x;
    eyeA.y = obs.pos.y + obs.eyeHeight;
    eyeA.z = obs.pos.z;

    for (let j = 0; j < scratch.length; j++) {
      const tgt = world.units.getById(scratch[j]);
      if (!tgt || tgt.owner === obs.owner) continue;
      if (obs.owner === 'south' && tgt.detectedBySouth) continue;
      if (obs.owner === 'north' && tgt.detectedByNorth) continue;

      eyeB.x = tgt.pos.x;
      eyeB.y = tgt.pos.y + Math.max(4, tgt.eyeHeight * 0.5);
      eyeB.z = tgt.pos.z;

      if (hasLineOfSight(world.terrain, eyeA, eyeB, obs.sensorRange)) {
        if (obs.owner === 'south') tgt.detectedBySouth = true;
        else tgt.detectedByNorth = true;
      }
    }

    // 11C: Detect opposing airborne strike missiles with shared hasLineOfSight
    const rangeSq = obs.sensorRange * obs.sensorRange;
    for (let j = 0; j < projs.length; j++) {
      const p = projs[j];
      if (!p.active || p.owner === obs.owner || p.kind !== 'strike') continue;
      if (obs.owner === 'south' && p.detectedBySouth) continue;
      if (obs.owner === 'north' && p.detectedByNorth) continue;
      const dx = p.pos.x - obs.pos.x;
      const dz = p.pos.z - obs.pos.z;
      if (dx * dx + dz * dz > rangeSq) continue;
      if (hasLineOfSight(world.terrain, eyeA, p.pos, obs.sensorRange)) {
        if (obs.owner === 'south') p.detectedBySouth = true;
        else p.detectedByNorth = true;
      }
    }
  }
}

function applyDamageToUnit(world: VersusWorld, target: VersusUnit, damage: number): void {
  if (!target.active) return;
  target.hp -= damage;
  if (target.hp > 0) return;

  const deadOwner = target.owner;
  const killerSide = opposingSide(deadOwner);
  const wasCapital = target.kind === 'capital';

  getSideState(world, deadOwner).unitsLost++;
  getSideState(world, killerSide).unitsDestroyed++;
  world.units.release(target);

  if (wasCapital && world.phase === 'playing') {
    world.phase = killerSide === 'south' ? 'south-won' : 'north-won';
  }
}

function stepSideEconomy(world: VersusWorld, st: VersusSideState, dt: number): number {
  const econ = CONFIG.versus.economy;
  const cap = world.units.getById(st.capitalUnitId);
  const pwr = world.units.getById(st.powerUnitId);
  const port = world.units.getById(st.portUnitId);

  const cityInc = cap ? econ.cityIncomePerSec * (cap.hp / Math.max(1, cap.maxHp)) : 0;
  const powerInc = pwr ? econ.powerIncomePerSec * (pwr.hp / Math.max(1, pwr.maxHp)) : 0;
  st.incomePerSec = cityInc + powerInc;
  st.budget += st.incomePerSec * dt;

  if (port) {
    st.portTimer += dt;
    if (st.portTimer >= econ.portCycleSec) {
      st.portTimer -= econ.portCycleSec;
      st.budget += econ.portPayoutAmount;
      st.portPayouts += 1;
    }
  }
  return pwr && pwr.hp >= pwr.maxHp ? 1.0 : econ.damagedPowerReloadMult;
}

/**
 * Advance the headless Versus simulation by one fixed timestep `dt` (zero per-tick allocations).
 */
export function stepVersusWorld(world: VersusWorld, dt: number): void {
  if (world.phase !== 'playing') return;

  world.time += dt;
  world.tickCount++;
  const southReloadMult = stepSideEconomy(world, world.south, dt);
  const northReloadMult = stepSideEconomy(world, world.north, dt);
  const southDepotOk = world.units.getById(world.south.depotUnitId) !== null;
  const northDepotOk = world.units.getById(world.north.depotUnitId) !== null;

  // 10 Hz spatial grid rebuild + two-sided shared hasLineOfSight fog-of-war pass
  const sensorInterval = 1 / CONFIG.versus.sensorHz;
  world.sensorAccum += dt;
  if (world.tickCount === 1 || world.sensorAccum + 1e-6 >= sensorInterval) {
    if (world.tickCount > 1) world.sensorAccum -= sensorInterval;
    updateSensorsAndGrid(world);
  }

  const items = world.units.items;
  const query = world.queryScratch;

  // 1. Unit movement & weapon firing
  for (let i = 0; i < items.length; i++) {
    const u = items[i];
    if (!u.active) continue;

    u.prevPos.x = u.pos.x;
    u.prevPos.y = u.pos.y;
    u.prevPos.z = u.pos.z;

    if (u.weaponCooldown > 0) {
      u.weaponCooldown = Math.max(0, u.weaponCooldown - dt);
    }

    // 11C Depot-linked ammo reloading (slowed when Power Plant is damaged/destroyed)
    if (u.maxAmmo > 0 && u.ammo < u.maxAmmo) {
      const isLauncher = u.kind.startsWith('sam-') || u.kind === 'strike-launcher';
      const depotOk = u.owner === 'south' ? southDepotOk : northDepotOk;
      if (isLauncher && depotOk) {
        const pwrMult = u.owner === 'south' ? southReloadMult : northReloadMult;
        const reloadReq =
          u.kind === 'strike-launcher'
            ? CONFIG.versus.economy.strikeReloadSec
            : CONFIG.versus.economy.samReloadSec;
        u.reloadTimer += dt * pwrMult;
        if (u.reloadTimer >= reloadReq) {
          u.reloadTimer -= reloadReq;
          u.ammo++;
        }
      }
    }

    // Clear stale attack-unit orders for ALL units (including static strike launchers!)
    if (u.orderKind === 'attack-unit') {
      const tgt = world.units.getById(u.orderTargetId);
      if (!tgt || tgt.owner === u.owner || !isDetectedBy(tgt, u.owner)) {
        u.orderKind = 'idle';
        u.orderTargetId = -1;
      }
    }

    // Mobile unit steering toward order position (in-place mutations only)
    if (u.maxSpeed > 0 && u.orderKind !== 'idle') {
      let gx = u.orderPos.x;
      let gz = u.orderPos.z;
      if (u.orderKind === 'attack-unit') {
        const tgt = world.units.getById(u.orderTargetId);
        if (tgt && tgt.owner !== u.owner && isDetectedBy(tgt, u.owner)) {
          gx = tgt.pos.x;
          gz = tgt.pos.z;
          u.orderPos.x = gx;
          u.orderPos.z = gz;
        }
      }
      if (u.orderKind === 'patrol' && u.domain === 'air') {
        const ox = gx + Math.cos(world.time * 0.65 + u.id) * 260;
        const oz = gz + Math.sin(world.time * 0.65 + u.id) * 260;
        gx = ox;
        gz = oz;
      }

      const dx = gx - u.pos.x;
      const dz = gz - u.pos.z;
      const dist = Math.hypot(dx, dz);
      const stopDist = u.orderKind === 'attack-unit' ? 320 : 28;
      if (dist > stopDist) {
        const step = Math.min(dist, u.maxSpeed * dt);
        const inv = 1 / dist;
        u.headingRad = Math.atan2(dx, dz);
        u.pos.x = Math.max(0, Math.min(world.maxX, u.pos.x + dx * inv * step));
        u.pos.z = Math.max(0, Math.min(world.maxZ, u.pos.z + dz * inv * step));
        u.speed = u.maxSpeed;
      } else {
        u.speed = 0;
        if (u.orderKind === 'move') u.orderKind = 'idle';
      }
    }

    // Weapon firing (respects cooldown, ammo, range, domain filter, and fog of war)
    const spec = getUnitSpec(u.kind);
    const w = spec.weapon;
    if (!w || u.weaponCooldown > 0 || u.ammo <= 0) continue;

    let fireTargetId = -1;
    let fireTargetProjId = -1;
    let tx = 0;
    let ty = 0;
    let tz = 0;
    let hasTarget = false;

    // 11C: SAMs, Rafales & Large Destroyers prioritize intercepting detected hostile strike missiles!
    const canInterceptAir =
      w.kind === 'sam' || w.kind === 'aam' || w.kind === 'aa-sam';
    if (canInterceptAir) {
      const projs = world.projectiles.items;
      let bestProjDistSq = w.range * w.range;
      for (let j = 0; j < projs.length; j++) {
        const ep = projs[j];
        if (!ep.active || ep.owner === u.owner || ep.kind !== 'strike') continue;
        const seen = u.owner === 'south' ? ep.detectedBySouth : ep.detectedByNorth;
        if (!seen) continue;
        const dSq = (ep.pos.x - u.pos.x) ** 2 + (ep.pos.z - u.pos.z) ** 2;
        if (dSq < bestProjDistSq) {
          bestProjDistSq = dSq;
          fireTargetProjId = ep.id;
          tx = ep.pos.x;
          ty = ep.pos.y;
          tz = ep.pos.z;
          hasTarget = true;
        }
      }
    }

    if (!hasTarget && u.orderKind === 'attack-pos') {
      const distSq = (u.orderPos.x - u.pos.x) ** 2 + (u.orderPos.z - u.pos.z) ** 2;
      if (distSq <= w.range * w.range) {
        tx = u.orderPos.x;
        ty = u.orderPos.y + 8;
        tz = u.orderPos.z;
        hasTarget = true;
        u.orderKind = 'idle';
      }
    } else if (!hasTarget && u.orderKind === 'attack-unit') {
      const tgt = world.units.getById(u.orderTargetId);
      if (
        tgt &&
        tgt.owner !== u.owner &&
        isDetectedBy(tgt, u.owner) &&
        isTargetDomainAllowed(w.targetDomains, tgt.domain)
      ) {
        const distSq = (tgt.pos.x - u.pos.x) ** 2 + (tgt.pos.z - u.pos.z) ** 2;
        if (distSq <= w.range * w.range) {
          fireTargetId = tgt.id;
          tx = tgt.pos.x;
          ty = tgt.pos.y + Math.max(4, tgt.eyeHeight * 0.4);
          tz = tgt.pos.z;
          hasTarget = true;
          if (u.kind === 'strike-launcher') {
            u.orderKind = 'idle';
            u.orderTargetId = -1;
          }
        }
      }
    } else if (!hasTarget) {
      // Auto-acquire nearest detected hostile target in allowed domain via SpatialGrid
      query.length = 0;
      world.grid.queryRadius(u.pos.x, u.pos.z, w.range, query);
      let bestDistSq = w.range * w.range;
      for (let j = 0; j < query.length; j++) {
        const cand = world.units.getById(query[j]);
        if (!cand || cand.owner === u.owner) continue;
        if (!isDetectedBy(cand, u.owner)) continue;
        if (!isTargetDomainAllowed(w.targetDomains, cand.domain)) continue;
        const dSq = (cand.pos.x - u.pos.x) ** 2 + (cand.pos.z - u.pos.z) ** 2;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          fireTargetId = cand.id;
          tx = cand.pos.x;
          ty = cand.pos.y + Math.max(4, cand.eyeHeight * 0.4);
          tz = cand.pos.z;
          hasTarget = true;
        }
      }
    }

    if (!hasTarget) continue;

    const proj = world.projectiles.alloc();
    if (!proj) continue;

    const sx = u.pos.x;
    const sy = u.pos.y + Math.max(8, u.eyeHeight);
    const sz = u.pos.z;
    const dx = tx - sx;
    const dy = ty - sy;
    const dz = tz - sz;
    const len = Math.hypot(dx, dy, dz) || 1;

    proj.owner = u.owner;
    proj.sourceUnitId = u.id;
    proj.kind = w.kind;
    proj.pos.x = sx;
    proj.pos.y = sy;
    proj.pos.z = sz;
    proj.prevPos.x = sx;
    proj.prevPos.y = sy;
    proj.prevPos.z = sz;
    proj.speed = w.projectileSpeed;
    proj.vel.x = (dx / len) * w.projectileSpeed;
    proj.vel.y = (dy / len) * w.projectileSpeed;
    proj.vel.z = (dz / len) * w.projectileSpeed;
    proj.damage = w.damage;
    proj.targetUnitId = fireTargetId;
    proj.targetProjId = fireTargetProjId;
    proj.detectedBySouth = u.owner === 'south';
    proj.detectedByNorth = u.owner === 'north';
    proj.targetPos.x = tx;
    proj.targetPos.y = ty;
    proj.targetPos.z = tz;
    proj.maxAge = Math.min(24, len / Math.max(40, w.projectileSpeed) + 3.0);
    proj.hitRadius = w.hitRadius;

    u.ammo--;
    u.weaponCooldown = w.cooldownSec;
  }

  // 2. Pooled projectile stepping & swept-sphere hit detection via SpatialGrid
  const projs = world.projectiles.items;
  for (let i = 0; i < projs.length; i++) {
    const p = projs[i];
    if (!p.active) continue;

    p.age += dt;
    if (p.age >= p.maxAge) {
      world.projectiles.release(p);
      continue;
    }

    p.prevPos.x = p.pos.x;
    p.prevPos.y = p.pos.y;
    p.prevPos.z = p.pos.z;

    // 11C: Interceptor homing on hostile strike missile
    if (p.targetProjId >= 0) {
      let targetProj = null;
      for (let j = 0; j < projs.length; j++) {
        const cand = projs[j];
        if (cand.active && cand.id === p.targetProjId && cand.owner !== p.owner) {
          targetProj = cand;
          break;
        }
      }
      if (targetProj) {
        const dx = targetProj.pos.x - p.pos.x;
        const dy = targetProj.pos.y - p.pos.y;
        const dz = targetProj.pos.z - p.pos.z;
        const len = Math.hypot(dx, dy, dz) || 1;
        const blend = Math.min(1, dt * 8);
        const nx = p.vel.x + ((dx / len) * p.speed - p.vel.x) * blend;
        const ny = p.vel.y + ((dy / len) * p.speed - p.vel.y) * blend;
        const nz = p.vel.z + ((dz / len) * p.speed - p.vel.z) * blend;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        p.vel.x = (nx / nLen) * p.speed;
        p.vel.y = (ny / nLen) * p.speed;
        p.vel.z = (nz / nLen) * p.speed;

        p.pos.x += p.vel.x * dt;
        p.pos.y += p.vel.y * dt;
        p.pos.z += p.vel.z * dt;

        if (
          sweptHitScalar(
            p.prevPos.x, p.prevPos.y, p.prevPos.z,
            p.pos.x, p.pos.y, p.pos.z,
            targetProj.prevPos.x, targetProj.prevPos.y, targetProj.prevPos.z,
            targetProj.pos.x, targetProj.pos.y, targetProj.pos.z,
            p.hitRadius + targetProj.hitRadius + 10,
          )
        ) {
          if (world.rng() < CONFIG.versus.economy.samInterceptHitChance) {
            world.projectiles.release(targetProj);
          }
          world.projectiles.release(p);
        }
        continue;
      }
      p.targetProjId = -1;
    }

    // Gentle homing if tracking an active target unit
    if (p.targetUnitId >= 0) {
      const tgt = world.units.getById(p.targetUnitId);
      if (tgt) {
        const dx = tgt.pos.x - p.pos.x;
        const dy = tgt.pos.y + Math.max(4, tgt.eyeHeight * 0.4) - p.pos.y;
        const dz = tgt.pos.z - p.pos.z;
        const len = Math.hypot(dx, dy, dz) || 1;
        const blend = Math.min(1, dt * 6);
        const nx = p.vel.x + ((dx / len) * p.speed - p.vel.x) * blend;
        const ny = p.vel.y + ((dy / len) * p.speed - p.vel.y) * blend;
        const nz = p.vel.z + ((dz / len) * p.speed - p.vel.z) * blend;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        p.vel.x = (nx / nLen) * p.speed;
        p.vel.y = (ny / nLen) * p.speed;
        p.vel.z = (nz / nLen) * p.speed;
      }
    }

    // Strike missiles cruise at ~95 m over central ridges, then dive in final 350 m
    if (p.kind === 'strike') {
      const dRem = Math.hypot(p.targetPos.x - p.pos.x, p.targetPos.z - p.pos.z);
      const goalY = dRem > 350 ? 95 : p.targetPos.y;
      const dy = goalY - p.pos.y;
      p.vel.y += (Math.max(-p.speed * 0.45, Math.min(p.speed * 0.45, dy * 1.4)) - p.vel.y) * Math.min(1, dt * 4);
    }

    p.pos.x += p.vel.x * dt;
    p.pos.y += p.vel.y * dt;
    p.pos.z += p.vel.z * dt;

    // Query nearby units via SpatialGrid for swept hit
    query.length = 0;
    const stepLen = p.speed * dt;
    world.grid.queryRadius(p.pos.x, p.pos.z, p.hitRadius + stepLen + 165, query);

    let hit = false;
    for (let j = 0; j < query.length; j++) {
      const cand = world.units.getById(query[j]);
      if (!cand || cand.owner === p.owner) continue;
      const combinedR = p.hitRadius + cand.radius * 0.55;
      if (
        sweptHitScalar(
          p.prevPos.x, p.prevPos.y, p.prevPos.z,
          p.pos.x, p.pos.y, p.pos.z,
          cand.prevPos.x, cand.prevPos.y, cand.prevPos.z,
          cand.pos.x, cand.pos.y, cand.pos.z,
          combinedR,
        )
      ) {
        applyDamageToUnit(world, cand, p.damage);
        world.projectiles.release(p);
        hit = true;
        break;
      }
    }
    if (hit) continue;

    // Coordinate strike detonation when close to targetPos
    if (p.targetUnitId < 0) {
      const dx = p.targetPos.x - p.pos.x;
      const dz = p.targetPos.z - p.pos.z;
      if (dx * dx + dz * dz <= (p.hitRadius + stepLen) ** 2) {
        world.projectiles.release(p);
      }
    }
  }
}
