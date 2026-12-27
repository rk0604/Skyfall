import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { generateTerrain, heightAt, heightAtCell, pickTerrainRay } from '../src/sim/terrain';

const T = CONFIG.terrain;

describe('terrain', () => {
  it('is deterministic', () => {
    const a = generateTerrain();
    const b = generateTerrain();
    expect(Array.from(a.heights)).toEqual(Array.from(b.heights));
  });

  it('has a ridge that is taller than the valley, with passes through it', () => {
    const t = generateTerrain();
    const ridgeZ = T.ridge.centerZ;
    const span = T.ridge.wobbleAmp + 4;
    let maxRidge = 0;
    for (let x = T.sideWallWidth; x < T.width - T.sideWallWidth; x++) {
      for (let z = ridgeZ - span; z <= ridgeZ + span; z++) maxRidge = Math.max(maxRidge, heightAtCell(t, x, z));
    }
    expect(maxRidge).toBeGreaterThanOrEqual(T.ridge.minPeak);
    for (const pass of T.passes) {
      // Along the pass centre line the ridge is cut down to valley level.
      let maxInPass = 0;
      for (let z = ridgeZ - 3 * T.ridge.width; z <= ridgeZ + 3 * T.ridge.width; z++) {
        maxInPass = Math.max(maxInPass, heightAt(t, pass.x, z));
      }
      expect(maxInPass).toBeLessThan(T.ridge.minPeak / 2);
    }
  });

  it('treats out-of-bounds as open ground', () => {
    const t = generateTerrain();
    expect(heightAtCell(t, -1, 5)).toBe(0);
    expect(heightAtCell(t, 5, t.depth)).toBe(0);
  });

  it('picks terrain cells accurately via heightmap raymarch', () => {
    const t = generateTerrain();
    // Cast a ray straight down onto the city plateau.
    const hit = pickTerrainRay(t, { x: CONFIG.city.x, y: 120, z: CONFIG.city.z }, { x: 0, y: -1, z: 0 });
    expect(hit).not.toBeNull();
    expect(hit!.y).toBe(CONFIG.terrain.cityGroundHeight);
    expect(Math.abs(hit!.x - CONFIG.city.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(hit!.z - CONFIG.city.z)).toBeLessThanOrEqual(1);
  });
});
