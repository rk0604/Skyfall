import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { generateTerrain } from '../src/sim/terrain';
import {
  deserializeCommand,
  serializeCommand,
  type VersusCommand,
} from '../src/sim/versus/commands';
import { ProjectilePool, UnitPool } from '../src/sim/versus/pools';
import {
  applyVersusCommand,
  createVersusWorld,
  getVisibleUnitIdsForSide,
  spawnVersusUnit,
  stepVersusWorld,
} from '../src/sim/versus/versusWorld';

describe('Milestone 11A — Versus Mode Foundation', () => {
  it('serializes and strictly validates commands, rejecting malformed remote payloads', () => {
    const valid: VersusCommand = {
      type: 'BUILD_UNIT',
      side: 'south',
      kind: 'strike-launcher',
      x: 1200,
      z: 3200,
      seq: 7,
    };
    const roundTrip = deserializeCommand(serializeCommand(valid));
    expect(roundTrip).toEqual(valid);

    const groupMove: VersusCommand = {
      type: 'MOVE_GROUP',
      side: 'north',
      unitIds: [1, 2, 3],
      x: 2000,
      z: 900,
    };
    expect(deserializeCommand(serializeCommand(groupMove))).toEqual(groupMove);

    // Malformed / untrusted payloads must be rejected cleanly
    expect(deserializeCommand('{bad json')).toBeNull();
    expect(deserializeCommand(JSON.stringify({ type: 'BUILD_UNIT', side: 'east', kind: 'rafale', x: 10, z: 10 }))).toBeNull();
    expect(deserializeCommand(JSON.stringify({ type: 'BUILD_UNIT', side: 'south', kind: 'nuke-invalid', x: 10, z: 10 }))).toBeNull();
    expect(deserializeCommand(JSON.stringify({ type: 'MOVE_GROUP', side: 'south', unitIds: [], x: 10, z: 10 }))).toBeNull();
    expect(deserializeCommand(JSON.stringify({ type: 'MOVE_GROUP', side: 'south', unitIds: [1], x: null, z: 10 }))).toBeNull();
    expect(deserializeCommand(JSON.stringify({ type: 'ATTACK_UNIT', side: 'south', unitIds: [1], targetUnitId: -5 }))).toBeNull();
  });

  it('enforces ownership, friendly-fire protection, domain rules, budget, and per-side unit caps', () => {
    const terrain = generateTerrain();
    const world = createVersusWorld(terrain, 42);
    world.south.budget = 5000;

    const southCap = spawnVersusUnit(world, 'south', 'capital', 2000, 3400)!;
    spawnVersusUnit(world, 'south', 'airport', 1040, 3420);
    const northCap = spawnVersusUnit(world, 'north', 'capital', 2000, 600)!;

    // Build friendly units via commands
    const r1 = applyVersusCommand(world, {
      type: 'BUILD_UNIT',
      side: 'south',
      kind: 'rafale',
      x: 1900,
      z: 3200,
    });
    expect(r1.ok).toBe(true);
    const rafId = r1.unitId!;

    // North cannot command South's unit
    const hijack = applyVersusCommand(world, {
      type: 'MOVE_GROUP',
      side: 'north',
      unitIds: [rafId],
      x: 1500,
      z: 1500,
    });
    expect(hijack.ok).toBe(false);

    // Friendly fire must be rejected
    const ff = applyVersusCommand(world, {
      type: 'ATTACK_UNIT',
      side: 'south',
      unitIds: [rafId],
      targetUnitId: southCap.id,
    });
    expect(ff.ok).toBe(false);

    // Static Capital cannot receive MOVE_GROUP or be sold
    expect(applyVersusCommand(world, {
      type: 'MOVE_GROUP',
      side: 'south',
      unitIds: [southCap.id],
      x: 1000,
      z: 1000,
    }).ok).toBe(false);
    expect(applyVersusCommand(world, {
      type: 'SELL_UNIT',
      side: 'south',
      unitId: southCap.id,
    }).ok).toBe(false);

    // Cannot sell enemy unit
    expect(applyVersusCommand(world, {
      type: 'SELL_UNIT',
      side: 'north',
      unitId: rafId,
    }).ok).toBe(false);

    // Cap enforcement on AWACS (cap = 1)
    expect(applyVersusCommand(world, {
      type: 'BUILD_UNIT',
      side: 'south',
      kind: 'awacs',
      x: 1800,
      z: 3100,
    }).ok).toBe(true);
    expect(applyVersusCommand(world, {
      type: 'BUILD_UNIT',
      side: 'south',
      kind: 'awacs',
      x: 1700,
      z: 3100,
    }).ok).toBe(false);

    // Valid patrol + stop orders succeed
    expect(applyVersusCommand(world, {
      type: 'SET_PATROL',
      side: 'south',
      unitIds: [rafId],
      x: 2000,
      z: 2000,
    }).ok).toBe(true);
    expect(applyVersusCommand(world, {
      type: 'STOP_GROUP',
      side: 'south',
      unitIds: [rafId],
    }).ok).toBe(true);

    // Valid sell refunds 75%
    const beforeBudget = world.south.budget;
    expect(applyVersusCommand(world, {
      type: 'SELL_UNIT',
      side: 'south',
      unitId: rafId,
    }).ok).toBe(true);
    expect(world.south.budget).toBe(
      beforeBudget + Math.floor(CONFIG.versus.unitSpecs.rafale.cost * 0.75),
    );
    expect(northCap.active).toBe(true);
  });

  it('recycles unit and projectile pools cleanly with fixed backing capacity', () => {
    const uPool = new UnitPool(32);
    const pPool = new ProjectilePool(32);

    for (let i = 0; i < 400; i++) {
      const u = uPool.alloc();
      expect(u).not.toBeNull();
      uPool.release(u!);
      const p = pPool.alloc();
      expect(p).not.toBeNull();
      pPool.release(p!);
    }

    expect(uPool.items.length).toBe(32);
    expect(pPool.items.length).toBe(32);
    expect(uPool.activeCount).toBe(0);
    expect(pPool.activeCount).toBe(0);
  });

  it('isolates fog of war using shared hasLineOfSight and declares winner when enemy Capital falls', () => {
    const terrain = generateTerrain();
    const world = createVersusWorld(terrain, 99);

    const southCap = spawnVersusUnit(world, 'south', 'capital', 2000, 3400)!;
    const northCap = spawnVersusUnit(world, 'north', 'capital', 4200, 1200)!;
    const southStrike = spawnVersusUnit(world, 'south', 'strike-launcher', 2000, 3200)!;

    // Step once to run initial sensor pass
    stepVersusWorld(world, 1 / 60);

    const visSouth: number[] = [];
    getVisibleUnitIdsForSide(world, 'south', visSouth);
    expect(visSouth).toContain(southCap.id);
    expect(visSouth).toContain(southStrike.id);
    // North capital is far out of sensor range -> must be hidden from South!
    expect(visSouth).not.toContain(northCap.id);

    // Place an AWACS over clear open sea within sensor range (1450 m) of North Capital -> reveals it
    const awacs = spawnVersusUnit(world, 'south', 'awacs', 4200, 1900)!;
    for (let i = 0; i < 8; i++) stepVersusWorld(world, 1 / 60);
    getVisibleUnitIdsForSide(world, 'south', visSouth);
    expect(visSouth).toContain(northCap.id);
    expect(awacs.active).toBe(true);

    // Destroy North Capital via repeated coordinate strikes from South's strike launcher
    northCap.hp = 2;
    const cmdRes = applyVersusCommand(world, {
      type: 'ATTACK_POS',
      side: 'south',
      unitIds: [southStrike.id],
      x: northCap.pos.x,
      z: northCap.pos.z,
    });
    expect(cmdRes.ok).toBe(true);

    for (let i = 0; i < 60 * 16 && world.phase === 'playing'; i++) {
      stepVersusWorld(world, 1 / 60);
    }
    expect(world.phase).toBe('south-won');
  });

  it('keeps headless sim ticks well under 4 ms with both armies at full unit caps', () => {
    const terrain = generateTerrain();
    const world = createVersusWorld(terrain, 2026);
    const caps = CONFIG.versus.caps;

    const spawnFullSide = (side: 'south' | 'north') => {
      const zBase = side === 'south' ? 3200 : 800;
      const dir = side === 'south' ? -1 : 1;
      spawnVersusUnit(world, side, 'capital', 2000, zBase);
      spawnVersusUnit(world, side, 'airport', 1200, zBase);
      spawnVersusUnit(world, side, 'port', 3600, zBase);
      spawnVersusUnit(world, side, 'power-plant', 2600, zBase);
      spawnVersusUnit(world, side, 'depot', 2200, zBase);

      for (let i = 0; i < caps.radars; i++) {
        spawnVersusUnit(world, side, i < 3 ? 'radar-search' : 'radar-fc', 900 + i * 380, zBase + dir * 450);
      }
      for (let i = 0; i < caps.samLaunchers; i++) {
        const k = i < 4 ? 'sam-short' : i < 7 ? 'sam-long' : 'sam-high';
        spawnVersusUnit(world, side, k, 700 + i * 240, zBase + dir * 600);
      }
      for (let i = 0; i < caps.strikeLaunchers; i++) {
        const sl = spawnVersusUnit(world, side, 'strike-launcher', 1400 + i * 220, zBase + dir * 200)!;
        // Fire coordinate strikes across the map so active projectiles stress collision loops
        applyVersusCommand(world, {
          type: 'ATTACK_POS',
          side,
          unitIds: [sl.id],
          x: 1500 + i * 200,
          z: side === 'south' ? 800 : 3200,
        });
      }
      for (let i = 0; i < caps.airportRafales; i++) {
        const r = spawnVersusUnit(world, side, 'rafale', 1100 + i * 160, zBase + dir * 700)!;
        applyVersusCommand(world, {
          type: 'SET_PATROL',
          side,
          unitIds: [r.id],
          x: 1600 + i * 300,
          z: 2000,
        });
      }
      spawnVersusUnit(world, side, 'awacs', 2000, zBase + dir * 900);
      for (let i = 0; i < caps.smallDestroyers; i++) {
        spawnVersusUnit(world, side, 'dd-small', 4300 + i * 220, zBase + dir * 500);
      }
      for (let i = 0; i < caps.mediumDestroyers; i++) {
        spawnVersusUnit(world, side, 'dd-medium', 4400 + i * 260, zBase + dir * 750);
      }
      for (let i = 0; i < caps.largeDestroyers; i++) {
        spawnVersusUnit(world, side, 'dd-large', 4500 + i * 300, zBase + dir * 950);
      }
      spawnVersusUnit(world, side, 'carrier', 5000, zBase + dir * 400);
    };

    spawnFullSide('south');
    spawnFullSide('north');

    const ticks = 600;
    const times: number[] = new Array(ticks);
    const dt = CONFIG.versus.fixedDt;
    for (let i = 0; i < ticks; i++) {
      const t0 = performance.now();
      stepVersusWorld(world, dt);
      times[i] = performance.now() - t0;
    }

    const sum = times.reduce((a, b) => a + b, 0);
    const meanMs = sum / ticks;
    const sorted = [...times].sort((a, b) => a - b);
    const p99Ms = sorted[Math.floor(ticks * 0.99)];
    console.log(
      `VERSUS 11A BENCH (units=${world.units.activeCount}, ticks=${ticks}): mean=${meanMs.toFixed(3)}ms, p99=${p99Ms.toFixed(3)}ms`,
    );
    expect(meanMs).toBeLessThan(4.0);
  });
});
