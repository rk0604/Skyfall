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
      'hunter',
    ]);
    expect(INTERCEPTOR_CATALOG.map((i) => i.id)).toEqual(['short', 'long', 'high']);
  });

  it('allows placing multiple radars within budget (e.g. two Fire Control radars)', () => {
    const t = generateTerrain();
    const w = createWorld(t);
    const s = t.width / 1000;

    const r1 = placeUnit(w, 'radar', 306 * s, 686 * s, 'fire-control', -0.4);
    const r2 = placeUnit(w, 'radar', 520 * s, 708 * s, 'fire-control', 0.4);
    expect(r1).not.toBeNull();
    expect(r2).not.toBeNull();
    expect(w.units.filter((u) => u.type === 'radar').length).toBe(2);
    expect(w.budget).toBe(CONFIG.economy.startingBudget - getRadarDef('fire-control').cost * 2);
  });

  it('enforces Fire Control narrow sector FOV', () => {
    const t = generateTerrain();
    const origin = vec3(500, 40, 700);
    expect(isWithinRadarSector(origin, vec3(500, 40, 500), 0, 105)).toBe(true);
    expect(isWithinRadarSector(origin, vec3(500, 40, 860), 0, 105)).toBe(false);
    expect(hasRadarDetection(t, origin, vec3(500, 40, 860), 275, 0, 105)).toBe(false);
  });

  it('reveals decoy threats after sustained tracking and deals zero city damage', () => {
    const t = generateTerrain();
    const w = createWorld(t);
    const s = t.width / 1000;

    placeUnit(w, 'radar', 306 * s, 686 * s, 'search');
    placeUnit(w, 'radar', 562 * s, 548 * s, 'mobile');
    placeUnit(w, 'radar', 674 * s, 686 * s, 'fire-control', 0.35);
    placeUnit(w, 'launcher', 382 * s, 778 * s, 'short');
    placeUnit(w, 'launcher', 618 * s, 778 * s, 'short');
    placeUnit(w, 'launcher', 430 * s, 742 * s, 'long');
    placeUnit(w, 'launcher', 576 * s, 742 * s, 'long');
    placeUnit(w, 'launcher', 500 * s, 714 * s, 'high');
    w.autoFire = true;
    startWave(w);

    const dt = CONFIG.sim.fixedDt;
    let sawRevealedDecoy = false;
    for (let i = 0; i < 60 * 60 && w.phase === 'wave'; i++) {
      stepWorld(w, dt);
      if (w.missiles.some((m) => m.def.isDecoy && m.revealedDecoy)) {
        sawRevealedDecoy = true;
        break;
      }
    }
    expect(sawRevealedDecoy).toBe(true);

    const decoys = w.missiles.filter((m) => m.def.isDecoy);
    expect(decoys.length).toBeGreaterThan(0);
    for (const d of decoys) expect(d.def.damage).toBe(0);
  });

  it('respects interceptor altitude ceiling (short-range cannot hit high ballistic apex, high-alt can)', () => {
    const t = generateTerrain();
    const w = createWorld(t);
    const s = t.width / 1000;

    placeUnit(w, 'radar', 520 * s, 708 * s, 'search');
    placeUnit(w, 'launcher', 458 * s, 756 * s, 'short');
    placeUnit(w, 'launcher', 542 * s, 756 * s, 'high');
    startWave(w);

    const dt = CONFIG.sim.fixedDt;
    let highBallisticId: number | null = null;
    for (let i = 0; i < 60 * 30; i++) {
      stepWorld(w, dt);
      const b = w.missiles.find(
        (m) =>
          m.status === 'flying' &&
          m.tracked &&
          m.threatId === 'ballistic' &&
          m.continuousTrackSec >= getInterceptorDef('high').reactionTimeSec &&
          m.reportedPos.y > getInterceptorDef('short').maxAltitude + 5,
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
