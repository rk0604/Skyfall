import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import {
  canShipDetectTarget,
  createNavalShip,
  selectNavalTarget,
} from '../src/sim/naval';
import { generateTerrain } from '../src/sim/terrain';
import { vec3 } from '../src/sim/vec3';
import {
  buyFriendlyShip,
  commandShipTarget,
  createWorld,
  setEnemyShipCount,
  startWave,
  stepWorld,
} from '../src/sim/world';

describe('Milestone 10D — Naval LOS Detection, 4-Tier Priority, Friendly-Fire Protection & Large DD AA', () => {
  it('auto-detects ships over open ocean via shared hasLineOfSight and blocks through terrain/range', () => {
    const terrain = generateTerrain();
    const observer = createNavalShip(1, 'friendly', 'medium', 4400, 2200, Math.PI);

    // Clear open-sea target within radarRange (1350 m)
    const openSeaTarget = vec3(4400, CONFIG.terrain.seaLevel, 1400);
    expect(canShipDetectTarget(terrain, observer, openSeaTarget)).toBe(true);

    // Out-of-range open-sea target (> 1350 m)
    const farSeaTarget = vec3(4400, CONFIG.terrain.seaLevel, 400);
    expect(canShipDetectTarget(terrain, observer, farSeaTarget)).toBe(false);

    // Target hidden behind inland mountain ridge (blocked by terrain LOS)
    const mountainObserver = createNavalShip(2, 'friendly', 'large', 1600, 1200, Math.PI);
    const behindMountain = vec3(500, CONFIG.terrain.seaLevel, 1200);
    expect(canShipDetectTarget(terrain, mountainObserver, behindMountain)).toBe(false);
  });

  it('enforces strict 4-tier target priority: manual > carrier defender > self-defense > nearest', () => {
    const terrain = generateTerrain();
    const dd = createNavalShip(1, 'friendly', 'large', 4500, 2400, Math.PI);
    const carrier = createNavalShip(2, 'friendly', 'carrier', 4300, 2600, Math.PI);

    const eNearest = createNavalShip(10, 'enemy', 'small', 4500, 2000, 0); // 400 m
    const eSelfThreat = createNavalShip(11, 'enemy', 'medium', 4500, 1850, 0); // 550 m
    const eCarrierThreat = createNavalShip(12, 'enemy', 'medium', 4500, 1750, 0); // 650 m
    const eManual = createNavalShip(13, 'enemy', 'large', 4500, 1650, 0); // 750 m

    const all = [dd, carrier, eNearest, eSelfThreat, eCarrierThreat, eManual];
    const detected = new Set([10, 11, 12, 13]);
    for (const e of [eNearest, eSelfThreat, eCarrierThreat, eManual]) {
      e.detectedByFriendly = true;
    }

    // Tier 4: Nearest detected enemy when no threats or manual target
    expect(selectNavalTarget(dd, all, terrain, detected)?.id).toBe(eNearest.id);

    // Tier 3: Enemy attacking this ship overrides nearest
    dd.attackedByShipId = eSelfThreat.id;
    expect(selectNavalTarget(dd, all, terrain, detected)?.id).toBe(eSelfThreat.id);

    // Tier 2: Enemy attacking nearby friendly carrier overrides self-defense & nearest
    carrier.attackedByShipId = eCarrierThreat.id;
    expect(selectNavalTarget(dd, all, terrain, detected)?.id).toBe(eCarrierThreat.id);

    // Tier 1: Manual player target overrides carrier defender, self-defense, and nearest
    dd.manualTargetShipId = eManual.id;
    expect(selectNavalTarget(dd, all, terrain, detected)?.id).toBe(eManual.id);
  });

  it('strictly blocks friendly-fire targeting of friendly warships', () => {
    const terrain = generateTerrain();
    const world = createWorld(terrain);
    world.unlimitedBudget = true;

    const dd1 = buyFriendlyShip(world, 'large').ship!;
    const dd2 = buyFriendlyShip(world, 'medium').ship!;
    setEnemyShipCount(world, 'small', 1);
    setEnemyShipCount(world, 'medium', 0);
    setEnemyShipCount(world, 'large', 0);
    setEnemyShipCount(world, 'carrier', 0);

    startWave(world, { seed: 2026 });
    world.missiles = [];

    // Manual targeting of a friendly ship must be rejected
    const badCmd = commandShipTarget(world, dd1.id, dd2.id);
    expect(badCmd.ok).toBe(false);
    expect(dd1.manualTargetShipId).toBeNull();

    // Even if manualTargetShipId were forced to a friendly ID, selectNavalTarget refuses it
    dd1.manualTargetShipId = dd2.id;
    const chosen = selectNavalTarget(dd1, world.navalShips, world.terrain);
    expect(chosen?.id).not.toBe(dd2.id);
    if (chosen) expect(chosen.side).toBe('enemy');
  });

  it('enemy Large Destroyer fires AA SAMs at friendly carrier Rafales to counter the carrier', () => {
    const terrain = generateTerrain();
    const world = createWorld(terrain);
    world.unlimitedBudget = true;

    const cv = buyFriendlyShip(world, 'carrier').ship!;
    setEnemyShipCount(world, 'small', 0);
    setEnemyShipCount(world, 'medium', 0);
    setEnemyShipCount(world, 'large', 1);
    setEnemyShipCount(world, 'carrier', 0);

    startWave(world, { seed: 2026 });
    world.missiles = [];

    const enemyLarge = world.navalShips.find(
      (s) => s.side === 'enemy' && s.shipClass === 'large',
    )!;
    // Place enemy Large Destroyer within AA range of the friendly carrier air wing
    cv.pos.x = 4500;
    cv.pos.z = 2600;
    enemyLarge.pos.x = 4500;
    enemyLarge.pos.z = 1950;
    enemyLarge.hp = 40; // keep alive while engaging carrier Rafales
    cv.hp = 40;

    let aaFired = false;
    const dt = 1 / 60;
    for (let i = 0; i < 60 * 18; i++) {
      stepWorld(world, dt);
      if (world.navalAaMissiles.some((m) => m.side === 'enemy' && m.sourceShipId === enemyLarge.id)) {
        aaFired = true;
      }
    }

    const rafales = world.carrierAircraft.filter((a) => a.carrierId === cv.id);
    const destroyedCount = rafales.filter((a) => a.phase === 'destroyed').length;
    expect(aaFired).toBe(true);
    expect(destroyedCount).toBeGreaterThanOrEqual(1);
  });
});
