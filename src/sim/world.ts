import { CONFIG } from '../config';
import {
  createAirUnit,
  evaluateAwacsTracking,
  isAirUnitAirborne,
  stepAirForce,
  type FriendlyAirUnit,
  type FriendlyAirUnitKind,
} from './airforce';
import {
  getInterceptorDef,
  getRadarDef,
  getThreatDef,
  INTERCEPTOR_CATALOG,
  type InterceptorDef,
  type InterceptorVariantId,
  type RadarDef,
  type RadarVariantId,
} from './catalog';
import { segmentHitsTerrain, sweptSphereHit } from './collision';
import { hasLineOfSight, hasRadarDetection } from './los';
import {
  createWave,
  sampleRoute,
  type BridgeTargetSpec,
  type Missile,
  type UnitTargetSpec,
  type WaveFacilityTargets,
} from './missiles';
import {
  createAirportFleet,
  createAirportState,
  createPowerPlantState,
  powerPlantRadarRefreshMult,
  powerPlantReloadSpeedMult,
  stepAirportFleet,
  type AirportState,
  type FriendlyAircraft,
  type PowerPlantState,
} from './facilities';
import {
  buildWaterNavGrid,
  canCarrierOperate,
  canShipDetectTarget,
  createCarrierAirWing,
  createNavalShip,
  findWaterPath,
  pickFriendlyShipSpawn,
  selectNavalTarget,
  spawnEnemyFleet,
  stepNavalFleet,
  type CarrierAircraft,
  type FriendlyNavalMissile,
  type NavalAaMissile,
  type NavalShell,
  type NavalShip,
  type ShipClassId,
  type WaterNavGrid,
} from './naval';
import {
  createPortState,
  damageCrane,
  damageShip,
  stepPort,
  workingCraneCount,
  type PortState,
} from './port';
import { mulberry32 } from './rng';
import {
  bridgeMidpoint,
  buildRouteToLauncher,
  commitRoadSegment,
  computeShortestPathTree,
  createRoadGraph,
  destroyBridgeEdge,
  getIntactBridges,
  repairAllBridges,
  type CachedRoadTree,
  type ResupplyRoute,
  type RoadGraph,
} from './roads';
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
export type LauncherResupplyState = 'idle' | 'no-route' | 'en-route' | 'reloading';
export type TruckStatus = 'en-route' | 'reloading' | 'returning' | 'done' | 'destroyed';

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
  /** 8D: True once destroyed by a Launcher Hunter (removes radar coverage / zeroes launcher ammo). */
  destroyed: boolean;
  /** Resupply state for launchers (7C). */
  resupplyState: LauncherResupplyState;
  assignedTruckId: number | null;
  reloadTimer: number;
  resupplyCooldown: number;
  hasRoadRoute: boolean;
  estimatedTripSec: number;
}

export interface ResupplyTruck {
  readonly id: number;
  readonly targetLauncherId: number;
  status: TruckStatus;
  pos: Vec3;
  prevPos: Vec3;
  dir: Vec3;
  waypoints: Vec3[];
  waypointEdgeIds: number[];
  edgeIds: number[];
  wpIndex: number;
  currentEdgeId: number;
  remainingDist: number;
  reloadTimer: number;
  routeVersion: number;
}

export interface Interceptor {
  readonly id: number;
  readonly variantId: InterceptorVariantId;
  readonly def: InterceptorDef;
  readonly launcherId: number;
  readonly launchPos: Vec3;
  readonly targetMissileId: number;
  /** Optional target ID when intercepting a tracked enemy carrier aircraft (Su-57). */
  readonly targetCarrierAirId?: number;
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
  /** 8B: true after rolling a miss; flies past target briefly and self-destructs. */
  missedTarget: boolean;
  missFlyPastTimer: number;
  /** Missile IDs this interceptor has already rolled hit odds against (prevents re-rolling on fly-past). */
  readonly rolledMissileIds: number[];
  /** Recent positions for rendering the exhaust trail. */
  readonly history: Vec3[];
}

export interface SimExplosion {
  readonly id: number;
  readonly pos: Vec3;
  readonly kind: ExplosionKind;
  readonly createdAt: number;
}

export type CityDistrictId = (typeof CONFIG.city.districts)[number]['id'];

export interface CityDistrictState {
  readonly id: CityDistrictId;
  readonly name: string;
  readonly shortName: string;
  readonly x: number;
  readonly z: number;
  readonly hitRadius: number;
  hp: number;
  readonly maxHp: number;
}

export function createCityDistricts(): CityDistrictState[] {
  return CONFIG.city.districts.map((d) => ({
    id: d.id,
    name: d.name,
    shortName: d.shortName,
    x: d.x,
    z: d.z,
    hitRadius: d.hitRadius,
    hp: d.maxHp,
    maxHp: d.maxHp,
  }));
}

export interface SimWorld {
  terrain: Terrain;
  phase: GamePhase;
  budget: number;
  /** Testing sandbox flag: when true, units & roads cost $0 and ignore budget limits. */
  unlimitedBudget: boolean;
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
  interceptorsMissed: number;
  explosions: SimExplosion[];
  nextExplosionId: number;
  cityHits: number;
  /** 9B: Individually damageable city districts (Downtown, Residential, Industrial). */
  cityDistricts: CityDistrictState[];
  /** 7C Road/bridge graph, cached route tree (recomputed ONLY when network changes), and trucks. */
  roadGraph: RoadGraph;
  roadTree: CachedRoadTree;
  lastCachedRoadVersion: number;
  routeRecomputeCount: number;
  launcherRoutes: Map<number, ResupplyRoute | null>;
  roadUndoStack: { edgeIds: number[]; cost: number }[];
  trucks: ResupplyTruck[];
  nextTruckId: number;
  bridgesDestroyed: number;
  trucksDestroyed: number;
  /** 7D Airport, Power Plant, Friendly Aircraft (never targetable!), and Score. */
  airport: AirportState;
  powerPlant: PowerPlantState;
  aircraft: FriendlyAircraft[];
  /** 9C Coastal Port (docks, cranes, cargo ships & unloading income). */
  port: PortState;
  /** 9E Buyable Friendly Air Force (Rafale interceptors & E-3 AWACS based at the airport). */
  airUnits: FriendlyAirUnit[];
  nextAirUnitId: number;
  airUnitsLost: number;
  /** 10A-10D Naval Warfare (water A* nav grid, friendly & enemy fleets, pooled shells & cruise missiles). */
  waterNav: WaterNavGrid;
  navalShips: NavalShip[];
  carrierAircraft: CarrierAircraft[];
  navalShells: NavalShell[];
  friendlyNavalMissiles: FriendlyNavalMissile[];
  navalAaMissiles: NavalAaMissile[];
  nextNavalShipId: number;
  nextCarrierAirId: number;
  nextNavalProjId: number;
  enemyFleetConfig: Record<ShipClassId, number>;
  friendlyShipsLost: number;
  enemyShipsSunk: number;
  score: number;
  planesLost: number;
  airportBuildingsLost: number;
  /** 8D: Defence units destroyed by Launcher Hunters + monotonic radar coverage version. */
  unitsDestroyed: number;
  radarCoverageVersion: number;
  /** 8D: Configurable incoming missile count, spawn frequency multiplier, and active wave seed. */
  waveMissileCount: number;
  waveSpawnRateMult: number;
  waveSeed: number;
}

