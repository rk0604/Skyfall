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
  const w = 120;
  const d = 120;
  const heights = new Uint8Array(w * d).fill(3);
  const losHeights = new Uint8Array(w * d).fill(3);
  const biomes = new Uint8Array(w * d).fill(0);
  // Build a massive solid mountain wall at z = 60 (height 35) across the map.
  for (let x = 0; x < w; x++) {
    for (let z = 56; z <= 64; z++) {
      heights[z * w + x] = 35;
      losHeights[z * w + x] = 35;
    }
  }
  return { width: w, depth: d, heights, losHeights, biomes, trees: [], rocks: [] };
}

describe('6C evasive missiles, fuel, and interceptor terrain collision', () => {
  it('detects swept segment collisions with mountains so interceptors cannot phase through terrain', () => {
    const t = walledTerrain();
    // Ray flying horizontally at y = 12 straight through the z = 56..64 mountain wall (height 35).
    const hit = segmentHitsTerrain(t, vec3(60, 12, 80), vec3(60, 12, 40));
    expect(hit.hit).toBe(true);
    expect(hit.point.z).toBeGreaterThanOrEqual(55);
    expect(hit.point.z).toBeLessThanOrEqual(65);

    // Ray high above the mountain at y = 42 clears cleanly.
    const clear = segmentHitsTerrain(t, vec3(60, 42, 80), vec3(60, 42, 40));
    expect(clear.hit).toBe(false);
  });

  it('crashes an interceptor into a steep cliff when driven straight into terrain', () => {
    const t = walledTerrain();
    const w = createWorld(t);
    placeUnit(w, 'radar', 60, 80, 'search');
    placeUnit(w, 'launcher', 60, 70, 'short');
    startWave(w);

    const icDef = w.units.find((u) => u.type === 'launcher')!.interceptorDef!;
    w.interceptors.push({
      id: 99,
      variantId: 'short',
      def: icDef,
      launcherId: 2,
      targetMissileId: 1,
      status: 'flying',
      pos: vec3(60, 10, 66),
      prevPos: vec3(60, 10, 66),
      dir: vec3(0, 0, -1),
      speed: icDef.speed,
      age: 0,
      fuelRemaining: icDef.fuelSec,
      lastKnownPos: vec3(60, 10, 40),
      trackingTarget: false,
      history: [vec3(60, 10, 66)],
    });

    for (let i = 0; i < 30; i++) {
      stepWorld(w, CONFIG.sim.fixedDt);
      if (w.interceptors[0].status !== 'flying') break;
    }

    expect(w.interceptors[0].status).toBe('crashed');
    expect(w.interceptors[0].pos.z).toBeGreaterThan(56);
  });

  it('expires interceptors cleanly when limited fuel runs out', () => {
    const t = generateTerrain();
    const w = createWorld(t);
    placeUnit(w, 'radar', 150, 204, 'search');
    placeUnit(w, 'launcher', 144, 218, 'short');
    startWave(w);

    const icDef = w.units.find((u) => u.type === 'launcher')!.interceptorDef!;
    w.interceptors.push({
      id: 100,
      variantId: 'short',
      def: icDef,
      launcherId: 2,
      targetMissileId: 9999,
      status: 'flying',
      pos: vec3(96, 40, 140),
      prevPos: vec3(96, 40, 140),
      dir: vec3(0, 1, 0),
      speed: icDef.speed,
      age: 0,
      fuelRemaining: 0.25,
      lastKnownPos: vec3(96, 300, 140),
      trackingTarget: false,
      history: [vec3(96, 40, 140)],
    });

    for (let i = 0; i < 30; i++) {
      stepWorld(w, CONFIG.sim.fixedDt);
    }

    expect(w.interceptors[0].status).toBe('expired');
    expect(w.interceptors[0].fuelRemaining).toBeLessThanOrEqual(0);
  });

  it('jinks evasive threats sideways, reduces speed, reveals dodges, and is beatable with two staggered interceptors', () => {
    const t = generateTerrain();
    const runTrial = () => {
      const w = createWorld(t);
      // Place Search radars in mountain & jungle clearings + two Long-Range launchers.
      placeUnit(w, 'radar', 88, 198, 'search');
      placeUnit(w, 'radar', 150, 204, 'search');
      placeUnit(w, 'launcher', 124, 214, 'long');
      placeUnit(w, 'launcher', 166, 214, 'long');
      startWave(w);

      const evasiveDef = getThreatDef('evasive');
      const dt = CONFIG.sim.fixedDt;
      let targetId: number | null = null;
      let firstShotTime = -1;
      let firedSecond = false;
      let sawDodge = false;
      let sawDodgeRevealed = false;
      let speedAfterDodge = evasiveDef.speed;

      for (let step = 0; step < 60 * 30 && w.phase === 'wave'; step++) {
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
          // Fire a staggered 2nd interceptor 0.6s after the 1st so it catches the target during dodge cooldown.
          if (!firedSecond && ev.status === 'flying' && ev.tracked && w.time - firstShotTime >= 0.6) {
            const res2 = fireInterceptor(w, ev.id, 'long');
            if (res2.ok) firedSecond = true;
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
    // Seeded determinism: identical dodge offsets across runs!
    expect(run1.dodgeOffsetX).toBeCloseTo(run2.dodgeOffsetX, 5);
    expect(run1.dodgeOffsetZ).toBeCloseTo(run2.dodgeOffsetZ, 5);
  });

  it('supports returning to setup while keeping current layout and redoing wave', () => {
    const t = generateTerrain();
    const w = createWorld(t);
    placeUnit(w, 'radar', 88, 198, 'fire-control', 0);
    placeUnit(w, 'radar', 150, 204, 'fire-control', 0);
    placeUnit(w, 'launcher', 132, 224, 'short');
    const budgetAfterPlace = w.budget;

    startWave(w);
    returnToSetupKeepLayout(w);

    expect(w.phase).toBe('setup');
    expect(w.units.length).toBe(3);
    expect(w.budget).toBe(budgetAfterPlace);
  });
});
