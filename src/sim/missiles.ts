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

export interface Missile {
  readonly id: number;
  readonly routeIndex: number;
  readonly threatId: ThreatVariantId;
  readonly def: ThreatDef;
  readonly spawnTime: number;
  readonly route: MissileRoute;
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
 * Nine hand-tuned 2D waypoint routes across the 288x288 tri-biome theatre
 * converging on the city at (144, 252):
 *   - Routes 0..2: Western Mountains (passes at x=40, x=88 + alpine foothills)
 *   - Routes 3..5: Central Jungle (skimming through canopy & clearings)
 *   - Routes 6..8: Eastern Beach & Sea (low sea-skimming approach over water)
 */
const ROUTE_WAYPOINTS_2D: [number, number][][] = [
  // 0: Mountain West Pass (x=40) -> alpine west flank -> city
  [
    [38, -10],
    [40, 44],
    [40, 96],
    [66, 152],
    [68, 202],
    [106, 236],
    [144, 252],
  ],
  // 1: Mountain Inner Pass (x=88) -> valley corridor -> city
  [
    [88, -10],
    [88, 46],
    [88, 98],
    [72, 146],
    [108, 194],
    [126, 232],
    [144, 252],
  ],
  // 2: Mountain West Pass -> far western sweep -> city
  [
    [42, -10],
    [40, 44],
    [40, 96],
    [24, 156],
    [62, 224],
    [108, 246],
    [144, 252],
  ],
  // 3: Jungle West Canopy -> clearing hops -> city
  [
    [126, -10],
    [126, 52],
    [134, 100],
    [122, 154],
    [126, 204],
    [138, 234],
    [144, 252],
  ],
  // 4: Jungle Center Canopy -> deep canopy corridor -> city
  [
    [156, -10],
    [158, 56],
    [164, 112],
    [158, 166],
    [152, 208],
    [148, 236],
    [144, 252],
  ],
  // 5: Jungle East Edge -> canopy-to-beach border -> city
  [
    [184, -10],
    [182, 60],
    [176, 122],
    [172, 176],
    [162, 218],
    [150, 240],
    [144, 252],
  ],
  // 6: Sea-Skimmer Near Shore (East Ocean -> sandy beach -> city)
  [
    [232, -10],
    [232, 64],
    [228, 134],
    [216, 190],
    [190, 226],
    [166, 244],
    [144, 252],
  ],
  // 7: Sea-Skimmer Deep Ocean Flank -> southern bay -> city
  [
    [268, -10],
    [266, 74],
    [258, 148],
    [236, 206],
    [206, 240],
    [174, 250],
    [144, 252],
  ],
  // 8: Sea-to-Jungle Cut-In -> coastal bluff gap -> city
  [
    [248, -10],
    [244, 62],
    [228, 122],
    [198, 178],
    [176, 218],
    [158, 240],
    [144, 252],
  ],
];

/** 12-threat wave mix spanning all 5 threat types across Mountains, Jungle, and Beach/Sea. */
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
  'hypersonic',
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

/** Build a smooth, arc-length indexed 3D route driven purely by `ThreatDef` data. */
export function buildRoute(
  waypoints2D: [number, number][],
  def: ThreatDef,
  phaseOffset: number,
  terrain?: Terrain,
): MissileRoute {
  const diveDist = CONFIG.missiles.diveStartDistance;
  const targetY = CONFIG.missiles.targetY;
  const city = CONFIG.city;

  const samplesPerSegment = 18;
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

    const endFade = Math.sin(u * Math.PI);
    const passDist = Math.abs(cur.z - CONFIG.terrain.ridge.centerZ);
    const passFade = Math.min(1, Math.max(0.15, (passDist - 4) / 14));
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

    const dCity = Math.hypot(x - city.x, z - city.z);
    if (dCity < diveDist) {
      const k = 1 - dCity / diveDist;
      y = y + (targetY - y) * k * k;
    }

    // Terrain + jungle canopy clearance (so missiles skim cleanly above treetops and never clip trees!).
    if (terrain && dCity >= city.hitRadius && x >= 0 && x < terrain.width && z >= 0 && z < terrain.depth) {
      const cx = Math.floor(x);
      const cz = Math.floor(z);
      const topObs = Math.max(
        losHeightAtCell(terrain, cx, cz),
        losHeightAtCell(terrain, cx + 1, cz),
        losHeightAtCell(terrain, cx - 1, cz),
        losHeightAtCell(terrain, cx, cz + 1),
        losHeightAtCell(terrain, cx, cz - 1),
      );
      // Tree crown visual top extends ~2 voxels above canopy losHeight; add +3.0 margin to clear leaves cleanly.
      const minClearY = topObs + 3.0;
      if (y < minClearY) y = minClearY;
    }

    points.push(vec3(x, y, z));
  }

  for (let pass = 0; pass < 2; pass++) {
    for (let i = 1; i < points.length - 1; i++) {
      const p = points[i];
      const dCity = Math.hypot(p.x - city.x, p.z - city.z);
      if (dCity < city.hitRadius) continue;
      const avgY = (points[i - 1].y + p.y * 2 + points[i + 1].y) * 0.25;
      if (terrain && p.x >= 0 && p.x < terrain.width && p.z >= 0 && p.z < terrain.depth) {
        const cx = Math.floor(p.x);
        const cz = Math.floor(p.z);
        const topObs = Math.max(
          losHeightAtCell(terrain, cx, cz),
          losHeightAtCell(terrain, cx + 1, cz),
          losHeightAtCell(terrain, cx - 1, cz),
          losHeightAtCell(terrain, cx, cz + 1),
          losHeightAtCell(terrain, cx, cz - 1),
        );
        p.y = Math.max(avgY, topObs + 2.6);
      } else {
        p.y = avgY;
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

/** Create the deterministic wave of threats from catalog definitions. */
export function createWave(terrain?: Terrain): Missile[] {
  const rand = mulberry32(CONFIG.missiles.spawnSeed);
  const count = CONFIG.missiles.count;

  const routeOrder = Array.from({ length: ROUTE_WAYPOINTS_2D.length }, (_, i) => i);
  for (let i = routeOrder.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [routeOrder[i], routeOrder[j]] = [routeOrder[j], routeOrder[i]];
  }

  const threatOrder = Array.from({ length: count }, (_, i) => WAVE_THREAT_MIX[i % WAVE_THREAT_MIX.length]);
  for (let i = threatOrder.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [threatOrder[i], threatOrder[j]] = [threatOrder[j], threatOrder[i]];
  }

  const missiles: Missile[] = [];
  let spawnTime: number = CONFIG.missiles.firstSpawnDelay;

  for (let i = 0; i < count; i++) {
    const routeIndex = routeOrder[i % routeOrder.length];
    const threatId = threatOrder[i];
    const def = getThreatDef(threatId);
    const phaseOffset = rand() * Math.PI * 2;
    const route = buildRoute(ROUTE_WAYPOINTS_2D[routeIndex], def, phaseOffset, terrain);
    const start = sampleRoute(route, 0);

    missiles.push({
      id: i + 1,
      routeIndex,
      threatId,
      def,
      spawnTime,
      route,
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

    const gap =
      CONFIG.missiles.spawnIntervalMin +
      rand() * (CONFIG.missiles.spawnIntervalMax - CONFIG.missiles.spawnIntervalMin);
    spawnTime += gap;
  }

  return missiles;
}