export function createWorld(terrain: Terrain): SimWorld {
  const roadGraph = createRoadGraph(terrain);
  const roadTree = computeShortestPathTree(roadGraph);
  const airport = createAirportState(terrain);
  const powerPlant = createPowerPlantState();
  const aircraft = createAirportFleet(terrain);
  const port = createPortState(terrain.seed);
  const waterNav = buildWaterNavGrid(terrain);
  return {
    terrain,
    phase: 'setup',
    budget: CONFIG.economy.startingBudget,
    unlimitedBudget: false,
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
    interceptorsMissed: 0,
    explosions: [],
    nextExplosionId: 1,
    cityHits: 0,
    cityDistricts: createCityDistricts(),
    roadGraph,
    roadTree,
    lastCachedRoadVersion: roadGraph.version,
    routeRecomputeCount: 1,
    launcherRoutes: new Map(),
    roadUndoStack: [],
    trucks: [],
    nextTruckId: 1,
    bridgesDestroyed: 0,
    trucksDestroyed: 0,
    airport,
    powerPlant,
    aircraft,
    port,
    airUnits: [],
    nextAirUnitId: 1,
    airUnitsLost: 0,
    waterNav,
    navalShips: [],
    carrierAircraft: [],
    navalShells: [],
    friendlyNavalMissiles: [],
    navalAaMissiles: [],
    nextNavalShipId: 1,
    nextCarrierAirId: 1,
    nextNavalProjId: 1,
    enemyFleetConfig: { ...CONFIG.naval.defaultEnemyCounts },
    friendlyShipsLost: 0,
    enemyShipsSunk: 0,
    score: 0,
    planesLost: 0,
    airportBuildingsLost: 0,
    unitsDestroyed: 0,
    radarCoverageVersion: 1,
    waveMissileCount: CONFIG.missiles.count,
    waveSpawnRateMult: 1.0,
    waveSeed: CONFIG.missiles.spawnSeed,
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

/** Total city health derived from the sum of all surviving city districts (9B). */
export function cityHealth(world: SimWorld): number {
  let sum = 0;
  for (const d of world.cityDistricts) {
    if (d.hp > 0) sum += d.hp;
  }
  return sum;
}

/**
 * 9B: Apply damage to the nearest standing city district at `impactPos`.
 * Updates `world.cityHits` from aggregate district damage and deducts cityHit score.
 */
export function damageCityAt(
  world: SimWorld,
  impactPos: Vec3,
  damage = 1,
): CityDistrictState | null {
  let target: CityDistrictState | null = null;
  let bestDistSq = Infinity;
  for (const d of world.cityDistricts) {
    if (d.hp <= 0) continue;
    const dx = d.x - impactPos.x;
    const dz = d.z - impactPos.z;
    const dSq = dx * dx + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      target = d;
    }
  }
  if (!target) return null;

  const dealt = Math.min(target.hp, Math.max(1, damage));
  target.hp -= dealt;
  const maxHp = world.cityDistricts.reduce((acc, d) => acc + d.maxHp, 0);
  world.cityHits = Math.max(0, maxHp - cityHealth(world));
  world.score += CONFIG.scoring.cityHit;
  pushExplosion(world, impactPos, 'city');
  return target;
}

/**
 * Recompute shortest-path tree and cached launcher routes ONLY when the road
 * network version has changed (road built, bridge destroyed, bridge repaired).
 */
export function syncRoadRouteCache(world: SimWorld): boolean {
  if (world.lastCachedRoadVersion === world.roadGraph.version) {
    return false;
  }

  world.roadTree = computeShortestPathTree(world.roadGraph);
  world.lastCachedRoadVersion = world.roadGraph.version;
  world.routeRecomputeCount += 1;

  for (const u of world.units) {
    if (u.type !== 'launcher' || u.destroyed) continue;
    const route = buildRouteToLauncher(world.roadGraph, world.roadTree, world.terrain, u.pos);
    world.launcherRoutes.set(u.id, route);
    u.hasRoadRoute = route !== null;
    u.estimatedTripSec = route ? route.estimatedSec : 0;
  }

  // Revalidate active trucks against the updated road/bridge graph.
  for (const truck of world.trucks) {
    if (truck.status !== 'en-route' && truck.status !== 'returning') continue;
    // Check if any remaining edge along the truck's planned path is now destroyed.
    const remainingBroken = truck.waypointEdgeIds
      .slice(Math.max(0, truck.wpIndex))
      .some((eid) => {
        if (eid < 0) return false;
        const e = world.roadGraph.edges.find((ed) => ed.id === eid);
        return e?.destroyed === true;
      });
    if (!remainingBroken) continue;

    if (truck.status === 'returning') {
      // Returning truck blocked by blown bridge terminates cleanly.
      truck.status = 'done';
      continue;
    }

    // En-route truck blocked: try alternate cached route if one exists; else abort delivery.
    const launcher = world.units.find((u) => u.id === truck.targetLauncherId);
    const newRoute = launcher ? world.launcherRoutes.get(launcher.id) ?? null : null;
    if (!launcher || !newRoute) {
      truck.status = 'done';
      if (launcher && launcher.assignedTruckId === truck.id) {
        launcher.assignedTruckId = null;
        if (launcher.ammo === 0) launcher.resupplyState = 'no-route';
      }
    } else {
      // Reroute truck from nearest reachable point on the alternate intact route.
      let bestIdx = 0;
      let bestD = Infinity;
      for (let i = 0; i < newRoute.waypoints.length; i++) {
        const d = distSqVec3(truck.pos, newRoute.waypoints[i]);
        if (d < bestD) {
          bestD = d;
          bestIdx = i;
        }
      }
      truck.waypoints = [cloneVec3(truck.pos), ...newRoute.waypoints.slice(bestIdx).map(cloneVec3)];
      truck.waypointEdgeIds = [-1, ...newRoute.waypointEdgeIds.slice(bestIdx)];
      truck.edgeIds = [...newRoute.edgeIds];
      truck.wpIndex = 1;
      truck.routeVersion = world.roadGraph.version;
      truck.remainingDist = computePolylineRemaining(truck.waypoints, truck.wpIndex, truck.pos);
    }
  }

  return true;
}

function computePolylineRemaining(waypoints: readonly Vec3[], wpIndex: number, curPos: Vec3): number {
  if (wpIndex >= waypoints.length) return 0;
  let dist = Math.hypot(waypoints[wpIndex].x - curPos.x, waypoints[wpIndex].z - curPos.z);
  for (let i = wpIndex; i < waypoints.length - 1; i++) {
    dist += Math.hypot(waypoints[i + 1].x - waypoints[i].x, waypoints[i + 1].z - waypoints[i].z);
  }
  return dist;
}

/**
 * Place a road (and automatic river bridges if crossing BIOME.RIVER) between two
 * world points. Allowed during both setup AND mid-wave, paid from `world.budget`.
 */
export function placeRoadSegment(
  world: SimWorld,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): { ok: boolean; reason?: string; cost: number; endNodeId?: number; bridgeCount: number } {
  if (world.phase !== 'setup' && world.phase !== 'wave') {
    return { ok: false, reason: 'Cannot build roads after wave ends', cost: 0, bridgeCount: 0 };
  }
  const availBudget = world.unlimitedBudget ? Number.MAX_SAFE_INTEGER : world.budget;
  const res = commitRoadSegment(world.roadGraph, world.terrain, ax, az, bx, bz, availBudget);
  if (!res.ok) {
    return { ok: false, reason: res.reason, cost: 0, bridgeCount: 0 };
  }
  if (!world.unlimitedBudget) world.budget -= res.cost;
  if (world.phase === 'setup') {
    world.roadUndoStack.push({ edgeIds: res.addedEdgeIds, cost: world.unlimitedBudget ? 0 : res.cost });
  }
  syncRoadRouteCache(world);
  return {
    ok: true,
    cost: res.cost,
    endNodeId: res.endNodeId,
    bridgeCount: res.evaluation.bridgeCount,
  };
}

/** Undo the last placed road segment during setup, refunding its cost and updating routes. */
export function undoLastRoad(world: SimWorld): boolean {
  if (world.phase !== 'setup' || world.roadUndoStack.length === 0) return false;
  const last = world.roadUndoStack.pop()!;
  const removeSet = new Set(last.edgeIds);
  world.roadGraph.edges = world.roadGraph.edges.filter((e) => !removeSet.has(e.id));
  // Prune orphaned non-depot nodes no longer referenced by any edge.
  const usedNodes = new Set<number>([world.roadGraph.depotNodeId]);
  for (const e of world.roadGraph.edges) {
    usedNodes.add(e.a);
    usedNodes.add(e.b);
  }
  world.roadGraph.nodes = world.roadGraph.nodes.filter((n) => usedNodes.has(n.id));
  world.roadGraph.version++;
  world.budget += last.cost;
  syncRoadRouteCache(world);
  return true;
}

/** Destroy an intact bridge, wreck any truck currently on it, and trigger one route recalculation. */
export function destroyBridge(world: SimWorld, edgeId: number): boolean {
  const edge = destroyBridgeEdge(world.roadGraph, edgeId);
  if (!edge) return false;
  world.bridgesDestroyed += 1;
  world.score += CONFIG.scoring.bridgeDestroyed;
  const mid = bridgeMidpoint(world.roadGraph, edge);
  pushExplosion(world, mid, 'city');

  // Any truck currently driving across the destroyed bridge is destroyed too.
  for (const truck of world.trucks) {
    if (
      (truck.status === 'en-route' || truck.status === 'returning') &&
      truck.currentEdgeId === edgeId
    ) {
      destroyTruck(world, truck.id);
    }
  }

  syncRoadRouteCache(world);
  return true;
}

/** Destroy an active resupply truck (from missile blast or blown bridge). */
export function destroyTruck(world: SimWorld, truckId: number): boolean {
  const truck = world.trucks.find((t) => t.id === truckId);
  if (!truck || truck.status === 'destroyed' || truck.status === 'done') return false;
  truck.status = 'destroyed';
  world.trucksDestroyed += 1;
  world.score += CONFIG.scoring.truckDestroyed;
  pushExplosion(world, truck.pos, 'intercept');

  const launcher = world.units.find((u) => u.id === truck.targetLauncherId);
  if (launcher && launcher.assignedTruckId === truck.id) {
    launcher.assignedTruckId = null;
    launcher.reloadTimer = 0;
    launcher.resupplyCooldown = CONFIG.resupply.truckRespawnDelaySec;
    if (launcher.ammo === 0) {
      launcher.resupplyState = launcher.hasRoadRoute ? 'idle' : 'no-route';
    }
  }
  return true;
}

/** Damage the airport runway (stops all takeoffs & landings) and deduct score. */
export function damageRunway(world: SimWorld): void {
  if (!world.airport.runwayDamaged) {
    world.airport.runwayDamaged = true;
    world.score += CONFIG.scoring.runwayHit;
    // 9E: Ground all parked player aircraft immediately when runway is damaged.
    for (const au of world.airUnits) {
      if (au.phase === 'parked') au.phase = 'grounded';
    }
  }
  pushExplosion(world, world.airport.runwayPos, 'city');
}

/** 9E: Purchase a Rafale fighter or E-3 AWACS based at the airport. */
export function buyAirUnit(
  world: SimWorld,
  kind: FriendlyAirUnitKind,
): { ok: boolean; unit?: FriendlyAirUnit; reason?: string } {
  const cfg = kind === 'rafale' ? CONFIG.airforce.rafale : CONFIG.airforce.awacs;
  const existing = world.airUnits.filter((u) => u.kind === kind && u.phase !== 'destroyed');
  if (existing.length >= cfg.maxCount) {
    return { ok: false, reason: `Max ${cfg.maxCount} ${kind === 'rafale' ? 'Rafales' : 'AWACS'} active` };
  }
  if (!world.unlimitedBudget && world.budget < cfg.cost) {
    return { ok: false, reason: `Need $${cfg.cost} to buy ${kind === 'rafale' ? 'Rafale' : 'AWACS'}` };
  }
  if (!world.unlimitedBudget) world.budget -= cfg.cost;
  const unit = createAirUnit(world.nextAirUnitId++, kind, existing.length, world.airport.runwayDamaged);
  world.airUnits.push(unit);
  return { ok: true, unit };
}

/** 9E: Order a player Rafale or AWACS to patrol / orbit around (x, z). */
export function commandAirUnitPatrol(
  world: SimWorld,
  unitId: number,
  x: number,
  z: number,
): { ok: boolean; reason?: string } {
  const u = world.airUnits.find((a) => a.id === unitId && a.phase !== 'destroyed');
  if (!u) return { ok: false, reason: 'Aircraft not found' };

  const alt = u.kind === 'rafale' ? CONFIG.airforce.rafale.cruiseAlt : CONFIG.airforce.awacs.cruiseAlt;
  u.patrolCenter = vec3(x, alt, z);
  u.assignedTargetMissileId = null;

  if (u.phase === 'parked' || u.phase === 'grounded') {
    if (world.airport.runwayDamaged) {
      u.phase = 'grounded';
      return { ok: false, reason: 'Runway damaged — aircraft grounded' };
    }
    const A = CONFIG.airport;
    u.phase = 'takeoff';
    u.pos = vec3(A.runwayStartX + 24, A.groundY + 3.2, A.runwayZ);
    u.prevPos = cloneVec3(u.pos);
    u.dir = vec3(1, 0, 0);
    u.speed = 24;
  } else if (u.phase === 'patrol' || u.phase === 'engaging' || u.phase === 'rtb') {
    u.phase = 'transit';
  }
  return { ok: true };
}

/** 9E: Order a player Rafale to intercept a specific tracked enemy missile. */
export function commandAirUnitTarget(
  world: SimWorld,
  unitId: number,
  missileId: number,
): { ok: boolean; reason?: string } {
  const u = world.airUnits.find((a) => a.id === unitId && a.phase !== 'destroyed');
  if (!u || u.kind !== 'rafale') return { ok: false, reason: 'Select a Rafale to engage targets' };
  const target = world.missiles.find((m) => m.id === missileId && m.status === 'flying' && m.tracked);
  if (!target) return { ok: false, reason: 'Target not tracked' };

  u.assignedTargetMissileId = target.id;
  u.patrolCenter = vec3(target.pos.x, CONFIG.airforce.rafale.cruiseAlt, target.pos.z);

  if (u.phase === 'parked' || u.phase === 'grounded') {
    if (world.airport.runwayDamaged) {
      u.phase = 'grounded';
      return { ok: false, reason: 'Runway damaged — Rafale grounded' };
    }
    const A = CONFIG.airport;
    u.phase = 'takeoff';
    u.pos = vec3(A.runwayStartX + 24, A.groundY + 3.2, A.runwayZ);
    u.prevPos = cloneVec3(u.pos);
    u.dir = vec3(1, 0, 0);
    u.speed = 24;
  } else if (u.phase !== 'rearming' && u.phase !== 'takeoff') {
    u.phase = 'engaging';
  }
  return { ok: true };
}

/** 9E: Order a player Rafale or AWACS to return to base and rearm/refuel. */
export function commandAirUnitRtb(world: SimWorld, unitId: number): boolean {
  const u = world.airUnits.find((a) => a.id === unitId && a.phase !== 'destroyed');
  if (!u || !isAirUnitAirborne(u)) return false;
  u.assignedTargetMissileId = null;
  u.phase = 'rtb';
  return true;
}

/** 9E: Damage or destroy a player Rafale or AWACS (AWACS loss immediately removes its radar coverage). */
export function damageAirUnit(world: SimWorld, unitId: number, damage = 1): boolean {
  const u = world.airUnits.find((a) => a.id === unitId && a.phase !== 'destroyed');
  if (!u) return false;
  u.hp = Math.max(0, u.hp - damage);
  if (u.hp <= 0) {
    u.phase = 'destroyed';
    world.airUnitsLost += 1;
    world.score += CONFIG.scoring.planeLost;
    pushExplosion(world, u.pos, 'city');
    return true;
  }
  pushExplosion(world, u.pos, 'intercept');
  return false;
}

/** 10A: Buy a friendly warship (Small/Medium/Large Destroyer or Aircraft Carrier). */
export function buyFriendlyShip(
  world: SimWorld,
  shipClass: ShipClassId,
): { ok: boolean; ship?: NavalShip; reason?: string } {
  const spec = CONFIG.naval.ships[shipClass];
  const existing = world.navalShips.filter(
    (s) => s.side === 'friendly' && s.shipClass === shipClass && s.status !== 'sunk',
  );
  if (existing.length >= spec.maxPerSide) {
    return { ok: false, reason: `Max ${spec.maxPerSide} friendly ${spec.name}(s)` };
  }
  if (!world.unlimitedBudget && world.budget < spec.cost) {
    return { ok: false, reason: `Need $${spec.cost} to buy ${spec.name}` };
  }
  if (!world.unlimitedBudget) world.budget -= spec.cost;
  const spawn = pickFriendlyShipSpawn(world.waterNav, world.navalShips, shipClass);
  // Friendly ships start facing North (Math.PI = -Z) toward incoming northern threats
  const ship = createNavalShip(world.nextNavalShipId++, 'friendly', shipClass, spawn.x, spawn.z, Math.PI);
  world.navalShips.push(ship);
  return { ok: true, ship };
}

/** 10A: Set how many enemy ships of a given class arrive when the wave starts (Setup). */
export function setEnemyShipCount(
  world: SimWorld,
  shipClass: ShipClassId,
  count: number,
): number {
  const max = CONFIG.naval.ships[shipClass].maxPerSide;
  const clamped = Math.max(0, Math.min(max, Math.round(count)));
  world.enemyFleetConfig[shipClass] = clamped;
  return clamped;
}

/** 10A: Command a friendly ship to move to world water coordinates (wx, wz) via water-only A*. */
export function commandShipMove(
  world: SimWorld,
  shipId: number,
  wx: number,
  wz: number,
): { ok: boolean; reason?: string } {
  const ship = world.navalShips.find(
    (s) => s.id === shipId && s.side === 'friendly' && s.status === 'active',
  );
  if (!ship) return { ok: false, reason: 'Friendly ship not found' };
  const path = findWaterPath(world.waterNav, ship.pos.x, ship.pos.z, wx, wz);
  if (!path || path.length === 0) {
    return { ok: false, reason: 'Destination must be in navigable water' };
  }
  ship.waypoints = path;
  ship.wpIndex = 0;
  return { ok: true };
}

/**
 * 10D: Manually assign an enemy ship as the priority target for a selected friendly warship.
 * Strictly blocks friendly-fire targeting (friendly ships & undetected enemies cannot be targeted).
 */
export function commandShipTarget(
  world: SimWorld,
  shipId: number,
  targetShipId: number,
): { ok: boolean; reason?: string } {
  const ship = world.navalShips.find(
    (s) => s.id === shipId && s.side === 'friendly' && s.status === 'active',
  );
  if (!ship) return { ok: false, reason: 'Friendly ship not found' };

  const target = world.navalShips.find((s) => s.id === targetShipId && s.status === 'active');
  if (!target) return { ok: false, reason: 'Target ship not active' };
  if (target.side === 'friendly') {
    return { ok: false, reason: 'IFF FRIENDLY — cannot target friendly warship' };
  }
  if (!target.detectedByFriendly) {
    return { ok: false, reason: 'Target not detected on radar or visual sensors' };
  }

  ship.manualTargetShipId = target.id;
  return { ok: true };
}

/** 10A: Apply damage to a friendly or enemy warship; begins sinking animation at 0 HP. */
export function damageNavalShip(
  world: SimWorld,
  shipId: number,
  damage = 1,
  attackerShipId?: number,
): boolean {
  const ship = world.navalShips.find((s) => s.id === shipId && s.status === 'active');
  if (!ship) return false;
  if (attackerShipId !== undefined) {
    ship.attackedByShipId = attackerShipId;
    ship.attackedTimer = 10.0;
  }
  ship.hp = Math.max(0, ship.hp - damage);
  if (ship.hp <= 0) {
    ship.status = 'sinking';
    ship.waypoints = [];
    ship.wpIndex = 0;
    ship.currentTargetShipId = null;
    ship.manualTargetShipId = null;
    if (ship.side === 'enemy') {
      world.enemyShipsSunk += 1;
      world.score += CONFIG.scoring.enemyShipSunk;
    } else {
      world.friendlyShipsLost += 1;
      world.score += CONFIG.scoring.friendlyShipLost;
    }
    pushExplosion(world, ship.pos, 'city');
    return true;
  }
  pushExplosion(world, ship.pos, 'intercept');
  return false;
}

/**
 * 10B: Spawn a real enemy cruise missile from an enemy Large Destroyer into `world.missiles`
 * so ALL existing radars, AWACS, SAM launchers, auto-fire, and Rafales can detect & intercept it!
 */
export function spawnEnemyNavalCruiseMissile(
  world: SimWorld,
  ship: NavalShip,
  targetPos: Vec3,
  targetKind: 'city' | 'naval-ship',
  targetNavalShipId?: number,
): Missile {
  const def = getThreatDef('cruise');
  const startY = CONFIG.terrain.seaLevel + 24;
  const cruiseY = CONFIG.naval.cruiseMissileAlt;
  const midX = (ship.pos.x + targetPos.x) * 0.5;
  const midZ = (ship.pos.z + targetPos.z) * 0.5;
  const pts: Vec3[] = [
    vec3(ship.pos.x, startY, ship.pos.z),
    vec3(ship.pos.x + (targetPos.x - ship.pos.x) * 0.15, cruiseY, ship.pos.z + (targetPos.z - ship.pos.z) * 0.15),
    vec3(midX, cruiseY, midZ),
    vec3(ship.pos.x + (targetPos.x - ship.pos.x) * 0.85, cruiseY * 0.7, ship.pos.z + (targetPos.z - ship.pos.z) * 0.85),
    vec3(targetPos.x, targetPos.y + 8, targetPos.z),
  ];
  const cumLen: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    cumLen.push(cumLen[i - 1] + distVec3(pts[i - 1], pts[i]));
  }
  const dir = normalizeVec3(subVec3(pts[1], pts[0]));
  const nextId = world.missiles.reduce((mx, m) => Math.max(mx, m.id), 0) + 1;

  const missile: Missile = {
    id: nextId,
    routeIndex: 7,
    threatId: 'cruise',
    def,
    spawnTime: world.time,
    route: { points: pts, cumLen, totalLength: cumLen[cumLen.length - 1] },
    targetKind,
    targetNavalShipId,
    targetPos: cloneVec3(targetPos),
    status: 'flying',
    distance: 0,
    pos: cloneVec3(pts[0]),
    prevPos: cloneVec3(pts[0]),
    dir,
    speed: CONFIG.naval.cruiseMissileSpeed,
    tracked: false,
    reportedPos: cloneVec3(pts[0]),
    prevReportedPos: cloneVec3(pts[0]),
    lastScanTime: -999,
    trackAccumSec: 0,
    continuousTrackSec: 0,
    seaClutterAccum: 0,
    revealedDecoy: false,
    dodgesRemaining: 0,
    dodgeCooldown: 0,
    dodgeOffset: vec3(0, 0, 0),
    dodgeVel: vec3(0, 0, 0),
    dodgeTimeLeft: 0,
    dodgesRevealed: false,
    speedMult: 1.0,
    history: [cloneVec3(pts[0])],
  };
  world.missiles.push(missile);
  return missile;
}

/**
 * 10B/10D: Step naval LOS detection, 4-tier target priority, destroyer gun turrets,
 * ballistic shells, Large Destroyer 4-cruise-missile VLS, Large Destroyer AA SAMs
 * against hostile carrier aircraft (Rafales / Su-57s), and Coastal Port rearming.
 */
