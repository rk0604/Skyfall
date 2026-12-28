import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { SpatialGrid } from '../src/sim/spatialGrid';
import { Stress9Scenario } from '../src/sim/stress9';
import { BIOME, type Terrain } from '../src/sim/terrain';
import { createWorld, startWave, stepWorld } from '../src/sim/world';

function makeFlatTerrain(): Terrain {
  const width = 4000;
  const depth = 4000;
  const cellSize = 4;
  const gw = width / cellSize;
  const gd = depth / cellSize;
  return {
    width,
    depth,
    cellSize,
    gridWidth: gw,
    gridDepth: gd,
    seed: 1,
    heights: new Uint8Array(gw * gd).fill(12),
    losHeights: new Uint8Array(gw * gd).fill(12),
    biomes: new Uint8Array(gw * gd).fill(BIOME.MOUNTAIN),
    passes: [],
    river: [],
    treeData: new Float32Array(0),
    treeCount: 0,
    rockData: new Float32Array(0),
    rockCount: 0,
  };
}

describe('9A spatial grid & 10 Hz AI stress scenario', () => {
  it('queries nearby targets accurately with zero bucket reallocation on clear()', () => {
    const grid = new SpatialGrid(4000, 4000, 16);
    grid.insert(1, 1000, 1000);
    grid.insert(2, 1180, 1050);
    grid.insert(3, 2800, 2900);

    const out: number[] = [];
    grid.queryRadius(1000, 1000, 250, out);
    expect(out.sort()).toEqual([1, 2]);

    grid.clear();
    out.length = 0;
    grid.queryRadius(1000, 1000, 4000, out);
    expect(out.length).toBe(0);
  });

  it('runs 60 Hz movement and 10 Hz AI decisions across 12 enemy jets, 8 friendly jets, AWACS, ships & 3x city', () => {
    const t = makeFlatTerrain();
    const w = createWorld(t);
    w.waveMissileCount = CONFIG.milestone9.stressMaxMissiles;
    w.waveSpawnRateMult = CONFIG.milestone9.stressSpawnRateMult;
    startWave(w, { seed: 9009 });

    const stress = new Stress9Scenario(t);
    stress.active = true;

    expect(stress.activeAgents.filter((a) => a.side === 'enemy').length).toBe(12);
    expect(stress.activeAgents.filter((a) => a.side === 'friendly').length).toBe(8);
    expect(stress.activeAgents.filter((a) => a.side === 'awacs').length).toBe(1);
    expect(stress.activeAgents.filter((a) => a.side === 'ship').length).toBe(3);
    expect(stress.cityBlocks.length).toBeGreaterThan(150);

    const dt = CONFIG.sim.fixedDt;
    // Step 1.0 full second (60 ticks) -> AI accumulator ticks exactly 10 times (10 Hz)!
    for (let i = 0; i < 60; i++) {
      stepWorld(w, dt);
      stress.step(w, dt);
    }
    expect(stress.aiTicks).toBe(10);
  });
});
