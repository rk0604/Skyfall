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

/** Deterministic synthetic valley with a flat east-west river band at z ∈ [580, 616) and a steep cliff on the west. */
function makeLogisticsTestTerrain(): Terrain {
  const width = 1000;
  const depth = 1000;
  const cellSize = 2;
  const gridWidth = width / cellSize;
  const gridDepth = depth / cellSize;
  const heights = new Uint8Array(gridWidth * gridDepth).fill(8);
  const losHeights = new Uint8Array(gridWidth * gridDepth).fill(8);
  const biomes = new Uint8Array(gridWidth * gridDepth).fill(BIOME.MOUNTAIN);

  for (let cz = 0; cz < gridDepth; cz++) {
    const wz = (cz + 0.5) * cellSize;
    for (let cx = 0; cx < gridWidth; cx++) {
      const wx = (cx + 0.5) * cellSize;
      const idx = cz * gridWidth + cx;
      // Straight river channel at z ∈ [580, 616)
      if (wz >= 580 && wz < 616) {
        heights[idx] = CONFIG.terrain.riverBedHeight;
        losHeights[idx] = CONFIG.terrain.riverBedHeight;
        biomes[idx] = BIOME.RIVER;
      }
      // Steep sheer cliff on the far west (x < 160, z ∈ [400, 520]) to test slope rejection.
      if (wx >= 100 && wx <= 220 && wz >= 400 && wz <= 520) {
        const ramp = Math.max(0, 1 - Math.abs(wx - 160) / 36);
        const h = Math.round((8 + ramp * 64) / 2) * 2;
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
      { x: 0, z: 598, width: 36, t: 0 },
      { x: 1000, z: 598, width: 36, t: 1 },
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

    // Climb straight up the steep western cliff -> rejected with clear slope message.
    const steep = evaluateRoadSegment(t, 110, 460, 165, 460);
    expect(steep.ok).toBe(false);
    expect(steep.reason?.toLowerCase()).toContain('slope');

    // Flat ground road vs river crossing of identical length (120 m).
    const flatRoad = evaluateRoadSegment(t, 500, 812, 500, 692);
    const bridgeRoad = evaluateRoadSegment(t, 500, 660, 500, 540);
    expect(flatRoad.ok).toBe(true);
    expect(flatRoad.bridgeCount).toBe(0);
    expect(bridgeRoad.ok).toBe(true);
    expect(bridgeRoad.bridgeCount).toBe(1);
    expect(bridgeRoad.totalCost).toBeGreaterThan(flatRoad.totalCost);
  });

  it('supports mid-wave road placement and recalculates routes ONLY when the network changes', () => {
    const t = makeLogisticsTestTerrain();
    const w = createWorld(t);

    placeUnit(w, 'radar', 500, 740, 'search');
    const launcher = placeUnit(w, 'launcher', 500, 340, 'long')!;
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

    // Build road + bridge mid-wave from Depot (500, 812) -> (500, 650) -> across river -> (500, 345)!
    const budgetBefore = w.budget;
    const seg1 = placeRoadSegment(w, 500, 812, 500, 650);
    const seg2 = placeRoadSegment(w, 500, 650, 500, 345);
    expect(seg1.ok).toBe(true);
    expect(seg2.ok).toBe(true);
    expect(seg2.bridgeCount).toBe(1);
    expect(w.budget).toBe(budgetBefore - seg1.cost - seg2.cost);
    expect(w.routeRecomputeCount).toBe(recomputesBefore + 2);
    expect(launcher.hasRoadRoute).toBe(true);
    // ~472 m trip at 21.6 m/s (+35% faster truck) = ~21.8 seconds (inside 20-40 s target!)
    expect(launcher.estimatedTripSec).toBeGreaterThanOrEqual(20);
    expect(launcher.estimatedTripSec).toBeLessThanOrEqual(40);
  });

  it('blocks resupply when the only bridge is destroyed and reroutes when an alternate bridge exists', () => {
    const t = makeLogisticsTestTerrain();
    const w = createWorld(t);

    placeUnit(w, 'radar', 500, 740, 'search');
    const launcher = placeUnit(w, 'launcher', 500, 450, 'long')!;

    // Build main supply route from Depot (500, 812) across River Bridge #1 to launcher (500, 450).
    expect(placeRoadSegment(w, 500, 812, 500, 650).ok).toBe(true);
    expect(placeRoadSegment(w, 500, 650, 500, 450).ok).toBe(true);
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

    // Now build an alternate detour road & Bridge #2 at x = 620 -> route automatically restores!
    expect(placeRoadSegment(w, 500, 650, 620, 650).ok).toBe(true);
    expect(placeRoadSegment(w, 620, 650, 620, 450).ok).toBe(true);
    expect(placeRoadSegment(w, 620, 450, 500, 450).ok).toBe(true);
    expect(launcher.hasRoadRoute).toBe(true);
    expect(getIntactBridges(w.roadGraph).length).toBe(1);
  });

  it('dispatches a truck, drives the road network, reloads the empty launcher, and handles truck destruction', () => {
    const t = makeLogisticsTestTerrain();
    const w = createWorld(t);

    placeUnit(w, 'radar', 500, 740, 'search');
    const launcher = placeUnit(w, 'launcher', 500, 440, 'short')!;
    expect(placeRoadSegment(w, 500, 812, 500, 650).ok).toBe(true);
    expect(placeRoadSegment(w, 500, 650, 500, 440).ok).toBe(true);

    startWave(w);
    // Freeze threats pending so we can cleanly verify the full 20-40 s truck trip + reload cycle.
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

    // 2. Step through respawn cooldown, full road drive (~23s), and 6s reload time!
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
    expect(reloadedAt).toBeGreaterThan(20);
    expect(reloadedAt).toBeLessThan(45);
  });

  it('enforces the hard playable airspace altitude ceiling on all missiles and interceptors', () => {
    const t = generateTerrain();
    const w = createWorld(t);
    placeUnit(w, 'radar', 306, 686, 'search');
    placeUnit(w, 'radar', 562, 518, 'mobile');
    placeUnit(w, 'radar', 674, 720, 'fire-control', 0.35);
    placeUnit(w, 'launcher', 500, 714, 'high');
    placeUnit(w, 'launcher', 430, 742, 'long');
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
  });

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