function stepNavalWeapons(world: SimWorld, dt: number): void {
  const N = CONFIG.naval;
  const ships = world.navalShips;
  const portCenterX = CONFIG.port.quayX + 60;
  const portCenterZ = CONFIG.port.z;
  const portWorking = workingCraneCount(world.port) > 0;
  const eyeY = CONFIG.terrain.seaLevel + N.shipEyeHeight;

  // 0. 10D Shared LOS detection pass: friendly ships, ground radars & AWACS detect enemy ships
  const friendlyDetectedIds = new Set<number>();
  for (let i = 0; i < ships.length; i++) {
    const sh = ships[i];
    if (sh.status !== 'active') continue;
    if (sh.side === 'friendly') {
      sh.detectedByFriendly = true;
      continue;
    }
    let detected = false;
    // Check friendly warships (radar / visual range + shared hasLineOfSight)
    for (let j = 0; j < ships.length; j++) {
      const f = ships[j];
      if (f.status !== 'active' || f.side !== 'friendly') continue;
      if (canShipDetectTarget(world.terrain, f, sh.pos)) {
        detected = true;
        break;
      }
    }
    // Check friendly ground radars & airborne AWACS
    if (!detected) {
      const shEye = vec3(sh.pos.x, eyeY, sh.pos.z);
      if (evaluateRadarTracking(world, shEye).tracked) {
        detected = true;
      }
    }
    sh.detectedByFriendly = detected;
    if (detected) friendlyDetectedIds.add(sh.id);
  }

  // 1. Ship weapon AI (4-tier priority) + turret tracking + port rearming + Large DD AA SAMs
  for (let i = 0; i < ships.length; i++) {
    const s = ships[i];
    if (s.status !== 'active') continue;
    const spec = N.ships[s.shipClass];

    // Friendly Large Destroyer rearming at the Coastal Port (requires working port crane)
    if (s.side === 'friendly' && s.maxCruiseMissiles > 0 && s.cruiseMissiles < s.maxCruiseMissiles) {
      const dPort = Math.hypot(s.pos.x - portCenterX, s.pos.z - portCenterZ);
      if (dPort <= N.portRearmRadius && portWorking) {
        s.rearmTimer += dt;
        if (s.rearmTimer >= N.portRearmTimeSec) {
          s.cruiseMissiles = s.maxCruiseMissiles;
          s.rearmTimer = 0;
        }
      } else {
        s.rearmTimer = Math.max(0, s.rearmTimer - dt * 0.5);
      }
    }

    // Clear stale manual target if sunk/inactive
    if (s.manualTargetShipId !== null) {
      const mt = ships.find((o) => o.id === s.manualTargetShipId && o.status === 'active');
      if (!mt || mt.side === s.side) s.manualTargetShipId = null;
    }

    // Large Destroyer Surface-to-Air VLS: engage hostile carrier aircraft (Rafales / Su-57s)!
    s.currentTargetAirId = null;
    if (s.shipClass === 'large' && s.aaCooldown <= 0) {
      const aaRangeSq = N.largeAaRange * N.largeAaRange;
      const shipEye = vec3(s.pos.x, eyeY, s.pos.z);
      let bestAir: CarrierAircraft | null = null;
      let bestAirDistSq = aaRangeSq;
      for (let a = 0; a < world.carrierAircraft.length; a++) {
        const ac = world.carrierAircraft[a];
        // Strictly opposing side only (never friendly or civilian aircraft!)
        if (ac.side === s.side) continue;
        if (
          ac.phase !== 'launching' &&
          ac.phase !== 'sortie' &&
          ac.phase !== 'rtb' &&
          ac.phase !== 'landing'
        ) {
          continue;
        }
        const dSq = (ac.pos.x - s.pos.x) ** 2 + (ac.pos.z - s.pos.z) ** 2;
        if (dSq < bestAirDistSq && hasLineOfSight(world.terrain, shipEye, ac.pos, N.largeAaRange)) {
          bestAirDistSq = dSq;
          bestAir = ac;
        }
      }
      if (bestAir) {
        s.aaCooldown = N.largeAaCooldownSec;
        s.vlsOpenTimer = Math.max(s.vlsOpenTimer, 1.8);
        s.currentTargetAirId = bestAir.id;
        const startPos = vec3(s.pos.x, CONFIG.terrain.seaLevel + 24, s.pos.z);
        const dir = normalizeVec3(subVec3(bestAir.pos, startPos));
        world.navalAaMissiles.push({
          id: world.nextNavalProjId++,
          side: s.side,
          sourceShipId: s.id,
          targetAirId: bestAir.id,
          active: true,
          pos: cloneVec3(startPos),
          prevPos: cloneVec3(startPos),
          dir,
          speed: N.largeAaSpeed,
          age: 0,
          maxAge: 6.5,
        });
      }
    }

    if (spec.gunRange <= 0 && s.maxCruiseMissiles <= 0) continue;

    // 10D Strict 4-tier target priority (manual > defending carrier > self-defense > nearest)
    const target = selectNavalTarget(s, ships, world.terrain, friendlyDetectedIds);
    s.currentTargetShipId = target ? target.id : null;

    if (target) {
      // Rotate gun turret smoothly toward target relative to ship heading!
      const worldBearing = Math.atan2(target.pos.x - s.pos.x, target.pos.z - s.pos.z);
      let rel = worldBearing - s.headingRad;
      while (rel > Math.PI) rel -= Math.PI * 2;
      while (rel < -Math.PI) rel += Math.PI * 2;
      const targetDeg = Math.max(-135, Math.min(135, (rel * 180) / Math.PI));
      s.turretYawDeg += (targetDeg - s.turretYawDeg) * Math.min(1, dt * 6);

      const dist = Math.hypot(target.pos.x - s.pos.x, target.pos.z - s.pos.z);

      // Fire ballistic gun shell if within gun range
      if (spec.gunRange > 0 && dist <= spec.gunRange && s.gunCooldown <= 0) {
        s.gunCooldown = spec.gunCooldownSec;
        const muzzleY = CONFIG.terrain.seaLevel + 16;
        const flightT = Math.max(0.25, dist / N.shellSpeed);
        // Lead moving target slightly + ballistic arc vy = 0.5 * g * t
        const leadX = target.pos.x + Math.sin(target.headingRad) * target.speed * flightT * 0.6;
        const leadZ = target.pos.z + Math.cos(target.headingRad) * target.speed * flightT * 0.6;
        const vx = (leadX - s.pos.x) / flightT;
        const vz = (leadZ - s.pos.z) / flightT;
        const vy = 0.5 * N.shellGravity * flightT;
        const startPos = vec3(s.pos.x + Math.sin(s.headingRad) * 28, muzzleY, s.pos.z + Math.cos(s.headingRad) * 28);
        world.navalShells.push({
          id: world.nextNavalProjId++,
          side: s.side,
          sourceShipId: s.id,
          targetShipId: target.id,
          damage: spec.gunDamage,
          active: true,
          pos: cloneVec3(startPos),
          prevPos: cloneVec3(startPos),
          vel: vec3(vx, vy, vz),
          age: 0,
          maxAge: flightT + 1.2,
        });
      }

      // Large Destroyer VLS: fire cruise missile (up to 4 per load!)
      if (s.cruiseMissiles > 0 && dist <= N.cruiseMissileRange && s.cruiseCooldown <= 0) {
        s.cruiseMissiles -= 1;
        s.cruiseCooldown = N.cruiseMissileCooldownSec;
        s.vlsOpenTimer = 2.2;
        if (s.side === 'enemy') {
          spawnEnemyNavalCruiseMissile(world, s, target.pos, 'naval-ship', target.id);
        } else {
          const startPos = vec3(s.pos.x, CONFIG.terrain.seaLevel + 24, s.pos.z);
          const dir = normalizeVec3(subVec3(vec3(target.pos.x, N.cruiseMissileAlt, target.pos.z), startPos));
          world.friendlyNavalMissiles.push({
            id: world.nextNavalProjId++,
            sourceShipId: s.id,
            targetShipId: target.id,
            damage: N.cruiseMissileDamage,
            active: true,
            pos: cloneVec3(startPos),
            prevPos: cloneVec3(startPos),
            dir,
            speed: N.cruiseMissileSpeed,
            age: 0,
            maxAge: 16,
          });
        }
      }
    } else if (s.side === 'enemy' && s.cruiseMissiles > 0 && s.cruiseCooldown <= 0) {
      // Enemy Large Destroyer with no ship in range fires standoff cruise missiles at the City!
      const cityPos = vec3(CONFIG.city.x, CONFIG.terrain.cityGroundHeight + 12, CONFIG.city.z);
      const dCity = Math.hypot(cityPos.x - s.pos.x, cityPos.z - s.pos.z);
      if (dCity <= N.cruiseMissileRange * 1.45) {
        s.cruiseMissiles -= 1;
        s.cruiseCooldown = N.cruiseMissileCooldownSec;
        s.vlsOpenTimer = 2.2;
        spawnEnemyNavalCruiseMissile(world, s, cityPos, 'city');
      }
    }
  }

  // 2. Step pooled ballistic gun shells with swept sphere hit detection
  for (let i = 0; i < world.navalShells.length; i++) {
    const sh = world.navalShells[i];
    if (!sh.active) continue;
    sh.age += dt;
    if (sh.age >= sh.maxAge) {
      sh.active = false;
      continue;
    }
    sh.prevPos.x = sh.pos.x;
    sh.prevPos.y = sh.pos.y;
    sh.prevPos.z = sh.pos.z;
    sh.vel.y -= N.shellGravity * dt;
    sh.pos.x += sh.vel.x * dt;
    sh.pos.y += sh.vel.y * dt;
    sh.pos.z += sh.vel.z * dt;

    // Check swept hit against opposing active warships
    for (let j = 0; j < ships.length; j++) {
      const target = ships[j];
      if (target.status !== 'active' || target.side === sh.side) continue;
      const hitR = target.radius * 0.55 + N.shellHitRadius;
      const res = sweptSphereHit(sh.prevPos, sh.pos, target.prevPos, target.pos, hitR);
      if (res.hit) {
        sh.active = false;
        damageNavalShip(world, target.id, sh.damage, sh.sourceShipId);
        break;
      }
    }
    if (sh.active && sh.pos.y <= CONFIG.terrain.seaLevel) {
      sh.active = false;
    }
  }
  if (world.navalShells.length > 96) {
    world.navalShells = world.navalShells.filter((s) => s.active);
  }

  // 3. Step friendly Large Destroyer anti-ship cruise missiles
  for (let i = 0; i < world.friendlyNavalMissiles.length; i++) {
    const fm = world.friendlyNavalMissiles[i];
    if (!fm.active) continue;
    fm.age += dt;
    if (fm.age >= fm.maxAge) {
      fm.active = false;
      continue;
    }
    fm.prevPos.x = fm.pos.x;
    fm.prevPos.y = fm.pos.y;
    fm.prevPos.z = fm.pos.z;

    const target = ships.find((s) => s.id === fm.targetShipId && s.status === 'active');
    if (target) {
      const goal = vec3(target.pos.x, target.pos.y + 12, target.pos.z);
      const desired = normalizeVec3(subVec3(goal, fm.pos));
      fm.dir = normalizeVec3(
        vec3(
          fm.dir.x + (desired.x - fm.dir.x) * Math.min(1, dt * 4),
          fm.dir.y + (desired.y - fm.dir.y) * Math.min(1, dt * 4),
          fm.dir.z + (desired.z - fm.dir.z) * Math.min(1, dt * 4),
        ),
      );
    }
    fm.pos.x += fm.dir.x * fm.speed * dt;
    fm.pos.y += fm.dir.y * fm.speed * dt;
    fm.pos.z += fm.dir.z * fm.speed * dt;

    for (let j = 0; j < ships.length; j++) {
      const enemy = ships[j];
      if (enemy.status !== 'active' || enemy.side !== 'enemy') continue;
      const res = sweptSphereHit(fm.prevPos, fm.pos, enemy.prevPos, enemy.pos, enemy.radius * 0.6 + 24);
      if (res.hit) {
        fm.active = false;
        damageNavalShip(world, enemy.id, fm.damage, fm.sourceShipId);
        break;
      }
    }
  }
  if (world.friendlyNavalMissiles.length > 32) {
    world.friendlyNavalMissiles = world.friendlyNavalMissiles.filter((m) => m.active);
  }

  // 4. Step Large Destroyer AA missiles targeting hostile carrier aircraft (Rafales / Su-57s)
  for (let i = 0; i < world.navalAaMissiles.length; i++) {
    const aa = world.navalAaMissiles[i];
    if (!aa.active) continue;
    aa.age += dt;
    if (aa.age >= aa.maxAge) {
      aa.active = false;
      continue;
    }
    aa.prevPos.x = aa.pos.x;
    aa.prevPos.y = aa.pos.y;
    aa.prevPos.z = aa.pos.z;

    const targetAir = world.carrierAircraft.find(
      (a) =>
        a.id === aa.targetAirId &&
        a.side !== aa.side &&
        a.phase !== 'destroyed' &&
        a.phase !== 'diverted' &&
        a.phase !== 'hangered' &&
        a.phase !== 'rearming',
    );
    if (targetAir) {
      const desired = normalizeVec3(subVec3(targetAir.pos, aa.pos));
      aa.dir = normalizeVec3(
        vec3(
          aa.dir.x + (desired.x - aa.dir.x) * Math.min(1, dt * 7),
          aa.dir.y + (desired.y - aa.dir.y) * Math.min(1, dt * 7),
          aa.dir.z + (desired.z - aa.dir.z) * Math.min(1, dt * 7),
        ),
      );
    }
    aa.pos.x += aa.dir.x * aa.speed * dt;
    aa.pos.y += aa.dir.y * aa.speed * dt;
    aa.pos.z += aa.dir.z * aa.speed * dt;

    if (targetAir) {
      const res = sweptSphereHit(aa.prevPos, aa.pos, targetAir.prevPos, targetAir.pos, 26);
      if (res.hit) {
        aa.active = false;
        if (world.rng() < N.largeAaHitChance) {
          targetAir.hp = Math.max(0, targetAir.hp - 1);
          if (targetAir.hp <= 0) {
            targetAir.phase = 'destroyed';
            pushExplosion(world, targetAir.pos, 'intercept');
          } else {
            pushExplosion(world, targetAir.pos, 'dud');
          }
        } else {
          pushExplosion(world, res.point, 'dud');
        }
      }
    }
  }
  if (world.navalAaMissiles.length > 32) {
    world.navalAaMissiles = world.navalAaMissiles.filter((m) => m.active);
  }
}

/**
 * 10C: Step all embarked carrier aircraft (4 Rafales per friendly carrier, 4 Su-57s per enemy carrier):
 * - Ski-jump deck launch (staggered, requires undamaged operational carrier)
 * - Fixed fuel & ammo sortie attacking opposing ships / aircraft / missiles
 * - RTB -> deck recovery landing -> refuel & rearm -> ready for next sortie
 * - If carrier is sunk or badly damaged (hp <= damagedOpsThreshold), launch/recovery stops
 *   and airborne friendly Rafales automatically divert to the friendly airport if runway is intact!
 */
