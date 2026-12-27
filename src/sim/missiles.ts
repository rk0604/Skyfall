import { CONFIG } from '../config';
import { mulberry32 } from './rng';
import { heightAt, type Terrain } from './terrain';
import { cloneVec3, distVec3, lerpVec3, normalizeVec3, subVec3, vec3, type Vec3 } from './vec3';

export type MissileStatus = 'pending' | 'flying' | 'impacted' | 'destroyed';
export type MissileKind = 'cruise' | 'boost-glide' | 'aeroballistic';

export interface MissileProfile {
  readonly kind: MissileKind;
  readonly speedMult: number;
  readonly baseAlt: number;
  readonly verticalAmp: number;
  readonly verticalCycles: number;
  readonly verticalPhase: number;
  /** Extra mid-flight arch height (for aeroballistic / high-skip paths). */
  readonly arcPeak: number;
  /** Horizontal S-weave amplitude perpendicular to the path. */
  readonly lateralAmp: number;
  readonly lateralCycles: number;
}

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
  readonly kind: MissileKind;
  readonly spawnTime: number;
  readonly route: MissileRoute;
  status: MissileStatus;
  distance: number;
  pos: Vec3;
  prevPos: Vec3;
  dir: Vec3;
  speed: number;
  /** True when at least one radar has line of sight to this missile. */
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

