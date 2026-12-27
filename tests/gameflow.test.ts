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

    for (let i = 0; i < 60 * 60 && world.phase === 'wave'; i++) {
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

    // Place radars across mountain/jungle/coast + layered launchers within $3,200 budget.
    expect(placeUnit(world, 'radar', 306, 686, 'search')).not.toBeNull();
    expect(placeUnit(world, 'radar', 562, 548, 'mobile')).not.toBeNull();
    expect(placeUnit(world, 'radar', 674, 686, 'fire-control', 0.35)).not.toBeNull();
    expect(placeUnit(world, 'launcher', 382, 778, 'short')).not.toBeNull();
    expect(placeUnit(world, 'launcher', 618, 778, 'short')).not.toBeNull();
    expect(placeUnit(world, 'launcher', 430, 742, 'long')).not.toBeNull();
    expect(placeUnit(world, 'launcher', 576, 742, 'long')).not.toBeNull();
    expect(placeUnit(world, 'launcher', 500, 714, 'high')).not.toBeNull();

    world.autoFire = true;
    startWave(world);

    const dt = CONFIG.sim.fixedDt;
    for (let i = 0; i < 60 * 75 && world.phase === 'wave'; i++) {
      stepWorld(world, dt);
    }

    expect(world.phase).toBe('won');
    expect(world.cityHits).toBeLessThan(CONFIG.city.maxHealth);
    expect(world.interceptorsFired).toBeGreaterThanOrEqual(4);
    expect(world.interceptorsFired).toBeLessThanOrEqual(22);
  });

  it('replays cleanly keeping layout and resets cleanly to setup', () => {
    const terrain = generateTerrain();
    const world = createWorld(terrain);

    placeUnit(world, 'radar', 520, 708, 'search');
    placeUnit(world, 'launcher', 472, 756, 'long');
    world.autoFire = true;
    startWave(world);

    for (let i = 0; i < 60 * 35 && world.phase === 'wave'; i++) {
      stepWorld(world, CONFIG.sim.fixedDt);
    }

    startWave(world);
    expect(world.phase).toBe('wave');
    expect(world.cityHits).toBe(0);
    expect(totalAmmoRemaining(world)).toBe(CONFIG.launcher.ammoPerLauncher);
    expect(world.units.length).toBe(2);

    resetToSetup(world);
    expect(world.phase).toBe('setup');
    expect(world.units.length).toBe(0);
    expect(world.budget).toBe(CONFIG.economy.startingBudget);
  });
});
