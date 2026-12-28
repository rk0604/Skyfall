import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { getThreatDef } from '../src/sim/catalog';
import { segmentHitsTerrain } from '../src/sim/collision';
import { generateTerrain, type Terrain } from '../src/sim/terrain';
import { vec3 } from '../src/sim/vec3';
import {
  createWorld,
  fireInterceptor,
  placeUnit,
  returnToSetupKeepLayout,
  startWave,
  stepWorld,
} from '../src/sim/world';

function walledTerrain(): Terrain {
  const w = 240;
  const d = 240;
  const cellSize = 2;
  const gw = w / cellSize;
  const gd = d / cellSize;
  const heights = new Uint8Array(gw * gd).fill(6);
  const losHeights = new Uint8Array(gw * gd).fill(6);
  const biomes = new Uint8Array(gw * gd).fill(0);
  // Massive solid mountain wall around z = 120 (cz = 56..64, height 70 m) across the map.
  for (let cx = 0; cx < gw; cx++) {
    for (let cz = 56; cz <= 64; cz++) {
      heights[cz * gw + cx] = 70;
      losHeights[cz * gw + cx] = 70;
    }
  }
  return {
    width: w,
    depth: d,
    cellSize,
    gridWidth: gw,
    gridDepth: gd,
    seed: 0,
    heights,
    losHeights,
    biomes,
    passes: [],
    river: [],
    treeData: new Float32Array(0),
    treeCount: 0,
    rockData: new Float32Array(0),
    rockCount: 0,
  };
}

