import { CONFIG } from '../config';
import { getThreatDef, type ThreatDef, type ThreatVariantId } from './catalog';
import { mulberry32 } from './rng';
import { losHeightAtCell, type Terrain } from './terrain';
import { cloneVec3, distVec3, lerpVec3, normalizeVec3, subVec3, vec3, type Vec3 } from './vec3';

export type MissileStatus = 'pending' | 'flying' | 'impacted' | 'destroyed';

export interface MissileRoute {
  /** Arc-length sampled points along the smooth 3D path. */
  readonly points: Vec3[];
  /** Cumulative arc length at each point (same length as `points`). */
  readonly cumLen: number[];
  readonly totalLength: number;
}

export type MissileTargetKind =
  | 'city'
  | 'bridge'
  | 'airport-building'
  | 'runway'
  | 'plane'
  | 'power-plant'
  | 'unit'
  | 'port-crane'
  | 'port-ship'
  | 'naval-ship';

export interface Missile {
  readonly id: number;
  readonly routeIndex: number;
  readonly threatId: ThreatVariantId;
  readonly def: ThreatDef;
  readonly spawnTime: number;
  readonly route: MissileRoute;
  /** Target category for 7C/7D/8D infrastructure, friendly-plane, and defence-unit attacks. */
  targetKind: MissileTargetKind;
  /** Optional bridge edge ID targeted by this missile. */
  targetBridgeId?: number;
  /** Optional airport building ID targeted by this missile. */
  targetBuildingId?: string;
  /** Optional friendly aircraft ID hunted by this missile. */
  targetAircraftId?: number;
  /** 8D: Optional placed radar/launcher ID targeted by a Launcher Hunter. */
  targetUnitId?: number;
  /** 8D: Human-readable label of targeted unit (shown once tracked). */
  targetUnitLabel?: string;
  /** 9C/10B: Optional port crane, cargo ship, or friendly warship ID targeted by this missile. */
  targetPortCraneId?: number;
  targetPortShipId?: number;
  targetNavalShipId?: number;
  targetPos?: Vec3;
  status: MissileStatus;
  distance: number;
  pos: Vec3;
  prevPos: Vec3;
  dir: Vec3;
  speed: number;
  /** True when radar currently has line of sight and sector coverage. */
  tracked: boolean;
  /** Last position reported by radar (updates at the radar's scan interval). */
  reportedPos: Vec3;
  prevReportedPos: Vec3;
  lastScanTime: number;
  /** Cumulative weighted radar track time (reveals decoys & evasive dodges). */
  trackAccumSec: number;
  /** Uninterrupted continuous radar track time in seconds (resets to 0 when track is lost, 8A). */
  continuousTrackSec: number;
  /** Cumulative radar LOS time over sea below clutter altitude (clears wave clutter). */
  seaClutterAccum: number;
  revealedDecoy: boolean;
  /** Evasive jink state (data-driven via `def.maxDodges`). */
  dodgesRemaining: number;
  dodgeCooldown: number;
  dodgeOffset: Vec3;
  dodgeVel: Vec3;
  dodgeTimeLeft: number;
  dodgesRevealed: boolean;
  speedMult: number;
  /** Recent actual positions for rendering trails accurately during lateral jinks. */
  readonly history: Vec3[];
}

/**
 * Build the 9 threat approach corridors converging on the city, scaling cleanly
 * to the configured map size and adapting western corridors to the seeded passes.
 */
