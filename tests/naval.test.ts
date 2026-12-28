import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import {
  buildWaterNavGrid,
  findWaterPath,
  isNavigableWater,
} from '../src/sim/naval';
import { generateTerrain } from '../src/sim/terrain';
import {
  buyFriendlyShip,
  commandShipMove,
  createWorld,
  damageNavalShip,
  setEnemyShipCount,
  startWave,
  stepWorld,
} from '../src/sim/world';

describe('Milestone 10A — Naval Fleets, Water-Only Pathfinding, Avoidance & Sinking', () => {
  it('pathfinds strictly over navigable sea water, routes offshore, and rejects land destinations', () => {
    const terrain = generateTerrain(CONFIG.terrain, CONFIG.city, CONFIG.terrain.seed);
    const nav = buildWaterNavGrid(terrain);

    // Extended offshore sea [4000, 5600] is navigable water
    expect(isNavigableWater(nav, 4400, 3000)).toBe(true);
    expect(isNavigableWater(nav, 5200, 800)).toBe(true);
    // Inland city / mountains are strictly NOT navigable water
    expect(isNavigableWater(nav, CONFIG.city.x, CONFIG.city.z)).toBe(false);
    expect(isNavigableWater(nav, 800, 1200)).toBe(false);

    // Path from southern offshore sea to northern offshore sea stays 100% on walkable water cells
    const path = findWaterPath(nav, 4100, 3400, 4800, 600);
    expect(path).not.toBeNull();
    expect(path!.length).toBeGreaterThan(2);
    for (const wp of path!) {
      expect(isNavigableWater(nav, wp.x, wp.z)).toBe(true);
    }

    // Deep inland destination is rejected cleanly
    const landPath = findWaterPath(nav, 4100, 3400, CONFIG.city.x, CONFIG.city.z);
    expect(landPath).toBeNull();
  });

  it('allows buying friendly ships within caps/budget, configures enemy fleet counts, and separates nearby ships', () => {
    const terrain = generateTerrain(CONFIG.terrain, CONFIG.city, CONFIG.terrain.seed);
    const world = createWorld(terrain);
    world.budget = 5000;

    const d1 = buyFriendlyShip(world, 'small');
    const d2 = buyFriendlyShip(world, 'medium');
    const cv = buyFriendlyShip(world, 'carrier');
    expect(d1.ok && d2.ok && cv.ok).toBe(true);
    // Carrier cap is 1 per side
    expect(buyFriendlyShip(world, 'carrier').ok).toBe(false);

    // Configure enemy fleet counts per type in Setup
    setEnemyShipCount(world, 'small', 2);
    setEnemyShipCount(world, 'medium', 1);
    setEnemyShipCount(world, 'large', 1);
    setEnemyShipCount(world, 'carrier', 1);

    startWave(world, { seed: CONFIG.missiles.spawnSeed });
    const enemies = world.navalShips.filter((s) => s.side === 'enemy');
    expect(enemies.length).toBe(5);
    expect(enemies.filter((s) => s.shipClass === 'carrier').length).toBe(1);

    // Order both friendly destroyers to the exact same water coordinate -> separation keeps them from overlapping
    const targetX = 4600;
    const targetZ = 2400;
    expect(commandShipMove(world, d1.ship!.id, targetX, targetZ).ok).toBe(true);
    expect(commandShipMove(world, d2.ship!.id, targetX, targetZ).ok).toBe(true);
    // Move them close to test separation directly
    d1.ship!.pos.x = 4600;
    d1.ship!.pos.z = 2400;
    d2.ship!.pos.x = 4630;
    d2.ship!.pos.z = 2400;
    for (let i = 0; i < 180; i++) stepWorld(world, 1 / 60);
    const sepDist = Math.hypot(d1.ship!.pos.x - d2.ship!.pos.x, d1.ship!.pos.z - d2.ship!.pos.z);
    expect(sepDist).toBeGreaterThan(80);
  });

  it('tracks ship health, transitions to sinking at 0 HP, and finishes sunk cleanly', () => {
    const terrain = generateTerrain(CONFIG.terrain, CONFIG.city, CONFIG.terrain.seed);
    const world = createWorld(terrain);
    world.budget = 5000;
    const bought = buyFriendlyShip(world, 'large');
    expect(bought.ok).toBe(true);
    const ship = bought.ship!;
    startWave(world, { seed: CONFIG.missiles.spawnSeed });

    // Partial damage keeps ship active
    damageNavalShip(world, ship.id, 2);
    expect(ship.status).toBe('active');
    expect(ship.hp).toBe(ship.maxHp - 2);

    // Lethal damage starts sinking animation
    damageNavalShip(world, ship.id, ship.hp);
    expect(ship.status).toBe('sinking');
    expect(world.friendlyShipsLost).toBe(1);

    // Step past sinkingDurationSec -> ship finishes sunk below waterline
    for (let i = 0; i < Math.ceil((CONFIG.naval.sinkingDurationSec + 0.5) * 60); i++) {
      stepWorld(world, 1 / 60);
    }
    expect(ship.status).toBe('sunk');
    expect(ship.pos.y).toBeLessThan(CONFIG.terrain.seaLevel - 30);
  });
});