function stepCarrierAirWings(world: SimWorld, dt: number): void {
  const cfg = CONFIG.naval.carrierAir;
  const A = CONFIG.airport;

  // Track staggered deck launch cooldown per carrier (reuse carrier.gunCooldown as deck launch timer!)
  for (const sh of world.navalShips) {
    if (sh.shipClass !== 'carrier') continue;
    if (!canCarrierOperate(sh)) continue;
    if (sh.gunCooldown > 0) continue;

    // Launch one hangered aircraft if none is currently rolling down this carrier's deck
    const alreadyLaunching = world.carrierAircraft.some(
      (a) => a.carrierId === sh.id && a.phase === 'launching',
    );
    if (alreadyLaunching) continue;

    const ready = world.carrierAircraft.find(
      (a) => a.carrierId === sh.id && a.phase === 'hangered',
    );
    if (ready) {
      ready.phase = 'launching';
      ready.launchProgress = 0;
      ready.divertedToAirport = false;
      sh.gunCooldown = cfg.launchIntervalSec;
    }
  }

  for (let i = 0; i < world.carrierAircraft.length; i++) {
    const ac = world.carrierAircraft[i];
    if (ac.phase === 'destroyed' || ac.phase === 'diverted') continue;

    ac.prevPos.x = ac.pos.x;
    ac.prevPos.y = ac.pos.y;
    ac.prevPos.z = ac.pos.z;
    if (ac.fireCooldown > 0) ac.fireCooldown = Math.max(0, ac.fireCooldown - dt);

    const carrier = world.navalShips.find((s) => s.id === ac.carrierId);
    const carrierOk = canCarrierOperate(carrier);
    const cruiseSpeed = ac.kind === 'rafale' ? cfg.rafaleSpeed : cfg.su57Speed;

    if (ac.phase === 'hangered') {
      if (!carrier || carrier.status !== 'active') {
        ac.phase = 'destroyed';
        continue;
      }
      ac.pos.x = carrier.pos.x;
      ac.pos.y = carrier.pos.y + 18;
      ac.pos.z = carrier.pos.z;
      continue;
    }

    if (ac.phase === 'rearming') {
      if (!carrier || carrier.status !== 'active') {
        ac.phase = 'destroyed';
        continue;
      }
      ac.pos.x = carrier.pos.x;
      ac.pos.y = carrier.pos.y + 18;
      ac.pos.z = carrier.pos.z;
      ac.rearmTimer -= dt;
      if (ac.rearmTimer <= 0) {
        ac.ammo = ac.maxAmmo;
        ac.fuelSec = ac.maxFuelSec;
        ac.rearmTimer = 0;
        ac.phase = 'hangered';
      }
      continue;
    }

    if (ac.phase === 'launching') {
      if (!carrierOk || !carrier) {
        // Carrier damaged/sunk mid-roll -> abort launch back into hangar (grounded!)
        ac.phase = carrier && carrier.status === 'active' ? 'hangered' : 'destroyed';
        ac.launchProgress = 0;
        continue;
      }
      ac.launchProgress = Math.min(1, ac.launchProgress + dt / 1.8);
      const fwdX = Math.sin(carrier.headingRad);
      const fwdZ = Math.cos(carrier.headingRad);
      // Roll along carrier deck from stern (-96m) to bow ski-jump (+150m)
      const deckAlong = -96 + ac.launchProgress * 246;
      const rampLift = ac.launchProgress > 0.7 ? (ac.launchProgress - 0.7) / 0.3 : 0;
      ac.pos.x = carrier.pos.x + fwdX * deckAlong;
      ac.pos.y = carrier.pos.y + 19 + rampLift * 28;
      ac.pos.z = carrier.pos.z + fwdZ * deckAlong;
      ac.dir = normalizeVec3(vec3(fwdX, 0.25 + rampLift * 0.35, fwdZ));
      ac.speed = 60 + ac.launchProgress * (cruiseSpeed - 60);
      if (ac.launchProgress >= 1) {
        ac.phase = 'sortie';
      }
      continue;
    }

    // Airborne fuel consumption & radar/AWACS/ship tracking (for SAM & Rafale interception)
    ac.fuelSec = Math.max(0, ac.fuelSec - dt);
    if (ac.side === 'enemy') {
      let spotted = evaluateRadarTracking(world, ac.pos).tracked;
      if (!spotted) {
        for (let s = 0; s < world.navalShips.length; s++) {
          const fs = world.navalShips[s];
          if (fs.status === 'active' && fs.side === 'friendly' && canShipDetectTarget(world.terrain, fs, ac.pos)) {
            spotted = true;
            break;
          }
        }
      }
      ac.tracked = spotted;
      if (spotted) ac.continuousTrackSec += dt;
      else ac.continuousTrackSec = 0;
    } else {
      ac.tracked = true;
    }

    // Helper for smooth 3D steering toward a goal point
    const steerTo = (gx: number, gy: number, gz: number, spd: number): number => {
      const dx = gx - ac.pos.x;
      const dy = gy - ac.pos.y;
      const dz = gz - ac.pos.z;
      const dist = Math.hypot(dx, dy, dz) || 1;
      const des = vec3(dx / dist, dy / dist, dz / dist);
      const curYaw = Math.atan2(ac.dir.x, ac.dir.z);
      const desYaw = Math.atan2(des.x, des.z);
      let dYaw = desYaw - curYaw;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      const maxTurn = 1.65 * dt;
      const nextYaw = curYaw + Math.max(-maxTurn, Math.min(maxTurn, dYaw));
      const nextY = ac.dir.y + (des.y - ac.dir.y) * Math.min(1, dt * 3.2);
      const horiz = Math.sqrt(Math.max(0.02, 1 - nextY * nextY));
      ac.dir = normalizeVec3(vec3(Math.sin(nextYaw) * horiz, nextY, Math.cos(nextYaw) * horiz));
      ac.bankRad += (Math.max(-0.75, Math.min(0.75, -dYaw * 1.4)) - ac.bankRad) * Math.min(1, dt * 5);
      ac.speed = spd;
      ac.pos.x += ac.dir.x * spd * dt;
      ac.pos.y += ac.dir.y * spd * dt;
      ac.pos.z += ac.dir.z * spd * dt;
      return dist;
    };

    if (ac.phase === 'sortie') {
      if (ac.ammo <= 0 || ac.fuelSec <= cfg.rtbFuelSec) {
        ac.phase = 'rtb';
        continue;
      }

      // Pick opposing warship (or opposing carrier aircraft) to attack!
      let targetShip: NavalShip | null = null;
      let bestDistSq = Infinity;
      for (const sh of world.navalShips) {
        if (sh.status !== 'active' || sh.side === ac.side) continue;
        const dSq = (sh.pos.x - ac.pos.x) ** 2 + (sh.pos.z - ac.pos.z) ** 2;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          targetShip = sh;
        }
      }

      if (targetShip) {
        const dist = steerTo(targetShip.pos.x, cfg.cruiseAlt, targetShip.pos.z, cruiseSpeed);
        if (dist <= cfg.engageRange && ac.fireCooldown <= 0 && ac.ammo > 0) {
          ac.ammo -= 1;
          ac.fireCooldown = cfg.fireCooldownSec;
          if (ac.side === 'friendly') {
            // Friendly carrier Rafale fires anti-ship missile at enemy warship!
            const startPos = cloneVec3(ac.pos);
            const dir = normalizeVec3(subVec3(vec3(targetShip.pos.x, targetShip.pos.y + 14, targetShip.pos.z), startPos));
            world.friendlyNavalMissiles.push({
              id: world.nextNavalProjId++,
              sourceShipId: ac.carrierId,
              targetShipId: targetShip.id,
              damage: 1,
              active: true,
              pos: startPos,
              prevPos: cloneVec3(startPos),
              dir,
              speed: 320,
              age: 0,
              maxAge: 8,
            });
          } else {
            // Enemy carrier Su-57 launches a standoff missile into world.missiles (interceptable by SAMs & Rafales!)
            spawnEnemyNavalCruiseMissile(
              world,
              { ...carrier!, pos: cloneVec3(ac.pos) },
              targetShip.pos,
              'naval-ship',
              targetShip.id,
            );
          }
          if (ac.ammo <= 0) ac.phase = 'rtb';
        }
      } else if (ac.side === 'enemy') {
        // Enemy Su-57 with no friendly ships left strikes the Coastal Port / City then RTBs!
        const strikePos = vec3(CONFIG.city.x, CONFIG.terrain.cityGroundHeight + 12, CONFIG.city.z);
        const dist = steerTo(strikePos.x, cfg.cruiseAlt, strikePos.z, cruiseSpeed);
        if (dist <= cfg.engageRange * 1.4 && ac.fireCooldown <= 0 && ac.ammo > 0) {
          ac.ammo -= 1;
          ac.fireCooldown = cfg.fireCooldownSec;
          spawnEnemyNavalCruiseMissile(world, { ...carrier!, pos: cloneVec3(ac.pos) }, strikePos, 'city');
          if (ac.ammo <= 0) ac.phase = 'rtb';
        }
      } else {
        // Friendly Rafale orbits around its home carrier on CAP when no enemy ships remain
        const anchor = carrier && carrier.status === 'active' ? carrier.pos : vec3(A.x, cfg.cruiseAlt, A.z);
        ac.orbitAngle = (ac.orbitAngle + dt * 0.85) % (Math.PI * 2);
        steerTo(
          anchor.x + Math.cos(ac.orbitAngle) * 320,
          cfg.cruiseAlt,
          anchor.z + Math.sin(ac.orbitAngle) * 320,
          cruiseSpeed * 0.85,
        );
      }
      continue;
    }

    if (ac.phase === 'rtb' || ac.phase === 'landing') {
      // Check if home carrier can recover; if not, friendly Rafales divert to undamaged friendly Airport!
      if (carrierOk && carrier) {
        ac.divertedToAirport = false;
        const deckGoalX = carrier.pos.x;
        const deckGoalY = ac.phase === 'landing' ? carrier.pos.y + 20 : carrier.pos.y + 68;
        const deckGoalZ = carrier.pos.z;
        const spd = ac.phase === 'landing' ? cruiseSpeed * 0.42 : cruiseSpeed * 0.82;
        const dist = steerTo(deckGoalX, deckGoalY, deckGoalZ, spd);
        if (ac.phase === 'rtb' && dist <= 220) {
          ac.phase = 'landing';
        } else if (ac.phase === 'landing' && dist <= 78) {
          ac.phase = 'rearming';
          ac.rearmTimer = cfg.rearmTimeSec;
          ac.speed = 0;
          ac.bankRad = 0;
        }
      } else if (ac.side === 'friendly' && !world.airport.runwayDamaged) {
        // Divert safely to friendly land airport!
        ac.divertedToAirport = true;
        const rwX = (A.runwayStartX + A.runwayEndX) * 0.5;
        const rwY = ac.phase === 'landing' ? A.groundY + 6 : A.groundY + 75;
        const rwZ = A.runwayZ;
        const dist = steerTo(rwX, rwY, rwZ, cruiseSpeed * 0.85);
        if (ac.phase === 'rtb' && dist <= 220) {
          ac.phase = 'landing';
        } else if (ac.phase === 'landing' && dist <= 65) {
          ac.phase = 'diverted';
          ac.pos = vec3(rwX, A.groundY + 3.2, rwZ);
          ac.speed = 0;
          ac.bankRad = 0;
        }
      } else {
        // Nowhere to land (carrier disabled & airport unavailable or enemy jet) -> fuel exhaustion
        steerTo(ac.pos.x + ac.dir.x * 300, cfg.cruiseAlt, ac.pos.z + ac.dir.z * 300, cruiseSpeed * 0.75);
        if (ac.fuelSec <= 0) {
          ac.phase = 'destroyed';
        }
      }
    }
  }
}

/** Damage the power plant (slows radar refresh & launcher reload) and deduct score. */
export function damagePowerPlant(world: SimWorld): void {
  if (world.powerPlant.hp > 0) {
    world.powerPlant.hp -= 1;
    world.score += CONFIG.scoring.powerPlantHit;
  }
  pushExplosion(world, world.powerPlant.pos, 'city');
}

/** 9C: Damage a port gantry crane; destroying it halts unloading on that berth and deducts score. */
export function damagePortCrane(world: SimWorld, craneId: number, damage = 1): boolean {
  const crane = world.port.cranes.find((c) => c.id === craneId);
  if (!crane || crane.destroyed) return false;
  const killed = damageCrane(world.port, craneId, damage);
  if (killed) {
    world.score += CONFIG.scoring.craneDestroyed;
  }
  pushExplosion(world, crane.pos, killed ? 'city' : 'intercept');
  return killed;
}

/** 9C: Damage a cargo ship; destroying it deducts score and cancels its unpaid delivery. */
export function damagePortShip(world: SimWorld, shipId: number, damage = 1): boolean {
  const ship = world.port.ships.find((s) => s.id === shipId);
  if (!ship || ship.phase === 'destroyed' || ship.phase === 'departed') return false;
  const killed = damageShip(world.port, shipId, damage);
  if (killed) {
    world.score += CONFIG.scoring.shipDestroyed;
  }
  pushExplosion(world, ship.pos, killed ? 'city' : 'intercept');
  return killed;
}

/**
 * 8D: Destroy a placed radar or launcher (e.g. hit by a Launcher Hunter).
 * - Destroyed radar immediately stops tracking and bumps `radarCoverageVersion`
 *   so coverage shading recomputes cleanly in the Web Worker.
 * - Destroyed launcher loses all remaining ammo and aborts any assigned resupply truck.
 */
export function destroyPlacedUnit(world: SimWorld, unitId: number): PlacedUnit | null {
  const unit = world.units.find((u) => u.id === unitId);
  if (!unit || unit.destroyed) return null;

  unit.destroyed = true;
  world.unitsDestroyed += 1;
  world.score += CONFIG.scoring.unitDestroyed;
  pushExplosion(world, unit.pos, 'city');

  if (unit.type === 'radar') {
    world.radarCoverageVersion += 1;
  } else {
    unit.ammo = 0;
    unit.resupplyState = 'idle';
    unit.reloadTimer = 0;
    if (unit.assignedTruckId !== null) {
      const tr = world.trucks.find((t) => t.id === unit.assignedTruckId);
      if (tr && (tr.status === 'en-route' || tr.status === 'reloading')) {
        tr.status = 'done';
      }
      unit.assignedTruckId = null;
    }
  }
  return unit;
}

/** Advance airport civilian & Rafale aircraft (and ambient port cranes/ships) during setup. */
export function stepAmbientAirport(world: SimWorld, dt: number): void {
  if (world.phase !== 'setup') return;
  stepAirportFleet(world.aircraft, world.airport, world.terrain, dt, (pos) =>
    isPositionTracked(world, pos),
  );
  stepPort(world.port, dt, world.time, false);
}

