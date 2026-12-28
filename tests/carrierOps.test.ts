import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { canCarrierOperate } from '../src/sim/naval';
import { generateTerrain } from '../src/sim/terrain';
import {
  buyFriendlyShip,
  createWorld,
  damageNavalShip,
  setEnemyShipCount,
  startWave,
  stepWorld,
} from '../src/sim/world';

describe('Milestone 10C — Aircraft Carriers (4 Rafales / 4 Su-57s, Deck Sortie/Return/Rearm & Airport Divert)', () => {
  it('embarks 4 Rafales on friendly carrier and 4 Su-57s on enemy carrier, launches, attacks, returns, and rearms', () => {
    const terrain = generateTerrain(CONFIG.terrain, CONFIG.city, CONFIG.terrain.seed);
    const world = createWorld(terrain);
    world.budget = 5000;

    const friendlyCv = buyFriendlyShip(world, 'carrier').ship!;
    setEnemyShipCount(world, 'small', 1);
    setEnemyShipCount(world, 'medium', 0);
    setEnemyShipCount(world, 'large', 0);
    setEnemyShipCount(world, 'carrier', 1);

    startWave(world, { seed: CONFIG.missiles.spawnSeed });
    world.missiles = [];
    friendlyCv.hp = 50; // keep carrier operational for full sortie -> recovery -> rearm cycle
    const enemyCv = world.navalShips.find((s) => s.side === 'enemy' && s.shipClass === 'carrier')!;

    const fWing = world.carrierAircraft.filter((a) => a.carrierId === friendlyCv.id);
    const eWing = world.carrierAircraft.filter((a) => a.carrierId === enemyCv.id);
    expect(fWing.length).toBe(4);
    expect(eWing.length).toBe(4);
    expect(fWing.every((a) => a.kind === 'rafale')).toBe(true);
    expect(eWing.every((a) => a.kind === 'su57')).toBe(true);

    // Step 16 seconds -> staggered deck launches put aircraft into sortie burning fuel & engaging
    for (let i = 0; i < 60 * 16; i++) stepWorld(world, 1 / 60);
    expect(fWing.some((a) => a.phase === 'sortie' || a.phase === 'rtb')).toBe(true);
    expect(eWing.some((a) => a.phase === 'sortie' || a.phase === 'rtb')).toBe(true);

    // Force first friendly Rafale to Winchester (0 ammo) -> RTB -> land on carrier -> rearm back to full!
    const jet = fWing.find((a) => a.phase === 'sortie')!;
    jet.ammo = 0;
    jet.fuelSec = 40;
    let sawRearm = false;
    for (let i = 0; i < 60 * 35; i++) {
      stepWorld(world, 1 / 60);
      if (jet.phase === 'rearming') sawRearm = true;
      if (sawRearm && jet.phase === 'hangered') break;
    }
    expect(sawRearm).toBe(true);
    expect(jet.ammo).toBe(jet.maxAmmo);
    expect(jet.fuelSec).toBeCloseTo(jet.maxFuelSec, 2);
  });

  it('blocks launch/recovery when carrier is badly damaged or sunk, and diverts airborne friendly Rafales to the friendly airport', () => {
    const terrain = generateTerrain(CONFIG.terrain, CONFIG.city, CONFIG.terrain.seed);
    const world = createWorld(terrain);
    world.budget = 5000;

    const cv = buyFriendlyShip(world, 'carrier').ship!;
    setEnemyShipCount(world, 'small', 1);
    setEnemyShipCount(world, 'medium', 0);
    setEnemyShipCount(world, 'large', 0);
    setEnemyShipCount(world, 'carrier', 0);

    startWave(world, { seed: CONFIG.missiles.spawnSeed });
    world.missiles = [];
    const wing = world.carrierAircraft.filter((a) => a.carrierId === cv.id);

    // Let 1 Rafale launch into sortie while 3 remain hangered
    for (let i = 0; i < 60 * 2.5; i++) stepWorld(world, 1 / 60);
    const airborne = wing.find((a) => a.phase === 'sortie')!;
    expect(airborne).toBeDefined();

    // Badly damage carrier down to damagedOpsThreshold (4 HP) -> carrier can no longer launch or recover!
    damageNavalShip(world, cv.id, cv.hp - CONFIG.naval.ships.carrier.damagedOpsThreshold);
    expect(canCarrierOperate(cv)).toBe(false);

    // Trigger RTB on the airborne Rafale -> it diverts to the undamaged friendly airport and lands safely!
    airborne.ammo = 0;
    for (let i = 0; i < 60 * 30; i++) {
      stepWorld(world, 1 / 60);
      if (airborne.phase === 'diverted') break;
    }
    expect(airborne.divertedToAirport).toBe(true);
    expect(airborne.phase).toBe('diverted');

    // Remaining hangered aircraft on the damaged carrier stayed grounded and never launched!
    const hangeredCount = wing.filter((a) => a.phase === 'hangered').length;
    expect(hangeredCount).toBe(3);
  });
});
