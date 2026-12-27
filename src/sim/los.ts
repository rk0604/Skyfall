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
 * Uses exact 2D DDA grid traversal over terrain columns (supporting any
 * horizontal `cellSize`, e.g. 2 m blocks on the 1000x1000 m map).
 *
 * Returns `true` if `to` is within `maxRange` (when provided) and no terrain
 * column along the segment rises above the ray's altitude at that column.
 */
export function hasLineOfSight(terrain: Terrain, from: Vec3, to: Vec3, maxRange?: number): boolean {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const horizLenSq = dx * dx + dz * dz;

  // Check horizontal range in world meters so high-altitude ballistic missiles
  // inside the radar footprint never pop out of the top of the dome at apogee.
  if (maxRange !== undefined && horizLenSq > maxRange * maxRange) {
    return false;
  }

  const invCs = 1 / terrain.cellSize;
  const fx = from.x * invCs;
  const fz = from.z * invCs;
  const tx = to.x * invCs;
  const tz = to.z * invCs;

  // Degenerate or vertical ray: check column directly beneath if inside map.
  if (horizLenSq < 1e-10) {
    const cx = Math.floor(fx);
    const cz = Math.floor(fz);
    const h = losHeightAtCell(terrain, cx, cz);
    return Math.min(from.y, to.y) >= h;
  }

  // 2D Amanatides & Woo DDA in grid space (gx, gz), parameterized by t ∈ [0, 1].
  const gx = tx - fx;
  const gz = tz - fz;

  let cx = Math.floor(fx);
  let cz = Math.floor(fz);
  const endCx = Math.floor(tx);
  const endCz = Math.floor(tz);

  const stepX = gx > 0 ? 1 : gx < 0 ? -1 : 0;
  const stepZ = gz > 0 ? 1 : gz < 0 ? -1 : 0;

  const tDeltaX = stepX !== 0 ? Math.abs(1 / gx) : Infinity;
  const tDeltaZ = stepZ !== 0 ? Math.abs(1 / gz) : Infinity;

  let tMaxX =
    stepX > 0 ? (cx + 1 - fx) / gx : stepX < 0 ? (cx - fx) / gx : Infinity;
  let tMaxZ =
    stepZ > 0 ? (cz + 1 - fz) / gz : stepZ < 0 ? (cz - fz) / gz : Infinity;

  let tEnter = 0;
  // Tiny epsilon so a radar resting on a column doesn't self-occlude due to float rounding.
  const eps = 1e-4;
  const maxSteps = terrain.gridWidth + terrain.gridDepth + 64;

  for (let i = 0; i < maxSteps; i++) {
    const tExit = Math.min(1, tMaxX, tMaxZ);

    if (cx >= 0 && cz >= 0 && cx < terrain.gridWidth && cz < terrain.gridDepth) {
      const colHeight = losHeightAtCell(terrain, cx, cz);
      const y0 = from.y + dy * tEnter;
      const y1 = from.y + dy * tExit;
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
      cx += stepX;
      cz += stepZ;
      tMaxX += tDeltaX;
      tMaxZ += tDeltaZ;
    }
  }

  return true;
}
