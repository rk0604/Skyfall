import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import {
  getInterceptorDef,
  getRadarDef,
  INTERCEPTOR_CATALOG,
  RADAR_CATALOG,
  THREAT_CATALOG,
} from '../src/sim/catalog';
import { hasRadarDetection, isWithinRadarSector } from '../src/sim/los';
import { generateTerrain } from '../src/sim/terrain';
import { vec3 } from '../src/sim/vec3';
import {
  ammoRemainingByVariant,
  createWorld,
  fireInterceptor,
  placeUnit,
  startWave,
  stepWorld,
} from '../src/sim/world';

describe('6B data-driven variants', () => {
  it('defines all radar, threat, and interceptor variants as data entries', () => {
    expect(RADAR_CATALOG.map((r) => r.id)).toEqual(['search', 'fire-control', 'mobile']);
    expect(THREAT_CATALOG.map((t) => t.id)).toEqual([
      'ballistic',
      'cruise',
      'hypersonic',
      'evasive',
      'decoy',
    ]);
    expect(INTERCEPTOR_CATALOG.map((i) => i.id)).toEqual(['short', 'long', 'high']);
  });

  it('allows placing multiple radars within budget (e.g. two Fire Control radars)', () => {
    const t = generateTerrain();
    const w = createWorld(t);

    const r1 = placeUnit(w, 'radar', 88, 198, 'fire-control', -0.4);
    const r2 = placeUnit(w, 'radar', 150, 204, 'fire-control', 0.4);
    expect(r1).not.toBeNull();
    expect(r2).not.toBeNull();
    expect(w.units.filter((u) => u.type === 'radar').length).toBe(2);
    expect(w.budget).toBe(CONFIG.economy.startingBudget - getRadarDef('fire-control').cost * 2);
  });

  it('enforces Fire Control narrow sector FOV', () => {
    const t = generateTerrain();
    const origin = vec3(96, 15, 120);
    // Facing north (0 rad), FOV 105° -> target due north is inside, target due south is outside.
    expect(isWithinRadarSector(origin, vec3(96, 15, 80), 0, 105)).toBe(true);
    expect(isWithinRadarSector(origin, vec3(96, 15, 160), 0, 105)).toBe(false);
    expect(hasRadarDetection(t, origin, vec3(96, 15, 160), 90, 0, 105)).toBe(false);
  });

  it('reveals decoy threats after sustained tracking and deals zero city damage', () => {
    const t = generateTerrain();
    const w = createWorld(t);

    // Place radars + auto-fire launchers so the city stays standing while decoys enter coverage.
    placeUnit(w, 'radar', 88, 198, 'search');
    placeUnit(w, 'radar', 162, 158, 'mobile');
    placeUnit(w, 'radar', 194, 198, 'fire-control', 0.35);
    placeUnit(w, 'launcher', 110, 224, 'short');
    placeUnit(w, 'launcher', 178, 224, 'short');
    placeUnit(w, 'launcher', 124, 214, 'long');
    placeUnit(w, 'launcher', 166, 214, 'long');
    placeUnit(w, 'launcher', 144, 206, 'high');
    w.autoFire = true;
    startWave(w);

    const dt = CONFIG.sim.fixedDt;
    let sawRevealedDecoy = false;
    for (let i = 0; i < 60 * 50 && w.phase === 'wave'; i++) {
      stepWorld(w, dt);
      if (w.missiles.some((m) => m.def.isDecoy && m.revealedDecoy)) {
        sawRevealedDecoy = true;
        break;
      }
    }
    expect(sawRevealedDecoy).toBe(true);

    // Verify decoys have damage === 0 in data catalog.
    const decoys = w.missiles.filter((m) => m.def.isDecoy);
    expect(decoys.length).toBeGreaterThan(0);
    for (const d of decoys) expect(d.def.damage).toBe(0);
  });

  it('respects interceptor altitude ceiling (short-range cannot hit high ballistic apex, high-alt can)', () => {
    const t = generateTerrain();
    const w = createWorld(t);

    placeUnit(w, 'radar', 150, 204, 'search');
    placeUnit(w, 'launcher', 132, 218, 'short');
    placeUnit(w, 'launcher', 156, 218, 'high');
    startWave(w);

    // Advance until a ballistic missile is flying high above short-range ceiling (> 27m) and tracked.
    const dt = CONFIG.sim.fixedDt;
    let highBallisticId: number | null = null;
    for (let i = 0; i < 60 * 20; i++) {
      stepWorld(w, dt);
      const b = w.missiles.find(
        (m) =>
          m.status === 'flying' &&
          m.tracked &&
          m.threatId === 'ballistic' &&
          m.reportedPos.y > getInterceptorDef('short').maxAltitude + 2,
      );
      if (b) {
        highBallisticId = b.id;
        break;
      }
    }

    expect(highBallisticId).not.toBeNull();
    const shortRes = fireInterceptor(w, highBallisticId!, 'short');
    expect(shortRes.ok).toBe(false);
    expect(shortRes.reason).toContain('too high');

    const highRes = fireInterceptor(w, highBallisticId!, 'high');
    expect(highRes.ok).toBe(true);
    expect(ammoRemainingByVariant(w, 'high')).toBe(getInterceptorDef('high').ammoPerLauncher - 1);
  });
});