function buildWaypointsForTerrain(terrain?: Terrain): [number, number][][] {
  const s = (terrain?.width ?? CONFIG.terrain.width) / 1000;
  const cx = CONFIG.city.x;
  const cz = CONFIG.city.z;
  const p0 = terrain?.passes[0] ?? { x: 140 * s, z: 255 * s };
  const p1 = terrain?.passes[1] ?? { x: 306 * s, z: 255 * s };

  return [
    // 0: Mountain West Pass -> alpine west flank -> city
    [
      [p0.x - 8 * s, -30 * s],
      [p0.x, Math.max(80 * s, p0.z - 100 * s)],
      [p0.x, p0.z + 75 * s],
      [Math.min(340 * s, p0.x + 88 * s), 528 * s],
      [236 * s, 700 * s],
      [368 * s, 820 * s],
      [cx, cz],
    ],
    // 1: Mountain Inner Pass -> valley corridor -> city
    [
      [p1.x, -30 * s],
      [p1.x, Math.max(85 * s, p1.z - 95 * s)],
      [p1.x, p1.z + 80 * s],
      [Math.max(190 * s, p1.x - 52 * s), 506 * s],
      [374 * s, 672 * s],
      [438 * s, 805 * s],
      [cx, cz],
    ],
    // 2: Mountain West Pass -> far western sweep -> city
    [
      [p0.x + 6 * s, -30 * s],
      [p0.x, Math.max(80 * s, p0.z - 100 * s)],
      [p0.x, p0.z + 75 * s],
      [96 * s, 542 * s],
      [215 * s, 778 * s],
      [375 * s, 854 * s],
      [cx, cz],
    ],
    // 3: Jungle West Canopy -> clearing hops -> city
    [
      [438 * s, -30 * s],
      [438 * s, 180 * s],
      [465 * s, 348 * s],
      [424 * s, 535 * s],
      [438 * s, 708 * s],
      [480 * s, 812 * s],
      [cx, cz],
    ],
    // 4: Jungle Center Canopy -> deep canopy corridor -> city
    [
      [542 * s, -30 * s],
      [548 * s, 195 * s],
      [570 * s, 390 * s],
      [548 * s, 576 * s],
      [528 * s, 722 * s],
      [514 * s, 820 * s],
      [cx, cz],
    ],
    // 5: Jungle East Edge -> canopy-to-beach border -> city
    [
      [638 * s, -30 * s],
      [632 * s, 208 * s],
      [612 * s, 424 * s],
      [598 * s, 610 * s],
      [562 * s, 756 * s],
      [520 * s, 834 * s],
      [cx, cz],
    ],
    // 6: Sea-Skimmer Near Shore (East Ocean -> sandy beach -> city)
    [
      [806 * s, -30 * s],
      [806 * s, 222 * s],
      [792 * s, 465 * s],
      [750 * s, 660 * s],
      [660 * s, 785 * s],
      [576 * s, 846 * s],
      [cx, cz],
    ],
    // 7: Sea-Skimmer Deep Ocean Flank -> southern bay -> city
    [
      [930 * s, -30 * s],
      [924 * s, 256 * s],
      [896 * s, 514 * s],
      [820 * s, 715 * s],
      [715 * s, 832 * s],
      [604 * s, 868 * s],
      [cx, cz],
    ],
    // 8: Sea-to-Jungle Cut-In -> coastal bluff gap -> city
    [
      [860 * s, -30 * s],
      [848 * s, 215 * s],
      [792 * s, 424 * s],
      [688 * s, 618 * s],
      [612 * s, 756 * s],
      [548 * s, 834 * s],
      [cx, cz],
    ],
  ];
}

/** 12-threat wave mix spanning all 5 threat types (hypersonic kept rare: 1 per base wave, 8C). */
const WAVE_THREAT_MIX: ThreatVariantId[] = [
  'cruise',
  'ballistic',
  'evasive',
  'decoy',
  'cruise',
  'hypersonic',
  'evasive',
  'ballistic',
  'cruise',
  'decoy',
  'cruise',
  'evasive',
];

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

function maxObstacleNear(terrain: Terrain, wx: number, wz: number): number {
  const cx = Math.floor(wx / terrain.cellSize);
  const cz = Math.floor(wz / terrain.cellSize);
  let top = 0;
  for (let dz = -2; dz <= 2; dz++) {
    for (let dx = -2; dx <= 2; dx++) {
      const h = losHeightAtCell(terrain, cx + dx, cz + dz);
      if (h > top) top = h;
    }
  }
  return top;
}

