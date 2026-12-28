import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { computeCoverageMask } from '../src/sim/coverage';
import { hasLineOfSight } from '../src/sim/los';
import { BIOME, biomeAt, coastlineX, generateTerrain, heightAt, losHeightAt } from '../src/sim/terrain';
import { vec3 } from '../src/sim/vec3';
import { canPlaceUnit, createWorld, placeUnit, startWave, stepWorld } from '../src/sim/world';

describe('unified 4000x4000 m tri-biome landscape (Mountains, Jungle, Beach)', () => {
  it('scales map to 4000x4000 m (4 m blocks) with all three biomes and instanced props', () => {
    const t = generateTerrain();
    expect(t.width).toBe(4000);
    expect(t.depth).toBe(4000);
    expect(t.cellSize).toBe(4);
    expect(t.gridWidth).toBe(1000);
    expect(t.gridDepth).toBe(1000);

    const counts = new Map<number, number>();
    for (let i = 0; i < t.biomes.length; i++) {
      counts.set(t.biomes[i], (counts.get(t.biomes[i]) ?? 0) + 1);
    }

    expect(counts.get(BIOME.MOUNTAIN) ?? 0).toBeGreaterThan(20_000);
    expect(counts.get(BIOME.JUNGLE_CANOPY) ?? 0).toBeGreaterThan(10_000);
    expect(counts.get(BIOME.JUNGLE_CLEARING) ?? 0).toBeGreaterThan(3_000);
    expect(counts.get(BIOME.BEACH) ?? 0).toBeGreaterThan(3_000);
    expect(counts.get(BIOME.SEA) ?? 0).toBeGreaterThan(20_000);
    expect(t.treeCount).toBeGreaterThan(200);
    expect(t.rockCount).toBeGreaterThan(50);
  });

  it('blocks radar placement in dense jungle canopy and open sea, allowing jungle clearings', () => {
    const t = generateTerrain();
    const w = createWorld(t);

    const s = t.width / 1000;
    let canopyX = -1;
    let canopyZ = -1;
    for (let z = 200 * s; z < 620 * s && canopyX < 0; z += 4 * s) {
      for (let x = 420 * s; x < 640 * s; x += 4 * s) {
        if (biomeAt(t, x, z) === BIOME.JUNGLE_CANOPY) {
          canopyX = x;
          canopyZ = z;
          break;
        }
      }
    }
    expect(canopyX).toBeGreaterThan(0);
    const canopyCheck = canPlaceUnit(w, 'radar', canopyX, canopyZ, 'mobile');
    expect(canopyCheck.ok).toBe(false);
    expect(canopyCheck.reason).toContain('clearing');

    const clearing = CONFIG.terrain.jungleClearings[2];
    expect(canPlaceUnit(w, 'radar', clearing.x, clearing.z, 'mobile').ok).toBe(true);

    const seaCheck = canPlaceUnit(w, 'radar', 900 * s, 350 * s, 'mobile');
    expect(seaCheck.ok).toBe(false);
    expect(seaCheck.reason).toContain('sea');
  });

  it('uses jungle tree canopy to occlude radar LOS to low threats', () => {
    const t = generateTerrain();
    const s = t.width / 1000;

    let found = false;
    for (let z = 200 * s; z < 620 * s && !found; z += 4 * s) {
      for (let x = 420 * s; x < 640 * s; x += 4 * s) {
        if (biomeAt(t, x, z) === BIOME.JUNGLE_CANOPY) {
          expect(losHeightAt(t, x, z)).toBe(heightAt(t, x, z) + CONFIG.terrain.jungleCanopyHeight);
          found = true;
          break;
        }
      }
    }
    expect(found).toBe(true);

    const clearing = CONFIG.terrain.jungleClearings[2];
    const lowRadarEye = vec3(
      clearing.x,
      heightAt(t, clearing.x, clearing.z) + CONFIG.radars.mobile.dishHeight,
      clearing.z,
    );
    // Low target across jungle canopy -> blocked by canopy!
    expect(hasLineOfSight(t, lowRadarEye, vec3(500 * s, 32, 220 * s), 420 * s)).toBe(false);
    // High target well above canopy -> clear!
    expect(hasLineOfSight(t, lowRadarEye, vec3(500 * s, 260, 220 * s), 420 * s)).toBe(true);
  });

  it('delays detection on low sea-skimming threats over ocean wave clutter and encodes clutter in coverage mask', () => {
    const t = generateTerrain();
    const w = createWorld(t);
    const s = t.width / 1000;

    // Place a Search radar on the northern coastal beach overlooking the eastern ocean sea-skimmer lanes.
    const beachX = coastlineX(380 * s) - 24 * s;
    const radar = placeUnit(w, 'radar', beachX, 380 * s, 'search')!;
    expect(radar).not.toBeNull();

    // Coverage mask at low flight altitude (< seaClutterMaxAlt) marks open sea cells as 128.
    const mask = computeCoverageMask(t, [{ eyePos: radar.eyePos, range: radar.range }], CONFIG.terrain.seaClutterMaxAlt - 12);
    let seaClutterCells = 0;
    let clearCells = 0;
    for (let i = 0; i < mask.length; i++) {
      if (mask[i] === 128) seaClutterCells++;
      if (mask[i] === 255) clearCells++;
    }
    expect(seaClutterCells).toBeGreaterThan(500);
    expect(clearCells).toBeGreaterThan(1500);

    // Start wave and verify a low sea-skimmer over BIOME.SEA accumulates seaClutterAccum before locking on.
    startWave(w);
    let sawClutterDelay = false;
    for (let i = 0; i < 60 * 35 && w.phase === 'wave'; i++) {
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
