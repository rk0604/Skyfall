import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { createWave, sampleRoute } from '../src/sim/missiles';
import { generateTerrain, heightAt, losHeightAtCell } from '../src/sim/terrain';
import {
  canPlaceUnit,
  createWorld,
  placeUnit,
  startWave,
  stepWorld,
  undoLastUnit,
} from '../src/sim/world';

describe('missiles', () => {
  it('spawns the configured number of missiles deterministically with varied speeds and heights', () => {
    const terrain = generateTerrain();
    const a = createWave(terrain);
    const b = createWave(terrain);
    expect(a.length).toBe(CONFIG.missiles.count);
    expect(a.map((m) => m.routeIndex)).toEqual(b.map((m) => m.routeIndex));
    expect(a.map((m) => m.spawnTime)).toEqual(b.map((m) => m.spawnTime));

    // Verify varied speeds across the wave.
    const speeds = new Set(a.map((m) => m.speed));
    expect(speeds.size).toBeGreaterThan(2);

    // Verify vertical weaving (non-constant Y during cruise).
    for (const m of a) {
      const ys = m.route.points.slice(10, -20).map((p) => p.y);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      expect(maxY - minY).toBeGreaterThan(1.5);
    }
  });

  it('flies below ridge peaks so mountains can hide them', () => {
    expect(CONFIG.missiles.flightAltitude).toBeLessThan(CONFIG.terrain.ridge.minPeak);
  });

  it('keeps all missile routes clear of terrain AND jungle tree canopies along their flight path', () => {
    const terrain = generateTerrain();
    const wave = createWave(terrain);
    const clearance = 1.0;

    for (const m of wave) {
      for (let d = 0; d <= m.route.totalLength; d += 0.5) {
        const { pos } = sampleRoute(m.route, d);
        if (pos.x < 0 || pos.x >= terrain.width || pos.z < 0 || pos.z >= terrain.depth) continue;
        const dCity = Math.hypot(pos.x - CONFIG.city.x, pos.z - CONFIG.city.z);
        if (dCity < CONFIG.city.hitRadius) continue;

        const obsTop = Math.max(
          heightAt(terrain, pos.x, pos.z),
          losHeightAtCell(terrain, Math.floor(pos.x), Math.floor(pos.z)),
        );
        expect(
          pos.y,
          `Route ${m.routeIndex} clipped terrain/trees at (${pos.x.toFixed(1)}, ${pos.z.toFixed(1)}): missile y=${pos.y.toFixed(1)}, obstacleTop=${obsTop}`,
        ).toBeGreaterThanOrEqual(obsTop + clearance);
      }
    }
  });

  it('enforces budget placement during setup and locks placements once the wave starts', () => {
    const terrain = generateTerrain();
    const world = createWorld(terrain);

    // Cannot place on city plateau.
    expect(canPlaceUnit(world, 'radar', CONFIG.city.x, CONFIG.city.z).ok).toBe(false);

    const r1 = placeUnit(world, 'radar', 150, 204);
    expect(r1).not.toBeNull();
    expect(world.budget).toBe(CONFIG.economy.startingBudget - CONFIG.radar.cost);

    // Undo refunds budget.
    undoLastUnit(world);
    expect(world.budget).toBe(CONFIG.economy.startingBudget);
    expect(world.units.length).toBe(0);

    // Place again and start wave -> placements lock.
    placeUnit(world, 'radar', 150, 204);
    startWave(world);
    expect(canPlaceUnit(world, 'launcher', 132, 218).ok).toBe(false);
  });

  it('advances on a fixed timestep until the 4th city hit loses the wave', () => {
    const terrain = generateTerrain();
    const world = createWorld(terrain);
    const dt = CONFIG.sim.fixedDt;

    // Setup phase does not advance wave time.
    stepWorld(world, dt);
    expect(world.time).toBe(0);

    startWave(world);

    // Paused world should not advance.
    world.paused = true;
    stepWorld(world, dt);
    expect(world.time).toBe(0);

    world.paused = false;
    let steps = 0;
    while (world.phase === 'wave' && steps < 60 * 60) {
      stepWorld(world, dt);
      steps++;
    }

    expect(world.phase).toBe('lost');
    expect(world.cityHits).toBe(CONFIG.city.maxHealth);
  });
});
