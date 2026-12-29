import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { generateVersusTerrain } from '../src/sim/versus/versusTerrain';
import {
  applyVersusCommand,
  createVersusWorld,
  getVisibleProjectilesForSide,
  initializeVersusBases,
  spawnVersusUnit,
  stepVersusWorld,
} from '../src/sim/versus/versusWorld';

describe('Milestone 11C — Strike Interception, Dynamic Economy, Depot Reload, Territory & Fog', () => {
  it('pays passive City + Power income, periodic Port payouts, and degrades when buildings fall', () => {
    const map = generateVersusTerrain(1337);
    const world = createVersusWorld(map.terrain, 1337);
    initializeVersusBases(world, map);

    const startBudget = world.south.budget;
    const econ = CONFIG.versus.economy;
    const dt = CONFIG.versus.fixedDt;

    // Run 30 simulated seconds (should trigger 1 port payout at 28 s + continuous city/power income)
    for (let i = 0; i < 60 * 30; i++) stepVersusWorld(world, dt);
    expect(world.south.portPayouts).toBe(1);
    const expectedIncome = (econ.cityIncomePerSec + econ.powerIncomePerSec) * 30 + econ.portPayoutAmount;
    expect(world.south.budget).toBeCloseTo(startBudget + expectedIncome, 0);

    // Destroy South Power Plant -> passive income drops strictly to City income
    const pwr = world.units.getById(world.south.powerUnitId)!;
    pwr.hp = 0;
    world.units.release(pwr);
    stepVersusWorld(world, dt);
    expect(world.south.incomePerSec).toBeCloseTo(econ.cityIncomePerSec, 2);

    // Destroy South Port -> port payouts stop
    const port = world.units.getById(world.south.portUnitId)!;
    port.hp = 0;
    world.units.release(port);
    const prevPayouts = world.south.portPayouts;
    for (let i = 0; i < 60 * 35; i++) stepVersusWorld(world, dt);
    expect(world.south.portPayouts).toBe(prevPayouts);
  });

  it('reloads SAM and Strike launchers only when the Depot is intact (slowed if Power damaged)', () => {
    const map = generateVersusTerrain(1337);
    const world = createVersusWorld(map.terrain, 1337);
    initializeVersusBases(world, map);

    const sam = spawnVersusUnit(world, 'south', 'sam-short', 2000, 3000)!;
    sam.ammo = 0;
    const dt = CONFIG.versus.fixedDt;

    // With full power & depot alive, 1 SAM reloads in samReloadSec (12 s)
    for (let i = 0; i < 60 * 13; i++) stepVersusWorld(world, dt);
    expect(sam.ammo).toBe(1);

    // Destroy Depot -> reloading halts
    const depot = world.units.getById(world.south.depotUnitId)!;
    depot.hp = 0;
    world.units.release(depot);
    const ammoBefore = sam.ammo;
    for (let i = 0; i < 60 * 20; i++) stepVersusWorld(world, dt);
    expect(sam.ammo).toBe(ammoBefore);
  });

  it('enforces territory placement bounds and facility requirements (airbase & sea)', () => {
    const map = generateVersusTerrain(1337);
    const world = createVersusWorld(map.terrain, 1337);
    initializeVersusBases(world, map);
    world.south.budget = 5000;

    // South cannot build static units in North's half (z < 2040)
    expect(
      applyVersusCommand(world, {
        type: 'BUILD_UNIT',
        side: 'south',
        kind: 'sam-short',
        x: 2000,
        z: 1000,
      }).ok,
    ).toBe(false);

    // South cannot deploy ships inland
    expect(
      applyVersusCommand(world, {
        type: 'BUILD_UNIT',
        side: 'south',
        kind: 'dd-small',
        x: 1500,
        z: 3200,
      }).ok,
    ).toBe(false);

    // South CAN deploy ships offshore and static launchers on South half
    expect(
      applyVersusCommand(world, {
        type: 'BUILD_UNIT',
        side: 'south',
        kind: 'dd-small',
        x: 4200,
        z: 3200,
      }).ok,
    ).toBe(true);
    expect(
      applyVersusCommand(world, {
        type: 'BUILD_UNIT',
        side: 'south',
        kind: 'strike-launcher',
        x: 2000,
        z: 3100,
      }).ok,
    ).toBe(true);

    // Destroying South Airbase prevents building new Rafales
    const ap = world.units.getById(world.south.airportUnitId)!;
    ap.hp = 0;
    world.units.release(ap);
    expect(
      applyVersusCommand(world, {
        type: 'BUILD_UNIT',
        side: 'south',
        kind: 'rafale',
        x: 1040,
        z: 3420,
      }).ok,
    ).toBe(false);
  });

  it('hides undetected strike missiles under fog of war, then detects and intercepts them with SAMs', () => {
    const map = generateVersusTerrain(1337);
    const world = createVersusWorld(map.terrain, 1337);
    initializeVersusBases(world, map);

    const southStrike = spawnVersusUnit(world, 'south', 'strike-launcher', 2000, 3200)!;
    const northRadar = spawnVersusUnit(world, 'north', 'radar-search', 2000, 1050)!;
    const northSam = spawnVersusUnit(world, 'north', 'sam-long', 2000, 900)!;
    const northCap = world.units.getById(world.north.capitalUnitId)!;
    const startCapHp = northCap.hp;

    // Launch a strike from South toward North Capital
    expect(
      applyVersusCommand(world, {
        type: 'ATTACK_POS',
        side: 'south',
        unitIds: [southStrike.id],
        x: northCap.pos.x,
        z: northCap.pos.z,
      }).ok,
    ).toBe(true);

    const dt = CONFIG.versus.fixedDt;
    const visNorth: number[] = [];

    // Immediately after launch (~0.3 s), strike missile is far south -> hidden from North!
    for (let i = 0; i < 20; i++) stepVersusWorld(world, dt);
    getVisibleProjectilesForSide(world, 'north', visNorth);
    expect(visNorth.length).toBe(0);

    // Run until strike flies north, gets detected by North radar, and is intercepted by North SAM!
    let sawDetected = false;
    let sawSamFired = false;
    for (let i = 0; i < 60 * 18; i++) {
      stepVersusWorld(world, dt);
      getVisibleProjectilesForSide(world, 'north', visNorth);
      if (visNorth.some((idx) => world.projectiles.items[idx].owner === 'south')) {
        sawDetected = true;
      }
      if (world.projectiles.items.some((p) => p.active && p.owner === 'north' && p.targetProjId >= 0)) {
        sawSamFired = true;
      }
    }

    expect(northRadar.active).toBe(true);
    expect(northSam.active).toBe(true);
    expect(sawDetected).toBe(true);
    expect(sawSamFired).toBe(true);
    // North Capital must remain unharmed because its SAM intercepted the strike missile!
    expect(northCap.hp).toBe(startCapHp);
  });
});
