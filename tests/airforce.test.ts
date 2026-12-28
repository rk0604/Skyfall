import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { evaluateAwacsTracking } from '../src/sim/airforce';
import { hasLineOfSight } from '../src/sim/los';
import { generateTerrain } from '../src/sim/terrain';
import { vec3 } from '../src/sim/vec3';
import {
  buyAirUnit,
  commandAirUnitPatrol,
  commandAirUnitTarget,
  createWorld,
  damageAirUnit,
  damageRunway,
  evaluateRadarTracking,
  placeUnit,
  startWave,
  stepWorld,
} from '../src/sim/world';

describe('Milestone 9E — Buyable Rafales, AWACS LOS, Rearm & Runway Grounding', () => {
  it('buys a Rafale, launches to engage a tracked missile, RTBs when Winchester, and rearms/refuels back to full', () => {
    const terrain = generateTerrain(CONFIG.terrain, CONFIG.city, CONFIG.terrain.seed);
    const world = createWorld(terrain);
    const startBudget = world.budget;

    const bought = buyAirUnit(world, 'rafale');
    expect(bought.ok).toBe(true);
    expect(world.budget).toBe(startBudget - CONFIG.airforce.rafale.cost);
    const jet = bought.unit!;
    expect(jet.phase).toBe('parked');
    expect(jet.ammo).toBe(CONFIG.airforce.rafale.ammo);

    // Place a search radar so incoming missiles get tracked
    placeUnit(world, 'radar', 2000, 2600, 'search');
    startWave(world, { seed: CONFIG.missiles.spawnSeed });

    // Order Rafale to patrol ahead of the city -> takes off immediately
    const cmd = commandAirUnitPatrol(world, jet.id, 2000, 2600);
    expect(cmd.ok).toBe(true);
    expect(jet.phase).toBe('takeoff');

    // Advance until airborne in transit/patrol
    for (let i = 0; i < 60 * 6; i++) {
      stepWorld(world, 1 / 60);
      if (jet.phase === 'transit' || jet.phase === 'patrol' || jet.phase === 'engaging') break;
    }
    expect(['transit', 'patrol', 'engaging']).toContain(jet.phase);
    // Fly for 1 second in transit to burn fuel
    for (let i = 0; i < 60; i++) stepWorld(world, 1 / 60);
    expect(jet.fuelSec).toBeLessThan(jet.maxFuelSec);

    // Simulate Winchester (0 missiles) -> jet transitions to RTB, lands, rearms & refuels back to full!
    jet.ammo = 0;
    jet.patrolCenter = null; // park after rearm so we can inspect parked full state
    for (let i = 0; i < 60 * 35; i++) {
      stepWorld(world, 1 / 60);
      if (jet.phase === 'rearming') break;
    }
    expect(jet.phase).toBe('rearming');

    // Wait out rearm timer
    for (let i = 0; i < 60 * (CONFIG.airforce.rafale.rearmTimeSec + 1); i++) {
      stepWorld(world, 1 / 60);
      if (jet.phase === 'parked') break;
    }
    expect(jet.phase).toBe('parked');
    expect(jet.ammo).toBe(jet.maxAmmo);
    expect(jet.fuelSec).toBeCloseTo(jet.maxFuelSec, 2);
  });

  it('grounds parked Rafales and AWACS when the airport runway is damaged', () => {
    const terrain = generateTerrain(CONFIG.terrain, CONFIG.city, CONFIG.terrain.seed);
    const world = createWorld(terrain);

    const rafale = buyAirUnit(world, 'rafale').unit!;
    const awacs = buyAirUnit(world, 'awacs').unit!;
    startWave(world, { seed: CONFIG.missiles.spawnSeed });

    damageRunway(world);
    expect(world.airport.runwayDamaged).toBe(true);
    expect(rafale.phase).toBe('grounded');
    expect(awacs.phase).toBe('grounded');

    const res1 = commandAirUnitPatrol(world, rafale.id, 2000, 2200);
    const res2 = commandAirUnitPatrol(world, awacs.id, 2000, 2600);
    expect(res1.ok).toBe(false);
    expect(res2.ok).toBe(false);
    expect(rafale.phase).toBe('grounded');
    expect(awacs.phase).toBe('grounded');
  });

  it('uses hasLineOfSight() for airborne AWACS to see over terrain and immediately loses coverage when AWACS is destroyed', () => {
    const terrain = generateTerrain(CONFIG.terrain, CONFIG.city, CONFIG.terrain.seed);
    const world = createWorld(terrain);
    const awacs = buyAirUnit(world, 'awacs').unit!;
    startWave(world, { seed: CONFIG.missiles.spawnSeed });

    // Place AWACS airborne at 340 m altitude over the central valley
    awacs.phase = 'patrol';
    awacs.pos = vec3(1400, CONFIG.airforce.awacs.cruiseAlt, 2200);
    awacs.prevPos = vec3(1400, CONFIG.airforce.awacs.cruiseAlt, 2200);

    // Low missile behind the western ridge, within AWACS 1380 m radar range
    const targetPos = vec3(900, 120, 1450);
    expect(hasLineOfSight(terrain, awacs.pos, targetPos)).toBe(true);
    expect(evaluateAwacsTracking(world.airUnits, terrain, targetPos).tracked).toBe(true);
    expect(evaluateRadarTracking(world, targetPos).tracked).toBe(true);

    // Destroy AWACS -> coverage is lost IMMEDIATELY!
    const killed = damageAirUnit(world, awacs.id, awacs.maxHp);
    expect(killed).toBe(true);
    expect(awacs.phase).toBe('destroyed');
    expect(evaluateAwacsTracking(world.airUnits, terrain, targetPos).tracked).toBe(false);
    expect(evaluateRadarTracking(world, targetPos).tracked).toBe(false);
  });

  it('never targets friendly Rafales or AWACS with player launchers or auto-fire', () => {
    const terrain = generateTerrain(CONFIG.terrain, CONFIG.city, CONFIG.terrain.seed);
    const world = createWorld(terrain);
    world.autoFire = true;

    placeUnit(world, 'radar', 1800, 2900, 'search');
    placeUnit(world, 'launcher', 1850, 2950, 'long');
    const rafale = buyAirUnit(world, 'rafale').unit!;
    const awacs = buyAirUnit(world, 'awacs').unit!;
    startWave(world, { seed: CONFIG.missiles.spawnSeed });

    // Put both friendly aircraft airborne right over the launcher, and clear all enemy missiles
    rafale.phase = 'patrol';
    rafale.pos = vec3(1850, 195, 2900);
    awacs.phase = 'patrol';
    awacs.pos = vec3(1850, 340, 2900);
    world.missiles = [];

    for (let i = 0; i < 120; i++) {
      stepWorld(world, 1 / 60);
    }
    expect(world.interceptorsFired).toBe(0);
    expect(rafale.phase).not.toBe('destroyed');
    expect(awacs.phase).not.toBe('destroyed');

    // Also confirm commandAirUnitTarget rejects non-existent/friendly IDs
    const badCmd = commandAirUnitTarget(world, rafale.id, awacs.id);
    expect(badCmd.ok).toBe(false);
  });
});
