import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { generateTerrain } from '../src/sim/terrain';
import {
  cityHealth,
  createWorld,
  placeUnit,
  resetToSetup,
  startWave,
  stepWorld,
  totalAmmoRemaining,
} from '../src/sim/world';

describe('game flow, win/lose, and auto-fire', () => {
  it('survives 3 hits and loses on the 4th hit', () => {
    const terrain = generateTerrain();
    const world = createWorld(terrain);
    startWave(world);

    const dt = CONFIG.sim.fixedDt;
    let sawThreeHitsStillAlive = false;

    for (let i = 0; i < 60 * 40 && world.phase === 'wave'; i++) {
      stepWorld(world, dt);
      if (world.cityHits === 3 && world.phase === 'wave') {
        sawThreeHitsStillAlive = true;
        expect(cityHealth(world)).toBe(1);
      }
    }

    expect(sawThreeHitsStillAlive).toBe(true);
    expect(world.cityHits).toBe(4);
    expect(cityHealth(world)).toBe(0);
    expect(world.phase).toBe('lost');
  });

  it('auto-fire defends the city and wins the wave without wasting double shots', () => {
    const terrain = generateTerrain();
    const world = createWorld(terrain);

    // Place 1 central radar + 2 launchers covering the city approaches ($275 <= $350).
    expect(placeUnit(world, 'radar', 96, 128)).not.toBeNull();
    expect(placeUnit(world, 'launcher', 84, 146)).not.toBeNull();
    expect(placeUnit(world, 'launcher', 108, 146)).not.toBeNull();

    world.autoFire = true;
    startWave(world);

    const dt = CONFIG.sim.fixedDt;
    for (let i = 0; i < 60 * 45 && world.phase === 'wave'; i++) {
      stepWorld(world, dt);
    }

    expect(world.phase).toBe('won');
    expect(world.cityHits).toBeLessThan(CONFIG.city.maxHealth);
    expect(world.interceptorsFired).toBeGreaterThanOrEqual(3);
    // 2 launchers = 8 ammo; auto-fire shouldn't burn all 8 on a single missile.
    expect(world.interceptorsFired).toBeLessThanOrEqual(8);
  });

  it('replays cleanly keeping layout and resets cleanly to setup', () => {
    const terrain = generateTerrain();
    const world = createWorld(terrain);

    placeUnit(world, 'radar', 96, 128);
    placeUnit(world, 'launcher', 96, 146);
    world.autoFire = true;
    startWave(world);

    for (let i = 0; i < 60 * 30 && world.phase === 'wave'; i++) {
      stepWorld(world, CONFIG.sim.fixedDt);
    }

    // Replay keeps placed units and refills ammo.
    startWave(world);
    expect(world.phase).toBe('wave');
    expect(world.cityHits).toBe(0);
    expect(totalAmmoRemaining(world)).toBe(CONFIG.launcher.ammoPerLauncher);
    expect(world.units.length).toBe(2);

    // Full reset clears units and restores budget.
    resetToSetup(world);
    expect(world.phase).toBe('setup');
    expect(world.units.length).toBe(0);
    expect(world.budget).toBe(CONFIG.economy.startingBudget);
  });
});
