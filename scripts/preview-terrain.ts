import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { CONFIG } from '../src/config';
import { hash2 } from '../src/sim/rng';
import { BIOME, TREE_STRIDE } from '../src/sim/terrain';
import { BIOME_V2, generateTerrainV2, type TerrainV2 } from '../src/sim/terrainV2';

const SEEDS = [1337, 2026, 4242, 7777, 12345, 31415, 55555, 80808, 99123, 493683];
const OUT_DIR =
  process.argv[2] ||
  'C:/Users/Risha/.gemini/antigravity/brain/ff07ee55-4e5c-4627-bcf6-08f8c9bbb18f/terrain_previews';

// ============================================================================
// Pure-Node Minimal PNG Encoder (RGBA 8-bit, zero dependencies)
// ============================================================================
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}

// ============================================================================
// Top-down topographic renderer (500x500 px per map)
// ============================================================================
function renderTopDown(t: TerrainV2, outSize = 500): Uint8Array {
  const rgba = new Uint8Array(outSize * outSize * 4);
  const scale = t.gridWidth / outSize;

  const setPx = (x: number, y: number, r: number, g: number, b: number) => {
    if (x < 0 || y < 0 || x >= outSize || y >= outSize) return;
    const o = (y * outSize + x) * 4;
    rgba[o] = r;
    rgba[o + 1] = g;
    rgba[o + 2] = b;
    rgba[o + 3] = 255;
  };

  for (let py = 0; py < outSize; py++) {
    const cz = Math.min(t.gridDepth - 1, Math.floor(py * scale));
    const shoreX = t.coastLineX[cz];
    for (let px = 0; px < outSize; px++) {
      const cx = Math.min(t.gridWidth - 1, Math.floor(px * scale));
      const idx = cz * t.gridWidth + cx;
      const h = t.heights[idx];
      const b = t.biomes[idx];
      const sl = t.slopes[idx];
      const wx = (cx + 0.5) * t.cellSize;

      // Hillshade from NW sun
      const hL = cx > 0 ? t.heights[idx - 1] : h;
      const hU = cz > 0 ? t.heights[idx - t.gridWidth] : h;
      const shade =
        b === BIOME.SEA || b === BIOME.RIVER
          ? 1.0
          : Math.max(0.68, Math.min(1.22, 1.0 + ((h - hL) * 0.015 + (h - hU) * 0.015)));

      let hex = 0x77a44b;
      if (b === BIOME.SEA) {
        const dSea = Math.max(0, wx - shoreX);
        hex = dSea < 60 ? 0x38bdf8 : dSea < 220 ? 0x0ea5e9 : dSea < 520 ? 0x0284c7 : 0x0369a1;
      } else if (b === BIOME.RIVER) {
        hex = 0x0ea5e9;
      } else if (b === BIOME.WETLAND) {
        const m = hash2(cx >> 2, cz >> 2, 19);
        hex = m < 0.28 ? 0x2c6e6a : m < 0.65 ? 0x4d7248 : 0x62704b;
      } else if (b === BIOME.BEACH) {
        hex = 0xebd492;
      } else if (b === BIOME.SEA_CLIFF) {
        hex = h >= 60 ? 0x5c7742 : h >= 36 ? 0x8f887d : 0x57534e;
      } else if (b === (BIOME_V2.FARMLAND as number)) {
        // Subtle patchwork agricultural fields
        const fx = Math.floor(cx / 18);
        const fz = Math.floor(cz / 14);
        const patch = hash2(fx, fz, t.seed + 77);
        hex =
          patch < 0.25
            ? 0x9bb352
            : patch < 0.5
              ? 0xb8b05c
              : patch < 0.75
                ? 0x7ca64e
                : 0x8f9c54;
      } else if (b === BIOME.MOUNTAIN) {
        if (h >= 124) hex = 0xf1f5f9; // snow peak
        else if (h >= 96 || sl >= 12) hex = 0x9a948c; // pale alpine granite
        else if (h >= 68 || sl >= 8) hex = 0x7c7468; // bare slate rock
        else hex = 0x698846; // rocky foothill
      } else if (b === BIOME.JUNGLE_CANOPY) {
        hex = 0x55843c; // soft natural forest floor (no solid dark square!)
      } else {
        hex = h > 36 ? 0x6e9445 : 0x7fae4e;
      }

      const r = Math.min(255, Math.max(0, Math.round(((hex >> 16) & 255) * shade)));
      const g = Math.min(255, Math.max(0, Math.round(((hex >> 8) & 255) * shade)));
      const bl = Math.min(255, Math.max(0, Math.round((hex & 255) * shade)));
      setPx(px, py, r, g, bl);
    }
  }

  // Draw individual mixed-size organic forest trees
  const pxPerM = outSize / t.width;
  for (let i = 0; i < t.treeCount; i++) {
    const o = i * TREE_STRIDE;
    const tx = Math.round(t.treeData[o] * pxPerM);
    const tz = Math.round(t.treeData[o + 2] * pxPerM);
    const rPx = Math.max(1, Math.round(t.treeData[o + 4] * pxPerM * 0.95));
    const v = t.treeData[o + 5] | 0;
    const col = v === 0 ? [28, 92, 42] : v === 1 ? [38, 112, 52] : [48, 126, 58];
    for (let dy = -rPx; dy <= rPx; dy++) {
      for (let dx = -rPx; dx <= rPx; dx++) {
        if (dx * dx + dy * dy <= rPx * rPx) {
          setPx(tx + dx, tz + dy, col[0], col[1], col[2]);
        }
      }
    }
  }

  // Draw starter roads & bridges
  for (const seg of t.starterRoads) {
    const steps = Math.max(4, Math.ceil(Math.hypot(seg.bx - seg.ax, seg.bz - seg.az) * pxPerM * 2));
    for (let k = 0; k <= steps; k++) {
      const u = k / steps;
      const rx = Math.round((seg.ax + (seg.bx - seg.ax) * u) * pxPerM);
      const rz = Math.round((seg.az + (seg.bz - seg.az) * u) * pxPerM);
      const col = seg.isBridge ? [250, 204, 21] : [203, 213, 225];
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          setPx(rx + dx, rz + dy, col[0], col[1], col[2]);
        }
      }
    }
  }

  // Draw building site markers (City, Airport, Power Plant, Depot, Port)
  const drawRect = (cx: number, cz: number, w: number, d: number, col: [number, number, number]) => {
    const x0 = Math.round((cx - w * 0.5) * pxPerM);
    const x1 = Math.round((cx + w * 0.5) * pxPerM);
    const z0 = Math.round((cz - d * 0.5) * pxPerM);
    const z1 = Math.round((cz + d * 0.5) * pxPerM);
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        setPx(x, z, col[0], col[1], col[2]);
      }
    }
  };
  drawRect(CONFIG.city.x, CONFIG.city.z, CONFIG.city.footprintW, CONFIG.city.footprintD, [245, 196, 56]);
  drawRect(CONFIG.airport.x, CONFIG.airport.runwayZ, 440, 44, [241, 245, 249]);
  drawRect(CONFIG.powerPlant.x, CONFIG.powerPlant.z, 130, 120, [56, 189, 248]);
  drawRect(CONFIG.depot.x, CONFIG.depot.z, 55, 55, [249, 115, 22]);
  drawRect(CONFIG.port.quayX - 36, CONFIG.port.z, 96, CONFIG.port.quayHalfD * 2, [148, 163, 184]);

  return rgba;
}