/**
 * Validate placement. Multiple radars and launchers are allowed as long as
 * budget, map bounds, city/depot clearance, biome, and unit spacing are satisfied.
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
  if (!world.unlimitedBudget && world.budget < cost) return { ok: false, reason: 'Not enough budget' };
  const edgePad = Math.max(4, world.terrain.cellSize * 2);
  if (
    x < edgePad ||
    z < edgePad ||
    x > world.terrain.width - edgePad ||
    z > world.terrain.depth - edgePad
  ) {
    return { ok: false, reason: 'Out of bounds' };
  }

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
  if (biome === BIOME.AIRPORT_PAD) {
    return { ok: false, reason: 'Reserved for airport & runway' };
  }
  if (biome === BIOME.POWER_PAD) {
    return { ok: false, reason: 'Reserved for power plant' };
  }
  // Geometric clearance for airport, power plant & coastal port (since terrainV2 blends pads naturally)
  const ap = CONFIG.airport;
  if (Math.abs(x - ap.x) < 245 && Math.abs(z - (ap.z + 18)) < 110) {
    return { ok: false, reason: 'Reserved for airport & runway' };
  }
  const pp = CONFIG.powerPlant;
  if (Math.abs(x - pp.x) < 96 && Math.abs(z - pp.z) < 92) {
    return { ok: false, reason: 'Reserved for power plant' };
  }
  const pt = CONFIG.port;
  if (x >= pt.quayX - pt.apronWidth && x <= pt.quayX + 32 && Math.abs(z - pt.z) <= pt.quayHalfD) {
    return { ok: false, reason: 'Reserved for coastal port' };
  }

  const cityDist = Math.hypot(x - CONFIG.city.x, z - CONFIG.city.z);
  if (cityDist < CONFIG.city.hitRadius + CONFIG.economy.cityNoBuildPadding) {
    return { ok: false, reason: 'Too close to city' };
  }

  const depotDist = Math.hypot(x - CONFIG.depot.x, z - CONFIG.depot.z);
  if (depotDist < 22) {
    return { ok: false, reason: 'Too close to supply depot' };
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
      destroyed: false,
      resupplyState: 'idle',
      assignedTruckId: null,
      reloadTimer: 0,
      resupplyCooldown: 0,
      hasRoadRoute: false,
      estimatedTripSec: 0,
    };
    world.units.push(unit);
    world.radarCoverageVersion += 1;
    if (!world.unlimitedBudget) world.budget -= def.cost;
    return unit;
  }

  const icId = (variantId as InterceptorVariantId) ?? 'long';
  const def = getInterceptorDef(icId);
  const pos = vec3(x, groundY, z);
  const route = buildRouteToLauncher(world.roadGraph, world.roadTree, world.terrain, pos);
  const unit: PlacedUnit = {
    id: world.nextUnitId++,
    type: 'launcher',
    variantId: icId,
    interceptorDef: def,
    pos,
    eyePos: vec3(x, groundY + 7.5, z),
    range: def.range,
    cost: def.cost,
    facingRad: 0,
    fovDeg: 360,
    ammo: def.ammoPerLauncher,
    maxAmmo: def.ammoPerLauncher,
    destroyed: false,
    resupplyState: 'idle',
    assignedTruckId: null,
    reloadTimer: 0,
    resupplyCooldown: 0,
    hasRoadRoute: route !== null,
    estimatedTripSec: route ? route.estimatedSec : 0,
  };
  world.units.push(unit);
  world.launcherRoutes.set(unit.id, route);
  if (!world.unlimitedBudget) world.budget -= def.cost;
  return unit;
}

export function undoLastUnit(world: SimWorld): PlacedUnit | null {
  if (world.phase !== 'setup' || world.units.length === 0) return null;
  const removed = world.units.pop()!;
  world.launcherRoutes.delete(removed.id);
  if (!world.unlimitedBudget) world.budget += removed.cost;
  return removed;
}

/** Remove a specific placed unit during setup and refund its cost. */
export function removeUnitById(world: SimWorld, unitId: number): PlacedUnit | null {
  if (world.phase !== 'setup') return null;
  const idx = world.units.findIndex((u) => u.id === unitId);
  if (idx === -1) return null;
  const [removed] = world.units.splice(idx, 1);
  world.launcherRoutes.delete(removed.id);
  if (!world.unlimitedBudget) world.budget += removed.cost;
  return removed;
}

export interface StartWaveOptions {
  /** Explicit wave seed for deterministic tests/benchmarks; omit or pass `randomizeSeed: true` for fresh randomized waves. */
  readonly seed?: number;
  readonly randomizeSeed?: boolean;
}

/** Start (or redo) the wave using the currently placed units, road network, and wave count/frequency settings. */
export function startWave(world: SimWorld, opts: StartWaveOptions = {}): boolean {
  repairAllBridges(world.roadGraph);
  syncRoadRouteCache(world);

  // Restore any units destroyed in a previous attempt before generating hunter targets.
  let restoredRadar = false;
  for (const u of world.units) {
    if (u.destroyed && u.type === 'radar') restoredRadar = true;
    u.destroyed = false;
  }
  if (restoredRadar) world.radarCoverageVersion += 1;

  world.airport = createAirportState(world.terrain);
  world.powerPlant = createPowerPlantState();
  world.aircraft = createAirportFleet(world.terrain);
  world.port = createPortState(world.terrain.seed);
  // 9E: Restore purchased Rafales & AWACS to full HP/ammo/fuel for the new wave (re-launch if patrol assigned).
  for (const au of world.airUnits) {
    au.hp = au.maxHp;
    au.ammo = au.maxAmmo;
    au.fuelSec = au.maxFuelSec;
    au.rearmTimer = 0;
    au.fireCooldown = 0;
    au.assignedTargetMissileId = null;
    au.dir = vec3(1, 0, 0);
    au.speed = 0;
    au.bankRad = 0;
    au.gear = 1;
    if (au.patrolCenter) {
      au.phase = 'takeoff';
      au.pos = vec3(CONFIG.airport.runwayStartX + 24, CONFIG.airport.groundY + 3.2, CONFIG.airport.runwayZ);
      au.prevPos = cloneVec3(au.pos);
    } else {
      au.phase = 'parked';
      au.pos = cloneVec3(au.parkPos);
      au.prevPos = cloneVec3(au.parkPos);
    }
  }
  world.airUnitsLost = 0;
  // 10A: Restore friendly warships & spawn the configured enemy fleet for the wave.
  const friendlies = world.navalShips.filter((s) => s.side === 'friendly');
  for (const fs of friendlies) {
    fs.status = 'active';
    fs.hp = fs.maxHp;
    fs.sinkProgress = 0;
    fs.listAngleRad = 0;
    fs.pos = cloneVec3(fs.spawnPos);
    fs.prevPos = cloneVec3(fs.spawnPos);
    fs.headingRad = fs.spawnHeadingRad;
    fs.speed = 0;
    fs.cruiseMissiles = fs.maxCruiseMissiles;
    fs.cruiseCooldown = 1.5;
    fs.rearmTimer = 0;
    fs.vlsOpenTimer = 0;
    fs.gunCooldown = 0;
    fs.aaCooldown = 0;
    fs.detectedByFriendly = true;
    fs.manualTargetShipId = null;
    fs.currentTargetShipId = null;
    fs.currentTargetAirId = null;
    fs.attackedByShipId = null;
    fs.attackedTimer = 0;
  }
  const enemies = spawnEnemyFleet(world.waterNav, world.enemyFleetConfig, world.nextNavalShipId);
  world.nextNavalShipId += enemies.length;
  world.navalShips = [...friendlies, ...enemies];
  world.carrierAircraft = [];
  world.nextCarrierAirId = 1;
  for (const sh of world.navalShips) {
    if (sh.shipClass === 'carrier') {
      const wing = createCarrierAirWing(sh, world.nextCarrierAirId);
      world.nextCarrierAirId += wing.length;
      world.carrierAircraft.push(...wing);
    }
  }
  world.navalShells = [];
  world.friendlyNavalMissiles = [];
  world.navalAaMissiles = [];
  world.friendlyShipsLost = 0;
  world.enemyShipsSunk = 0;

  const bridgeTargets: BridgeTargetSpec[] = getIntactBridges(world.roadGraph).map((b) => ({
    edgeId: b.id,
    pos: bridgeMidpoint(world.roadGraph, b),
  }));
  const defenceUnits: UnitTargetSpec[] = world.units.map((u) => ({
    unitId: u.id,
    unitLabel:
      u.type === 'radar'
        ? `${u.radarDef?.shortName ?? 'Radar'} #${u.id}`
        : `${u.interceptorDef?.shortName ?? 'Launcher'} #${u.id}`,
    pos: cloneVec3(u.pos),
  }));
  const facilityTargets: WaveFacilityTargets = {
    bridges: bridgeTargets,
    powerPlantPos: world.powerPlant.pos,
    runwayPos: world.airport.runwayPos,
    airportBuilding: {
      id: world.airport.buildings[0].id,
      pos: world.airport.buildings[0].pos,
    },
    targetPlane: true,
    defenceUnits,
    portCranes: world.port.cranes.map((c) => ({ id: c.id, pos: cloneVec3(c.pos) })),
    portHarbourPos: vec3(
      CONFIG.port.quayX + CONFIG.port.shipDockOffsetX,
      CONFIG.terrain.seaLevel + 8,
      CONFIG.port.z,
    ),
  };

  const waveSeed =
    opts.seed !== undefined
      ? opts.seed
      : opts.randomizeSeed
        ? Math.floor(Math.random() * 900_000) + 100_000
        : CONFIG.missiles.spawnSeed;

  world.phase = 'wave';
  world.time = 0;
  world.cityHits = 0;
  world.cityDistricts = createCityDistricts();
  world.bridgesDestroyed = 0;
  world.trucksDestroyed = 0;
  world.unitsDestroyed = 0;
  world.score = 0;
  world.planesLost = 0;
  world.airportBuildingsLost = 0;
  world.paused = false;
  world.autoFireTimer = 0;
  world.waveSeed = waveSeed;
  world.rng = mulberry32(waveSeed + 99);
  world.missiles = createWave(world.terrain, facilityTargets, {
    seed: waveSeed,
    count: world.waveMissileCount,
    spawnRateMult: world.waveSpawnRateMult,
  });
  world.interceptors = [];
  world.interceptorsFired = 0;
  world.interceptorsMissed = 0;
  world.explosions = [];
  world.trucks = [];

  for (const u of world.units) {
    if (u.type === 'launcher') {
      u.ammo = u.maxAmmo;
      u.resupplyState = 'idle';
      u.assignedTruckId = null;
      u.reloadTimer = 0;
      u.resupplyCooldown = 0;
    }
  }
  if (ammoRemainingByVariant(world, world.selectedInterceptor) === 0) {
    const available = INTERCEPTOR_CATALOG.find((ic) => ammoRemainingByVariant(world, ic.id) > 0);
    if (available) world.selectedInterceptor = available.id;
  }
  return true;
}

/** Return to setup phase while preserving all currently placed units, roads & remaining budget. */
export function returnToSetupKeepLayout(world: SimWorld): void {
  repairAllBridges(world.roadGraph);
  syncRoadRouteCache(world);

  world.phase = 'setup';
  world.time = 0;
  world.paused = false;
  world.slowMo = false;
  world.autoFireTimer = 0;
  world.cityHits = 0;
  world.cityDistricts = createCityDistricts();
  world.bridgesDestroyed = 0;
  world.trucksDestroyed = 0;
  world.unitsDestroyed = 0;
  world.score = 0;
  world.planesLost = 0;
  world.airportBuildingsLost = 0;
  world.airport = createAirportState(world.terrain);
  world.powerPlant = createPowerPlantState();
  world.aircraft = createAirportFleet(world.terrain);
  world.port = createPortState(world.terrain.seed);
  for (const au of world.airUnits) {
    au.hp = au.maxHp;
    au.ammo = au.maxAmmo;
    au.fuelSec = au.maxFuelSec;
    au.rearmTimer = 0;
    au.fireCooldown = 0;
    au.assignedTargetMissileId = null;
    au.pos = cloneVec3(au.parkPos);
    au.prevPos = cloneVec3(au.parkPos);
    au.dir = vec3(1, 0, 0);
    au.speed = 0;
    au.bankRad = 0;
    au.gear = 1;
    au.phase = 'parked';
  }
  world.airUnitsLost = 0;
  world.navalShips = world.navalShips.filter((s) => s.side === 'friendly');
  world.carrierAircraft = [];
  world.navalShells = [];
  world.friendlyNavalMissiles = [];
  for (const fs of world.navalShips) {
    fs.status = 'active';
    fs.hp = fs.maxHp;
    fs.sinkProgress = 0;
    fs.listAngleRad = 0;
    fs.pos = cloneVec3(fs.spawnPos);
    fs.prevPos = cloneVec3(fs.spawnPos);
    fs.headingRad = fs.spawnHeadingRad;
    fs.speed = 0;
    fs.waypoints = [];
    fs.wpIndex = 0;
    fs.cruiseMissiles = fs.maxCruiseMissiles;
  }
  world.friendlyShipsLost = 0;
  world.enemyShipsSunk = 0;
  world.missiles = createWave(world.terrain, [], {
    seed: world.waveSeed,
    count: world.waveMissileCount,
    spawnRateMult: world.waveSpawnRateMult,
  });
  world.interceptors = [];
  world.interceptorsFired = 0;
  world.interceptorsMissed = 0;
  world.explosions = [];
  world.trucks = [];
  let restoredRadar = false;
  for (const u of world.units) {
    if (u.destroyed && u.type === 'radar') restoredRadar = true;
    u.destroyed = false;
    if (u.type === 'launcher') {
      u.ammo = u.maxAmmo;
      u.resupplyState = 'idle';
      u.assignedTruckId = null;
      u.reloadTimer = 0;
      u.resupplyCooldown = 0;
    }
  }
  if (restoredRadar) world.radarCoverageVersion += 1;
}

/** Reset completely back to setup phase with full budget, no units, and clean depot road graph. */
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
  world.cityDistricts = createCityDistricts();
  world.bridgesDestroyed = 0;
  world.trucksDestroyed = 0;
  world.score = 0;
  world.planesLost = 0;
  world.airportBuildingsLost = 0;
  world.airport = createAirportState(world.terrain);
  world.powerPlant = createPowerPlantState();
  world.aircraft = createAirportFleet(world.terrain);
  world.port = createPortState(world.terrain.seed);
  world.airUnits = [];
  world.nextAirUnitId = 1;
  world.airUnitsLost = 0;
  world.waterNav = buildWaterNavGrid(world.terrain);
  world.navalShips = [];
  world.carrierAircraft = [];
  world.navalShells = [];
  world.friendlyNavalMissiles = [];
  world.nextNavalShipId = 1;
  world.friendlyShipsLost = 0;
  world.enemyShipsSunk = 0;
  world.missiles = createWave(world.terrain);
  world.interceptors = [];
  world.interceptorsFired = 0;
  world.interceptorsMissed = 0;
  world.explosions = [];
  world.trucks = [];
  world.nextTruckId = 1;
  world.roadGraph = createRoadGraph(world.terrain);
  world.roadTree = computeShortestPathTree(world.roadGraph);
  world.lastCachedRoadVersion = world.roadGraph.version;
  world.launcherRoutes = new Map();
  world.roadUndoStack = [];
}

/** Swap in a newly generated seeded terrain and reset the world cleanly to setup. */
export function replaceWorldTerrain(world: SimWorld, newTerrain: Terrain): void {
  world.terrain = newTerrain;
  resetToSetup(world);
}

/** Total interceptors remaining across all surviving placed launchers. */
export function totalAmmoRemaining(world: SimWorld): number {
  let sum = 0;
  for (const u of world.units) {
    if (u.type === 'launcher' && !u.destroyed) sum += u.ammo;
  }
  return sum;
}

/** Interceptors remaining for a specific interceptor variant (surviving launchers only). */
export function ammoRemainingByVariant(world: SimWorld, variantId: InterceptorVariantId): number {
  let sum = 0;
  for (const u of world.units) {
    if (u.type === 'launcher' && !u.destroyed && u.variantId === variantId) sum += u.ammo;
  }
  return sum;
}

/** Helper to get the live resupply truck assigned to a launcher (if any). */
export function getLauncherTruck(world: SimWorld, launcher: PlacedUnit): ResupplyTruck | null {
  if (launcher.assignedTruckId === null) return null;
  return (
    world.trucks.find(
      (t) =>
        t.id === launcher.assignedTruckId &&
        (t.status === 'en-route' || t.status === 'reloading'),
    ) ?? null
  );
}

export function evaluateRadarTracking(
  world: SimWorld,
  pos: Vec3,
): { tracked: boolean; scanIntervalSec: number; decoyRevealMult: number } {
  let tracked = false;
  let bestScan = Infinity;
  let bestReveal = 0;

  for (const u of world.units) {
    if (u.type !== 'radar' || u.destroyed || !u.radarDef) continue;
    if (hasRadarDetection(world.terrain, u.eyePos, pos, u.range, u.facingRad, u.fovDeg)) {
      tracked = true;
      if (u.radarDef.scanIntervalSec < bestScan) bestScan = u.radarDef.scanIntervalSec;
      if (u.radarDef.decoyRevealMult > bestReveal) bestReveal = u.radarDef.decoyRevealMult;
    }
  }

  const refreshMult = powerPlantRadarRefreshMult(world.powerPlant);
  // 9E: Combine ground radar tracking with airborne AWACS elevated LOS tracking!
  const awacsEval = evaluateAwacsTracking(world.airUnits, world.terrain, pos);
  const combinedTracked = tracked || awacsEval.tracked;
  const groundScan = Number.isFinite(bestScan) ? bestScan * refreshMult : Infinity;
  return {
    tracked: combinedTracked,
    scanIntervalSec: Math.min(groundScan, awacsEval.scanIntervalSec),
    decoyRevealMult: Math.max(bestReveal, awacsEval.decoyRevealMult),
  };
}