/** Build a smooth, arc-length indexed 3D route driven purely by `ThreatDef` data. */
export function buildRoute(
  waypoints2D: [number, number][],
  def: ThreatDef,
  phaseOffset: number,
  terrain?: Terrain,
  overrideTargetY?: number,
): MissileRoute {
  const diveDist = CONFIG.missiles.diveStartDistance;
  const lastWp = waypoints2D[waypoints2D.length - 1];
  const targetX = lastWp[0];
  const targetZ = lastWp[1];
  const targetY = overrideTargetY ?? CONFIG.missiles.targetY;
  const maxAlt = CONFIG.airspace.maxAltitude;

  const samplesPerSegment = 24;
  const base2D: { x: number; z: number }[] = [];
  const n = waypoints2D.length;

  for (let i = 0; i < n - 1; i++) {
    const p0 = waypoints2D[Math.max(0, i - 1)];
    const p1 = waypoints2D[i];
    const p2 = waypoints2D[i + 1];
    const p3 = waypoints2D[Math.min(n - 1, i + 2)];
    for (let s = 0; s < samplesPerSegment; s++) {
      const t = s / samplesPerSegment;
      base2D.push({
        x: catmullRom(p0[0], p1[0], p2[0], p3[0], t),
        z: catmullRom(p0[1], p1[1], p2[1], p3[1], t),
      });
    }
  }
  const last = waypoints2D[n - 1];
  base2D.push({ x: last[0], z: last[1] });

  const totalSamples = base2D.length;
  const points: Vec3[] = [];

  for (let i = 0; i < totalSamples; i++) {
    const u = i / (totalSamples - 1);
    const cur = base2D[i];
    const prev = base2D[Math.max(0, i - 1)];
    const next = base2D[Math.min(totalSamples - 1, i + 1)];
    const tx = next.x - prev.x;
    const tz = next.z - prev.z;
    const tLen = Math.hypot(tx, tz) || 1;
    const nx = -tz / tLen;
    const nz = tx / tLen;

    const s = CONFIG.terrain.width / 1000;
    const endFade = Math.sin(u * Math.PI);
    const passDist = Math.abs(cur.z - CONFIG.terrain.ridge.centerZ);
    const passFade = Math.min(1, Math.max(0.15, (passDist - 14 * s) / (48 * s)));
    const latOffset =
      Math.sin(u * Math.PI * 2 * def.lateralCycles + phaseOffset) *
      def.lateralAmp *
      endFade *
      passFade;

    const x = cur.x + nx * latOffset;
    const z = cur.z + nz * latOffset;

    const arch = Math.sin(u * Math.PI) * def.arcPeak;
    const wave =
      Math.sin(u * Math.PI * 2 * def.verticalCycles + phaseOffset) *
      def.verticalAmp *
      Math.min(1, u * 4) *
      Math.min(1, (1 - u) * 5);
    let y = def.baseAlt + arch + wave;

    const dTarget = Math.hypot(x - targetX, z - targetZ);
    if (dTarget < diveDist) {
      const k = 1 - dTarget / diveDist;
      y = y + (targetY - y) * k * k;
    }

    // Terrain + jungle canopy clearance so missiles skim cleanly above treetops & ridged cliffs.
    if (
      terrain &&
      dTarget >= CONFIG.city.hitRadius &&
      x >= 0 &&
      x < terrain.width &&
      z >= 0 &&
      z < terrain.depth
    ) {
      const topObs = maxObstacleNear(terrain, x, z);
      const minClearY = topObs + 14.0;
      if (y < minClearY) y = minClearY;
    }

    // Enforce hard playable airspace ceiling so missiles never leave the screen.
    if (y > maxAlt) y = maxAlt;

    points.push(vec3(x, y, z));
  }

  for (let pass = 0; pass < 2; pass++) {
    for (let i = 1; i < points.length - 1; i++) {
      const p = points[i];
      const dTarget = Math.hypot(p.x - targetX, p.z - targetZ);
      if (dTarget < CONFIG.city.hitRadius) continue;
      const avgY = (points[i - 1].y + p.y * 2 + points[i + 1].y) * 0.25;
      if (terrain && p.x >= 0 && p.x < terrain.width && p.z >= 0 && p.z < terrain.depth) {
        const topObs = maxObstacleNear(terrain, p.x, p.z);
        p.y = Math.min(maxAlt, Math.max(avgY, topObs + 14.0));
      } else {
        p.y = Math.min(maxAlt, avgY);
      }
    }
  }

  const cumLen: number[] = [0];
  for (let i = 1; i < points.length; i++) {
    cumLen.push(cumLen[i - 1] + distVec3(points[i - 1], points[i]));
  }

  return {
    points,
    cumLen,
    totalLength: cumLen[cumLen.length - 1],
  };
}

