import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { generateTerrain, heightAt, heightAtCell, pickTerrainRay } from '../src/sim/terrain';
import {
  buildChunkPayload,
  buildTerrainColorAoBytes,
  computeChunkSpecs,
} from '../src/sim/terrainMesher';

const T = CONFIG.terrain;

describe('terrain (1000x1000 m, 2 m blocks, typed arrays, 64 3-LOD chunks)', () => {
  it('is deterministic and stored in flat typed arrays', () => {
    const a = generateTerrain();
    const b = generateTerrain();
    expect(a.width).toBe(1000);
    expect(a.depth).toBe(1000);
    expect(a.cellSize).toBe(2);
    expect(a.gridWidth).toBe(500);
    expect(a.gridDepth).toBe(500);
    expect(a.heights).toBeInstanceOf(Uint8Array);
    expect(a.losHeights).toBeInstanceOf(Uint8Array);
    expect(a.biomes).toBeInstanceOf(Uint8Array);
    expect(a.treeData).toBeInstanceOf(Float32Array);
    expect(a.rockData).toBeInstanceOf(Float32Array);
    expect(a.heights.length).toBe(250_000);
    let same = true;
    for (let i = 0; i < a.heights.length; i++) {
      if (a.heights[i] !== b.heights[i]) {
        same = false;
        break;
      }
    }
    expect(same).toBe(true);
  });

  it('has a ridge that is taller than the valley, with passes through it', () => {
    const t = generateTerrain();
    const ridgeZ = T.ridge.centerZ;
    const span = T.ridge.wobbleAmp + 16;
    let maxRidge = 0;
    for (let x = T.sideWallWidth; x < T.mountainMaxX; x += t.cellSize) {
      for (let z = ridgeZ - span; z <= ridgeZ + span; z += t.cellSize) {
        maxRidge = Math.max(maxRidge, heightAt(t, x, z));
      }
    }
    expect(maxRidge).toBeGreaterThanOrEqual(T.ridge.minPeak);
    for (const pass of T.passes) {
      let maxInPass = 0;
      for (let z = ridgeZ - 3 * T.ridge.width; z <= ridgeZ + 3 * T.ridge.width; z += t.cellSize) {
        maxInPass = Math.max(maxInPass, heightAt(t, pass.x, z));
      }
      expect(maxInPass).toBeLessThan(T.ridge.minPeak / 2);
    }
  });

  it('treats out-of-bounds as open ground', () => {
    const t = generateTerrain();
    expect(heightAtCell(t, -1, 5)).toBe(0);
    expect(heightAtCell(t, 5, t.gridDepth)).toBe(0);
  });

  it('picks terrain cells accurately via heightmap raymarch on 2 m cells', () => {
    const t = generateTerrain();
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

    // Build a mountain ridge chunk and verify LOD triangle reduction + valid skirt geometry.
    const mountainChunkSpec = specs.find((s) => s.x0 === 64 && s.z0 === 128)!;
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

    // Baked color + AO/sun-shadow texture bytes have valid RGBA length and non-flat lighting.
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
});
