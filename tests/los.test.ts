import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { computeCoverageMask } from '../src/sim/coverage';
import { hasLineOfSight } from '../src/sim/los';
import { generateTerrain, heightAt, type Terrain } from '../src/sim/terrain';
import { vec3 } from '../src/sim/vec3';

function flatTerrain(w: number, d: number, h: number): Terrain {
  const heights = new Uint8Array(w * d).fill(h);
  const losHeights = new Uint8Array(w * d).fill(h);
  const biomes = new Uint8Array(w * d).fill(0);
  return { width: w, depth: d, heights, losHeights, biomes, trees: [], rocks: [] };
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

  it('returns false when a mountain wall blocks the ray', () => {
    const t = flatTerrain(40, 40, 2);
    // Put a tall wall at z = 20 across the whole map (height 18).
    for (let x = 0; x < 40; x++) {
      t.heights[20 * 40 + x] = 18;
      t.losHeights[20 * 40 + x] = 18;
    }
    // Ray at y = 10 from z = 5 to z = 35 must be blocked.
    expect(hasLineOfSight(t, vec3(20.5, 10, 5.5), vec3(20.5, 10, 35.5), 50)).toBe(false);
    // Ray high enough to clear height 18 must be clear.
    expect(hasLineOfSight(t, vec3(20.5, 22, 5.5), vec3(20.5, 22, 35.5), 50)).toBe(true);
  });

  it('allows elevated radar to see over a shorter ridge', () => {
    const t = flatTerrain(40, 40, 2);
    // Obstacle of height 10 halfway between radar and target.
    t.heights[20 * 40 + 20] = 10;
    t.losHeights[20 * 40 + 20] = 10;
    // Radar at y = 15, target at y = 12 -> midpoint ray y = 13.5 > 10 -> clear.
    expect(hasLineOfSight(t, vec3(20.5, 15, 10.5), vec3(20.5, 12, 30.5), 40)).toBe(true);
    // Radar at y = 6, target at y = 10 -> midpoint ray y = 8 < 10 -> blocked.
    expect(hasLineOfSight(t, vec3(20.5, 6, 10.5), vec3(20.5, 10, 30.5), 40)).toBe(false);
  });

  it('blocks missiles behind the Skyfall mountain ridge and sees them in the open valley', () => {
    const t = generateTerrain();
    // Radar in the western mountain valley south of the ridge at x=64, z=180.
    const rx = 64;
    const rz = 180;
    const radarEye = vec3(rx, heightAt(t, rx, rz) + CONFIG.radar.dishHeight, rz);

    // Missile behind a tall western ridge peak at x=64, z=35, y=13 -> blocked by ridge (peaks > 28).
    expect(hasLineOfSight(t, radarEye, vec3(64, 13, 35), 200)).toBe(false);

    // Missile in clear open air in the southern valley at x=120, z=215, y=13 -> clear from (150, 204).
    const openEye = vec3(150, heightAt(t, 150, 204) + CONFIG.radar.dishHeight, 204);
    expect(hasLineOfSight(t, openEye, vec3(120, 13, 215), CONFIG.radar.range)).toBe(true);
  });

  it('coverage mask matches hasLineOfSight at missile flight altitude', () => {
    const t = flatTerrain(40, 40, 2);
    // Tall ridge wall at z=20 blocking north half
    for (let x = 0; x < 40; x++) {
      t.heights[20 * 40 + x] = 20;
      t.losHeights[20 * 40 + x] = 20;
    }
    const radar = { eyePos: vec3(20.5, 6, 30.5), range: 25 };
    const alt = 10;
    const mask = computeCoverageMask(t, [radar], alt);

    // Cell on south side (clear): covered
    expect(mask[25 * 40 + 20]).toBe(255);
    expect(hasLineOfSight(t, radar.eyePos, vec3(20.5, alt, 25.5), radar.range)).toBe(true);

    // Cell behind wall (north side, z=15): blocked
    expect(mask[15 * 40 + 20]).toBe(0);
    expect(hasLineOfSight(t, radar.eyePos, vec3(20.5, alt, 15.5), radar.range)).toBe(false);
  });
});
