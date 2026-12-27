import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { createWave, sampleRoute } from '../src/sim/missiles';
import { generateTerrain, heightAt } from '../src/sim/terrain';
import { createWorld, isWaveComplete, stepWorld } from '../src/sim/world';

describe('missiles', () => {
  it('spawns the configured number of missiles deterministically', () => {
    const a = createWave();
    const b = createWave();
    expect(a.length).toBe(CONFIG.missiles.count);
    expect(a.map((m) => m.routeIndex)).toEqual(b.map((m) => m.routeIndex));
    expect(a.map((m) => m.spawnTime)).toEqual(b.map((m) => m.spawnTime));
  });

  it('flies below ridge peaks so mountains can hide them', () => {
    expect(CONFIG.missiles.flightAltitude).toBeLessThan(CONFIG.terrain.ridge.minPeak);
  });

  it('keeps all missile routes clear of terrain along their flight path', () => {
    const terrain = generateTerrain();
    const wave = createWave();
    const clearance = 1.0;

    for (const m of wave) {
      for (let d = 0; d <= m.route.totalLength; d += 0.5) {
        const { pos } = sampleRoute(m.route, d);
        // Ignore positions outside the map (spawn approach) or right over the city plateau.
        if (pos.x < 0 || pos.x >= terrain.width || pos.z < 0 || pos.z >= terrain.depth) continue;
        const dCity = Math.hypot(pos.x - CONFIG.city.x, pos.z - CONFIG.city.z);
        if (dCity < CONFIG.city.hitRadius) continue;

        const ground = heightAt(terrain, pos.x, pos.z);
        expect(
          pos.y,
          `Route ${m.routeIndex} clipped terrain at (${pos.x.toFixed(1)}, ${pos.z.toFixed(1)}): missile y=${pos.y.toFixed(1)}, ground=${ground}`,
        ).toBeGreaterThanOrEqual(ground + clearance);
      }
    }
  });

  it('advances on a fixed timestep until all missiles impact the city', () => {
    const terrain = generateTerrain();
    const world = createWorld(terrain);
    const dt = CONFIG.sim.fixedDt;

    // Paused world should not advance.
    world.paused = true;
    stepWorld(world, dt);
    expect(world.time).toBe(0);

    world.paused = false;
    let steps = 0;
    while (!isWaveComplete(world) && steps < 60 * 60) {
      stepWorld(world, dt);
      steps++;
    }

    expect(isWaveComplete(world)).toBe(true);
    expect(world.cityHits).toBe(CONFIG.missiles.count);
  });
});
