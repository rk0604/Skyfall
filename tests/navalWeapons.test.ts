import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { generateTerrain } from '../src/sim/terrain';
import {
  buyFriendlyShip,
  createWorld,
  damagePortCrane,
  fireInterceptor,
  placeUnit,
  setEnemyShipCount,
  startWave,
  stepWorld,
} from '../src/sim/world';

describe('Milestone 10B — Destroyer Guns, 4-Missile Limit, Port Rearming & Enemy Cruise Interception', () => {
  it('limits Small & Medium Destroyers to guns only, rotates turrets, and fires visible shells that sink enemy ships', () => {
    const terrain = generateTerrain(CONFIG.terrain, CONFIG.city, CONFIG.terrain.seed);
    const world = createWorld(terrain);
    world.budget = 5000;

    const med = buyFriendlyShip(world, 'medium').ship!;
    expect(med.maxCruiseMissiles).toBe(0);
    setEnemyShipCount(world, 'small', 1);
    setEnemyShipCount(world, 'medium', 0);
    setEnemyShipCount(world, 'large', 0);
    setEnemyShipCount(world, 'carrier', 0);

    startWave(world, { seed: CONFIG.missiles.spawnSeed });
    world.missiles = []; // isolate naval duel
    const enemy = world.navalShips.find((s) => s.side === 'enemy')!;

    // Position ships within medium destroyer gun range (760 m), off to starboard so turret must rotate
    med.pos.x = 4500;
    med.pos.z = 2600;
    med.headingRad = Math.PI; // facing North
    enemy.pos.x = 4850;
    enemy.pos.z = 2350;
    enemy.waypoints = [];

    let sawShell = false;
    let sawTurretTurn = false;
    for (let i = 0; i < 60 * 18; i++) {
      stepWorld(world, 1 / 60);
      if (world.navalShells.some((s) => s.active && s.sourceShipId === med.id)) sawShell = true;
      if (Math.abs(med.turretYawDeg) > 10) sawTurretTurn = true;
      if (enemy.status === 'sinking' || enemy.status === 'sunk') break;
    }

    expect(sawShell).toBe(true);
    expect(sawTurretTurn).toBe(true);
    expect(world.friendlyNavalMissiles.length).toBe(0); // guns only!
    expect(enemy.status === 'sinking' || enemy.status === 'sunk').toBe(true);
  });

  it('enforces the Large Destroyer 4-cruise-missile limit and rearms at the Coastal Port only when cranes work', () => {
    const terrain = generateTerrain(CONFIG.terrain, CONFIG.city, CONFIG.terrain.seed);
    const world = createWorld(terrain);
    world.budget = 5000;

    const large = buyFriendlyShip(world, 'large').ship!;
    expect(large.cruiseMissiles).toBe(4);
    expect(large.maxCruiseMissiles).toBe(4);

    setEnemyShipCount(world, 'small', 0);
    setEnemyShipCount(world, 'medium', 0);
    setEnemyShipCount(world, 'large', 0);
    setEnemyShipCount(world, 'carrier', 1); // high-HP target so all 4 missiles get fired

    startWave(world, { seed: CONFIG.missiles.spawnSeed });
    world.missiles = [];
    const enemyCv = world.navalShips.find((s) => s.side === 'enemy')!;
    enemyCv.hp = 50; // keep alive while all 4 missiles launch
    large.hp = 50; // isolate 4-missile firing from enemy carrier Su-57 counterfire
    large.pos.x = 4500;
    large.pos.z = 2600;
    enemyCv.pos.x = 4500;
    enemyCv.pos.z = 1350; // 1250 m away (outside gun range 880 m, inside cruise range 1750 m)
    enemyCv.waypoints = [];

    let firedTotal = 0;
    for (let i = 0; i < 60 * 30; i++) {
      const before = world.friendlyNavalMissiles.length;
      stepWorld(world, 1 / 60);
      if (world.friendlyNavalMissiles.length > before) {
        firedTotal += world.friendlyNavalMissiles.length - before;
      }
    }
    expect(firedTotal).toBe(4);
    expect(large.cruiseMissiles).toBe(0);

    // Move Large DD right next to the Coastal Port -> rearms back to 4/4 after portRearmTimeSec!
    large.pos.x = CONFIG.port.quayX + 120;
    large.pos.z = CONFIG.port.z;
    for (let i = 0; i < Math.ceil((CONFIG.naval.portRearmTimeSec + 0.5) * 60); i++) {
      stepWorld(world, 1 / 60);
    }
    expect(large.cruiseMissiles).toBe(4);

    // If all port cranes are destroyed, an empty Large DD cannot rearm!
    large.cruiseMissiles = 0;
    for (const c of world.port.cranes) damagePortCrane(world, c.id, c.maxHp);
    for (let i = 0; i < Math.ceil((CONFIG.naval.portRearmTimeSec + 1) * 60); i++) {
      stepWorld(world, 1 / 60);
    }
    expect(large.cruiseMissiles).toBe(0);
  });

  it('spawns enemy Large Destroyer cruise missiles into world.missiles so existing radars and SAMs detect & intercept them', () => {
    const terrain = generateTerrain(CONFIG.terrain, CONFIG.city, CONFIG.terrain.seed);
    const world = createWorld(terrain);
    world.budget = 5000;

    // Place coastal Search radar and Long-range SAM near the eastern valley
    placeUnit(world, 'radar', 2850, 2900, 'search');
    placeUnit(world, 'launcher', 2800, 2950, 'long');
    setEnemyShipCount(world, 'small', 0);
    setEnemyShipCount(world, 'medium', 0);
    setEnemyShipCount(world, 'large', 1);
    setEnemyShipCount(world, 'carrier', 0);

    startWave(world, { seed: CONFIG.missiles.spawnSeed });
    world.missiles = []; // clear regular wave missiles so only the enemy destroyer's cruise missile exists
    const enemyLarge = world.navalShips.find((s) => s.side === 'enemy')!;
    enemyLarge.pos.x = 3750;
    enemyLarge.pos.z = 2700;
    enemyLarge.waypoints = [];

    let launchedId: number | null = null;
    let detected = false;
    let firedSam = false;
    for (let i = 0; i < 60 * 14; i++) {
      stepWorld(world, 1 / 60);
      if (launchedId === null && world.missiles.length > 0) {
        launchedId = world.missiles[0].id;
      }
      if (launchedId !== null) {
        const m = world.missiles.find((x) => x.id === launchedId)!;
        if (m.tracked) detected = true;
        if (m.tracked && !firedSam) {
          const res = fireInterceptor(world, m.id, 'long');
          if (res.ok) firedSam = true;
        }
        if (m.status === 'destroyed') break;
      }
    }

    expect(launchedId).not.toBeNull();
    expect(detected).toBe(true);
    expect(firedSam).toBe(true);
  });
});
