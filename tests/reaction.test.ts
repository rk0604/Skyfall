import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { getInterceptorDef } from '../src/sim/catalog';
import { buildRoute } from '../src/sim/missiles';
import { BIOME, type Terrain } from '../src/sim/terrain';
import {
  createWorld,
  fireInterceptor,
  getReactionProgress,
  placeUnit,
  startWave,
  stepWorld,
} from '../src/sim/world';

/** Flat test terrain with an optional ridge wall in the middle to test track-loss timer reset. */
function makeReactionTerrain(withRidge = false): Terrain {
  const width = 4000;
  const depth = 4000;
  const cellSize = 4;
  const gw = width / cellSize;
  const gd = depth / cellSize;
  const heights = new Uint8Array(gw * gd).fill(12);
  const losHeights = new Uint8Array(gw * gd).fill(12);
  const biomes = new Uint8Array(gw * gd).fill(BIOME.MOUNTAIN);

  if (withRidge) {
    // Tall wall at x ∈ [1600, 2300], z ∈ [2500, 2560] (height 200 m)
    // casting a crisp radar shadow behind z = 2500 for a radar at (2000, 2800).
    for (let cz = Math.floor(2500 / cellSize); cz <= Math.floor(2560 / cellSize); cz++) {
      for (let cx = Math.floor(1600 / cellSize); cx <= Math.floor(2300 / cellSize); cx++) {
        const idx = cz * gw + cx;
        heights[idx] = 200;
        losHeights[idx] = 200;
      }
    }
  }

  return {
    width,
    depth,
    cellSize,
    gridWidth: gw,
    gridDepth: gd,
    seed: 1,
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

describe('8A launcher reaction time & track-loss timer reset', () => {
  it('configures 2.0 s reaction time for S-400 (high) and 1.0 s for Short & Long', () => {
    expect(getInterceptorDef('high').name).toContain('S-400');
    expect(getInterceptorDef('high').reactionTimeSec).toBe(2.0);
    expect(getInterceptorDef('short').reactionTimeSec).toBe(1.0);
    expect(getInterceptorDef('long').reactionTimeSec).toBe(1.0);
  });

  it('blocks firing until 1 s for Short/Long and 2 s for S-400 High-Alt, then allows firing', () => {
    const t = makeReactionTerrain(false);
    const w = createWorld(t);

    expect(placeUnit(w, 'radar', 2000, 2800, 'search')).not.toBeNull();
    expect(placeUnit(w, 'launcher', 1900, 2900, 'short')).not.toBeNull();
    expect(placeUnit(w, 'launcher', 2000, 2900, 'long')).not.toBeNull();
    expect(placeUnit(w, 'launcher', 2100, 2900, 'high')).not.toBeNull();
    startWave(w);

    // Replace missiles with a single clean inbound cruise missile starting inside radar & launcher range.
    const m = w.missiles[0];
    for (let i = 1; i < w.missiles.length; i++) w.missiles[i].status = 'destroyed';
    const def = { ...m.def, speed: 90, baseAlt: 80, arcPeak: 0, lateralAmp: 0, verticalAmp: 0 };
    const route = buildRoute(
      [
        [2000, 2380],
        [2000, 2900],
        [2000, 3500],
      ],
      def,
      0,
      t,
    );
    (m as { route: typeof route }).route = route;
    (m as { spawnTime: number }).spawnTime = 0;
    m.speed = 90;

    const dt = CONFIG.sim.fixedDt;

    // Step 0.5 s: tracked, but neither Short/Long (1 s) nor High-Alt S-400 (2 s) may fire!
    for (let i = 0; i < 30; i++) stepWorld(w, dt);
    expect(m.tracked).toBe(true);
    expect(m.continuousTrackSec).toBeGreaterThan(0.45);
    expect(m.continuousTrackSec).toBeLessThan(0.6);

    const shortEarly = fireInterceptor(w, m.id, 'short');
    const longEarly = fireInterceptor(w, m.id, 'long');
    const highEarly = fireInterceptor(w, m.id, 'high');
    expect(shortEarly.ok).toBe(false);
    expect(shortEarly.reason?.toLowerCase()).toContain('lock');
    expect(longEarly.ok).toBe(false);
    expect(highEarly.ok).toBe(false);

    // Step another 0.6 s (total ~1.1 s): Short & Long are unlocked, S-400 High-Alt is STILL locked!
    for (let i = 0; i < 36; i++) stepWorld(w, dt);
    expect(getReactionProgress(m, 'short').ready).toBe(true);
    expect(getReactionProgress(m, 'long').ready).toBe(true);
    expect(getReactionProgress(m, 'high').ready).toBe(false);

    expect(fireInterceptor(w, m.id, 'high').ok).toBe(false);
    expect(fireInterceptor(w, m.id, 'short').ok).toBe(true);
    expect(fireInterceptor(w, m.id, 'long').ok).toBe(true);

    // Clear those two interceptors before they hit so we can verify S-400 unlocking at >= 2.0 s.
    w.interceptors = [];

    // Step another 1.0 s (total ~2.1 s): S-400 High-Alt now unlocks and fires cleanly!
    for (let i = 0; i < 60; i++) stepWorld(w, dt);
    expect(getReactionProgress(m, 'high').ready).toBe(true);
    expect(fireInterceptor(w, m.id, 'high').ok).toBe(true);
  });

  it('resets the reaction timer immediately to 0 when radar track is lost and re-acquires cleanly', () => {
    const t = makeReactionTerrain(true);
    const w = createWorld(t);

    // Radar south of the ridge at (2000, 2800), with a tall 180 m ridge at z ∈ [2500, 2560].
    // Target flies north->south across a side clearing, dips behind the ridge shadow, then re-emerges!
    expect(placeUnit(w, 'radar', 2000, 2800, 'search')).not.toBeNull();
    expect(placeUnit(w, 'launcher', 2000, 2900, 'long')).not.toBeNull();
    startWave(w);

    const m = w.missiles[0];
    for (let i = 1; i < w.missiles.length; i++) w.missiles[i].status = 'destroyed';

    // Route starts in clear air east of the ridge (2460, 2620), flies northwest behind the 200 m ridge
    // at (2000, 2320) so radar LOS drops, then emerges back south of the ridge at (2000, 2680)!
    const def = { ...m.def, speed: 140, baseAlt: 70, arcPeak: 0, lateralAmp: 0, verticalAmp: 0 };
    const route = buildRoute(
      [
        [2460, 2620],
        [2420, 2420],
        [2000, 2320],
        [1520, 2530],
        [2000, 2720],
        [2000, 3500],
      ],
      def,
      0,
    );
    (m as { route: typeof route }).route = route;
    (m as { spawnTime: number }).spawnTime = 0;
    m.speed = 140;

    const dt = CONFIG.sim.fixedDt;
    let peakBeforeDrop = 0;
    let sawTrackLostReset = false;
    let reacquiredAfterReset = false;

    for (let i = 0; i < 60 * 25; i++) {
      stepWorld(w, dt);
      if (m.status !== 'flying') break;
      if (!sawTrackLostReset) {
        if (m.tracked) {
          if (m.continuousTrackSec > peakBeforeDrop) peakBeforeDrop = m.continuousTrackSec;
        } else if (peakBeforeDrop > 0.3) {
          // Track dropped behind the ridge: timer MUST reset to 0 immediately!
          expect(m.continuousTrackSec).toBe(0);
          expect(getReactionProgress(m, 'long').ready).toBe(false);
          sawTrackLostReset = true;
        }
      } else if (m.tracked && m.continuousTrackSec >= 1.0) {
        reacquiredAfterReset = true;
        break;
      }
    }

    expect(peakBeforeDrop).toBeGreaterThan(0.3);
    expect(sawTrackLostReset).toBe(true);
    expect(reacquiredAfterReset).toBe(true);
    expect(fireInterceptor(w, m.id, 'long').ok).toBe(true);
  });

  it('enforces the exact same reaction timer in Auto-Fire mode (including 2.0 s for S-400)', () => {
    const t = makeReactionTerrain(false);
    const w = createWorld(t);

    expect(placeUnit(w, 'radar', 2000, 2800, 'search')).not.toBeNull();
    expect(placeUnit(w, 'launcher', 2000, 2900, 'high')).not.toBeNull(); // Only S-400 placed -> must wait 2.0 s!
    w.autoFire = true;
    startWave(w);

    const m = w.missiles[0];
    for (let i = 1; i < w.missiles.length; i++) w.missiles[i].status = 'destroyed';
    const def = { ...m.def, speed: 90, baseAlt: 100, arcPeak: 0, lateralAmp: 0, verticalAmp: 0 };
    const route = buildRoute(
      [
        [2000, 2320],
        [2000, 2900],
        [2000, 3500],
      ],
      def,
      0,
      t,
    );
    (m as { route: typeof route }).route = route;
    (m as { spawnTime: number }).spawnTime = 0;
    m.speed = 90;

    const dt = CONFIG.sim.fixedDt;
    let firstFireTrackSec = -1;
    for (let i = 0; i < 60 * 5; i++) {
      stepWorld(w, dt);
      if (w.interceptorsFired > 0 && firstFireTrackSec < 0) {
        firstFireTrackSec = m.continuousTrackSec;
        break;
      }
    }

    expect(w.interceptorsFired).toBe(1);
    expect(firstFireTrackSec).toBeGreaterThanOrEqual(2.0 - dt);
  });
});
