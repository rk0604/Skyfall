import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { computeCoverageMask } from '../src/sim/coverage';
import { hasLineOfSight } from '../src/sim/los';
import { generateTerrain, heightAt, type Terrain } from '../src/sim/terrain';
import { vec3 } from '../src/sim/vec3';

function flatTerrain(w: number, d: number, h: number, cellSize = 1): Terrain {
  const gw = Math.round(w / cellSize);
  const gd = Math.round(d / cellSize);
  const heights = new Uint8Array(gw * gd).fill(h);
  const losHeights = new Uint8Array(gw * gd).fill(h);
  const biomes = new Uint8Array(gw * gd).fill(0);
  return {
    width: w,
    depth: d,
    cellSize,
    gridWidth: gw,
    gridDepth: gd,
    seed: 0,
    heights,
    losHeights,
    biomes,
    passes: [],
    river: [],
    treeData: new Float32Array(0),
    treeCount: 0,
    rockData: new Float32Array(0),
    rockCount: 0,
  };
}

describe('line of sight', () => {
  it('returns true for clear line of sight over flat terrain', () => {
    const t = flatTerrain(40, 40, 2);
    expect(hasLineOfSight(t, vec3(5.5, 6, 5.5), vec3(35.5, 10, 35.5), 60)).toBe(true);
  });

  it('returns false when target is beyond maxRange even if unobstructed', () => {
    const t = flatTerrain(60, 60, 2);
    expect(hasLineOfSight(t, vec3(5.5, 10, 5.5), vec3(50.5, 10, 5.5), 30)).toBe(false);
    expect(hasLineOfSight(t, vec3(5.5, 10, 5.5), vec3(50.5, 10, 5.5), 50)).toBe(true);
  });

  it('returns false when a mountain wall blocks the ray (including 2 m cellSize)', () => {
    const t = flatTerrain(80, 80, 2, 2);
    // Put a tall wall at grid cz = 20 (world z ∈ [40, 42)) across the map (height 18).
    for (let cx = 0; cx < t.gridWidth; cx++) {
      t.heights[20 * t.gridWidth + cx] = 18;
      t.losHeights[20 * t.gridWidth + cx] = 18;
    }
    expect(hasLineOfSight(t, vec3(41, 10, 11), vec3(41, 10, 71), 100)).toBe(false);
    expect(hasLineOfSight(t, vec3(41, 22, 11), vec3(41, 22, 71), 100)).toBe(true);
  });

  it('allows elevated radar to see over a shorter ridge', () => {
    const t = flatTerrain(40, 40, 2);
    t.heights[20 * 40 + 20] = 10;
    t.losHeights[20 * 40 + 20] = 10;
    expect(hasLineOfSight(t, vec3(20.5, 15, 10.5), vec3(20.5, 12, 30.5), 40)).toBe(true);
    expect(hasLineOfSight(t, vec3(20.5, 6, 10.5), vec3(20.5, 10, 30.5), 40)).toBe(false);
  });

  it('blocks missiles behind the Skyfall 1000 m mountain ridge and sees them in the open valley', () => {
    const t = generateTerrain();
    // Radar in the western mountain valley south of the ridge at x=222, z=625.
    const rx = 222;
    const rz = 625;
    const radarEye = vec3(rx, heightAt(t, rx, rz) + CONFIG.radar.dishHeight, rz);

    // Missile behind a tall western ridge peak at x=222, z=120, y=34 -> blocked by ridge (peaks > 68m).
    expect(hasLineOfSight(t, radarEye, vec3(222, 34, 120), 650)).toBe(false);

    // Missile in clear open air in the southern valley at x=420, z=745, y=36 -> clear from (520, 708).
    const openEye = vec3(520, heightAt(t, 520, 708) + CONFIG.radar.dishHeight, 708);
    expect(hasLineOfSight(t, openEye, vec3(420, 36, 745), CONFIG.radar.range)).toBe(true);
  });

  it('coverage mask matches hasLineOfSight at missile flight altitude on 2 m blocks', () => {
    const t = flatTerrain(80, 80, 2, 2);
    // Tall ridge wall at grid cz=20 (z=40..42) blocking north half
    for (let cx = 0; cx < t.gridWidth; cx++) {
      t.heights[20 * t.gridWidth + cx] = 20;
      t.losHeights[20 * t.gridWidth + cx] = 20;
    }
    const radar = { eyePos: vec3(41, 6, 61), range: 50 };
    const alt = 10;
    const mask = computeCoverageMask(t, [radar], alt);

    // Cell on south side (cz=25 -> world z=51): covered
    expect(mask[25 * t.gridWidth + 20]).toBe(255);
    expect(hasLineOfSight(t, radar.eyePos, vec3(41, alt, 51), radar.range)).toBe(true);

    // Cell behind wall (north side, cz=15 -> world z=31): blocked
    expect(mask[15 * t.gridWidth + 20]).toBe(0);
    expect(hasLineOfSight(t, radar.eyePos, vec3(41, alt, 31), radar.range)).toBe(false);
  });
});