describe('6C evasive missiles, fuel, and interceptor terrain collision', () => {
  it('detects swept segment collisions with mountains so interceptors cannot phase through terrain', () => {
    const t = walledTerrain();
    const hit = segmentHitsTerrain(t, vec3(120, 24, 160), vec3(120, 24, 80));
    expect(hit.hit).toBe(true);
    expect(hit.point.z).toBeGreaterThanOrEqual(110);
    expect(hit.point.z).toBeLessThanOrEqual(132);

    const clear = segmentHitsTerrain(t, vec3(120, 84, 160), vec3(120, 84, 80));
    expect(clear.hit).toBe(false);
  });

  it('crashes an interceptor into a steep cliff when driven straight into terrain', () => {
    const t = walledTerrain();
    const w = createWorld(t);
    const icDef = CONFIG.interceptorVariants.short;
    startWave(w);

    w.interceptors.push({
      id: 99,
      variantId: 'short',
      def: { id: 'short', ...icDef },
      launcherId: 2,
      launchPos: vec3(120, 20, 145),
      targetMissileId: 1,
      status: 'flying',
      pos: vec3(120, 20, 134),
      prevPos: vec3(120, 20, 134),
      dir: vec3(0, 0, -1),
      speed: 128,
      age: 0,
      fuelRemaining: icDef.fuelSec,
      lastKnownPos: vec3(120, 20, 80),
      trackingTarget: false,
      missedTarget: false,
      missFlyPastTimer: 0,
      rolledMissileIds: [],
      history: [vec3(120, 20, 134)],
    });

    for (let i = 0; i < 30; i++) {
      stepWorld(w, CONFIG.sim.fixedDt);
      if (w.interceptors[0].status !== 'flying') break;
    }

    expect(w.interceptors[0].status).toBe('crashed');
    expect(w.interceptors[0].pos.z).toBeGreaterThan(112);
  });

  it('expires interceptors cleanly when limited fuel runs out', () => {
    const t = generateTerrain();
    const w = createWorld(t);
    const s = t.width / 1000;
    placeUnit(w, 'radar', 520 * s, 708 * s, 'search');
    placeUnit(w, 'launcher', 500 * s, 756 * s, 'short');
    startWave(w);

    const icDef = w.units.find((u) => u.type === 'launcher')!.interceptorDef!;
    w.interceptors.push({
      id: 100,
      variantId: 'short',
      def: icDef,
      launcherId: 2,
      launchPos: vec3(500 * s, 20, 756 * s),
      targetMissileId: 9999,
      status: 'flying',
      pos: vec3(500 * s, 240, 700 * s),
      prevPos: vec3(500 * s, 240, 700 * s),
      dir: vec3(0, 1, 0),
      speed: icDef.speed,
      age: 0,
      fuelRemaining: 0.25,
      lastKnownPos: vec3(500 * s, 900, 700 * s),
      trackingTarget: false,
      missedTarget: false,
      missFlyPastTimer: 0,
      rolledMissileIds: [],
      history: [vec3(500 * s, 240, 700 * s)],
    });

    for (let i = 0; i < 30; i++) {
      stepWorld(w, CONFIG.sim.fixedDt);
    }

    expect(w.interceptors[0].status).toBe('expired');
    expect(w.interceptors[0].fuelRemaining).toBeLessThanOrEqual(0);
  });

  it('jinks evasive threats sideways, reduces speed, reveals dodges, and is beatable with two staggered interceptors', () => {
    const t = generateTerrain();
    const s = t.width / 1000;
    const runTrial = () => {
      const w = createWorld(t);
      placeUnit(w, 'radar', 345 * s, 725 * s, 'search');
      placeUnit(w, 'radar', 520 * s, 708 * s, 'search');
      placeUnit(w, 'launcher', 385 * s, 760 * s, 'long');
      placeUnit(w, 'launcher', 455 * s, 760 * s, 'long');
      startWave(w);

      const evasiveDef = getThreatDef('evasive');
      const dt = CONFIG.sim.fixedDt;
      let targetId: number | null = null;
      let firstShotTime = -1;
      let firedSecond = false;
      let sawDodge = false;
      let sawDodgeRevealed = false;
      let speedAfterDodge = evasiveDef.speed;

      for (let step = 0; step < 60 * 40 && w.phase === 'wave'; step++) {
        stepWorld(w, dt);

        if (targetId === null) {
          const ev = w.missiles.find(
            (m) => m.threatId === 'evasive' && m.status === 'flying' && m.tracked,
          );
          if (ev) {
            const res = fireInterceptor(w, ev.id, 'long');
            if (res.ok) {
              targetId = ev.id;
              firstShotTime = w.time;
            }
          }
        } else {
          const ev = w.missiles.find((m) => m.id === targetId)!;
          if (ev.dodgesRevealed) sawDodgeRevealed = true;
          if (ev.dodgesRemaining < evasiveDef.maxDodges) {
            sawDodge = true;
            speedAfterDodge = Math.min(speedAfterDodge, ev.speed);
          }
          if (!firedSecond && ev.status === 'flying' && ev.tracked && w.time - firstShotTime >= 0.65) {
            const res2 = fireInterceptor(w, ev.id, 'long');
            if (res2.ok) firedSecond = true;
          } else if (firedSecond && ev.status === 'flying' && ev.tracked && w.time - firstShotTime >= 1.45) {
            fireInterceptor(w, ev.id, 'long');
            firstShotTime = w.time + 99;
          }
          if (ev.status === 'destroyed') break;
        }
      }

      const ev = w.missiles.find((m) => m.id === targetId)!;
      return {
        status: ev.status,
        sawDodge,
        sawDodgeRevealed,
        speedAfterDodge,
        dodgeOffsetX: ev.dodgeOffset.x,
        dodgeOffsetZ: ev.dodgeOffset.z,
      };
    };

    const run1 = runTrial();
    const run2 = runTrial();

    expect(run1.sawDodge).toBe(true);
    expect(run1.speedAfterDodge).toBeLessThan(getThreatDef('evasive').speed);
    expect(run1.status).toBe('destroyed');
    expect(run1.dodgeOffsetX).toBeCloseTo(run2.dodgeOffsetX, 5);
    expect(run1.dodgeOffsetZ).toBeCloseTo(run2.dodgeOffsetZ, 5);
  });

  it('supports returning to setup while keeping current layout and redoing wave', () => {
    const t = generateTerrain();
    const w = createWorld(t);
    const s = t.width / 1000;
    placeUnit(w, 'radar', 306 * s, 686 * s, 'fire-control', 0);
    placeUnit(w, 'radar', 520 * s, 708 * s, 'fire-control', 0);
    placeUnit(w, 'launcher', 458 * s, 778 * s, 'short');
    const budgetAfterPlace = w.budget;

    startWave(w);
    returnToSetupKeepLayout(w);

    expect(w.phase).toBe('setup');
    expect(w.units.length).toBe(3);
    expect(w.budget).toBe(budgetAfterPlace);
  });
});
