import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { evaluateRoadSegment, getIntactBridges } from '../src/sim/roads';
import { BIOME, generateTerrain, heightAt, type Terrain } from '../src/sim/terrain';
import {
  createWorld,
  destroyBridge,
  destroyTruck,
  placeRoadSegment,
  placeUnit,
  startWave,
  stepWorld,
} from '../src/sim/world';

/** Deterministic synthetic valley with a flat east-west river band and a steep cliff on the west, matching CONFIG map scale. */
function makeLogisticsTestTerrain(): Terrain {
  const width = CONFIG.terrain.width;
  const depth = CONFIG.terrain.depth;
  const cellSize = CONFIG.terrain.cellSize;
  const s = width / 1000;
  const gridWidth = Math.round(width / cellSize);
  const gridDepth = Math.round(depth / cellSize);
  const baseH = CONFIG.terrain.cityGroundHeight;
  const heights = new Uint8Array(gridWidth * gridDepth).fill(baseH);
  const losHeights = new Uint8Array(gridWidth * gridDepth).fill(baseH);
  const biomes = new Uint8Array(gridWidth * gridDepth).fill(BIOME.MOUNTAIN);

  for (let cz = 0; cz < gridDepth; cz++) {
    const wz = (cz + 0.5) * cellSize;
    for (let cx = 0; cx < gridWidth; cx++) {
      const wx = (cx + 0.5) * cellSize;
      const idx = cz * gridWidth + cx;
      // Straight river channel
      if (wz >= 580 * s && wz < 616 * s) {
        heights[idx] = CONFIG.terrain.riverBedHeight;
        losHeights[idx] = CONFIG.terrain.riverBedHeight;
        biomes[idx] = BIOME.RIVER;
      }
      // Steep sheer cliff on the far west to test slope rejection.
      if (wx >= 100 * s && wx <= 220 * s && wz >= 400 * s && wz <= 520 * s) {
        const ramp = Math.max(0, 1 - Math.abs(wx - 160 * s) / (36 * s));
        const h = Math.round((baseH + ramp * 140) / cellSize) * cellSize;
        heights[idx] = h;
        losHeights[idx] = h;
      }
    }
  }

  return {
    width,
    depth,
    cellSize,
    gridWidth,
    gridDepth,
    seed: 999,
    heights,
    losHeights,
    biomes,
    passes: [],
    river: [
      { x: 0, z: 598 * s, width: 36 * s, t: 0 },
      { x: width, z: 598 * s, width: 36 * s, t: 1 },
    ],
    treeData: new Float32Array(0),
    treeCount: 0,
    rockData: new Float32Array(0),
    rockCount: 0,
  };
}

