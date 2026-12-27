import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { computeCoverageMask } from '../src/sim/coverage';
import { hasLineOfSight } from '../src/sim/los';
import { BIOME, biomeAt, generateTerrain, heightAt, losHeightAtCell } from '../src/sim/terrain';
import { vec3 } from '../src/sim/vec3';
import { canPlaceUnit, createWorld, placeUnit, startWave, stepWorld } from '../src/sim/world';

describe('6D unified 288x288 tri-biome landscape (Mountains, Jungle, Beach)', () => {
  it('expands map sides by 50% to 288x288 with 4x budget ($1,600) and contains all three biomes', () => {
    const t = generateTerrain();
    expect(t.width).toBe(288);
    expect(t.depth).toBe(288);
    expect(CONFIG.economy.startingBudget).toBe(1600);

    const counts = new Map<number, number>();
    for (let i = 0; i < t.biomes.length; i++) {
      counts.set(t.biomes[i], (counts.get(t.biomes[i]) ?? 0) + 1);
    }

    expect(counts.get(BIOME.MOUNTAIN) ?? 0).toBeGreaterThan(5000);
    expect(counts.get(BIOME.JUNGLE_CANOPY) ?? 0).toBeGreaterThan(3000);
    expect(counts.get(BIOME.JUNGLE_CLEARING) ?? 0).toBeGreaterThan(1000);
    expect(counts.get(BIOME.BEACH) ?? 0).toBeGreaterThan(1000);
    expect(counts.get(BIOME.SEA) ?? 0).toBeGreaterThan(5000);
    expect(t.trees.length).toBeGreaterThan(200);
    expect(t.rocks.length).toBeGreaterThan(30);
  });

  it('blocks radar placement in dense jungle canopy and open sea, allowing jungle clearings', () => {
    const t = generateTerrain();
    const w = createWorld(t);

    // Find a dense jungle canopy cell -> placement blocked.
    let canopyX = -1;
    let canopyZ = -1;
    for (let z = 60; z < 180 && canopyX < 0; z++) {
      for (let x = 120; x < 185; x++) {
        if (biomeAt(t, x, z) === BIOME.JUNGLE_CANOPY) {
          canopyX = x + 0.5;
          canopyZ = z + 0.5;
          break;
        }
      }
    }
    expect(canopyX).toBeGreaterThan(0);
    const canopyCheck = canPlaceUnit(w, 'radar', canopyX, canopyZ, 'mobile');
    expect(canopyCheck.ok).toBe(false);
    expect(canopyCheck.reason).toContain('clearing');

    // Jungle clearing center -> placement allowed!
    const clearing = CONFIG.terrain.jungleClearings[2];
    expect(canPlaceUnit(w, 'radar', clearing.x, clearing.z, 'mobile').ok).toBe(true);

    // Open sea cell -> placement blocked.
    const seaCheck = canPlaceUnit(w, 'radar', 260.5, 100.5, 'mobile');
    expect(seaCheck.ok).toBe(false);
    expect(seaCheck.reason).toContain('sea');
  });

  it('uses jungle tree canopy to occlude radar LOS to low threats', () => {
    const t = generateTerrain();

    // Verify canopy cells have losHeight strictly higher than solid ground height.
    let found = false;
    for (let z = 60; z < 180 && !found; z++) {
      for (let x = 120; x < 185; x++) {
        if (biomeAt(t, x, z) === BIOME.JUNGLE_CANOPY) {
          expect(losHeightAtCell(t, x, z)).toBe(heightAt(t, x, z) + CONFIG.terrain.jungleCanopyHeight);
          found = true;
          break;
        }
      }
    }
    expect(found).toBe(true);

    // Low radar in clearing (162, 158) looking across canopy at y = 11 -> blocked by canopy (~16m)!
    const clearing = CONFIG.terrain.jungleClearings[2];
    const lowRadarEye = vec3(clearing.x, heightAt(t, clearing.x, clearing.z) + 5.5, clearing.z);
    // Target low in the northern jungle behind canopy at (145, 11, 60) -> blocked!
    expect(hasLineOfSight(t, lowRadarEye, vec3(145, 11, 60), 150)).toBe(false);
    // Same target high above canopy (y = 55) -> clear!
    expect(hasLineOfSight(t, lowRadarEye, vec3(145, 55, 60), 150)).toBe(true);
  });

  it('delays detection on low sea-skimming threats over ocean wave clutter and encodes clutter in coverage mask', () => {
    const t = generateTerrain();
    const w = createWorld(t);

    // Place a Search radar on the coastal bluff overlooking the eastern ocean.
    const radar = placeUnit(w, 'radar', 194.5, 198.5, 'search')!;
    expect(radar).not.toBeNull();

    // Coverage mask at low flight altitude (13m < 14.5m clutter ceiling) marks open sea cells as 128 (sea-clutter).
    const mask = computeCoverageMask(t, [{ eyePos: radar.eyePos, range: radar.range }], 13);
    let seaClutterCells = 0;
    let clearCells = 0;
    for (let i = 0; i < mask.length; i++) {
      if (mask[i] === 128) seaClutterCells++;
      if (mask[i] === 255) clearCells++;
    }
    expect(seaClutterCells).toBeGreaterThan(200);
    expect(clearCells).toBeGreaterThan(500);

    // Start wave and verify a low sea-skimmer over BIOME.SEA accumulates seaClutterAccum before locking on.
    startWave(w);
    let sawClutterDelay = false;
    for (let i = 0; i < 60 * 30 && w.phase === 'wave'; i++) {
      stepWorld(w, CONFIG.sim.fixedDt);
      for (const m of w.missiles) {
        if (
          m.status === 'flying' &&
          biomeAt(t, m.pos.x, m.pos.z) === BIOME.SEA &&
          m.pos.y < CONFIG.terrain.seaClutterMaxAlt &&
          m.seaClutterAccum > 0.1 &&
          m.seaClutterAccum < CONFIG.terrain.seaClutterDelaySec &&
          !m.tracked
        ) {
          sawClutterDelay = true;
          break;
        }
      }
      if (sawClutterDelay) break;
    }
    expect(sawClutterDelay).toBe(true);
  });
});
