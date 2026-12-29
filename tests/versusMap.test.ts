import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { buildWaterNavGrid, findWaterPath } from '../src/sim/naval';
import { BIOME, biomeAt, heightAt } from '../src/sim/terrain';
import { buildChunkPayload, computeChunkSpecs } from '../src/sim/terrainMesher';
import { generateVersusTerrain } from '../src/sim/versus/versusTerrain';
import { createVersusWorld, initializeVersusBases } from '../src/sim/versus/versusWorld';

const SEEDS = [1337, 2026, 4242, 7777, 99123];

describe('Milestone 11B — Mirrored Versus Map', () => {
  it('generates exact bit-for-bit north/south symmetric maps across 5 seeds with contested river, mountains, and >= 2 passes', () => {
    for (const seed of SEEDS) {
      const map = generateVersusTerrain(seed);
      const t = map.terrain;
      const gw = t.gridWidth;
      const gd = t.gridDepth;

      expect(t.genMs ?? 0).toBeLessThan(2000);
      expect(map.passes.length).toBeGreaterThanOrEqual(CONFIG.versus.map.passCountMin);

      // Verify exact bit-for-bit north/south symmetry across every cell
      let diffCount = 0;
      for (let cz = 0; cz < gd / 2; cz++) {
        const sRow = cz * gw;
        const nRow = (gd - 1 - cz) * gw;
        for (let cx = 0; cx < gw; cx++) {
          if (
            t.heights[sRow + cx] !== t.heights[nRow + cx] ||
            t.biomes[sRow + cx] !== t.biomes[nRow + cx] ||
            t.losHeights[sRow + cx] !== t.losHeights[nRow + cx]
          ) {
            diffCount++;
          }
        }
      }
      expect(diffCount).toBe(0);

      // Contested middle must contain both central river and high mountain peaks (>= 55 m)
      let riverCells = 0;
      let maxMidPeak = 0;
      for (let cz = 405; cz < 595; cz++) {
        for (let cx = 50; cx < 880; cx++) {
          const idx = cz * gw + cx;
          if (t.biomes[idx] === BIOME.RIVER) riverCells++;
          if (t.biomes[idx] === BIOME.MOUNTAIN && t.heights[idx] > maxMidPeak) {
            maxMidPeak = t.heights[idx];
          }
        }
      }
      expect(riverCells).toBeGreaterThan(2000);
      expect(maxMidPeak).toBeGreaterThanOrEqual(55);

      // River mouth must reach eastern sea
      expect(biomeAt(t, 3700, 2000)).toBe(BIOME.SEA);

      // Verify every pass is clear of mountain walls from z = 1600..2400
      for (const pass of map.passes) {
        for (let z = 1600; z <= 2400; z += 40) {
          const b = biomeAt(t, pass.x, z);
          expect(b).not.toBe(BIOME.MOUNTAIN);
          const h = heightAt(t, pass.x, z);
          expect(h).toBeLessThanOrEqual(28);
        }
      }

      // Verify all 5 base sites on both sides are flat (max - min <= 1 m)
      for (const base of [map.southBase, map.northBase]) {
        const sites = [base.capital, base.airport, base.powerPlant, base.depot];
        for (const s of sites) {
          let minH = Infinity;
          let maxH = -Infinity;
          for (let dz = -40; dz <= 40; dz += 20) {
            for (let dx = -40; dx <= 40; dx += 20) {
              const h = heightAt(t, s.x + dx, s.z + dz);
              if (h < minH) minH = h;
              if (h > maxH) maxH = h;
            }
          }
          expect(maxH - minH).toBeLessThanOrEqual(1);
        }
      }

      // Verify open navigable sea access connects South Port offshore water to North Port offshore water
      const nav = buildWaterNavGrid(t);
      const seaPath = findWaterPath(
        nav,
        map.southBase.port.x + 260,
        map.southBase.port.z,
        map.northBase.port.x + 260,
        map.northBase.port.z,
      );
      expect(seaPath).not.toBeNull();
      expect(seaPath!.length).toBeGreaterThan(0);

      console.log(
        `VERSUS MAP seed=${seed}: gen=${(t.genMs ?? 0).toFixed(1)}ms, passes=${map.passes.length}, peak=${maxMidPeak}m, trees=${t.treeCount}, rocks=${t.rockCount}, seaWps=${seaPath!.length}`,
      );
    }
  });

  it('spawns all 10 mirrored base structures cleanly and meshes chunks without error', () => {
    const map = generateVersusTerrain(1337);
    const world = createVersusWorld(map.terrain, 1337);
    initializeVersusBases(world, map);

    expect(world.units.activeCount).toBe(10);
    expect(world.south.capitalUnitId).toBeGreaterThan(0);
    expect(world.north.capitalUnitId).toBeGreaterThan(0);

    const sCap = world.units.getById(world.south.capitalUnitId)!;
    const nCap = world.units.getById(world.north.capitalUnitId)!;
    expect(sCap.pos.x).toBe(nCap.pos.x);
    expect(sCap.pos.z + nCap.pos.z).toBe(map.terrain.depth);

    // Sample chunk meshing compatibility with existing 3-LOD greedy terrain mesher
    const specs = computeChunkSpecs(map.terrain.gridWidth, map.terrain.gridDepth);
    expect(specs.length).toBeGreaterThan(0);
    const payload = buildChunkPayload(
      map.terrain.heights,
      map.terrain.gridWidth,
      map.terrain.gridDepth,
      map.terrain.cellSize,
      specs[Math.floor(specs.length / 2)],
    );
    expect(payload.lods[0].indices.length).toBeGreaterThan(0);
  });
});