describe('7C roads, bridges, cached pathfinding, resupply & airspace ceiling', () => {
  it('rejects steep slopes with a clear message and charges more for river bridges', () => {
    const t = makeLogisticsTestTerrain();
    const s = t.width / 1000;

    // Climb straight up the steep western cliff -> rejected with clear slope message.
    const steep = evaluateRoadSegment(t, 110 * s, 460 * s, 165 * s, 460 * s);
    expect(steep.ok).toBe(false);
    expect(steep.reason?.toLowerCase()).toContain('slope');

    // Flat ground road vs river crossing of identical length.
    const flatRoad = evaluateRoadSegment(t, CONFIG.depot.x, CONFIG.depot.z, CONFIG.depot.x, 692 * s);
    const bridgeRoad = evaluateRoadSegment(t, CONFIG.depot.x, 660 * s, CONFIG.depot.x, 540 * s);
    expect(flatRoad.ok).toBe(true);
    expect(flatRoad.bridgeCount).toBe(0);
    expect(bridgeRoad.ok).toBe(true);
    expect(bridgeRoad.bridgeCount).toBe(1);
    expect(bridgeRoad.totalCost).toBeGreaterThan(flatRoad.totalCost);
  });

  it('supports mid-wave road placement and recalculates routes ONLY when the network changes', () => {
    const t = makeLogisticsTestTerrain();
    const w = createWorld(t);
    const s = t.width / 1000;

    placeUnit(w, 'radar', 500 * s, 740 * s, 'search');
    const launcher = placeUnit(w, 'launcher', 500 * s, 340 * s, 'long')!;
    expect(launcher.hasRoadRoute).toBe(false);

    // Start wave with no road -> empty launcher gets no resupply.
    startWave(w);
    launcher.ammo = 0;
    const recomputesBefore = w.routeRecomputeCount;

    // Step 2 full seconds (120 fixed ticks) without modifying roads -> ZERO recomputes!
    for (let i = 0; i < 120; i++) {
      stepWorld(w, CONFIG.sim.fixedDt);
    }
    expect(w.routeRecomputeCount).toBe(recomputesBefore);
    expect(launcher.resupplyState).toBe('no-route');
    expect(w.trucks.length).toBe(0);

    // Build road + bridge mid-wave from Depot -> across river -> launcher!
    const budgetBefore = w.budget;
    const seg1 = placeRoadSegment(w, CONFIG.depot.x, CONFIG.depot.z, 500 * s, 650 * s);
    const seg2 = placeRoadSegment(w, 500 * s, 650 * s, 500 * s, 345 * s);
    expect(seg1.ok).toBe(true);
    expect(seg2.ok).toBe(true);
    expect(seg2.bridgeCount).toBe(1);
    expect(w.budget).toBe(budgetBefore - seg1.cost - seg2.cost);
    expect(w.routeRecomputeCount).toBe(recomputesBefore + 2);
    expect(launcher.hasRoadRoute).toBe(true);
    expect(launcher.estimatedTripSec).toBeGreaterThanOrEqual(18);
    expect(launcher.estimatedTripSec).toBeLessThanOrEqual(42);
  });

  it('blocks resupply when the only bridge is destroyed and reroutes when an alternate bridge exists', () => {
    const t = makeLogisticsTestTerrain();
    const w = createWorld(t);
    const s = t.width / 1000;

    placeUnit(w, 'radar', 500 * s, 740 * s, 'search');
    const launcher = placeUnit(w, 'launcher', 500 * s, 450 * s, 'long')!;

    // Build main supply route from Depot across River Bridge #1 to launcher.
    expect(placeRoadSegment(w, CONFIG.depot.x, CONFIG.depot.z, 500 * s, 650 * s).ok).toBe(true);
    expect(placeRoadSegment(w, 500 * s, 650 * s, 500 * s, 450 * s).ok).toBe(true);
    expect(launcher.hasRoadRoute).toBe(true);

    const bridges = getIntactBridges(w.roadGraph);
    expect(bridges.length).toBe(1);
    const bridgeId = bridges[0].id;

    startWave(w);
    launcher.ammo = 0;
    stepWorld(w, CONFIG.sim.fixedDt);
    expect(w.trucks.length).toBe(1);
    expect(launcher.resupplyState).toBe('en-route');

    // Destroy the sole bridge -> route cache recalculates once, truck aborts, launcher loses route!
    const recomputesBefore = w.routeRecomputeCount;
    expect(destroyBridge(w, bridgeId)).toBe(true);
    expect(w.routeRecomputeCount).toBe(recomputesBefore + 1);
    expect(launcher.hasRoadRoute).toBe(false);
    expect(launcher.resupplyState).toBe('no-route');

    // Now build an alternate detour road & Bridge #2 -> route automatically restores!
    expect(placeRoadSegment(w, 500 * s, 650 * s, 620 * s, 650 * s).ok).toBe(true);
    expect(placeRoadSegment(w, 620 * s, 650 * s, 620 * s, 450 * s).ok).toBe(true);
    expect(placeRoadSegment(w, 620 * s, 450 * s, 500 * s, 450 * s).ok).toBe(true);
    expect(launcher.hasRoadRoute).toBe(true);
    expect(getIntactBridges(w.roadGraph).length).toBe(1);
  });

  it('dispatches a truck, drives the road network, reloads the empty launcher, and handles truck destruction', () => {
    const t = makeLogisticsTestTerrain();
    const w = createWorld(t);
    const s = t.width / 1000;

    placeUnit(w, 'radar', 500 * s, 740 * s, 'search');
    const launcher = placeUnit(w, 'launcher', 500 * s, 440 * s, 'short')!;
    expect(placeRoadSegment(w, CONFIG.depot.x, CONFIG.depot.z, 500 * s, 650 * s).ok).toBe(true);
    expect(placeRoadSegment(w, 500 * s, 650 * s, 500 * s, 440 * s).ok).toBe(true);

    startWave(w);
    // Freeze threats pending so we can cleanly verify the full truck trip + reload cycle.
    for (const m of w.missiles) m.status = 'destroyed';
    w.missiles[0].status = 'pending';
    (w.missiles[0] as { spawnTime: number }).spawnTime = 9999;

    launcher.ammo = 0;
    const dt = CONFIG.sim.fixedDt;

    // 1. Dispatch truck & test destroying the first truck triggers a replacement after cooldown.
    stepWorld(w, dt);
    expect(w.trucks.length).toBe(1);
    const firstTruckId = w.trucks[0].id;
    expect(destroyTruck(w, firstTruckId)).toBe(true);
    expect(w.trucksDestroyed).toBe(1);
    expect(launcher.assignedTruckId).toBeNull();

    // 2. Step through respawn cooldown, full road drive, and 6s reload time!
    let sawEnRoute = false;
    let sawReloading = false;
    let reloadedAt = -1;
    for (let i = 0; i < 60 * 50; i++) {
      stepWorld(w, dt);
      if (launcher.resupplyState === 'en-route') sawEnRoute = true;
      if (launcher.resupplyState === 'reloading') sawReloading = true;
      if (launcher.ammo === launcher.maxAmmo) {
        reloadedAt = w.time;
        break;
      }
    }

    expect(sawEnRoute).toBe(true);
    expect(sawReloading).toBe(true);
    expect(launcher.ammo).toBe(launcher.maxAmmo);
    expect(reloadedAt).toBeGreaterThan(15);
    expect(reloadedAt).toBeLessThan(45);
  });

  it('enforces the hard playable airspace altitude ceiling on all missiles and interceptors', () => {
    const t = generateTerrain();
    const w = createWorld(t);
    const s = t.width / 1000;
    placeUnit(w, 'radar', 306 * s, 686 * s, 'search');
    placeUnit(w, 'radar', 562 * s, 518 * s, 'mobile');
    placeUnit(w, 'radar', 674 * s, 720 * s, 'fire-control', 0.35);
    placeUnit(w, 'launcher', 500 * s, 714 * s, 'high');
    placeUnit(w, 'launcher', 430 * s, 742 * s, 'long');
    w.autoFire = true;
    startWave(w);

    const maxAllowed = CONFIG.airspace.maxAltitude;
    let peakMissileY = 0;
    let peakIcY = 0;

    for (let i = 0; i < 60 * 45 && w.phase === 'wave'; i++) {
      stepWorld(w, CONFIG.sim.fixedDt);
      for (const m of w.missiles) {
        if (m.status === 'flying') {
          if (m.pos.y > peakMissileY) peakMissileY = m.pos.y;
          expect(m.pos.y).toBeLessThanOrEqual(maxAllowed + 1e-4);
        }
      }
      for (const ic of w.interceptors) {
        if (ic.status === 'flying') {
          if (ic.pos.y > peakIcY) peakIcY = ic.pos.y;
          expect(ic.pos.y).toBeLessThanOrEqual(maxAllowed + 1e-4);
        }
      }
    }

    expect(peakMissileY).toBeGreaterThan(80);
    expect(peakMissileY).toBeLessThanOrEqual(maxAllowed + 1e-4);
    expect(peakIcY).toBeLessThanOrEqual(maxAllowed + 1e-4);
    expect(heightAt(t, CONFIG.depot.x, CONFIG.depot.z)).toBe(CONFIG.terrain.cityGroundHeight);
  }, 15_000);

  it('builds bridges cleanly across the real generated river without riverbank slope false-positives', () => {
    const t = generateTerrain(CONFIG.terrain, CONFIG.city, 1337);
    // Pick a valley midpoint along the real carved river and cross perpendicular to it.
    const idx = Math.floor(t.river.length * 0.65);
    const mid = t.river[idx];
    const prev = t.river[idx - 1];
    const next = t.river[idx + 1];
    const tx = next.x - prev.x;
    const tz = next.z - prev.z;
    const len = Math.hypot(tx, tz) || 1;
    const nx = -tz / len;
    const nz = tx / len;
    const spanHalf = mid.width * 0.5 + 36;

    const ev = evaluateRoadSegment(
      t,
      mid.x - nx * spanHalf,
      mid.z - nz * spanHalf,
      mid.x + nx * spanHalf,
      mid.z + nz * spanHalf,
    );
    expect(ev.ok, ev.reason).toBe(true);
    expect(ev.bridgeCount).toBe(1);
    expect(ev.bridgeLength).toBeGreaterThan(15);
  });
});