/** Sample position and forward direction at arc-length `distance` along `route`. */
export function sampleRoute(route: MissileRoute, distance: number): { pos: Vec3; dir: Vec3 } {
  const { points, cumLen, totalLength } = route;
  if (distance <= 0) {
    return {
      pos: cloneVec3(points[0]),
      dir: normalizeVec3(subVec3(points[1], points[0])),
    };
  }
  if (distance >= totalLength) {
    const last = points.length - 1;
    return {
      pos: cloneVec3(points[last]),
      dir: normalizeVec3(subVec3(points[last], points[last - 1])),
    };
  }

  let lo = 0;
  let hi = cumLen.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (cumLen[mid] <= distance) lo = mid;
    else hi = mid;
  }

  const segLen = cumLen[hi] - cumLen[lo];
  const t = segLen > 1e-6 ? (distance - cumLen[lo]) / segLen : 0;
  const pos = lerpVec3(points[lo], points[hi], t);
  const dir = normalizeVec3(subVec3(points[hi], points[lo]));
  return { pos, dir };
}

export interface BridgeTargetSpec {
  readonly edgeId: number;
  readonly pos: Vec3;
}

export interface UnitTargetSpec {
  readonly unitId: number;
  readonly unitLabel: string;
  readonly pos: Vec3;
}

export interface WaveFacilityTargets {
  readonly bridges?: readonly BridgeTargetSpec[];
  readonly powerPlantPos?: Vec3;
  readonly runwayPos?: Vec3;
  readonly airportBuilding?: { readonly id: string; readonly pos: Vec3 };
  readonly targetPlane?: boolean;
  /** 8D: Placed radars & launchers eligible for Launcher Hunter targeting. */
  readonly defenceUnits?: readonly UnitTargetSpec[];
  /** 9C: Intact coastal port cranes & harbour shipping lane eligible for port strikes. */
  readonly portCranes?: readonly { readonly id: number; readonly pos: Vec3 }[];
  readonly portHarbourPos?: Vec3;
}

export interface WaveGenerationOptions {
  readonly seed?: number;
  readonly count?: number;
  readonly spawnRateMult?: number;
}