/** Varied speed, altitude, and vertical/horizontal weave profiles per route. */
const ROUTE_PROFILES: MissileProfile[] = [
  // 0: Fast terrain-hugging hypersonic cruise
  {
    kind: 'cruise',
    speedMult: 1.18,
    baseAlt: 11.5,
    verticalAmp: 2.2,
    verticalCycles: 3.5,
    verticalPhase: 0.4,
    arcPeak: 0,
    lateralAmp: 2.4,
    lateralCycles: 3.0,
  },
  // 1: Boost-glide skip-weaver (dramatic vertical & horizontal swoops)
  {
    kind: 'boost-glide',
    speedMult: 1.26,
    baseAlt: 14.0,
    verticalAmp: 4.5,
    verticalCycles: 3.0,
    verticalPhase: 1.2,
    arcPeak: 2.0,
    lateralAmp: 3.2,
    lateralCycles: 2.5,
  },
  // 2: Aeroballistic medium arch (slower, arcs higher then dives steeply)
  {
    kind: 'aeroballistic',
    speedMult: 0.86,
    baseAlt: 13.5,
    verticalAmp: 1.6,
    verticalCycles: 2.0,
    verticalPhase: 0.0,
    arcPeak: 8.5,
    lateralAmp: 1.8,
    lateralCycles: 2.0,
  },
  // 3: Low weaving cruise through east valley
  {
    kind: 'cruise',
    speedMult: 1.05,
    baseAlt: 12.0,
    verticalAmp: 2.5,
    verticalCycles: 4.0,
    verticalPhase: 2.1,
    arcPeak: 0,
    lateralAmp: 2.6,
    lateralCycles: 3.5,
  },
  // 4: High-speed boost-glide flanker
  {
    kind: 'boost-glide',
    speedMult: 1.22,
    baseAlt: 13.5,
    verticalAmp: 4.0,
    verticalCycles: 3.2,
    verticalPhase: 0.7,
    arcPeak: 2.5,
    lateralAmp: 3.0,
    lateralCycles: 2.8,
  },
  // 5: Slower sneaky low-rider weaving across valley
  {
    kind: 'cruise',
    speedMult: 0.92,
    baseAlt: 11.0,
    verticalAmp: 2.0,
    verticalCycles: 3.8,
    verticalPhase: 1.7,
    arcPeak: 0,
    lateralAmp: 2.2,
    lateralCycles: 3.0,
  },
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

/** Build a smooth, arc-length indexed 3D route with vertical & horizontal weaving. */
export function buildRoute(
  waypoints2D: [number, number][],
  profile: MissileProfile,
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
    const u = i / (totalSamples - 1); // 0 at spawn, 1 at city
    const cur = base2D[i];
    const prev = base2D[Math.max(0, i - 1)];
    const next = base2D[Math.min(totalSamples - 1, i + 1)];
    const tx = next.x - prev.x;
    const tz = next.z - prev.z;
    const tLen = Math.hypot(tx, tz) || 1;
    // Perpendicular unit vector in XZ plane.
    const nx = -tz / tLen;
    const nz = tx / tLen;

    // Fade horizontal weave to zero at spawn, inside the narrow ridge pass (z≈52), and near city.
    const endFade = Math.sin(u * Math.PI);
    const passDist = Math.abs(cur.z - CONFIG.terrain.ridge.centerZ);
    const passFade = Math.min(1, Math.max(0.15, (passDist - 4) / 14));
    const latOffset =
      Math.sin(u * Math.PI * 2 * profile.lateralCycles + profile.verticalPhase) *
      profile.lateralAmp *
      endFade *
      passFade;

    const x = cur.x + nx * latOffset;
    const z = cur.z + nz * latOffset;

    // Vertical profile: base altitude + smooth arch + vertical weave.
    const arch = Math.sin(u * Math.PI) * profile.arcPeak;
    const wave =
      Math.sin(u * Math.PI * 2 * profile.verticalCycles + profile.verticalPhase) *
      profile.verticalAmp *
      Math.min(1, u * 4) *
      Math.min(1, (1 - u) * 5);
    let y = profile.baseAlt + arch + wave;

    // Smooth terminal dive into the city.
    const dCity = Math.hypot(x - city.x, z - city.z);
    if (dCity < diveDist) {
      const k = 1 - dCity / diveDist;
      y = y + (targetY - y) * k * k;
    }

    // Terrain-following clearance (including immediate neighbours so linear
    // interpolation between samples never dips into a stepped voxel edge).
    if (terrain && dCity >= city.hitRadius && x >= 0 && x < terrain.width && z >= 0 && z < terrain.depth) {
      const ground = Math.max(
        heightAt(terrain, x, z),
        heightAt(terrain, x + 1, z),
        heightAt(terrain, x - 1, z),
        heightAt(terrain, x, z + 1),
        heightAt(terrain, x, z - 1),
      );
      const minClearY = ground + 2.5;
      if (y < minClearY) y = minClearY;
    }

    points.push(vec3(x, y, z));
  }

  // Light smoothing pass on Y after terrain clamping so climbs over hills are fluid.
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 1; i < points.length - 1; i++) {
      const p = points[i];
      const dCity = Math.hypot(p.x - city.x, p.z - city.z);
      if (dCity < city.hitRadius) continue;
      const avgY = (points[i - 1].y + p.y * 2 + points[i + 1].y) * 0.25;
      if (terrain && p.x >= 0 && p.x < terrain.width && p.z >= 0 && p.z < terrain.depth) {
        const ground = Math.max(
          heightAt(terrain, p.x, p.z),
          heightAt(terrain, p.x + 1, p.z),
          heightAt(terrain, p.x - 1, p.z),
          heightAt(terrain, p.x, p.z + 1),
          heightAt(terrain, p.x, p.z - 1),
        );
        p.y = Math.max(avgY, ground + 2.0);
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

/** Create the deterministic wave of missiles from CONFIG. */
export function createWave(terrain?: Terrain): Missile[] {
  const rand = mulberry32(CONFIG.missiles.spawnSeed);
  const count = CONFIG.missiles.count;

  const order = Array.from({ length: ROUTE_WAYPOINTS_2D.length }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }

  const missiles: Missile[] = [];
  let spawnTime: number = CONFIG.missiles.firstSpawnDelay;

  for (let i = 0; i < count; i++) {
    const routeIndex = order[i % order.length];
    const profile = ROUTE_PROFILES[routeIndex % ROUTE_PROFILES.length];
    const route = buildRoute(ROUTE_WAYPOINTS_2D[routeIndex], profile, terrain);
    const start = sampleRoute(route, 0);
    missiles.push({
      id: i + 1,
      routeIndex,
      kind: profile.kind,
      spawnTime,
      route,
      status: 'pending',
      distance: 0,
      pos: cloneVec3(start.pos),
      prevPos: cloneVec3(start.pos),
      dir: cloneVec3(start.dir),
      speed: CONFIG.missiles.speed * profile.speedMult,
      tracked: false,
    });
    const gap =
      CONFIG.missiles.spawnIntervalMin +
      rand() * (CONFIG.missiles.spawnIntervalMax - CONFIG.missiles.spawnIntervalMin);
    spawnTime += gap;
  }

  return missiles;
}
