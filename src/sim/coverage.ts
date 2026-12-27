import { CONFIG } from '../config';
import { hasRadarDetection } from './los';
import { BIOME, type Terrain } from './terrain';
import type { Vec3 } from './vec3';

export interface CoverageRadarInput {
  readonly eyePos: Vec3;
  readonly range: number;
  readonly facingRad?: number;
  readonly fovDeg?: number;
}

/**
 * Compute a `gridWidth x gridDepth` coverage byte mask at `flightAltitude` using
 * the exact same `hasRadarDetection()` / `hasLineOfSight()` function used for
 * missile detection (including mountain ridges AND jungle tree canopy!).
 *
 * Encoded values:
 *   0   = blind (blocked by mountains, hills, jungle canopy, FOV, or out of range)
 *   128 = sea-clutter zone (clear LOS over open sea below clutter altitude; delayed lock)
 *   255 = full clear radar coverage
 */
export function computeCoverageMask(
  terrain: Terrain,
  radars: readonly CoverageRadarInput[],
  flightAltitude: number,
): Uint8Array {
  const gw = terrain.gridWidth;
  const gd = terrain.gridDepth;
  const cs = terrain.cellSize;
  const mask = new Uint8Array(gw * gd);
  if (radars.length === 0) return mask;

  const target: Vec3 = { x: 0, y: flightAltitude, z: 0 };
  const isSeaClutterAlt = flightAltitude < CONFIG.terrain.seaClutterMaxAlt;

  for (const radar of radars) {
    const r = radar.range;
    const facing = radar.facingRad ?? 0;
    const fov = radar.fovDeg ?? 360;
    const minCx = Math.max(0, Math.floor((radar.eyePos.x - r) / cs));
    const maxCx = Math.min(gw - 1, Math.ceil((radar.eyePos.x + r) / cs));
    const minCz = Math.max(0, Math.floor((radar.eyePos.z - r) / cs));
    const maxCz = Math.min(gd - 1, Math.ceil((radar.eyePos.z + r) / cs));
    const rSq = r * r;

    for (let cz = minCz; cz <= maxCz; cz++) {
      const rowOffset = cz * gw;
      const tz = (cz + 0.5) * cs;
      const dz = tz - radar.eyePos.z;
      const dzSq = dz * dz;
      for (let cx = minCx; cx <= maxCx; cx++) {
        const idx = rowOffset + cx;
        if (mask[idx] !== 0) continue;
        const tx = (cx + 0.5) * cs;
        const dx = tx - radar.eyePos.x;
        if (dx * dx + dzSq > rSq) continue;
        target.x = tx;
        target.z = tz;
        if (hasRadarDetection(terrain, radar.eyePos, target, r, facing, fov)) {
          const isSea = terrain.biomes[idx] === BIOME.SEA;
          mask[idx] = isSea && isSeaClutterAlt ? 128 : 255;
        }
      }
    }
  }

  return mask;
}
