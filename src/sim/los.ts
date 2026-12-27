import { losHeightAtCell, type Terrain } from './terrain';
import type { Vec3 } from './vec3';

/** Wrap an angle in radians to [-PI, PI]. */
function wrapAngle(a: number): number {
  let r = (a + Math.PI) % (Math.PI * 2);
  if (r < 0) r += Math.PI * 2;
  return r - Math.PI;
}

/**
 * Horizontal sector check for directional radars.
 * `facingRad = 0` points straight North (-Z); positive angles turn clockwise (East = +PI/2).
 */
export function isWithinRadarSector(
  origin: Vec3,
  target: Vec3,
  facingRad = 0,
  fovDeg = 360,
): boolean {
  if (fovDeg >= 360) return true;
  const dx = target.x - origin.x;
  const dz = target.z - origin.z;
  if (dx * dx + dz * dz < 1e-8) return true;
  const angle = Math.atan2(dx, -dz);
  const halfFov = ((fovDeg * Math.PI) / 180) * 0.5;
  return Math.abs(wrapAngle(angle - facingRad)) <= halfFov;
}

/**
 * Combined radar detection check: horizontal sector FOV + range + terrain LOS.
 */
export function hasRadarDetection(
  terrain: Terrain,
  radarEye: Vec3,
  target: Vec3,
  maxRange: number,
  facingRad = 0,
  fovDeg = 360,
): boolean {
  if (!isWithinRadarSector(radarEye, target, facingRad, fovDeg)) {
    return false;
  }
  return hasLineOfSight(terrain, radarEye, target, maxRange);
}

/**
 * Single shared line-of-sight test against the voxel heightmap terrain.
 * Uses exact 2D DDA grid traversal over terrain columns from `from` to `to`.
 *
 * Returns `true` if `to` is within `maxRange` (when provided) and no terrain
 * column along the segment rises above the ray's altitude at that column.
 */
export function hasLineOfSight(terrain: Terrain, from: Vec3, to: Vec3, maxRange?: number): boolean {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const horizLenSq = dx * dx + dz * dz;

  // Check horizontal range so high-altitude ballistic missiles inside the ground
  // radar footprint never pop out of the top of the dome at apogee.
  if (maxRange !== undefined && horizLenSq > maxRange * maxRange) {
    return false;
  }

  // Degenerate or vertical ray: check column directly beneath if inside map.
  if (horizLenSq < 1e-10) {
    const cx = Math.floor(from.x);
    const cz = Math.floor(from.z);
    const h = losHeightAtCell(terrain, cx, cz);
    return Math.min(from.y, to.y) >= h;
  }

  // 2D Amanatides & Woo DDA in (x, z), parameterized by t ∈ [0, 1].
  let cx = Math.floor(from.x);
  let cz = Math.floor(from.z);
  const endCx = Math.floor(to.x);
  const endCz = Math.floor(to.z);

  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;

  const tDeltaX = stepX !== 0 ? Math.abs(1 / dx) : Infinity;
  const tDeltaZ = stepZ !== 0 ? Math.abs(1 / dz) : Infinity;

  let tMaxX =
    stepX > 0 ? (cx + 1 - from.x) / dx : stepX < 0 ? (cx - from.x) / dx : Infinity;
  let tMaxZ =
    stepZ > 0 ? (cz + 1 - from.z) / dz : stepZ < 0 ? (cz - from.z) / dz : Infinity;

  let tEnter = 0;
  // Tiny epsilon so a radar resting on a column doesn't self-occlude due to float rounding.
  const eps = 1e-4;
  const maxSteps = terrain.width + terrain.depth + 64;

  for (let i = 0; i < maxSteps; i++) {
    const tExit = Math.min(1, tMaxX, tMaxZ);

    // Check terrain height for the current column, skipping the very start cell
    // at tEnter = 0 if the origin itself is above that column.
    if (cx >= 0 && cz >= 0 && cx < terrain.width && cz < terrain.depth) {
      const colHeight = losHeightAtCell(terrain, cx, cz);
      const y0 = from.y + dy * tEnter;
      const y1 = from.y + dy * tExit;
      // The lowest point of the ray inside this column must clear the column top.
      const minRayY = Math.min(y0, y1);
      if (colHeight > minRayY + eps) {
        return false;
      }
    }

    if (tExit >= 1 || (cx === endCx && cz === endCz)) {
      break;
    }

    tEnter = tExit;
    if (tMaxX < tMaxZ) {
      cx += stepX;
      tMaxX += tDeltaX;
    } else if (tMaxZ < tMaxX) {
      cz += stepZ;
      tMaxZ += tDeltaZ;
    } else {
      // Exact corner crossing.
      cx += stepX;
      cz += stepZ;
      tMaxX += tDeltaX;
      tMaxZ += tDeltaZ;
    }
  }

  return true;
}
