import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { buildUnitModelById } from '../src/render/modelRegistry';
import {
  powerPlantRadarRefreshMult,
  powerPlantReloadSpeedMult,
} from '../src/sim/facilities';
import { generateTerrain } from '../src/sim/terrain';
import {
  createWorld,
  damagePowerPlant,
  damageRunway,
  placeRoadSegment,
  placeUnit,
  startWave,
  stepWorld,
} from '../src/sim/world';

describe('7D airport, civilian & Rafale flights, power plant, scoring & S-400 high-alt launcher', () => {
  it('uses the S-400 8x8 TEL model for the high-altitude launcher', () => {
    const built = buildUnitModelById('launcher-high', false);
    expect(built.root.name).toBe('s400-launcher');
    expect(built.root.getObjectByName('tubePack')).toBeDefined();
    expect(CONFIG.resupply.truckSpeed).toBeGreaterThanOrEqual(21.6);
  });

  it('operates civilian airliners and a Rafale C from the airport, shows them as friendly on radar, and never targets them', () => {
    const t = generateTerrain();
    const w = createWorld(t);
    const s = t.width / 1000;

    // Place a Search radar & Short-Range launcher overlooking the airport with Auto-Fire ON.
    placeUnit(w, 'radar', 360 * s, 740 * s, 'search');
    placeUnit(w, 'launcher', 390 * s, 770 * s, 'short');
    w.autoFire = true;
    startWave(w);

    // Disable all hostile missiles so ONLY friendly civilian planes & the Rafale are flying in range!
    for (const m of w.missiles) m.status = 'destroyed';
    w.missiles[0].status = 'pending';
    (w.missiles[0] as { spawnTime: number }).spawnTime = 9999;

    const dt = CONFIG.sim.fixedDt;
    let sawCivilianTaxi = false;
    let sawCivilianTakeoff = false;
    let sawCivilianCruise = false;
    let sawRafaleTakeoff = false;
    let sawRafaleCruise = false;
    let sawFriendlyTracked = false;
    let rafaleMinX = Infinity;
    let rafaleMaxX = -Infinity;
    let rafaleMinZ = Infinity;

    for (let i = 0; i < 60 * 35; i++) {
      stepWorld(w, dt);
      for (const ac of w.aircraft) {
        if (ac.tracked) sawFriendlyTracked = true;
        if (ac.kind === 'civilian') {
          if (ac.phase === 'taxi-out') sawCivilianTaxi = true;
          if (ac.phase === 'takeoff') sawCivilianTakeoff = true;
          if (ac.phase === 'cruise') sawCivilianCruise = true;
        }
        if (ac.kind === 'rafale') {
          if (ac.phase === 'takeoff') sawRafaleTakeoff = true;
          if (ac.phase === 'cruise') {
            sawRafaleCruise = true;
            if (ac.pos.x < rafaleMinX) rafaleMinX = ac.pos.x;
            if (ac.pos.x > rafaleMaxX) rafaleMaxX = ac.pos.x;
            if (ac.pos.z < rafaleMinZ) rafaleMinZ = ac.pos.z;
          }
        }
      }
    }

    expect(sawCivilianTaxi).toBe(true);
    expect(sawCivilianTakeoff).toBe(true);
    expect(sawCivilianCruise).toBe(true);
    expect(sawRafaleTakeoff).toBe(true);
    expect(sawRafaleCruise).toBe(true);
    expect(sawFriendlyTracked).toBe(true);
    // Rafale roams well away from the airport across the map!
    expect(rafaleMaxX - rafaleMinX).toBeGreaterThan(180 * s);
    expect(rafaleMinZ).toBeLessThan(760 * s);

    // CRITICAL: Auto-fire MUST NEVER fire at tracked friendly planes!
    expect(w.interceptorsFired).toBe(0);
  });

  it('stops all airport flights when the runway is damaged and deducts score', () => {
    const t = generateTerrain();
    const w = createWorld(t);
    const s = t.width / 1000;
    placeUnit(w, 'radar', 360 * s, 740 * s, 'search');
    startWave(w);

    for (const m of w.missiles) m.status = 'destroyed';
    w.missiles[0].status = 'pending';
    (w.missiles[0] as { spawnTime: number }).spawnTime = 9999;

    // Damage the runway before aircraft depart.
    damageRunway(w);
    expect(w.airport.runwayDamaged).toBe(true);
    expect(w.score).toBe(CONFIG.scoring.runwayHit);

    for (let i = 0; i < 60 * 15; i++) {
      stepWorld(w, CONFIG.sim.fixedDt);
    }

    // All aircraft stay grounded — zero takeoffs!
    for (const ac of w.aircraft) {
      expect(ac.phase).toBe('grounded');
      expect(ac.sortieCount).toBe(0);
    }
  });

  it('slows radar refresh and launcher reload when the power plant is damaged', () => {
    const t = generateTerrain();

    const measureReloadDuration = (damagedPower: boolean): number => {
      const w = createWorld(t);
      const s = t.width / 1000;
      placeUnit(w, 'radar', 500 * s, 740 * s, 'search');
      const launcher = placeUnit(w, 'launcher', 500 * s, 710 * s, 'short')!;
      placeRoadSegment(w, CONFIG.depot.x, CONFIG.depot.z, 500 * s, 710 * s);
      startWave(w);

      for (const m of w.missiles) m.status = 'destroyed';
      w.missiles[0].status = 'pending';
      (w.missiles[0] as { spawnTime: number }).spawnTime = 9999;

      if (damagedPower) {
        damagePowerPlant(w);
        expect(powerPlantRadarRefreshMult(w.powerPlant)).toBeGreaterThan(1.5);
        expect(powerPlantReloadSpeedMult(w.powerPlant)).toBeLessThan(0.75);
      } else {
        expect(powerPlantRadarRefreshMult(w.powerPlant)).toBe(1);
        expect(powerPlantReloadSpeedMult(w.powerPlant)).toBe(1);
      }

      launcher.ammo = 0;
      let reloadStart = -1;
      for (let i = 0; i < 60 * 40; i++) {
        stepWorld(w, CONFIG.sim.fixedDt);
        if (reloadStart < 0 && launcher.resupplyState === 'reloading') {
          reloadStart = w.time;
        }
        if (reloadStart >= 0 && launcher.ammo === launcher.maxAmmo) {
          return w.time - reloadStart;
        }
      }
      return -1;
    };

    const healthyReloadSec = measureReloadDuration(false);
    const damagedReloadSec = measureReloadDuration(true);
    expect(healthyReloadSec).toBeCloseTo(CONFIG.resupply.reloadTimeSec, 0);
    expect(damagedReloadSec).toBeGreaterThan(healthyReloadSec * 1.75);
  });

  it('assigns missiles to city, power plant, runway, airport building, and planes while adding intercept score', () => {
    const t = generateTerrain();
    const w = createWorld(t);
    const s = t.width / 1000;
    placeUnit(w, 'radar', 306 * s, 686 * s, 'search');
    placeUnit(w, 'radar', 562 * s, 518 * s, 'mobile');
    placeUnit(w, 'radar', 674 * s, 720 * s, 'fire-control', 0.35);
    placeUnit(w, 'launcher', 382 * s, 778 * s, 'short');
    placeUnit(w, 'launcher', 618 * s, 778 * s, 'short');
    placeUnit(w, 'launcher', 430 * s, 742 * s, 'long');
    placeUnit(w, 'launcher', 576 * s, 742 * s, 'long');
    placeUnit(w, 'launcher', 500 * s, 714 * s, 'high');
    w.autoFire = true;
    startWave(w);

    const kinds = new Set(w.missiles.map((m) => m.targetKind));
    expect(kinds.has('city')).toBe(true);
    expect(kinds.has('power-plant')).toBe(true);
    expect(kinds.has('runway')).toBe(true);
    expect(kinds.has('airport-building')).toBe(true);
    expect(kinds.has('plane')).toBe(true);

    for (let i = 0; i < 60 * 75 && w.phase === 'wave'; i++) {
      stepWorld(w, CONFIG.sim.fixedDt);
    }
    expect(w.phase).toBe('won');
    expect(w.score).toBeGreaterThan(0);
  });
});