export function isPositionTracked(world: SimWorld, pos: Vec3): boolean {
  return evaluateRadarTracking(world, pos).tracked;
}

function activeInterceptorsFor(world: SimWorld, missileId: number): Interceptor[] {
  return world.interceptors.filter(
    (ic) => ic.status === 'flying' && !ic.missedTarget && ic.targetMissileId === missileId,
  );
}

/**
 * 8B: Pure deterministic hit probability estimator in [0.35, 0.90] based on
 * interceptor type, slant range from launcher, target speed, and manoeuvring.
 * Used identically for pre-fire UI odds display and the actual intercept roll.
 */
export function computeHitChance(
  variantId: InterceptorVariantId,
  launcherPos: Vec3,
  missile: Missile,
): number {
  const def = getInterceptorDef(variantId);
  const hp = CONFIG.hitProbability;

  // 1. Slant range fraction relative to this launcher's maximum engagement range.
  const targetPos = missile.tracked ? missile.reportedPos : missile.pos;
  const dist = distVec3(launcherPos, targetPos);
  const rangeFrac = Math.max(0, Math.min(1.2, dist / Math.max(1, def.range)));
  const rangePenalty = rangeFrac * hp.rangePenaltyMax;

  // 2. Target speed penalty above baseline cruise speed.
  const speedExcess = Math.max(0, missile.speed - hp.speedRef);
  const speedFrac = Math.min(1.0, speedExcess / Math.max(1, hp.speedSpan));
  const speedPenalty = speedFrac * hp.speedPenaltyMax;

  // 3. Manoeuvring & evasive dodging penalty.
  const weaveAmp = missile.def.lateralAmp + missile.def.verticalAmp;
  const weaveFrac = Math.min(1.0, weaveAmp / Math.max(1, hp.weaveRefAmp));
  let manoeuvrePenalty = weaveFrac * hp.weavePenaltyMax;
  if (missile.dodgeTimeLeft > 0) {
    manoeuvrePenalty += hp.evasiveActivePenalty;
  } else if (missile.def.maxDodges > 0 && missile.dodgesRemaining > 0) {
    manoeuvrePenalty += hp.evasiveCapablePenalty;
  }

  const raw = def.baseHitChance - rangePenalty - speedPenalty - manoeuvrePenalty;
  return Math.max(hp.minChance, Math.min(hp.maxChance, raw));
}

export interface EstimatedHitOdds {
  readonly chance: number;
  readonly launcherId: number | null;
  readonly inRange: boolean;
  readonly blockedByAlt: boolean;
}

/**
 * Estimate hit odds for firing `variantId` (defaults to `world.selectedInterceptor`)
 * at `missile` from the best matching placed launcher before firing (8B).
 */
export function estimateHitChanceForMissile(
  world: SimWorld,
  missile: Missile,
  variantId: InterceptorVariantId = world.selectedInterceptor,
): EstimatedHitOdds {
  const def = getInterceptorDef(variantId);
  const targetPos = missile.tracked ? missile.reportedPos : missile.pos;
  const blockedByAlt = targetPos.y > def.maxAltitude;

  let bestReady: PlacedUnit | null = null;
  let bestReadyDistSq = Infinity;
  let nearestAny: PlacedUnit | null = null;
  let nearestAnyDistSq = Infinity;

  for (const u of world.units) {
    if (u.type !== 'launcher' || u.destroyed || u.variantId !== variantId) continue;
    const dx = u.eyePos.x - targetPos.x;
    const dz = u.eyePos.z - targetPos.z;
    const dSq = dx * dx + dz * dz;
    if (dSq < nearestAnyDistSq) {
      nearestAnyDistSq = dSq;
      nearestAny = u;
    }
    if (u.ammo > 0 && dSq <= u.range * u.range && dSq < bestReadyDistSq) {
      bestReadyDistSq = dSq;
      bestReady = u;
    }
  }

  const refLauncher = bestReady ?? nearestAny;
  if (!refLauncher) {
    // Fallback hypothetical mid-range estimate if no launcher of that variant is placed yet.
    const synthPos = vec3(CONFIG.city.x, CONFIG.terrain.cityGroundHeight + 7.5, CONFIG.city.z);
    return {
      chance: computeHitChance(variantId, synthPos, missile),
      launcherId: null,
      inRange: false,
      blockedByAlt,
    };
  }

  const inRange = nearestAnyDistSq <= refLauncher.range * refLauncher.range;
  return {
    chance: computeHitChance(variantId, refLauncher.eyePos, missile),
    launcherId: refLauncher.id,
    inRange: bestReady !== null || inRange,
    blockedByAlt,
  };
}

export interface ReactionProgress {
  readonly ready: boolean;
  readonly elapsed: number;
  readonly required: number;
  readonly remaining: number;
  /** 0 = just acquired, 1 = reaction timer complete (ready to fire). */
  readonly fraction: number;
}

/** Compute reaction-time lock progress for firing `variantId` at `missile` (8A). */
export function getReactionProgress(
  missile: Missile,
  variantId: InterceptorVariantId,
): ReactionProgress {
  const required = getInterceptorDef(variantId).reactionTimeSec;
  const elapsed = missile.tracked ? missile.continuousTrackSec : 0;
  const remaining = Math.max(0, required - elapsed);
  const fraction = required > 1e-6 ? Math.min(1, elapsed / required) : 1;
  return {
    ready: missile.tracked && elapsed + 1e-6 >= required,
    elapsed,
    required,
    remaining,
    fraction,
  };
}

/**
 * Fire an interceptor at a tracked missile (subject to 8A reaction-time lock).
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
  let blockedByReaction = false;
  let minReactionRemaining = Infinity;

  for (const u of world.units) {
    if (u.type !== 'launcher' || u.destroyed || !u.interceptorDef) continue;
    if (preferredVariant && u.variantId !== preferredVariant) continue;
    anyMatchingType = true;
    if (u.ammo <= 0) continue;
    anyHasAmmo = true;
    if (targetPos.y > u.interceptorDef.maxAltitude) {
      blockedByAlt = true;
      continue;
    }
    const dxL = u.eyePos.x - targetPos.x;
    const dzL = u.eyePos.z - targetPos.z;
    const dSq = dxL * dxL + dzL * dzL;
    if (dSq > u.range * u.range) continue;

    // 8A: enforce continuous radar tracking reaction time before firing.
    const rx = getReactionProgress(target, u.interceptorDef.id);
    if (!rx.ready) {
      blockedByReaction = true;
      if (rx.remaining < minReactionRemaining) minReactionRemaining = rx.remaining;
      continue;
    }

    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestLauncher = u;
    }
  }

  if (!bestLauncher || !bestLauncher.interceptorDef) {
    const label = preferredVariant ? getInterceptorDef(preferredVariant).shortName : 'Interceptor';
    if (!anyMatchingType) return { ok: false, reason: `No ${label} launcher placed` };
    if (!anyHasAmmo) return { ok: false, reason: `No ${label} interceptors left` };
    if (blockedByReaction) {
      return {
        ok: false,
        reason: `${label} acquiring lock (${minReactionRemaining.toFixed(1)}s)`,
      };
    }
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
  const minUp = def.maxAltitude >= 120 ? 0.72 : 0.48;
  const launchDir = normalizeVec3(vec3(toTarget.x, Math.max(minUp, toTarget.y + 0.35), toTarget.z));

  const interceptor: Interceptor = {
    id: world.nextInterceptorId++,
    variantId: def.id,
    def,
    launcherId: bestLauncher.id,
    launchPos: cloneVec3(startPos),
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
    missedTarget: false,
    missFlyPastTimer: 0,
    rolledMissileIds: [],
    history: [cloneVec3(startPos)],
  };

  world.interceptors.push(interceptor);
  return { ok: true, interceptor };
}

/**
 * Fire a land-based SAM interceptor at a tracked airborne enemy Carrier Su-57.
 * Strictly blocks friendly-fire targeting of friendly Rafales / AWACS / civilian aircraft.
 */
export function fireInterceptorAtCarrierAir(
  world: SimWorld,
  carrierAirId: number,
  preferredVariant?: InterceptorVariantId,
): { ok: boolean; interceptor?: Interceptor; reason?: string } {
  if (world.phase !== 'wave') return { ok: false, reason: 'Wave not active' };

  const target = world.carrierAircraft.find((a) => a.id === carrierAirId);
  if (!target) return { ok: false, reason: 'Aircraft not found' };
  if (target.side !== 'enemy') {
    return { ok: false, reason: 'IFF FRIENDLY — cannot target friendly aircraft' };
  }
  const airborne =
    target.phase === 'launching' ||
    target.phase === 'sortie' ||
    target.phase === 'rtb' ||
    target.phase === 'landing';
  if (!airborne || !target.tracked) {
    return { ok: false, reason: 'Enemy jet not tracked on radar' };
  }

  let bestLauncher: PlacedUnit | null = null;
  let bestDistSq = Infinity;
  let anyMatchingType = false;
  let anyHasAmmo = false;
  let blockedByAlt = false;
  let blockedByReaction = false;
  let minReactionRemaining = Infinity;

  for (const u of world.units) {
    if (u.type !== 'launcher' || u.destroyed || !u.interceptorDef) continue;
    if (preferredVariant && u.variantId !== preferredVariant) continue;
    anyMatchingType = true;
    if (u.ammo <= 0) continue;
    anyHasAmmo = true;
    if (target.pos.y > u.interceptorDef.maxAltitude) {
      blockedByAlt = true;
      continue;
    }
    const dxL = u.eyePos.x - target.pos.x;
    const dzL = u.eyePos.z - target.pos.z;
    const dSq = dxL * dxL + dzL * dzL;
    if (dSq > u.range * u.range) continue;

    const req = u.interceptorDef.reactionTimeSec;
    if (target.continuousTrackSec + 1e-6 < req) {
      blockedByReaction = true;
      minReactionRemaining = Math.min(minReactionRemaining, req - target.continuousTrackSec);
      continue;
    }

    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestLauncher = u;
    }
  }

  if (!bestLauncher || !bestLauncher.interceptorDef) {
    const label = preferredVariant ? getInterceptorDef(preferredVariant).shortName : 'Interceptor';
    if (!anyMatchingType) return { ok: false, reason: `No ${label} launcher placed` };
    if (!anyHasAmmo) return { ok: false, reason: `No ${label} interceptors left` };
    if (blockedByReaction) {
      return { ok: false, reason: `${label} acquiring jet lock (${minReactionRemaining.toFixed(1)}s)` };
    }
    if (blockedByAlt) {
      const maxAlt = preferredVariant ? getInterceptorDef(preferredVariant).maxAltitude : 0;
      return { ok: false, reason: `Enemy jet too high for ${label} (max ${maxAlt}m)` };
    }
    return { ok: false, reason: `Enemy jet out of ${label} range` };
  }

  const def = bestLauncher.interceptorDef;
  bestLauncher.ammo -= 1;
  world.interceptorsFired += 1;

  const startPos = cloneVec3(bestLauncher.eyePos);
  const toTarget = normalizeVec3(subVec3(target.pos, startPos));
  const minUp = def.maxAltitude >= 120 ? 0.72 : 0.48;
  const launchDir = normalizeVec3(vec3(toTarget.x, Math.max(minUp, toTarget.y + 0.35), toTarget.z));

  const interceptor: Interceptor = {
    id: world.nextInterceptorId++,
    variantId: def.id,
    def,
    launcherId: bestLauncher.id,
    launchPos: cloneVec3(startPos),
    targetMissileId: -1,
    targetCarrierAirId: target.id,
    status: 'flying',
    pos: cloneVec3(startPos),
    prevPos: cloneVec3(startPos),
    dir: launchDir,
    speed: def.speed,
    age: 0,
    fuelRemaining: def.fuelSec,
    lastKnownPos: cloneVec3(target.pos),
    trackingTarget: true,
    missedTarget: false,
    missFlyPastTimer: 0,
    rolledMissileIds: [],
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

function maybeTriggerEvasiveDodge(world: SimWorld, m: Missile): void {
  if (m.def.maxDodges <= 0 || m.dodgesRemaining <= 0 || m.dodgeCooldown > 0) return;

  const triggerSq = m.def.dodgeTriggerDist * m.def.dodgeTriggerDist;
  let closestThreatIc: Interceptor | null = null;
  let closestDistSq = triggerSq;

  for (const ic of world.interceptors) {
    if (ic.status !== 'flying') continue;
    const dSq = distSqVec3(ic.pos, m.pos);
    if (dSq < closestDistSq) {
      const toMissile = subVec3(m.pos, ic.pos);
      if (dotVec3(ic.dir, toMissile) > 0) {
        closestDistSq = dSq;
        closestThreatIc = ic;
      }
    }
  }

  if (!closestThreatIc) return;

  const ax = m.pos.x - closestThreatIc.pos.x;
  const az = m.pos.z - closestThreatIc.pos.z;
  const hLen = Math.hypot(ax, az) || 1;
  const leftX = -az / hLen;
  const leftZ = ax / hLen;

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

  pushExplosion(world, m.pos, 'dud');
}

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

  // Also auto-engage tracked airborne enemy Carrier Su-57s within land SAM range!
  const enemyJets = world.carrierAircraft
    .filter((ac) => {
      if (ac.side !== 'enemy' || !ac.tracked) return false;
      if (
        ac.phase !== 'launching' &&
        ac.phase !== 'sortie' &&
        ac.phase !== 'rtb' &&
        ac.phase !== 'landing'
      ) {
        return false;
      }
      const alreadyChased = world.interceptors.some(
        (ic) => ic.status === 'flying' && !ic.missedTarget && ic.targetCarrierAirId === ac.id,
      );
      return !alreadyChased;
    })
    .sort((a, b) => {
      const da = (a.pos.x - city.x) ** 2 + (a.pos.z - city.z) ** 2;
      const db = (b.pos.x - city.x) ** 2 + (b.pos.z - city.z) ** 2;
      return da - db;
    });

  for (const jet of enemyJets) {
    for (const icDef of variantsByCost) {
      const res = fireInterceptorAtCarrierAir(world, jet.id, icDef.id);
      if (res.ok) {
        world.autoFireTimer = CONFIG.interceptors.autoFireCooldown;
        return;
      }
    }
  }
}