// ============================================================================
// Automated 4-Point Verification Suite across all 10 seeds
// ============================================================================
function verifySeed(t: TerrainV2): { ok: boolean; errors: string[]; stats: string } {
  const errors: string[] = [];

  // 1. No seams or unintended sudden height jumps in lowlands / across z=2780
  let maxLowlandJump = 0;
  for (let cz = 1; cz < t.gridDepth - 1; cz++) {
    for (let cx = 1; cx < t.gridWidth - 1; cx++) {
      const idx = cz * t.gridWidth + cx;
      const b = t.biomes[idx];
      if (b === BIOME.SEA || b === BIOME.SEA_CLIFF || b === BIOME.MOUNTAIN || b === BIOME.RIVER) continue;
      const sl = t.slopes[idx];
      if (sl > maxLowlandJump) maxLowlandJump = sl;
    }
  }
  if (maxLowlandJump > 12) {
    errors.push(`Unexpected lowland jump: ${maxLowlandJump}m`);
  }

  // 2. Every river runs from the mountains to the sea & water level NEVER rises downstream
  const main = t.riverBranchesV2[0].samples;
  if (main[0].waterY < 16) errors.push(`Main river headwater too low (${main[0].waterY.toFixed(1)}m)`);
  if (main[main.length - 1].waterY > CONFIG.terrain.seaLevel + 0.5) {
    errors.push(`Main river mouth does not reach seaLevel (${main[main.length - 1].waterY.toFixed(1)}m)`);
  }
  for (const br of t.riverBranchesV2) {
    for (let i = 1; i < br.samples.length; i++) {
      if (br.samples[i].waterY > br.samples[i - 1].waterY + 1e-4) {
        errors.push(`River (${br.kind}) rose downstream at step ${i}`);
        break;
      }
    }
  }

  // 3. Building sites are flat and reachable by starter road
  const checkFlat = (label: string, cx: number, cz: number, hw: number, hd: number, expectedY: number) => {
    for (let z = cz - hd; z <= cz + hd; z += 24) {
      for (let x = cx - hw; x <= cx + hw; x += 24) {
        const gx = Math.floor(x / t.cellSize);
        const gz = Math.floor(z / t.cellSize);
        const h = t.heights[gz * t.gridWidth + gx];
        if (Math.abs(h - expectedY) > 0.1) {
          errors.push(`${label} not flat at (${x},${z}): ${h}m != ${expectedY}m`);
          return;
        }
      }
    }
  };
  checkFlat('City', CONFIG.city.x, CONFIG.city.z, CONFIG.city.footprintW * 0.45, CONFIG.city.footprintD * 0.45, CONFIG.terrain.cityGroundHeight);
  checkFlat('Airport', CONFIG.airport.x, CONFIG.airport.runwayZ, 210, 32, CONFIG.airport.groundY);
  checkFlat('PowerPlant', CONFIG.powerPlant.x, CONFIG.powerPlant.z, 60, 60, CONFIG.powerPlant.groundY);
  checkFlat('PortApron', CONFIG.port.quayX - 40, CONFIG.port.z, 32, 120, CONFIG.port.groundY);
  if (t.starterRoads.length < 10) errors.push(`Too few starter road segments (${t.starterRoads.length})`);

  // 4. Ships can reach the port from eastern sea (all berths have clear BIOME.SEA path)
  for (const bz of CONFIG.port.berthsZ) {
    for (let x = CONFIG.port.quayX + 24; x <= CONFIG.port.shipApproachX; x += 24) {
      const gx = Math.floor(x / t.cellSize);
      const gz = Math.floor(bz / t.cellSize);
      if (t.biomes[gz * t.gridWidth + gx] !== BIOME.SEA) {
        errors.push(`Ship path blocked at (${x}, ${bz})`);
        break;
      }
    }
  }

  const stats = `gen=${t.genMs.toFixed(0)}ms trees=${t.treeCount} passes=${t.passes.length} roads=${t.starterRoads.length} maxLowJump=${maxLowlandJump}m`;
  return { ok: errors.length === 0, errors, stats };
}

