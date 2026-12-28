import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { CityView } from '../src/render/cityView';
import { BIOME, generateTerrain, heightAt } from '../src/sim/terrain';
import {
  cityHealth,
  createWorld,
  damageCityAt,
  startWave,
} from '../src/sim/world';

describe('Milestone 9B — 2× Bigger City (districts, flat terrain, LOD)', () => {
  it('keeps terrain completely flat beneath all 3 districts and avoids airport, power plant, and river', () => {
    const seeds = [CONFIG.terrain.seed, 424242, 777123];
    const expectedY = CONFIG.terrain.cityGroundHeight;
    const hw = CONFIG.city.footprintW * 0.5;
    const hd = CONFIG.city.footprintD * 0.5;
    const cityMinX = CONFIG.city.x - hw;
    const cityMaxX = CONFIG.city.x + hw;
    const cityMinZ = CONFIG.city.z - hd;
    const cityMaxZ = CONFIG.city.z + hd;

    // Non-overlap with airport runway/pad and power plant pad
    const apMaxX = CONFIG.airport.runwayEndX + 40;
    expect(cityMinX).toBeGreaterThan(apMaxX + 100);

    const ppMinX = CONFIG.powerPlant.x - CONFIG.powerPlant.hitRadius - 60;
    expect(cityMaxX).toBeLessThan(ppMinX - 100);

    for (const seed of seeds) {
      const terrain = generateTerrain(CONFIG.terrain, CONFIG.city, seed);
      // Sample a grid across the entire 2× city footprint
      for (let x = cityMinX; x <= cityMaxX; x += 20) {
        for (let z = cityMinZ; z <= cityMaxZ; z += 20) {
          const h = heightAt(terrain, x, z);
          expect(h).toBeCloseTo(expectedY, 3);
        }
      }

      // Check all 3 district centers sit on the dedicated CITY plateau biome (never river/sea/airport/power)
      for (const d of CONFIG.city.districts) {
        const gx = Math.floor(d.x / terrain.cellSize);
        const gz = Math.floor(d.z / terrain.cellSize);
        const biome = terrain.biomes[gz * terrain.gridWidth + gx];
        expect(biome).toBe(BIOME.CITY);
      }
    }
  });

  it('damages each district independently and derives total city health from all districts', () => {
    const terrain = generateTerrain(CONFIG.terrain, CONFIG.city, CONFIG.terrain.seed);
    const world = createWorld(terrain);
    startWave(world, { seed: CONFIG.missiles.spawnSeed });

    const totalMax = CONFIG.city.districts.reduce((s, d) => s + d.maxHp, 0);
    expect(totalMax).toBe(CONFIG.city.maxHealth);
    expect(cityHealth(world)).toBe(totalMax);

    const resCfg = CONFIG.city.districts.find((d) => d.id === 'residential')!;
    const indCfg = CONFIG.city.districts.find((d) => d.id === 'industrial')!;
    const dtCfg = CONFIG.city.districts.find((d) => d.id === 'downtown')!;

    // Hit Residential — only Residential drops to 0; Downtown & Industrial stay intact
    const hit1 = damageCityAt(world, { x: resCfg.x, y: 12, z: resCfg.z }, 1);
    expect(hit1?.id).toBe('residential');
    expect(world.cityDistricts.find((d) => d.id === 'residential')!.hp).toBe(0);
    expect(world.cityDistricts.find((d) => d.id === 'downtown')!.hp).toBe(dtCfg.maxHp);
    expect(world.cityDistricts.find((d) => d.id === 'industrial')!.hp).toBe(indCfg.maxHp);
    expect(cityHealth(world)).toBe(totalMax - 1);

    // Hit Industrial — only Industrial drops to 0
    const hit2 = damageCityAt(world, { x: indCfg.x, y: 12, z: indCfg.z }, 1);
    expect(hit2?.id).toBe('industrial');
    expect(world.cityDistricts.find((d) => d.id === 'industrial')!.hp).toBe(0);
    expect(cityHealth(world)).toBe(totalMax - 2);

    // Hit Downtown twice — first damages it, second destroys the last city HP
    const hit3 = damageCityAt(world, { x: dtCfg.x, y: 12, z: dtCfg.z }, 1);
    expect(hit3?.id).toBe('downtown');
    expect(world.cityDistricts.find((d) => d.id === 'downtown')!.hp).toBe(1);
    expect(cityHealth(world)).toBe(1);

    const hit4 = damageCityAt(world, { x: dtCfg.x, y: 12, z: dtCfg.z }, 1);
    expect(hit4?.id).toBe('downtown');
    expect(cityHealth(world)).toBe(0);
    expect(world.cityHits).toBe(CONFIG.city.maxHealth);
  });

  it('provides instanced high-detail and low-detail LOD city views with fewer instances at low LOD', () => {
    const terrain = generateTerrain(CONFIG.terrain, CONFIG.city, CONFIG.terrain.seed);
    const world = createWorld(terrain);
    const view = new CityView();

    view.sync(world.cityDistricts, 400); // close zoom -> high LOD
    expect(view.highInstanceCount).toBeGreaterThan(80);
    expect(view.lowInstanceCount).toBeGreaterThan(10);
    expect(view.lowInstanceCount).toBeLessThan(view.highInstanceCount * 0.45);

    view.sync(world.cityDistricts, CONFIG.lod.hideSmallPropsDist + 200); // far zoom -> low LOD
    view.dispose();
  });
});