/** Dispatch and step resupply trucks along cached road routes + handle launcher reloading. */
function stepResupply(world: SimWorld, dt: number): void {
  const speed = CONFIG.resupply.truckSpeed;

  // 1. Check empty launchers and dispatch trucks from the depot if a cached route exists.
  for (const u of world.units) {
    if (u.type !== 'launcher' || u.destroyed) continue;
    if (u.resupplyCooldown > 0) {
      u.resupplyCooldown = Math.max(0, u.resupplyCooldown - dt);
    }

    if (u.ammo > 0) {
      u.resupplyState = 'idle';
      u.reloadTimer = 0;
      continue;
    }

    const activeTruck = getLauncherTruck(world, u);
    if (activeTruck) {
      u.resupplyState = activeTruck.status === 'reloading' ? 'reloading' : 'en-route';
      continue;
    }

    const route = world.launcherRoutes.get(u.id) ?? null;
    if (!route || route.waypoints.length < 2) {
      u.hasRoadRoute = false;
      u.resupplyState = 'no-route';
      continue;
    }

    u.hasRoadRoute = true;
    if (u.resupplyCooldown > 0) {
      u.resupplyState = 'idle';
      continue;
    }

    // Spawn a resupply truck at the city depot along the cached road route!
    const wps = route.waypoints.map(cloneVec3);
    const startDir = normalizeVec3(subVec3(wps[1], wps[0]));
    const truck: ResupplyTruck = {
      id: world.nextTruckId++,
      targetLauncherId: u.id,
      status: 'en-route',
      pos: cloneVec3(wps[0]),
      prevPos: cloneVec3(wps[0]),
      dir: startDir,
      waypoints: wps,
      waypointEdgeIds: [...route.waypointEdgeIds],
      edgeIds: [...route.edgeIds],
      wpIndex: 1,
      currentEdgeId: route.waypointEdgeIds[1] ?? -1,
      remainingDist: route.totalLength,
      reloadTimer: 0,
      routeVersion: world.roadGraph.version,
    };
    world.trucks.push(truck);
    u.assignedTruckId = truck.id;
    u.resupplyState = 'en-route';
  }

  // 2. Advance active trucks along their road polyline or count down reload timer.
  for (const truck of world.trucks) {
    if (truck.status === 'done' || truck.status === 'destroyed') continue;

    truck.prevPos = cloneVec3(truck.pos);

    if (truck.status === 'reloading') {
      const launcher = world.units.find((u) => u.id === truck.targetLauncherId);
      const reloadRate = powerPlantReloadSpeedMult(world.powerPlant);
      truck.reloadTimer = Math.max(0, truck.reloadTimer - dt * reloadRate);
      if (launcher) {
        launcher.reloadTimer = truck.reloadTimer;
        launcher.resupplyState = 'reloading';
      }
      if (truck.reloadTimer <= 0) {
        if (launcher) {
          launcher.ammo = launcher.maxAmmo;
          launcher.assignedTruckId = null;
          launcher.resupplyState = 'idle';
          launcher.reloadTimer = 0;
        }
        // Reverse waypoints to drive back to the supply depot!
        truck.status = 'returning';
        truck.waypoints = [...truck.waypoints].reverse().map(cloneVec3);
        truck.waypointEdgeIds = [...truck.waypointEdgeIds].reverse();
        truck.wpIndex = 1;
        truck.remainingDist = computePolylineRemaining(truck.waypoints, 1, truck.pos);
      }
      continue;
    }

    let stepBudget = speed * dt;
    while (stepBudget > 0 && truck.wpIndex < truck.waypoints.length) {
      const nextWp = truck.waypoints[truck.wpIndex];
      const dx = nextWp.x - truck.pos.x;
      const dz = nextWp.z - truck.pos.z;
      const segDist = Math.hypot(dx, dz);

      const edgeId = truck.waypointEdgeIds[truck.wpIndex] ?? -1;
      // Double-check the edge ahead isn't destroyed (safety guard).
      if (edgeId >= 0) {
        const edge = world.roadGraph.edges.find((e) => e.id === edgeId);
        if (edge?.destroyed) {
          truck.status = 'done';
          break;
        }
      }
      truck.currentEdgeId = edgeId;

      if (segDist <= stepBudget || segDist < 1e-4) {
        truck.pos = cloneVec3(nextWp);
        stepBudget -= segDist;
        truck.wpIndex += 1;
      } else {
        const frac = stepBudget / segDist;
        const nx = truck.pos.x + dx * frac;
        const nz = truck.pos.z + dz * frac;
        const ny = truck.pos.y + (nextWp.y - truck.pos.y) * frac;
        truck.dir = normalizeVec3(vec3(dx, nextWp.y - truck.pos.y, dz));
        truck.pos = vec3(nx, ny, nz);
        stepBudget = 0;
      }
    }

    if (truck.status === 'done') continue;

    truck.remainingDist = computePolylineRemaining(truck.waypoints, truck.wpIndex, truck.pos);

    if (truck.wpIndex >= truck.waypoints.length) {
      if (truck.status === 'en-route') {
        truck.status = 'reloading';
        truck.reloadTimer = CONFIG.resupply.reloadTimeSec;
        truck.remainingDist = 0;
        const launcher = world.units.find((u) => u.id === truck.targetLauncherId);
        if (launcher) {
          launcher.resupplyState = 'reloading';
          launcher.reloadTimer = truck.reloadTimer;
        }
      } else if (truck.status === 'returning') {
        truck.status = 'done';
      }
    }
  }
}