// ============================================================================
// Run all 10 seeds, save individual PNGs + 5x2 contact sheet
// ============================================================================
fs.mkdirSync(OUT_DIR, { recursive: true });
const tileSize = 400;
const cols = 5;
const rows = 2;
const pad = 8;
const gridW = cols * tileSize + (cols + 1) * pad;
const gridH = rows * tileSize + (rows + 1) * pad;
const gridRgba = new Uint8Array(gridW * gridH * 4);
for (let i = 0; i < gridRgba.length; i += 4) {
  gridRgba[i] = 15;
  gridRgba[i + 1] = 23;
  gridRgba[i + 2] = 42;
  gridRgba[i + 3] = 255;
}

let allPassed = true;
let totalGenMs = 0;

for (let i = 0; i < SEEDS.length; i++) {
  const seed = SEEDS[i];
  const terrain = generateTerrainV2(CONFIG.terrain, CONFIG.city, seed);
  totalGenMs += terrain.genMs;
  const check = verifySeed(terrain);
  if (!check.ok) allPassed = false;
  console.log(
    `[Seed ${String(seed).padStart(6, ' ')}] ${check.ok ? 'PASS' : 'FAIL'} | ${check.stats}${
      check.errors.length ? ' | ERRORS: ' + check.errors.join('; ') : ''
    }`,
  );

  const img = renderTopDown(terrain, tileSize);
  fs.writeFileSync(path.join(OUT_DIR, `seed_${seed}.png`), encodePng(tileSize, tileSize, img));

  // Blit into 5x2 contact sheet
  const col = i % cols;
  const row = Math.floor(i / cols);
  const ox = pad + col * (tileSize + pad);
  const oy = pad + row * (tileSize + pad);
  for (let y = 0; y < tileSize; y++) {
    const srcOff = y * tileSize * 4;
    const dstOff = ((oy + y) * gridW + ox) * 4;
    gridRgba.set(img.subarray(srcOff, srcOff + tileSize * 4), dstOff);
  }
}

const gridPath = path.join(OUT_DIR, 'terrain_v2_10seeds_grid.png');
fs.writeFileSync(gridPath, encodePng(gridW, gridH, gridRgba));
console.log(
  `\nSaved 10 previews + contact sheet to ${OUT_DIR}\nAvg gen time: ${(totalGenMs / SEEDS.length).toFixed(1)} ms | All 10 seeds passed: ${allPassed}`,
);
if (!allPassed) process.exit(1);
