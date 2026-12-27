import { describe, expect, it } from 'vitest';
import { parseVoxBuffer, voxToBufferGeometry } from '../src/render/voxLoader';

/** Construct a minimal valid MagicaVoxel .vox binary file in memory. */
function makeMinimalVox(): ArrayBuffer {
  // Chunks: SIZE (12 bytes content) + XYZI (4 + 2*4 = 12 bytes content) + RGBA (1024 bytes content)
  const sizeChunk = 12 + 12;
  const xyziChunk = 12 + 12;
  const rgbaChunk = 12 + 1024;
  const childBytes = sizeChunk + xyziChunk + rgbaChunk;
  const totalBytes = 8 + 12 + childBytes;

  const buf = new ArrayBuffer(totalBytes);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  let p = 0;

  const writeTag = (s: string) => {
    for (let i = 0; i < 4; i++) bytes[p++] = s.charCodeAt(i);
  };
  const writeI32 = (n: number) => {
    view.setInt32(p, n, true);
    p += 4;
  };

  // Header: "VOX " + version 150
  writeTag('VOX ');
  writeI32(150);

  // MAIN chunk
  writeTag('MAIN');
  writeI32(0);
  writeI32(childBytes);

  // SIZE: 2 x 3 x 4 (Z-up in MagicaVoxel -> Y=4, Z=3 in Three.js)
  writeTag('SIZE');
  writeI32(12);
  writeI32(0);
  writeI32(2);
  writeI32(3);
  writeI32(4);

  // XYZI: 2 voxels
  writeTag('XYZI');
  writeI32(12);
  writeI32(0);
  writeI32(2);
  // Voxel 1 at (0, 1, 2), color index 1
  bytes[p++] = 0;
  bytes[p++] = 1;
  bytes[p++] = 2;
  bytes[p++] = 1;
  // Voxel 2 at (1, 0, 3), color index 2
  bytes[p++] = 1;
  bytes[p++] = 0;
  bytes[p++] = 3;
  bytes[p++] = 2;

  // RGBA palette (256 * 4 bytes)
  writeTag('RGBA');
  writeI32(1024);
  writeI32(0);
  // Palette index 1 (offset 0): pure red (255, 0, 0, 255)
  bytes[p + 0] = 255;
  bytes[p + 1] = 0;
  bytes[p + 2] = 0;
  bytes[p + 3] = 255;
  // Palette index 2 (offset 4): pure cyan (0, 255, 255, 255)
  bytes[p + 4] = 0;
  bytes[p + 5] = 255;
  bytes[p + 6] = 255;
  bytes[p + 7] = 255;

  return buf;
}

describe('.vox model loader', () => {
  it('parses SIZE, XYZI, and RGBA chunks and converts Z-up to Y-up', () => {
    const parsed = parseVoxBuffer(makeMinimalVox());
    expect(parsed.size).toEqual({ x: 2, y: 4, z: 3 });
    expect(parsed.voxels).toHaveLength(2);
    expect(parsed.voxels[0]).toEqual({ x: 0, y: 2, z: 1, colorHex: 0xff0000 });
    expect(parsed.voxels[1]).toEqual({ x: 1, y: 3, z: 0, colorHex: 0x00ffff });
  });

  it('builds a vertex-colored Three.js BufferGeometry from parsed voxels', () => {
    const parsed = parseVoxBuffer(makeMinimalVox());
    const geom = voxToBufferGeometry(parsed, 0.5);
    // 2 cubes * 24 vertices = 48 vertices with color attribute
    expect(geom.attributes.position.count).toBe(48);
    expect(geom.attributes.color.count).toBe(48);
    geom.dispose();
  });
});