/** Advance simulation by one fixed timestep `dt` (seconds). */
export function stepWorld(world: SimWorld, dt: number): void {
  if (world.paused || world.phase !== 'wave') return;
  world.time += dt;

  // Only recalculate routes if the road network actually changed.
  syncRoadRouteCache(world);

  const city = CONFIG.city;
  const maxAlt = CONFIG.airspace.maxAltitude;
  const maxMissileTrail = CONFIG.missiles.trailPoints;

  // 0. Advance friendly airport traffic (civilian planes + Rafale patrols).
  // Friendly aircraft are tracked on radar as friendly and can NEVER be targeted.
  stepAirportFleet(world.aircraft, world.airport, world.terrain, dt, (pos) =>
    isPositionTracked(world, pos),
  );

  // 1. Advance incoming threats, evasive jinks, radar tracking, city/facility/plane impacts.
  for (const m of world.missiles) {
    if (m.status === 'impacted' || m.status === 'destroyed') {
      m.tracked = false;
      m.continuousTrackSec = 0;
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
        const overSeaLow =
          biomeAt(world.terrain, m.pos.x, m.pos.z) === BIOME.SEA &&
          m.pos.y < CONFIG.terrain.seaClutterMaxAlt;
        m.tracked = det.tracked && !overSeaLow;
        m.continuousTrackSec = 0;
        if (m.tracked) m.lastScanTime = world.time;
      }
      continue;
    }

    m.prevPos = cloneVec3(m.pos);
    m.prevReportedPos = cloneVec3(m.reportedPos);

    if (m.dodgeCooldown > 0) {
      m.dodgeCooldown = Math.max(0, m.dodgeCooldown - dt);
    }

    maybeTriggerEvasiveDodge(world, m);

    if (m.dodgeTimeLeft > 0) {
      const stepT = Math.min(dt, m.dodgeTimeLeft);
      m.dodgeOffset.x += m.dodgeVel.x * stepT;
      m.dodgeOffset.y += m.dodgeVel.y * stepT;
      m.dodgeOffset.z += m.dodgeVel.z * stepT;
      m.dodgeTimeLeft = Math.max(0, m.dodgeTimeLeft - dt);
    }

    let actualX: number;
    let actualY: number;
    let actualZ: number;
    let reachedEnd = false;

    // Anti-air missiles hunting a friendly plane steer smoothly toward an airborne aircraft!
    let huntedPlane: FriendlyAircraft | null = null;
    if (m.targetKind === 'plane') {
      if (m.targetAircraftId !== undefined) {
        const cur = world.aircraft.find((a) => a.id === m.targetAircraftId);
        if (cur && (cur.phase === 'takeoff' || cur.phase === 'cruise' || cur.phase === 'approach')) {
          huntedPlane = cur;
        }
      }
      if (!huntedPlane) {
        // Lock onto closest airborne civilian or Rafale flight once approaching mid-map.
        let bestD = Infinity;
        for (const a of world.aircraft) {
          if (a.phase !== 'takeoff' && a.phase !== 'cruise' && a.phase !== 'approach') continue;
          const d = distVec3(m.pos, a.pos);
          if (d < bestD) {
            bestD = d;
            huntedPlane = a;
          }
        }
        if (huntedPlane) m.targetAircraftId = huntedPlane.id;
      }
    }

    if (huntedPlane && m.distance > 220) {
      const toPlane = subVec3(huntedPlane.pos, m.pos);
      const desired = distVec3(huntedPlane.pos, m.pos) > 1e-4 ? normalizeVec3(toPlane) : m.dir;
      const steered = steerDirection(m.dir, desired, 2.2 * dt);
      actualX = m.pos.x + steered.x * m.speed * dt;
      actualY = m.pos.y + steered.y * m.speed * dt;
      actualZ = m.pos.z + steered.z * m.speed * dt;
      m.distance += m.speed * dt;
      // If fuel/flight stretches far past normal route without hitting, expire cleanly.
      if (m.distance > m.route.totalLength * 1.85) reachedEnd = true;
    } else {
      m.distance += m.speed * dt;
      reachedEnd = m.distance >= m.route.totalLength;
      const s = sampleRoute(m.route, Math.min(m.distance, m.route.totalLength));

      const distRemaining = Math.max(0, m.route.totalLength - m.distance);
      const diveFade = Math.min(1, distRemaining / (CONFIG.missiles.diveStartDistance * 1.4));
      actualX = s.pos.x + m.dodgeOffset.x * diveFade;
      actualZ = s.pos.z + m.dodgeOffset.z * diveFade;
      actualY = s.pos.y + m.dodgeOffset.y * diveFade;
    }

    const endTargetX = m.targetPos ? m.targetPos.x : city.x;
    const endTargetZ = m.targetPos ? m.targetPos.z : city.z;
    const dTargetHoriz = Math.hypot(actualX - endTargetX, actualZ - endTargetZ);
    if (
      !huntedPlane &&
      dTargetHoriz >= city.hitRadius &&
      actualX >= 0 &&
      actualX < world.terrain.width &&
      actualZ >= 0 &&
      actualZ < world.terrain.depth
    ) {
      const minY = losHeightAt(world.terrain, actualX, actualZ) + 5.8;
      if (actualY < minY) actualY = minY;
    }

    // Enforce hard playable airspace ceiling so threats never leave the screen.
    if (actualY > maxAlt) actualY = maxAlt;

    m.pos = vec3(actualX, actualY, actualZ);
    const moveVec = subVec3(m.pos, m.prevPos);
    m.dir = distSqVec3(m.pos, m.prevPos) > 1e-8 ? normalizeVec3(moveVec) : m.dir;

    m.history.push(cloneVec3(m.pos));
    if (m.history.length > maxMissileTrail) {
      m.history.shift();
    }

    // Check swept collision against any friendly aircraft in flight!
    let hitPlane: FriendlyAircraft | null = null;
    if (m.def.damage > 0) {
      for (const ac of world.aircraft) {
        if (ac.phase === 'destroyed') continue;
        const hitR = CONFIG.airport.planeHitRadius + m.def.hitRadius;
        const hitRes = sweptSphereHit(m.prevPos, m.pos, ac.prevPos, ac.pos, hitR);
        if (hitRes.hit) {
          hitPlane = ac;
          break;
        }
      }
    }
    if (hitPlane) {
      hitPlane.phase = 'destroyed';
      hitPlane.tracked = false;
      world.planesLost += 1;
      world.score += CONFIG.scoring.planeLost;
      m.status = 'impacted';
      m.tracked = false;
      pushExplosion(world, hitPlane.pos, 'city');
      continue;
    }

    // Check target-specific impacts (bridge, power plant, runway, airport building, or city).
    if (m.targetKind === 'bridge' && m.targetBridgeId !== undefined && m.targetPos) {
      const dBridge = distVec3(m.pos, m.targetPos);
      if (reachedEnd || dBridge <= CONFIG.roads.bridgeHitRadius) {
        m.status = 'impacted';
        m.tracked = false;
        if (m.def.damage > 0) {
          const destroyed = destroyBridge(world, m.targetBridgeId);
          if (!destroyed) pushExplosion(world, m.pos, 'intercept');
          for (const tr of world.trucks) {
            if (
              (tr.status === 'en-route' || tr.status === 'reloading' || tr.status === 'returning') &&
              distVec3(tr.pos, m.pos) <= CONFIG.resupply.truckHitRadius * 1.6
            ) {
              destroyTruck(world, tr.id);
            }
          }
        } else {
          pushExplosion(world, m.pos, 'dud');
        }
        continue;
      }
    } else if (m.targetKind === 'power-plant' && m.targetPos) {
      const dPP = distVec3(m.pos, m.targetPos);
      if (reachedEnd || dPP <= world.powerPlant.hitRadius) {
        m.status = 'impacted';
        m.tracked = false;
        if (m.def.damage > 0) damagePowerPlant(world);
        else pushExplosion(world, m.pos, 'dud');
        continue;
      }
    } else if (m.targetKind === 'runway' && m.targetPos) {
      const dRw = distVec3(m.pos, m.targetPos);
      if (reachedEnd || dRw <= world.airport.runwayHitRadius) {
        m.status = 'impacted';
        m.tracked = false;
        if (m.def.damage > 0) damageRunway(world);
        else pushExplosion(world, m.pos, 'dud');
        continue;
      }
    } else if (m.targetKind === 'airport-building' && m.targetPos) {
      const bld = world.airport.buildings.find((b) => b.id === m.targetBuildingId) ?? world.airport.buildings[0];
      const dBld = distVec3(m.pos, bld.pos);
      if (reachedEnd || dBld <= bld.hitRadius) {
        m.status = 'impacted';
        m.tracked = false;
        if (m.def.damage > 0) {
          if (!bld.destroyed) {
            bld.destroyed = true;
            world.airportBuildingsLost += 1;
            world.score += CONFIG.scoring.airportBuildingHit;
          }
          pushExplosion(world, bld.pos, 'city');
        } else {
          pushExplosion(world, m.pos, 'dud');
        }
        continue;
      }
    } else if (m.targetKind === 'unit' && m.targetUnitId !== undefined && m.targetPos) {
      const dUnit = distVec3(m.pos, m.targetPos);
      if (reachedEnd || dUnit <= CONFIG.missiles.unitHitRadius) {
        m.status = 'impacted';
        m.tracked = false;
        m.continuousTrackSec = 0;
        if (m.def.damage > 0) {
          const killed = destroyPlacedUnit(world, m.targetUnitId);
          if (!killed) pushExplosion(world, m.pos, 'intercept');
        } else {
          pushExplosion(world, m.pos, 'dud');
        }
        continue;
      }
    } else if (m.targetKind === 'port-crane' && m.targetPortCraneId !== undefined && m.targetPos) {
      const dCrane = distVec3(m.pos, m.targetPos);
      if (reachedEnd || dCrane <= CONFIG.port.craneHitRadius) {
        m.status = 'impacted';
        m.tracked = false;
        m.continuousTrackSec = 0;
        if (m.def.damage > 0) {
          damagePortCrane(world, m.targetPortCraneId, m.def.damage);
        } else {
          pushExplosion(world, m.pos, 'dud');
        }
        continue;
      }
    } else if (m.targetKind === 'port-ship' && m.targetPos) {
      // Guide terminal phase onto any active ship in the harbour if present.
      const activeShip = world.port.ships.find(
        (s) => s.phase === 'docked' || s.phase === 'approaching' || s.phase === 'departing',
      );
      if (activeShip && distVec3(m.pos, activeShip.pos) <= CONFIG.port.shipHitRadius * 1.1) {
        m.status = 'impacted';
        m.tracked = false;
        m.continuousTrackSec = 0;
        if (m.def.damage > 0) {
          damagePortShip(world, activeShip.id, m.def.damage);
        } else {
          pushExplosion(world, m.pos, 'dud');
        }
        continue;
      }
      if (reachedEnd) {
        m.status = 'impacted';
        m.tracked = false;
        m.continuousTrackSec = 0;
        if (activeShip && m.def.damage > 0) {
          damagePortShip(world, activeShip.id, m.def.damage);
        } else {
          pushExplosion(world, m.pos, 'intercept');
        }
        continue;
      }
    } else if (m.targetKind === 'naval-ship' && m.targetNavalShipId !== undefined) {
      const targetShip = world.navalShips.find(
        (s) => s.id === m.targetNavalShipId && s.status === 'active',
      );
      if (targetShip && distVec3(m.pos, targetShip.pos) <= targetShip.radius * 0.75 + 24) {
        m.status = 'impacted';
        m.tracked = false;
        m.continuousTrackSec = 0;
        if (m.def.damage > 0) {
          damageNavalShip(world, targetShip.id, CONFIG.naval.cruiseMissileDamage);
        } else {
          pushExplosion(world, m.pos, 'dud');
        }
        continue;
      }
      if (reachedEnd) {
        m.status = 'impacted';
        m.tracked = false;
        m.continuousTrackSec = 0;
        if (targetShip && m.def.damage > 0) {
          damageNavalShip(world, targetShip.id, CONFIG.naval.cruiseMissileDamage);
        } else {
          pushExplosion(world, m.pos, 'intercept');
        }
        continue;
      }
    } else if (m.targetKind === 'plane') {
      if (reachedEnd) {
        // Missed airborne plane -> impact airport runway/apron cleanly.
        m.status = 'impacted';
        m.tracked = false;
        pushExplosion(world, m.pos, 'intercept');
        continue;
      }
    } else {
      // Standard city impact check: damages the specific district struck (city health = sum of districts).
      const hitTargetX = m.targetPos ? m.targetPos.x : city.x;
      const hitTargetZ = m.targetPos ? m.targetPos.z : city.z;
      const dx = m.pos.x - hitTargetX;
      const dz = m.pos.z - hitTargetZ;
      const dy = m.pos.y - CONFIG.missiles.targetY;
      const hitCity =
        reachedEnd || dx * dx + dy * dy + dz * dz <= city.hitRadius * city.hitRadius * 0.22;

      if (hitCity) {
        m.status = 'impacted';
        m.tracked = false;
        m.continuousTrackSec = 0;
        if (m.def.damage > 0) {
          damageCityAt(world, m.pos, m.def.damage);
        } else {
          pushExplosion(world, m.pos, 'dud');
        }
        continue;
      }
    }

    // Also allow low-diving threats passing right through an active truck or coastal cargo ship to damage/destroy it.
    for (const tr of world.trucks) {
      if (tr.status !== 'en-route' && tr.status !== 'reloading' && tr.status !== 'returning') {
        continue;
      }
      const res = sweptSphereHit(m.prevPos, m.pos, tr.prevPos, tr.pos, CONFIG.resupply.truckHitRadius * 0.5);
      if (res.hit && m.def.damage > 0) {
        destroyTruck(world, tr.id);
      }
    }
    if (m.def.damage > 0) {
      for (const ship of world.port.ships) {
        if (ship.phase !== 'approaching' && ship.phase !== 'docked' && ship.phase !== 'departing') {
          continue;
        }
        const sHit = sweptSphereHit(m.prevPos, m.pos, ship.prevPos, ship.pos, ship.hitRadius * 0.8);
        if (sHit.hit) {
          damagePortShip(world, ship.id, m.def.damage);
          m.status = 'impacted';
          m.tracked = false;
          break;
        }
      }
      if (m.status === 'impacted') continue;
    }

    const wasTracked = m.tracked;
    const det = evaluateRadarTracking(world, m.pos);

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
      m.seaClutterAccum = CONFIG.terrain.seaClutterDelaySec;
    }

    m.tracked = effectiveTracked;

    if (effectiveTracked) {
      if (!wasTracked || world.time - m.lastScanTime >= det.scanIntervalSec) {
        m.reportedPos = cloneVec3(m.pos);
        m.lastScanTime = world.time;
      }
      // 8A: accumulate uninterrupted continuous track time (used for launcher reaction time).
      m.continuousTrackSec += dt;
      m.trackAccumSec += dt * det.decoyRevealMult;
      if (m.def.isDecoy && !m.revealedDecoy && m.trackAccumSec >= m.def.revealTrackTime) {
        m.revealedDecoy = true;
      }
      if (m.def.maxDodges > 0 && !m.dodgesRevealed && m.trackAccumSec >= m.def.dodgeRevealTrackTime) {
        m.dodgesRevealed = true;
      }
    } else {
      // 8A: losing radar track resets the reaction timer back to 0 immediately!
      m.continuousTrackSec = 0;
    }
  }

  // 2. Resupply trucks, launcher reloading, 9C coastal port economy, 9E air force & 10A/10B naval fleets.
  stepResupply(world, dt);
  stepPort(world.port, dt, world.time, true, (ev) => {
    world.budget += ev.amount;
  });
  stepNavalFleet(world.navalShips, world.waterNav, dt);
  stepNavalWeapons(world, dt);
  stepCarrierAirWings(world, dt);
  stepAirForce(
    {
      airUnits: world.airUnits,
      terrain: world.terrain,
      runwayDamaged: world.airport.runwayDamaged,
      threats: [
        ...world.missiles
          .filter((m) => m.status === 'flying')
          .map((m) => ({
            id: m.id,
            pos: m.tracked ? m.reportedPos : m.pos,
            tracked: m.tracked,
            isDecoy: m.def.isDecoy || m.revealedDecoy,
          })),
        ...world.carrierAircraft
          .filter(
            (ac) =>
              ac.side === 'enemy' &&
              ac.tracked &&
              (ac.phase === 'launching' ||
                ac.phase === 'sortie' ||
                ac.phase === 'rtb' ||
                ac.phase === 'landing'),
          )
          .map((ac) => ({
            id: -10000 - ac.id,
            pos: ac.pos,
            tracked: true,
            isDecoy: false,
          })),
      ],
      onFireRafaleAam: (rafale, targetMissileId) => {
        const rCfg = CONFIG.airforce.rafale;
        const startPos = addVec3(rafale.pos, scaleVec3(rafale.dir, 10));
        const icDef = getInterceptorDef('long');

        if (targetMissileId <= -10000) {
          const acId = -targetMissileId - 10000;
          const targetAir = world.carrierAircraft.find(
            (a) => a.id === acId && a.side === 'enemy' && a.tracked,
          );
          if (!targetAir) return false;
          const aimDir = normalizeVec3(subVec3(targetAir.pos, startPos));
          world.interceptors.push({
            id: world.nextInterceptorId++,
            variantId: 'long',
            def: icDef,
            launcherId: -rafale.id,
            launchPos: cloneVec3(startPos),
            targetMissileId: -1,
            targetCarrierAirId: targetAir.id,
            status: 'flying',
            pos: cloneVec3(startPos),
            prevPos: cloneVec3(startPos),
            dir: aimDir,
            speed: rCfg.aamSpeed,
            age: 0,
            fuelRemaining: rCfg.aamFuelSec,
            lastKnownPos: cloneVec3(targetAir.pos),
            trackingTarget: true,
            missedTarget: false,
            missFlyPastTimer: 0,
            rolledMissileIds: [],
            history: [cloneVec3(startPos)],
          });
          world.interceptorsFired += 1;
          return true;
        }

        const target = world.missiles.find((m) => m.id === targetMissileId && m.status === 'flying');
        if (!target) return false;
        const aimDir = normalizeVec3(subVec3(target.reportedPos, startPos));
        const ic: Interceptor = {
          id: world.nextInterceptorId++,
          variantId: 'long',
          def: icDef,
          launcherId: -rafale.id,
          launchPos: cloneVec3(startPos),
          targetMissileId: target.id,
          status: 'flying',
          pos: cloneVec3(startPos),
          prevPos: cloneVec3(startPos),
          dir: aimDir,
          speed: rCfg.aamSpeed,
          age: 0,
          fuelRemaining: rCfg.aamFuelSec,
          lastKnownPos: cloneVec3(target.reportedPos),
          trackingTarget: true,
          missedTarget: false,
          missFlyPastTimer: 0,
          rolledMissileIds: [],
          history: [cloneVec3(startPos)],
        };
        world.interceptors.push(ic);
        world.interceptorsFired += 1;
        return true;
      },
    },
    dt,
  );

  // 3. Automated engagement (when enabled).
  runAutoFire(world, dt);

  // 4. Advance interceptors with limited fuel, max turn rate, airspace ceiling & terrain collision.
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

    if (ic.missedTarget) {
      // 8B: Missed interceptor flies past cleanly (respecting fuel & terrain) then self-destructs.
      ic.trackingTarget = false;
      ic.pos = addVec3(ic.pos, scaleVec3(ic.dir, ic.speed * dt));
      if (ic.pos.y > maxAlt) {
        ic.pos.y = maxAlt;
        if (ic.dir.y > 0) ic.dir = normalizeVec3(vec3(ic.dir.x, 0, ic.dir.z));
      }
      ic.history.push(cloneVec3(ic.pos));
      if (ic.history.length > maxTrail) {
        ic.history.shift();
      }

      const terrainHitMiss = segmentHitsTerrain(world.terrain, ic.prevPos, ic.pos);
      if (terrainHitMiss.hit) {
        ic.status = 'crashed';
        ic.pos = cloneVec3(terrainHitMiss.point);
        pushExplosion(world, terrainHitMiss.point, 'intercept');
        continue;
      }

      ic.missFlyPastTimer -= dt;
      if (ic.missFlyPastTimer <= 0) {
        ic.status = 'expired';
        pushExplosion(world, ic.pos, 'dud');
      }
      continue;
    }

    if (ic.targetCarrierAirId !== undefined) {
      const targetAir = world.carrierAircraft.find(
        (a) =>
          a.id === ic.targetCarrierAirId &&
          a.side === 'enemy' &&
          (a.phase === 'launching' || a.phase === 'sortie' || a.phase === 'rtb' || a.phase === 'landing'),
      );
      if (targetAir && targetAir.tracked) {
        const distNow = distVec3(ic.pos, targetAir.pos);
        const leadT = Math.min(0.55, distNow / (ic.speed + targetAir.speed + 1));
        ic.lastKnownPos = addVec3(targetAir.pos, scaleVec3(targetAir.dir, targetAir.speed * leadT));
        ic.trackingTarget = true;
      } else {
        ic.trackingTarget = false;
      }
    } else {
      const target = world.missiles.find((m) => m.id === ic.targetMissileId);
      if (target && target.status === 'flying' && target.tracked) {
        const ageSinceScan = Math.max(0, world.time - target.lastScanTime);
        const currentEst = addVec3(
          target.reportedPos,
          scaleVec3(target.dir, target.speed * ageSinceScan),
        );
        const distNow = distVec3(ic.pos, currentEst);
        const leadT = Math.min(0.65, distNow / (ic.speed + target.speed + 1));
        ic.lastKnownPos = addVec3(currentEst, scaleVec3(target.dir, target.speed * leadT));
        ic.trackingTarget = true;
      } else {
        ic.trackingTarget = false;
      }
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

    // Enforce hard playable airspace ceiling so interceptors stay visible on screen.
    if (ic.pos.y > maxAlt) {
      ic.pos.y = maxAlt;
      if (ic.dir.y > 0) ic.dir = normalizeVec3(vec3(ic.dir.x, 0, ic.dir.z));
    }

    ic.history.push(cloneVec3(ic.pos));
    if (ic.history.length > maxTrail) {
      ic.history.shift();
    }

    if (ic.targetCarrierAirId !== undefined) {
      const targetAir = world.carrierAircraft.find(
        (a) =>
          a.id === ic.targetCarrierAirId &&
          a.side === 'enemy' &&
          (a.phase === 'launching' || a.phase === 'sortie' || a.phase === 'rtb' || a.phase === 'landing'),
      );
      const rollKey = -10000 - ic.targetCarrierAirId;
      if (targetAir && !ic.rolledMissileIds.includes(rollKey)) {
        const res = sweptSphereHit(ic.prevPos, ic.pos, targetAir.prevPos, targetAir.pos, ic.def.hitRadius + 16);
        if (res.hit) {
          ic.rolledMissileIds.push(rollKey);
          const hp = CONFIG.hitProbability;
          const distLaunch = distVec3(ic.launchPos, targetAir.pos);
          const rangeFrac = Math.min(1.2, distLaunch / Math.max(1, ic.def.range));
          const hitChance = Math.max(
            hp.minChance,
            Math.min(hp.maxChance, ic.def.baseHitChance - rangeFrac * hp.rangePenaltyMax - 0.12),
          );
          if (world.rng() < hitChance) {
            targetAir.hp = Math.max(0, targetAir.hp - 1);
            if (targetAir.hp <= 0) {
              targetAir.phase = 'destroyed';
              targetAir.tracked = false;
              world.score += CONFIG.scoring.interceptReal;
            }
            ic.status = 'detonated';
            ic.pos = cloneVec3(res.point);
            pushExplosion(world, res.point, 'intercept');
          } else {
            ic.missedTarget = true;
            ic.missFlyPastTimer = hp.missFlyPastSec;
            ic.trackingTarget = false;
            world.interceptorsMissed += 1;
            pushExplosion(world, res.point, 'dud');
          }
          continue;
        }
      }
    }

    let hitMissile: Missile | null = null;
    let hitPoint: Vec3 | null = null;
    for (const m of world.missiles) {
      if (m.status !== 'flying') continue;
      if (ic.rolledMissileIds.includes(m.id)) continue;
      const combinedRadius = ic.def.hitRadius + m.def.hitRadius;
      const res = sweptSphereHit(ic.prevPos, ic.pos, m.prevPos, m.pos, combinedRadius);
      if (res.hit) {
        hitMissile = m;
        hitPoint = res.point;
        break;
      }
    }

    if (hitMissile && hitPoint) {
      ic.rolledMissileIds.push(hitMissile.id);
      const hitChance = computeHitChance(ic.variantId, ic.launchPos, hitMissile);
      const roll = world.rng();
      if (roll < hitChance) {
        hitMissile.status = 'destroyed';
        hitMissile.tracked = false;
        hitMissile.continuousTrackSec = 0;
        ic.status = 'detonated';
        ic.pos = cloneVec3(hitPoint);
        world.score += hitMissile.def.isDecoy
          ? CONFIG.scoring.decoyWasted
          : CONFIG.scoring.interceptReal;
        pushExplosion(world, hitPoint, hitMissile.def.isDecoy ? 'dud' : 'intercept');
      } else {
        // 8B: Miss! Interceptor streaks past (slightly deflected within turn-rate limit) and self-destructs.
        ic.missedTarget = true;
        ic.missFlyPastTimer = CONFIG.hitProbability.missFlyPastSec;
        ic.trackingTarget = false;
        world.interceptorsMissed += 1;
        const sideSign = world.rng() < 0.5 ? 1 : -1;
        const sideVec = normalizeVec3(vec3(-ic.dir.z * sideSign, 0.18, ic.dir.x * sideSign));
        const flyPastDesired = normalizeVec3(addVec3(ic.dir, scaleVec3(sideVec, 0.35)));
        ic.dir = steerDirection(ic.dir, flyPastDesired, ic.def.turnRateRad * dt);
        pushExplosion(world, hitPoint, 'dud');
      }
      continue;
    }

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

  // 5. Check win / lose conditions.
  if (world.cityHits >= CONFIG.city.maxHealth) {
    world.phase = 'lost';
  } else if (isWaveComplete(world)) {
    world.phase = 'won';
  }

  const keepAfter = world.time - Math.max(CONFIG.explosions.duration, CONFIG.explosions.cityDuration) - 0.5;
  if (world.explosions.length > 0) {
    world.explosions = world.explosions.filter((e) => e.createdAt >= keepAfter);
  }
}

export function isWaveComplete(world: SimWorld): boolean {
  const hasActiveEnemyShip = world.navalShips.some(
    (s) => s.side === 'enemy' && s.status === 'active',
  );
  const hasFriendlyFleet = world.navalShips.some((s) => s.side === 'friendly');
  if (hasActiveEnemyShip && (hasFriendlyFleet || world.missiles.length === 0)) {
    return false;
  }
  return world.missiles.every((m) => m.status === 'impacted' || m.status === 'destroyed');
}
