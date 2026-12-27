import { heightAt, type Terrain } from './terrain';
import { distVec3, dotVec3, lerpVec3, subVec3, type Vec3 } from './vec3';

export interface SweptHitResult {
  readonly hit: boolean;
  /** Normalized time t ∈ [0, 1] of closest approach along the step. */
  readonly t: number;
  /** World-space midpoint at closest approach. */
  readonly point: Vec3;
  /** Minimum distance between the two objects during the step. */
  readonly minDist: number;
}

export interface TerrainHitResult {
  readonly hit: boolean;
  readonly point: Vec3;
}

/**
 * Continuous swept sphere-vs-sphere collision test between two objects moving
 * linearly from `a0 -> a1` and `b0 -> b1` during a single simulation step.
 *
 * Prevents fast missiles and interceptors from tunneling through each other
 * between fixed timesteps.
 */
export function sweptSphereHit(
  a0: Vec3,
  a1: Vec3,
  b0: Vec3,
  b1: Vec3,
  combinedRadius: number,
): SweptHitResult {
  const va = subVec3(a1, a0);
  const vb = subVec3(b1, b0);
  const p0 = subVec3(a0, b0);
  const v = subVec3(va, vb);

  const vDotV = dotVec3(v, v);
  let t = 0;
  if (vDotV > 1e-12) {
    t = -dotVec3(p0, v) / vDotV;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }

  const posA = lerpVec3(a0, a1, t);
  const posB = lerpVec3(b0, b1, t);
  const diff = subVec3(posA, posB);
  const minDistSq = dotVec3(diff, diff);
  const point = lerpVec3(posA, posB, 0.5);

  return {
    hit: minDistSq <= combinedRadius * combinedRadius,
    t,
    point,
    minDist: Math.sqrt(minDistSq),
  };
}

/**
 * Swept segment-vs-terrain heightmap collision test so fast interceptors
 * detonate on impact instead of phasing through mountains or hills.
 */
export function segmentHitsTerrain(
  terrain: Terrain,
  p0: Vec3,
  p1: Vec3,
  clearance = 0.4,
): TerrainHitResult {
  const len = distVec3(p0, p1);
  const stepSize = Math.max(0.4, terrain.cellSize * 0.45);
  const steps = Math.max(2, Math.ceil(len / stepSize));

  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const p = lerpVec3(p0, p1, t);
    if (p.x < 0 || p.x >= terrain.width || p.z < 0 || p.z >= terrain.depth) {
      continue;
    }
    const groundY = heightAt(terrain, p.x, p.z);
    if (p.y <= groundY + clearance) {
      return { hit: true, point: { x: p.x, y: Math.max(p.y, groundY + 0.5), z: p.z } };
    }
  }

  return { hit: false, point: p1 };
}
