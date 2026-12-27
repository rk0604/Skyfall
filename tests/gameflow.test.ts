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

    // Place radars across mountain/jungle/coast + layered launchers within $1,600 budget.
    expect(placeUnit(world, 'radar', 88, 198, 'search')).not.toBeNull();
    expect(placeUnit(world, 'radar', 162, 158, 'mobile')).not.toBeNull();
    expect(placeUnit(world, 'radar', 194, 198, 'fire-control', 0.35)).not.toBeNull();
    expect(placeUnit(world, 'launcher', 110, 224, 'short')).not.toBeNull();
    expect(placeUnit(world, 'launcher', 178, 224, 'short')).not.toBeNull();
    expect(placeUnit(world, 'launcher', 124, 214, 'long')).not.toBeNull();
    expect(placeUnit(world, 'launcher', 166, 214, 'long')).not.toBeNull();
    expect(placeUnit(world, 'launcher', 144, 206, 'high')).not.toBeNull();

    world.autoFire = true;
    startWave(world);

    const dt = CONFIG.sim.fixedDt;
    for (let i = 0; i < 60 * 55 && world.phase === 'wave'; i++) {
      stepWorld(world, dt);
    }

    expect(world.phase).toBe('won');
    expect(world.cityHits).toBeLessThan(CONFIG.city.maxHealth);
    expect(world.interceptorsFired).toBeGreaterThanOrEqual(4);
    expect(world.interceptorsFired).toBeLessThanOrEqual(21);
  });

  it('replays cleanly keeping layout and resets cleanly to setup', () => {
    const terrain = generateTerrain();
    const world = createWorld(terrain);

    placeUnit(world, 'radar', 150, 204, 'search');
    placeUnit(world, 'launcher', 136, 218, 'long');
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
