import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import {
  activeShipCount,
  createPortState,
  damageCrane,
  spawnCargoShip,
  stepPort,
  workingCraneCount,
} from '../src/sim/port';
import { BIOME, biomeAt, generateTerrain, heightAt } from '../src/sim/terrain';
import {
  cityHealth,
  createWorld,
  damagePortCrane,
  damagePortShip,
  startWave,
  stepWorld,
} from '../src/sim/world';

describe('Milestone 9C — Coastal Port, Moving Cranes & Cargo Ship Economy', () => {
  it('places the port on the eastern coast with a flat apron and open harbour sea across seeds', () => {
    const P = CONFIG.port;
    for (const seed of [CONFIG.terrain.seed, 202601, 888999]) {
      const terrain = generateTerrain(CONFIG.terrain, CONFIG.city, seed);
      // Apron just west of quay is flat at port.groundY
      expect(heightAt(terrain, P.quayX - 24, P.z)).toBeCloseTo(P.groundY, 3);
      // Harbour water east of quay is guaranteed open sea for every berth
      for (const bz of P.berthsZ) {
        expect(biomeAt(terrain, P.quayX + P.shipDockOffsetX, bz)).toBe(BIOME.SEA);
      }
    }
  });

  it('pays ONLY when a docked cargo ship finishes unloading with a working crane, and caps concurrent ships', () => {
    const port = createPortState(1337);
    const payments: number[] = [];
    const dt = 1 / 60;
    let t = 0;

    // Run until first ship spawns and docks
    for (let i = 0; i < 60 * 40; i++) {
      stepPort(port, dt, t, true, (ev) => payments.push(ev.amount));
      t += dt;
      // Concurrent active ship cap is strictly respected at every step
      expect(activeShipCount(port)).toBeLessThanOrEqual(CONFIG.port.maxActiveShips);
      if (port.ships.some((s) => s.phase === 'docked')) break;
    }

    const docked = port.ships.find((s) => s.phase === 'docked');
    expect(docked).toBeDefined();
    // Not paid yet while merely docked / partially unloaded
    expect(payments.length).toBe(0);
    expect(port.totalEarned).toBe(0);

    // Advance half the unload duration -> still NOT paid
    for (let i = 0; i < Math.floor(CONFIG.port.unloadDurationSec * 0.5 * 60); i++) {
      stepPort(port, dt, t, true, (ev) => payments.push(ev.amount));
      t += dt;
    }
    expect(payments.length).toBe(0);
    expect(docked!.unloadProgress).toBeGreaterThan(0.35);
    expect(docked!.unloadProgress).toBeLessThan(0.95);

    // Finish unloading -> payment triggers once and ship begins departing
    for (let i = 0; i < Math.ceil(CONFIG.port.unloadDurationSec * 0.7 * 60); i++) {
      stepPort(port, dt, t, true, (ev) => payments.push(ev.amount));
      t += dt;
      if (payments.length > 0) break;
    }
    expect(payments).toEqual([CONFIG.port.paymentPerShip]);
    expect(port.totalEarned).toBe(CONFIG.port.paymentPerShip);
    expect(docked!.paid).toBe(true);
    expect(docked!.phase).toBe('departing');
  });

  it('halts unloading and withholds payment if the berth crane is destroyed', () => {
    const port = createPortState(4242);
    const ship = spawnCargoShip(port)!;
    expect(ship).not.toBeNull();
    // Move ship straight to docked state
    ship.pos.x = ship.dockPos.x;
    ship.pos.z = ship.dockPos.z;
    ship.phase = 'docked';

    const crane = port.cranes[ship.berthIndex];
    let paid = 0;
    const dt = 1 / 60;

    // Unload for 2 seconds with working crane
    for (let i = 0; i < 120; i++) {
      stepPort(port, dt, i * dt, true, (ev) => (paid += ev.amount));
    }
    const progressBeforeDestroy = ship.unloadProgress;
    expect(progressBeforeDestroy).toBeGreaterThan(0.1);

    // Destroy the crane on this berth
    const destroyed = damageCrane(port, crane.id, crane.maxHp);
    expect(destroyed).toBe(true);
    expect(crane.destroyed).toBe(true);

    // Advance 20 more seconds -> unloading stays frozen, stalledNoCrane = true, no payment!
    for (let i = 0; i < 60 * 20; i++) {
      stepPort(port, dt, 2 + i * dt, true, (ev) => (paid += ev.amount));
    }
    expect(ship.stalledNoCrane).toBe(true);
    expect(ship.unloadProgress).toBeCloseTo(progressBeforeDestroy, 5);
    expect(paid).toBe(0);
  });

  it('credits world budget on completed unload, and losing the entire port hurts score/income without ending the game', () => {
    const terrain = generateTerrain(CONFIG.terrain, CONFIG.city, CONFIG.terrain.seed);
    const world = createWorld(terrain);
    startWave(world, { seed: CONFIG.missiles.spawnSeed });

    const startBudget = world.budget;
    const ship = spawnCargoShip(world.port)!;
    ship.pos.x = ship.dockPos.x;
    ship.pos.z = ship.dockPos.z;
    ship.phase = 'docked';
    ship.unloadProgress = 0.96;

    // Step 1 second -> ship finishes unloading and credits world.budget
    for (let i = 0; i < 60; i++) {
      stepWorld(world, 1 / 60);
    }
    expect(world.budget).toBe(startBudget + CONFIG.port.paymentPerShip);
    expect(world.port.shipsCompleted).toBe(1);

    // Destroy ALL cranes and active ships -> score drops, working cranes = 0, but wave stays active (city still stands!)
    for (const c of world.port.cranes) {
      damagePortCrane(world, c.id, c.maxHp);
    }
    for (const s of world.port.ships) {
      if (s.phase !== 'departed' && s.phase !== 'destroyed') {
        damagePortShip(world, s.id, s.maxHp);
      }
    }
    expect(workingCraneCount(world.port)).toBe(0);
    expect(world.score).toBeLessThan(0);
    expect(cityHealth(world)).toBe(CONFIG.city.maxHealth);
    expect(world.phase).toBe('wave'); // Losing the port does NOT end the game!
  });

  it('routes incoming wave missiles to actively target port cranes and harbour shipping', () => {
    const terrain = generateTerrain(CONFIG.terrain, CONFIG.city, CONFIG.terrain.seed);
    const world = createWorld(terrain);
    startWave(world, { seed: CONFIG.missiles.spawnSeed });

    const portTargeted = world.missiles.filter(
      (m) => m.targetKind === 'port-crane' || m.targetKind === 'port-ship',
    );
    expect(portTargeted.length).toBeGreaterThanOrEqual(2);
  });
});
