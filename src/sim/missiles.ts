import { CONFIG } from '../config';
import { mulberry32 } from './rng';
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
  readonly spawnTime: number;
  readonly route: MissileRoute;
  status: MissileStatus;
  distance: number;
  pos: Vec3;
  prevPos: Vec3;
  dir: Vec3;
  speed: number;
  /** Whether a radar currently has line of sight (wired in Milestone 3; true in M2). */
  tracked: boolean;
}

/**
 * Six hand-tuned 2D waypoint routes from beyond the northern ridge through the
 * four passes, weaving around the valley hills to the city at (96, 170).
 */
const ROUTE_WAYPOINTS_2D: [number, number][][] = [
  // 0: West pass -> central-west valley -> city
  [
    [34, -8],
    [36, 30],
    [36, 62],
    [42, 102],
    [60, 136],
    [82, 156],
    [96, 170],
  ],
  // 1: Center-west pass -> straight corridor -> city
  [
    [82, -8],
    [82, 32],
    [82, 64],
    [78, 98],
    [78, 128],
    [88, 152],
    [96, 170],
  ],
  // 2: Center-east pass -> central corridor -> city
  [
    [124, -8],
    [124, 32],
    [124, 64],
    [112, 98],
    [114, 124],
    [104, 148],
    [96, 170],
  ],
  // 3: East pass -> eastern valley -> city
  [
    [162, -8],
    [160, 30],
    [160, 62],
    [152, 104],
    [136, 134],
    [116, 160],
    [96, 170],
  ],
  // 4: West pass -> deep western flank -> city
  [
    [38, -8],
    [36, 30],
    [36, 64],
    [42, 102],
    [22, 138],
    [52, 166],
    [96, 170],
  ],
  // 5: Center-east pass -> cross-valley diagonal -> city
  [
    [122, -8],
    [124, 32],
    [124, 64],
    [86, 78],
    [80, 110],
    [84, 138],
    [96, 170],
  ],
];

/** Catmull-Rom interpolation for one scalar coordinate. */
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

/** Build a smooth, arc-length indexed 3D route from 2D control waypoints. */
export function buildRoute(waypoints2D: [number, number][]): MissileRoute {
  const cruiseY = CONFIG.missiles.flightAltitude;
  const diveDist = CONFIG.missiles.diveStartDistance;
  const targetY = CONFIG.missiles.targetY;
  const city = CONFIG.city;

  const samplesPerSegment = 16;
  const points: Vec3[] = [];
  const n = waypoints2D.length;

  for (let i = 0; i < n - 1; i++) {
    const p0 = waypoints2D[Math.max(0, i - 1)];
    const p1 = waypoints2D[i];
    const p2 = waypoints2D[i + 1];
    const p3 = waypoints2D[Math.min(n - 1, i + 2)];
    const steps = i === n - 2 ? samplesPerSegment : samplesPerSegment;
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const x = catmullRom(p0[0], p1[0], p2[0], p3[0], t);
      const z = catmullRom(p0[1], p1[1], p2[1], p3[1], t);
      points.push(vec3(x, cruiseY, z));
    }
  }
  const last = waypoints2D[n - 1];
  points.push(vec3(last[0], targetY, last[1]));

  // Smooth terminal dive into the city.
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const dCity = Math.hypot(p.x - city.x, p.z - city.z);
    if (dCity < diveDist) {
      const k = 1 - dCity / diveDist;
      // Ease-in quadratic dive so the missile stays low-flat until close to the city.
      p.y = cruiseY + (targetY - cruiseY) * k * k;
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

  // Binary search segment.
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

/** Create the deterministic wave of missiles from CONFIG. */
export function createWave(): Missile[] {
  const rand = mulberry32(CONFIG.missiles.spawnSeed);
  const count = CONFIG.missiles.count;

  // Deterministic Fisher-Yates shuffle of route indices so every wave uses all routes.
  const order = Array.from({ length: ROUTE_WAYPOINTS_2D.length }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }

  const missiles: Missile[] = [];
  let spawnTime: number = CONFIG.missiles.firstSpawnDelay;

  for (let i = 0; i < count; i++) {
    const routeIndex = order[i % order.length];
    const route = buildRoute(ROUTE_WAYPOINTS_2D[routeIndex]);
    const start = sampleRoute(route, 0);
    missiles.push({
      id: i + 1,
      routeIndex,
      spawnTime,
      route,
      status: 'pending',
      distance: 0,
      pos: cloneVec3(start.pos),
      prevPos: cloneVec3(start.pos),
      dir: cloneVec3(start.dir),
      speed: CONFIG.missiles.speed,
      tracked: true,
    });
    const gap =
      CONFIG.missiles.spawnIntervalMin +
      rand() * (CONFIG.missiles.spawnIntervalMax - CONFIG.missiles.spawnIntervalMin);
    spawnTime += gap;
  }

  return missiles;
}
