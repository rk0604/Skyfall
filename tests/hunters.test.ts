import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { computeCoverageMask } from '../src/sim/coverage';
import { createWave } from '../src/sim/missiles';
import { BIOME, type Terrain } from '../src/sim/terrain';
import { vec3 } from '../src/sim/vec3';
import {
  createWorld,
  destroyPlacedUnit,
  isPositionTracked,
  placeUnit,
  startWave,
  stepWorld,
  totalAmmoRemaining,
} from '../src/sim/world';

function makeFlatTerrain(): Terrain {
  const width = 4000;
  const depth = 4000;
  const cellSize = 4;
  const gw = width / cellSize;
  const gd = depth / cellSize;
  return {
    width,
    depth,
    cellSize,
    gridWidth: gw,
    gridDepth: gd,
    seed: 1,
    heights: new Uint8Array(gw * gd).fill(12),
    losHeights: new Uint8Array(gw * gd).fill(12),
    biomes: new Uint8Array(gw * gd).fill(BIOME.MOUNTAIN),
    passes: [],
    river: [],
    treeData: new Float32Array(0),
    treeCount: 0,
    rockData: new Float32Array(0),
    rockCount: 0,
  };
}

describe('8D launcher hunters, unit destruction, coverage update & wave generation', () => {
  it('limits hunter count so one wave can never wipe out every defence unit', () => {
    const t = makeFlatTerrain();

    // With only 1 placed unit -> 0 hunters (cannot wipe out the sole defence).
    const w1 = createWorld(t);
    placeUnit(w1, 'radar', 2000, 2800, 'search');
    startWave(w1, { seed: 4242 });
    expect(w1.missiles.filter((m) => m.threatId === 'hunter').length).toBe(0);

    // With 5 placed units -> 1..maxHuntersPerWave hunters, strictly fewer than placed units.
    const w5 = createWorld(t);
    placeUnit(w5, 'radar', 1800, 2800, 'search');
    placeUnit(w5, 'radar', 2200, 2800, 'search');
    placeUnit(w5, 'launcher', 1850, 2950, 'short');
    placeUnit(w5, 'launcher', 2000, 2950, 'long');
    placeUnit(w5, 'launcher', 2150, 2950, 'high');
    startWave(w5, { seed: 4242 });

    const hunters = w5.missiles.filter((m) => m.threatId === 'hunter');
    expect(hunters.length).toBeGreaterThanOrEqual(1);
    expect(hunters.length).toBeLessThanOrEqual(CONFIG.missiles.maxHuntersPerWave);
    expect(hunters.length).toBeLessThan(w5.units.length);
    for (const h of hunters) {
      expect(h.targetKind).toBe('unit');
      expect(h.targetUnitId).toBeDefined();
      expect(h.targetUnitLabel).toBeTruthy();
      expect(h.targetPos).toBeDefined();
    }
  });

  it('destroys a targeted radar to remove its coverage and destroys a launcher to lose its ammo', () => {
    const t = makeFlatTerrain();
    const w = createWorld(t);

    const radar = placeUnit(w, 'radar', 2000, 2800, 'search')!;
    const launcher = placeUnit(w, 'launcher', 2000, 2950, 'long')!;
    startWave(w, { seed: 7777 });

    const probe = vec3(2000, 80, 2400);
    expect(isPositionTracked(w, probe)).toBe(true);
    const covBefore = computeCoverageMask(
      t,
      w.units.filter((u) => u.type === 'radar' && !u.destroyed).map((u) => ({ eyePos: u.eyePos, range: u.range })),
      80,
    );
    expect(covBefore.some((v) => v > 0)).toBe(true);

    const covVerBefore = w.radarCoverageVersion;
    expect(destroyPlacedUnit(w, radar.id)).not.toBeNull();
    expect(radar.destroyed).toBe(true);
    expect(w.radarCoverageVersion).toBe(covVerBefore + 1);
    expect(isPositionTracked(w, probe)).toBe(false);

    // Recomputed coverage mask with surviving radars is now completely empty!
    const covAfter = computeCoverageMask(
      t,
      w.units.filter((u) => u.type === 'radar' && !u.destroyed).map((u) => ({ eyePos: u.eyePos, range: u.range })),
      80,
    );
    expect(covAfter.some((v) => v > 0)).toBe(false);

    // Destroying the launcher immediately removes all its ammo!
    expect(totalAmmoRemaining(w)).toBe(launcher.maxAmmo);
    expect(destroyPlacedUnit(w, launcher.id)).not.toBeNull();
    expect(launcher.destroyed).toBe(true);
    expect(launcher.ammo).toBe(0);
    expect(totalAmmoRemaining(w)).toBe(0);
  });

  it('hunter missile flies to its aimed defence unit and destroys it on impact', () => {
    const t = makeFlatTerrain();
    const w = createWorld(t);
    placeUnit(w, 'radar', 1900, 2800, 'search');
    placeUnit(w, 'launcher', 2100, 2800, 'long');
    startWave(w, { seed: 9001 });

    const hunter = w.missiles.find((m) => m.threatId === 'hunter')!;
    expect(hunter).toBeDefined();
    const targetUnit = w.units.find((u) => u.id === hunter.targetUnitId)!;
    expect(targetUnit).toBeDefined();

    // Let only the hunter fly (no interceptors fired).
    for (const m of w.missiles) {
      if (m.id !== hunter.id) m.status = 'destroyed';
    }

    const dt = CONFIG.sim.fixedDt;
    for (let i = 0; i < 60 * 30 && hunter.status !== 'impacted'; i++) {
      stepWorld(w, dt);
    }

    expect(hunter.status).toBe('impacted');
    expect(targetUnit.destroyed).toBe(true);
    expect(w.unitsDestroyed).toBe(1);
  });

  it('generates deterministic waves from a seed, varies across random seeds, and respects custom count & spawn frequency', () => {
    const t = makeFlatTerrain();

    const a = createWave(t, [], { seed: 12345, count: 22, spawnRateMult: 1.0 });
    const b = createWave(t, [], { seed: 12345, count: 22, spawnRateMult: 1.0 });
    const c = createWave(t, [], { seed: 99999, count: 22, spawnRateMult: 1.0 });
    const fast = createWave(t, [], { seed: 12345, count: 22, spawnRateMult: 2.5 });

    expect(a.length).toBe(22);
    expect(a.map((m) => m.threatId)).toEqual(b.map((m) => m.threatId));
    expect(a.map((m) => m.spawnTime)).toEqual(b.map((m) => m.spawnTime));

    // Different seed changes routes / threat order.
    const sameRoutes = a.every((m, idx) => m.routeIndex === c[idx].routeIndex);
    expect(sameRoutes).toBe(false);

    // Higher spawn frequency compresses total wave spawn duration cleanly.
    const spanNormal = a[a.length - 1].spawnTime - a[0].spawnTime;
    const spanFast = fast[fast.length - 1].spawnTime - fast[0].spawnTime;
    expect(spanFast).toBeCloseTo(spanNormal / 2.5, 4);
  });
});