/** Create a seeded wave of threats (supports randomized seeds, custom wave count, spawn rate & 8D launcher hunters). */
export function createWave(
  terrain?: Terrain,
  targets: readonly BridgeTargetSpec[] | WaveFacilityTargets = [],
  options: WaveGenerationOptions = {},
): Missile[] {
  const facilityTargets: WaveFacilityTargets = Array.isArray(targets)
    ? { bridges: targets as readonly BridgeTargetSpec[] }
    : (targets as WaveFacilityTargets);
  const bridgeTargets = facilityTargets.bridges ?? [];
  const defenceUnits = facilityTargets.defenceUnits ?? [];

  const seed = options.seed ?? CONFIG.missiles.spawnSeed;
  const rand = mulberry32(seed);
  const count = Math.max(1, Math.round(options.count ?? CONFIG.missiles.count));
  const rateMult = Math.max(0.25, options.spawnRateMult ?? 1.0);
  const routes2D = buildWaypointsForTerrain(terrain);

  const routeOrder = Array.from({ length: routes2D.length }, (_, i) => i);
  for (let i = routeOrder.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [routeOrder[i], routeOrder[j]] = [routeOrder[j], routeOrder[i]];
  }

  const threatOrder = Array.from({ length: count }, (_, i) => WAVE_THREAT_MIX[i % WAVE_THREAT_MIX.length]);
  for (let i = threatOrder.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [threatOrder[i], threatOrder[j]] = [threatOrder[j], threatOrder[i]];
  }

  // 8D: Cap launcher hunters so one wave can never wipe out every defence unit!
  const maxHunters =
    defenceUnits.length >= 2
      ? Math.min(
          CONFIG.missiles.maxHuntersPerWave,
          Math.max(1, Math.floor(defenceUnits.length * CONFIG.missiles.maxHunterUnitFraction)),
        )
      : 0;
  const shuffledUnits = [...defenceUnits];
  for (let i = shuffledUnits.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [shuffledUnits[i], shuffledUnits[j]] = [shuffledUnits[j], shuffledUnits[i]];
  }

  // Scale hypersonic cap gently for larger custom waves while keeping them rare (1-2 max).
  const maxHypersonics = count >= 28 ? Math.min(2, CONFIG.missiles.maxHypersonicPerWave + 1) : CONFIG.missiles.maxHypersonicPerWave;

  const missiles: Missile[] = [];
  let spawnTime: number = CONFIG.missiles.firstSpawnDelay;
  let assignedPower = false;
  let assignedRunway = false;
  let assignedBuilding = false;
  let assignedPlane = false;
  let assignedBridge = false;
  let assignedPortCranes = 0;
  let assignedPortShip = false;
  let huntersAssigned = 0;
  const maxPortCraneStrikes = count >= 22 ? 2 : 1;
  const portCranes = facilityTargets.portCranes ?? [];

  const steerToPoint = (base: [number, number][], tx: number, tz: number): [number, number][] => {
    const s = CONFIG.terrain.width / 1000;
    return [
      base[0],
      base[1],
      base[2],
      [(base[2][0] + tx) * 0.5, Math.min(tz - 90 * s, (base[2][1] + tz) * 0.5)],
      [tx, tz],
    ];
  };

  let hypersonicCount = 0;
  for (let i = 0; i < count; i++) {
    const routeIndex = routeOrder[i % routeOrder.length];
    let threatId = threatOrder[i];
    if (threatId === 'hypersonic') {
      if (hypersonicCount >= maxHypersonics) {
        threatId = 'cruise';
      } else {
        hypersonicCount++;
      }
    }

    let waypoints = routes2D[routeIndex];
    let targetKind: MissileTargetKind = 'city';
    let targetBridgeId: number | undefined;
    let targetBuildingId: string | undefined;
    let targetUnitId: number | undefined;
    let targetUnitLabel: string | undefined;
    let targetPortCraneId: number | undefined;
    let targetPos: Vec3 | undefined;
    let overrideTargetY: number | undefined;

    // 8D: Assign capped Launcher Hunters to target placed radars & launchers.
    if (
      huntersAssigned < maxHunters &&
      threatId !== 'hypersonic' &&
      threatId !== 'decoy' &&
      i >= 3
    ) {
      const targetUnit = shuffledUnits[huntersAssigned++];
      threatId = 'hunter';
      targetKind = 'unit';
      targetUnitId = targetUnit.unitId;
      targetUnitLabel = targetUnit.unitLabel;
      targetPos = cloneVec3(targetUnit.pos);
      overrideTargetY = targetUnit.pos.y + 6;
      waypoints = steerToPoint(waypoints, targetUnit.pos.x, targetUnit.pos.z);
    }

    const def = getThreatDef(threatId);
    const phaseOffset = rand() * Math.PI * 2;

    // Keep the majority of warheads aimed at the city (and keep hypersonics on city-strike lanes)
    // while routing 1 each at facilities & bridges.
    if (targetKind === 'city' && !def.isDecoy && !def.isHypersonic && !def.isHunter && i >= 2) {
      if (!assignedPower && facilityTargets.powerPlantPos && (threatId === 'cruise' || threatId === 'hypersonic')) {
        assignedPower = true;
        targetKind = 'power-plant';
        targetPos = cloneVec3(facilityTargets.powerPlantPos);
        overrideTargetY = targetPos.y + 8;
        waypoints = steerToPoint(waypoints, targetPos.x, targetPos.z);
      } else if (!assignedRunway && facilityTargets.runwayPos && (threatId === 'ballistic' || threatId === 'cruise')) {
        assignedRunway = true;
        targetKind = 'runway';
        targetPos = cloneVec3(facilityTargets.runwayPos);
        overrideTargetY = targetPos.y + 2;
        waypoints = steerToPoint(waypoints, targetPos.x, targetPos.z);
      } else if (!assignedBuilding && facilityTargets.airportBuilding && (threatId === 'cruise' || threatId === 'evasive')) {
        assignedBuilding = true;
        targetKind = 'airport-building';
        targetBuildingId = facilityTargets.airportBuilding.id;
        targetPos = cloneVec3(facilityTargets.airportBuilding.pos);
        overrideTargetY = targetPos.y + 6;
        waypoints = steerToPoint(waypoints, targetPos.x, targetPos.z);
      } else if (!assignedPlane && facilityTargets.targetPlane && (threatId === 'evasive' || threatId === 'hypersonic')) {
        assignedPlane = true;
        targetKind = 'plane';
        // Flies toward the airport airspace and locks onto an airborne friendly plane once in flight!
        const ap = CONFIG.airport;
        targetPos = vec3(ap.x + 40, ap.civilianCruiseAlt, ap.z - 80);
        overrideTargetY = ap.civilianCruiseAlt;
        waypoints = steerToPoint(waypoints, ap.x + 40, ap.z - 80);
      } else if (!assignedBridge && bridgeTargets.length > 0 && (threatId === 'cruise' || threatId === 'evasive')) {
        assignedBridge = true;
        const bt = bridgeTargets[0];
        targetKind = 'bridge';
        targetBridgeId = bt.edgeId;
        targetPos = cloneVec3(bt.pos);
        overrideTargetY = bt.pos.y + 1.0;
        waypoints = steerToPoint(waypoints, bt.pos.x, bt.pos.z);
      } else if (
        assignedPortCranes < maxPortCraneStrikes &&
        portCranes.length > 0 &&
        (threatId === 'cruise' || threatId === 'ballistic' || threatId === 'evasive')
      ) {
        const craneTarget = portCranes[assignedPortCranes % portCranes.length];
        assignedPortCranes++;
        targetKind = 'port-crane';
        targetPortCraneId = craneTarget.id;
        targetPos = cloneVec3(craneTarget.pos);
        overrideTargetY = craneTarget.pos.y + 14;
        waypoints = steerToPoint(waypoints, craneTarget.pos.x, craneTarget.pos.z);
      } else if (
        !assignedPortShip &&
        facilityTargets.portHarbourPos &&
        (threatId === 'cruise' || threatId === 'evasive')
      ) {
        assignedPortShip = true;
        targetKind = 'port-ship';
        targetPos = cloneVec3(facilityTargets.portHarbourPos);
        overrideTargetY = CONFIG.terrain.seaLevel + 10;
        waypoints = steerToPoint(waypoints, targetPos.x, targetPos.z);
      }
    }

    // 9B: Spread city-bound threats across Downtown, Residential, and Industrial districts!
    if (targetKind === 'city' && CONFIG.city.districts.length > 0) {
      const distIdx = Math.floor(rand() * CONFIG.city.districts.length);
      const district = CONFIG.city.districts[distIdx];
      targetPos = vec3(district.x, CONFIG.terrain.cityGroundHeight + 12, district.z);
      waypoints = [...waypoints.slice(0, -1), [district.x, district.z]];
    }

    const route = buildRoute(waypoints, def, phaseOffset, terrain, overrideTargetY);
    const start = sampleRoute(route, 0);

    missiles.push({
      id: i + 1,
      routeIndex,
      threatId,
      def,
      spawnTime,
      route,
      targetKind,
      targetBridgeId,
      targetBuildingId,
      targetUnitId,
      targetUnitLabel,
      targetPortCraneId,
      targetPos,
      status: 'pending',
      distance: 0,
      pos: cloneVec3(start.pos),
      prevPos: cloneVec3(start.pos),
      dir: cloneVec3(start.dir),
      speed: def.speed,
      tracked: false,
      reportedPos: cloneVec3(start.pos),
      prevReportedPos: cloneVec3(start.pos),
      lastScanTime: -999,
      trackAccumSec: 0,
      continuousTrackSec: 0,
      seaClutterAccum: 0,
      revealedDecoy: false,
      dodgesRemaining: def.maxDodges,
      dodgeCooldown: 0,
      dodgeOffset: vec3(0, 0, 0),
      dodgeVel: vec3(0, 0, 0),
      dodgeTimeLeft: 0,
      dodgesRevealed: false,
      speedMult: 1.0,
      history: [cloneVec3(start.pos)],
    });

    const rawGap =
      CONFIG.missiles.spawnIntervalMin +
      rand() * (CONFIG.missiles.spawnIntervalMax - CONFIG.missiles.spawnIntervalMin);
    spawnTime += rawGap / rateMult;
  }

  return missiles;
}
