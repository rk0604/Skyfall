import { dotVec3, lerpVec3, subVec3, type Vec3 } from './vec3';

export interface SweptHitResult {
  readonly hit: boolean;
  /** Normalized time t ∈ [0, 1] of closest approach along the step. */
  readonly t: number;
  /** World-space midpoint at closest approach. */
  readonly point: Vec3;
  /** Minimum distance between the two objects during the step. */
  readonly minDist: number;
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
