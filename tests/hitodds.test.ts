import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { getThreatDef, INTERCEPTOR_CATALOG } from '../src/sim/catalog';
import { buildRoute, type Missile } from '../src/sim/missiles';
import { BIOME, type Terrain } from '../src/sim/terrain';
import { vec3 } from '../src/sim/vec3';
import {
  computeHitChance,
  createWorld,
  estimateHitChanceForMissile,
  fireInterceptor,
  placeUnit,
  startWave,
  stepWorld,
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

function makeMockMissile(overrides: Partial<Missile> = {}): Missile {
  const def = getThreatDef('cruise');
  const route = buildRoute(
    [
      [2000, 2200],
      [2000, 3500],
    ],
    def,
    0,
  );
  return {
    id: 1,
    routeIndex: 0,
    threatId: 'cruise',
    def,
    spawnTime: 0,
    route,
    targetKind: 'city',
    status: 'flying',
    distance: 0,
    pos: vec3(2000, 80, 2600),
    prevPos: vec3(2000, 80, 2600),
    dir: vec3(0, 0, 1),
    speed: def.speed,
    tracked: true,
    reportedPos: vec3(2000, 80, 2600),
    prevReportedPos: vec3(2000, 80, 2600),
    lastScanTime: 0,
    trackAccumSec: 5,
    continuousTrackSec: 5,
    seaClutterAccum: 5,
    revealedDecoy: false,
    dodgesRemaining: 0,
    dodgeCooldown: 0,
    dodgeOffset: vec3(0, 0, 0),
    dodgeVel: vec3(0, 0, 0),
    dodgeTimeLeft: 0,
    dodgesRevealed: false,
    speedMult: 1,
    history: [vec3(2000, 80, 2600)],
    ...overrides,
  };
}

describe('8B probabilistic hit odds & miss fly-past behavior', () => {
  it('always bounds hit odds strictly between 35% and 90% across extreme inputs', () => {
    const { minChance, maxChance } = CONFIG.hitProbability;
    expect(minChance).toBeCloseTo(0.35, 5);
    expect(maxChance).toBeCloseTo(0.90, 5);

    const launcherPos = vec3(2000, 20, 2800);

    // Extreme easy target: point-blank, slow, zero weave
    const easyDef = { ...getThreatDef('cruise'), lateralAmp: 0, verticalAmp: 0, maxDodges: 0 };
    const easy = makeMockMissile({
      def: easyDef,
      speed: 40,
      pos: vec3(2000, 40, 2790),
      reportedPos: vec3(2000, 40, 2790),
    });

    // Extreme hard target: beyond max range, ultra-fast, heavy weave, actively dodging
    const hardDef = { ...getThreatDef('evasive'), lateralAmp: 60, verticalAmp: 40, maxDodges: 2 };
    const hard = makeMockMissile({
      def: hardDef,
      speed: 650,
      pos: vec3(2000, 180, 1200),
      reportedPos: vec3(2000, 180, 1200),
      dodgesRemaining: 2,
      dodgeTimeLeft: 0.25,
    });

    for (const ic of INTERCEPTOR_CATALOG) {
      const pEasy = computeHitChance(ic.id, launcherPos, easy);
      const pHard = computeHitChance(ic.id, launcherPos, hard);
      expect(pEasy).toBeGreaterThanOrEqual(minChance);
      expect(pEasy).toBeLessThanOrEqual(maxChance);
      expect(pHard).toBeGreaterThanOrEqual(minChance);
      expect(pHard).toBeLessThanOrEqual(maxChance);
      expect(pEasy).toBeGreaterThan(pHard);
    }

    // Specific monotonic checks: closer range & slower non-weaving target yield higher odds.
    const nearM = makeMockMissile({ reportedPos: vec3(2000, 80, 2680) });
    const farM = makeMockMissile({ reportedPos: vec3(2000, 80, 2050) });
    expect(computeHitChance('long', launcherPos, nearM)).toBeGreaterThan(
      computeHitChance('long', launcherPos, farM),
    );

    const slowM = makeMockMissile({ speed: 185, reportedPos: vec3(2000, 80, 2400) });
    const fastM = makeMockMissile({ speed: 340, reportedPos: vec3(2000, 80, 2400) });
    expect(computeHitChance('long', launcherPos, slowM)).toBeGreaterThan(
      computeHitChance('long', launcherPos, fastM),
    );

    const steadyM = makeMockMissile({
      def: { ...getThreatDef('cruise'), lateralAmp: 2, verticalAmp: 2 },
      reportedPos: vec3(2000, 80, 2400),
    });
    const dodgingM = makeMockMissile({
      def: getThreatDef('evasive'),
      dodgesRemaining: 2,
      dodgeTimeLeft: 0.3,
      reportedPos: vec3(2000, 80, 2400),
    });
    expect(computeHitChance('long', launcherPos, steadyM)).toBeGreaterThan(
      computeHitChance('long', launcherPos, dodgingM),
    );
  });

  it('on a miss roll, target survives, interceptor flies past and self-destructs without re-rolling', () => {
    const t = makeFlatTerrain();
    const w = createWorld(t);

    expect(placeUnit(w, 'radar', 2000, 2800, 'search')).not.toBeNull();
    expect(placeUnit(w, 'launcher', 2000, 2900, 'long')).not.toBeNull();
    startWave(w);

    const m = w.missiles[0];
    for (let i = 1; i < w.missiles.length; i++) w.missiles[i].status = 'destroyed';
    const def = { ...getThreatDef('cruise'), speed: 140, baseAlt: 90, arcPeak: 0, lateralAmp: 0, verticalAmp: 0 };
    const route = buildRoute(
      [
        [2000, 2450],
        [2000, 3500],
      ],
      def,
      0,
      t,
    );
    (m as { route: typeof route }).route = route;
    (m as { spawnTime: number }).spawnTime = 0;
    m.speed = 140;

    // Force a guaranteed MISS roll (0.99 >= maxChance 0.90) while keeping deterministic RNG interface.
    w.rng = () => 0.99;

    const dt = CONFIG.sim.fixedDt;
    // Step 1.1 s to acquire 1.0 s reaction lock.
    for (let i = 0; i < 66; i++) stepWorld(w, dt);

    const est = estimateHitChanceForMissile(w, m, 'long');
    expect(est.inRange).toBe(true);
    expect(est.chance).toBeGreaterThanOrEqual(0.35);
    expect(est.chance).toBeLessThanOrEqual(0.90);

    const fired = fireInterceptor(w, m.id, 'long');
    expect(fired.ok).toBe(true);
    const ic = fired.interceptor!;

    let sawMissFlyPast = false;
    let missPosAtRoll = vec3(0, 0, 0);
    for (let i = 0; i < 60 * 6; i++) {
      stepWorld(w, dt);
      if (ic.missedTarget && ic.status === 'flying' && !sawMissFlyPast) {
        sawMissFlyPast = true;
        missPosAtRoll = { ...ic.pos };
      }
      if (ic.status !== 'flying') break;
    }

    // Target survived the miss; interceptor flew past and self-destructed cleanly!
    expect(sawMissFlyPast).toBe(true);
    expect(w.interceptorsMissed).toBe(1);
    expect(m.status).toBe('flying');
    expect(ic.status).toBe('expired');
    const flyPastDist = Math.hypot(ic.pos.x - missPosAtRoll.x, ic.pos.z - missPosAtRoll.z);
    expect(flyPastDist).toBeGreaterThan(40);
  });

  it('on a hit roll, destroys the target deterministically with seeded RNG', () => {
    const runWithSeed = (forcedRoll: number) => {
      const t = makeFlatTerrain();
      const w = createWorld(t);
      placeUnit(w, 'radar', 2000, 2800, 'search');
      placeUnit(w, 'launcher', 2000, 2900, 'long');
      startWave(w);

      const m = w.missiles[0];
      for (let i = 1; i < w.missiles.length; i++) w.missiles[i].status = 'destroyed';
      const def = { ...getThreatDef('cruise'), speed: 140, baseAlt: 90, arcPeak: 0, lateralAmp: 0, verticalAmp: 0 };
      const route = buildRoute(
        [
          [2000, 2450],
          [2000, 3500],
        ],
        def,
        0,
        t,
      );
      (m as { route: typeof route }).route = route;
      (m as { spawnTime: number }).spawnTime = 0;
      m.speed = 140;
      w.rng = () => forcedRoll;

      const dt = CONFIG.sim.fixedDt;
      for (let i = 0; i < 66; i++) stepWorld(w, dt);
      const res = fireInterceptor(w, m.id, 'long');
      expect(res.ok).toBe(true);
      for (let i = 0; i < 60 * 5; i++) {
        stepWorld(w, dt);
        if (res.interceptor!.status !== 'flying') break;
      }
      return { missileStatus: m.status, icStatus: res.interceptor!.status, misses: w.interceptorsMissed };
    };

    const hitRun = runWithSeed(0.05);
    expect(hitRun.missileStatus).toBe('destroyed');
    expect(hitRun.icStatus).toBe('detonated');
    expect(hitRun.misses).toBe(0);
  });
});
