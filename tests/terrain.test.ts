import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { computeCoverageMask } from '../src/sim/coverage';
import { hasLineOfSight } from '../src/sim/los';
import {
  BIOME,
  biomeAt,
  coastlineX,
  generateTerrain,
  heightAt,
  heightAtCell,
  isRiverAt,
  pickTerrainRay,
} from '../src/sim/terrain';
import {
  buildChunkPayload,
  buildTerrainColorAoBytes,
  computeChunkSpecs,
} from '../src/sim/terrainMesher';
import { vec3 } from '../src/sim/vec3';
import { canPlaceUnit, createWorld } from '../src/sim/world';

const T = CONFIG.terrain;

describe('terrain (4000x4000 m, 4 m blocks, seeded ridged mountains, passes, river, flat pads)', () => {
  it('is deterministic per seed, varies across seeds, and uses flat typed arrays', () => {
    const a = generateTerrain(T, CONFIG.city, 1337);
    const b = generateTerrain(T, CONFIG.city, 1337);
    const c = generateTerrain(T, CONFIG.city, 424242);

    expect(a.width).toBe(4000);
    expect(a.depth).toBe(4000);
    expect(a.cellSize).toBe(4);
    expect(a.gridWidth).toBe(1000);
    expect(a.gridDepth).toBe(1000);
    expect(a.seed).toBe(1337);
    expect(c.seed).toBe(424242);
    expect(a.heights).toBeInstanceOf(Uint8Array);
    expect(a.losHeights).toBeInstanceOf(Uint8Array);
    expect(a.biomes).toBeInstanceOf(Uint8Array);
    expect(a.treeData).toBeInstanceOf(Float32Array);
    expect(a.rockData).toBeInstanceOf(Float32Array);
    expect(a.heights.length).toBe(1_000_000);

    let sameAB = true;
    let diffCountAC = 0;
    for (let i = 0; i < a.heights.length; i++) {
      if (a.heights[i] !== b.heights[i]) sameAB = false;
      if (a.heights[i] !== c.heights[i]) diffCountAC++;
    }
    expect(sameAB).toBe(true);
    expect(diffCountAC).toBeGreaterThan(25_000);
  }, 15_000);

  it('generates seeded ridged mountains with tall peaks and navigable passes', () => {
    for (const seed of [1337, 987654]) {
      const t = generateTerrain(T, CONFIG.city, seed);
      expect(t.passes.length).toBeGreaterThanOrEqual(2);

      let maxRidge = 0;
      const s = T.width / 1000;
      for (let x = T.sideWallWidth; x < T.mountainMaxX; x += t.cellSize * 2) {
        for (let z = 140 * s; z <= 380 * s; z += t.cellSize * 2) {
          maxRidge = Math.max(maxRidge, heightAt(t, x, z));
        }
      }
      expect(maxRidge).toBeGreaterThanOrEqual(110);

      // Each carved pass cuts cleanly below the surrounding peaks.
      for (const pass of t.passes) {
        let maxInPass = 0;
        for (let z = pass.z - 80 * s; z <= pass.z + 80 * s; z += t.cellSize) {
          maxInPass = Math.max(maxInPass, heightAt(t, pass.x, z));
        }
        expect(maxInPass).toBeLessThan(maxRidge * 0.6);
      }
    }
  });

  it('keeps flat ground for the city, airport, and power plant across different seeds', () => {
    const ap = T.flatPads.airport;
    const pp = T.flatPads.powerPlant;

    for (const seed of [1337, 555123, 808080]) {
      const t = generateTerrain(T, CONFIG.city, seed);

      // City plateau
      for (let dx = -40; dx <= 40; dx += 8) {
        for (let dz = -40; dz <= 40; dz += 8) {
          expect(heightAt(t, CONFIG.city.x + dx, CONFIG.city.z + dz)).toBe(T.cityGroundHeight);
        }
      }

      // Airport rectangular flat pad
      for (let dx = -ap.halfW + 6; dx <= ap.halfW - 6; dx += 12) {
        for (let dz = -ap.halfD + 6; dz <= ap.halfD - 6; dz += 10) {
          expect(heightAt(t, ap.x + dx, ap.z + dz)).toBe(ap.groundHeight);
          expect(biomeAt(t, ap.x + dx, ap.z + dz)).toBe(BIOME.AIRPORT_PAD);
        }
      }

      // Power plant flat pad
      for (let dx = -pp.halfW + 6; dx <= pp.halfW - 6; dx += 10) {
        for (let dz = -pp.halfD + 6; dz <= pp.halfD - 6; dz += 10) {
          expect(heightAt(t, pp.x + dx, pp.z + dz)).toBe(pp.groundHeight);
          expect(biomeAt(t, pp.x + dx, pp.z + dz)).toBe(BIOME.POWER_PAD);
        }
      }
    }
  });

  it('carves a continuous river channel from the mountains to the eastern sea and blocks unit placement in it', () => {
    const t = generateTerrain(T, CONFIG.city, 1337);
    expect(t.river.length).toBeGreaterThan(20);

    const head = t.river[0];
    const mouth = t.river[t.river.length - 1];
    expect(head.x).toBeLessThan(260 * (T.width / 1000));
    expect(mouth.x).toBeGreaterThanOrEqual(coastlineX(mouth.z));

    let riverCells = 0;
    for (let i = 0; i < t.biomes.length; i++) {
      if (t.biomes[i] === BIOME.RIVER) riverCells++;
    }
    expect(riverCells).toBeGreaterThan(1500);

    // Mid-river point must be carved below its downhill water surface and reject radar placement.
    const mid = t.river[Math.floor(t.river.length * 0.5)];
    expect(isRiverAt(t, mid.x, mid.z)).toBe(true);
    if (t.riverBranchesV2) {
      const main = t.riverBranchesV2[0].samples;
      for (let i = 1; i < main.length; i++) {
        expect(main[i].waterY).toBeLessThanOrEqual(main[i - 1].waterY + 1e-4);
      }
      expect(main[main.length - 1].waterY).toBeCloseTo(T.seaLevel, 1);
    }

    const world = createWorld(t);
    const check = canPlaceUnit(world, 'radar', mid.x, mid.z, 'mobile');
    expect(check.ok).toBe(false);
    expect(check.reason?.toLowerCase()).toContain('river');
  });

  it('keeps coverage shading and live LOS identical over ridged mountains and river', () => {
    const t = generateTerrain(T, CONFIG.city, 777222);
    const radarEye = vec3(500, heightAt(t, 500, 740) + 16, 740);
    const range = 285;
    const alt = CONFIG.missiles.flightAltitude;
    const mask = computeCoverageMask(t, [{ eyePos: radarEye, range }], alt);

    // Sample 25 cells across the radar footprint and verify exact agreement.
    for (let cz = 260; cz < 460; cz += 40) {
      for (let cx = 140; cx < 340; cx += 40) {
        const wx = (cx + 0.5) * t.cellSize;
        const wz = (cz + 0.5) * t.cellSize;
        const los = hasLineOfSight(t, radarEye, vec3(wx, alt, wz), range);
        const cov = mask[cz * t.gridWidth + cx] > 0;
        expect(cov).toBe(los);
      }
    }
  });

  it('treats out-of-bounds as open ground and picks 2 m cells via heightmap raymarch', () => {
    const t = generateTerrain();
    expect(heightAtCell(t, -1, 5)).toBe(0);
    expect(heightAtCell(t, 5, t.gridDepth)).toBe(0);

    const hit = pickTerrainRay(
      t,
      { x: CONFIG.city.x, y: 260, z: CONFIG.city.z },
      { x: 0, y: -1, z: 0 },
    );
    expect(hit).not.toBeNull();
    expect(hit!.y).toBe(CONFIG.terrain.cityGroundHeight);
    expect(Math.abs(hit!.x - CONFIG.city.x)).toBeLessThanOrEqual(t.cellSize);
    expect(Math.abs(hit!.z - CONFIG.city.z)).toBeLessThanOrEqual(t.cellSize);
  });

  it('partitions into 64 chunks with 3 greedy-meshed LODs and baked AO/shadow bytes', () => {
    const t = generateTerrain();
    const specs = computeChunkSpecs(t.gridWidth, t.gridDepth, CONFIG.terrain.chunkCells);
    expect(specs.length).toBe(64);

    const mountainChunkSpec = specs.find((sp) => sp.x0 === CONFIG.terrain.chunkCells && sp.z0 === CONFIG.terrain.chunkCells * 2)!;
    const payload = buildChunkPayload(
      t.heights,
      t.gridWidth,
      t.gridDepth,
      t.cellSize,
      mountainChunkSpec,
    );
    expect(payload.lods[0].triangleCount).toBeGreaterThan(payload.lods[1].triangleCount);
    expect(payload.lods[1].triangleCount).toBeGreaterThan(payload.lods[2].triangleCount);
    expect(payload.lods[2].triangleCount).toBeGreaterThan(0);

    const rgba = buildTerrainColorAoBytes(t.heights, t.biomes, t.gridWidth, t.gridDepth, t.cellSize);
    expect(rgba.length).toBe(t.gridWidth * t.gridDepth * 4);
    let minA = 255;
    let maxA = 0;
    for (let i = 3; i < rgba.length; i += 400) {
      if (rgba[i] < minA) minA = rgba[i];
      if (rgba[i] > maxA) maxA = rgba[i];
    }
    expect(minA).toBeLessThan(200);
    expect(maxA).toBeGreaterThanOrEqual(245);
  });

  it('builds a braided wetland delta at the river mouth and steep coastal sea cliffs that hide low sea-skimming threats', () => {
    const t = generateTerrain(T, CONFIG.city, 1337);
    expect(t.riverBranches?.length ?? 0).toBeGreaterThanOrEqual(4); // main + tributary + 2 delta distributaries
    expect(t.seaCliffs?.length ?? 0).toBeGreaterThanOrEqual(1);

    let wetlandCells = 0;
    let cliffCells = 0;
    let maxCliffH = 0;
    for (let i = 0; i < t.biomes.length; i++) {
      if (t.biomes[i] === BIOME.WETLAND) wetlandCells++;
      if (t.biomes[i] === BIOME.SEA_CLIFF) {
        cliffCells++;
        if (t.heights[i] > maxCliffH) maxCliffH = t.heights[i];
      }
    }
    expect(wetlandCells).toBeGreaterThan(2000);
    expect(cliffCells).toBeGreaterThan(1500);
    expect(maxCliffH).toBeGreaterThanOrEqual(48);

    // Verify a radar inland behind a sea cliff has LOS BLOCKED to a low sea-skimmer over the ocean,
    // while a high-altitude target well above the cliff is clearly visible!
    const cliff = t.seaCliffs![0];
    const shoreAtCliff = coastlineX(cliff.zCenter);
    const inlandX = shoreAtCliff - cliff.depthInland * 1.35;
    const radarEye = vec3(inlandX, heightAt(t, inlandX, cliff.zCenter) + 18, cliff.zCenter);
    const lowSeaTarget = vec3(shoreAtCliff + 180, 14, cliff.zCenter);
    const highSeaTarget = vec3(shoreAtCliff + 180, 320, cliff.zCenter);
    expect(hasLineOfSight(t, radarEye, lowSeaTarget, 1200)).toBe(false);
    expect(hasLineOfSight(t, vec3(inlandX, Math.max(radarEye.y, 72), cliff.zCenter), highSeaTarget, 1200)).toBe(true);
  });
});
