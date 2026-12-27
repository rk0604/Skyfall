import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { generateTerrain, heightAt, heightAtCell } from '../src/sim/terrain';

describe('terrain', () => {
  it('is deterministic', () => {
    const a = generateTerrain();
    const b = generateTerrain();
    expect(Array.from(a.heights)).toEqual(Array.from(b.heights));
  });

  it('has a ridge that is taller than the valley, with passes through it', () => {
    const t = generateTerrain();
    const ridgeZ = CONFIG.terrain.ridge.centerZ;
    let maxRidge = 0;
    for (let x = 8; x < 56; x++) {
      for (let z = ridgeZ - 4; z <= ridgeZ + 4; z++) maxRidge = Math.max(maxRidge, heightAtCell(t, x, z));
    }
    expect(maxRidge).toBeGreaterThanOrEqual(10);
    for (const pass of CONFIG.terrain.passes) {
      // Somewhere along the pass centre line, the ridge is cut low.
      let maxInPass = 0;
      for (let z = ridgeZ - 6; z <= ridgeZ + 6; z++) maxInPass = Math.max(maxInPass, heightAt(t, pass.x, z));
      expect(maxInPass).toBeLessThan(6);
    }
  });

  it('treats out-of-bounds as open ground', () => {
    const t = generateTerrain();
    expect(heightAtCell(t, -1, 5)).toBe(0);
    expect(heightAtCell(t, 5, t.depth)).toBe(0);
  });
});
