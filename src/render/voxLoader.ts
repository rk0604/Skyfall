import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export interface ParsedVoxModel {
  readonly size: { x: number; y: number; z: number };
  readonly voxels: { x: number; y: number; z: number; colorHex: number }[];
}

/** Minimal default palette fallback (subset / generated) if a .vox omits RGBA chunk. */
function defaultVoxColor(colorIndex: number): number {
  const r = ((colorIndex * 73) & 0xff);
  const g = ((colorIndex * 151) & 0xff);
  const b = ((colorIndex * 211) & 0xff);
  return (r << 16) | (g << 8) | b;
}

function readAscii(view: DataView, offset: number, len: number): string {
  let out = '';
  for (let i = 0; i < len; i++) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

/**
 * Pure binary parser for MagicaVoxel `.vox` files (VOX 150/200 format).
 * Reads `SIZE`, `XYZI`, and optional `RGBA` chunks. Swaps MagicaVoxel's Z-up
 * coordinates into Three.js Y-up (`(vx, vz, vy)`).
 */
export function parseVoxBuffer(buffer: ArrayBuffer): ParsedVoxModel {
  const view = new DataView(buffer);
  if (buffer.byteLength < 20) throw new Error('Invalid .vox buffer: too short');

  const magic = readAscii(view, 0, 4);
  if (magic !== 'VOX ') throw new Error(`Invalid .vox magic: "${magic}"`);

  let offset = 8; // skip magic (4) + version (4)
  let size = { x: 1, y: 1, z: 1 };
  const rawVoxels: { x: number; y: number; z: number; c: number }[] = [];
  const palette = new Uint32Array(256);
  for (let i = 0; i < 256; i++) palette[i] = defaultVoxColor(i);

  while (offset + 12 <= buffer.byteLength) {
    const id = readAscii(view, offset, 4);
    const contentBytes = view.getInt32(offset + 4, true);
    const childBytes = view.getInt32(offset + 8, true);
    const contentStart = offset + 12;

    if (id === 'MAIN') {
      offset = contentStart + contentBytes;
      continue;
    }

    if (id === 'SIZE' && contentBytes >= 12) {
      const sx = view.getInt32(contentStart, true);
      const sy = view.getInt32(contentStart + 4, true);
      const sz = view.getInt32(contentStart + 8, true);
      // Convert Z-up to Y-up
      size = { x: sx, y: sz, z: sy };
    } else if (id === 'XYZI' && contentBytes >= 4) {
      const count = view.getInt32(contentStart, true);
      let p = contentStart + 4;
      for (let i = 0; i < count && p + 4 <= contentStart + contentBytes; i++, p += 4) {
        const vx = view.getUint8(p);
        const vy = view.getUint8(p + 1);
        const vz = view.getUint8(p + 2);
        const c = view.getUint8(p + 3);
        rawVoxels.push({ x: vx, y: vz, z: vy, c });
      }
    } else if (id === 'RGBA' && contentBytes >= 1024) {
      for (let i = 0; i < 255; i++) {
        const p = contentStart + i * 4;
        const r = view.getUint8(p);
        const g = view.getUint8(p + 1);
        const b = view.getUint8(p + 2);
        palette[i + 1] = (r << 16) | (g << 8) | b;
      }
    }

    offset = contentStart + contentBytes + childBytes;
  }

  const voxels = rawVoxels.map((v) => ({
    x: v.x,
    y: v.y,
    z: v.z,
    colorHex: palette[v.c] ?? defaultVoxColor(v.c),
  }));

  return { size, voxels };
}

/**
 * Convert a parsed `.vox` model into a centered, ground-aligned vertex-colored
 * Three.js BufferGeometry (`voxelScale` = world units per .vox voxel).
 */
export function voxToBufferGeometry(parsed: ParsedVoxModel, voxelScale = 0.25): THREE.BufferGeometry {
  if (parsed.voxels.length === 0) {
    return new THREE.BoxGeometry(0.5, 0.5, 0.5);
  }
  const cx = parsed.size.x * 0.5;
  const cz = parsed.size.z * 0.5;
  const parts: THREE.BufferGeometry[] = [];
  const col = new THREE.Color();

  for (const v of parsed.voxels) {
    const g = new THREE.BoxGeometry(voxelScale, voxelScale, voxelScale);
    g.translate((v.x + 0.5 - cx) * voxelScale, (v.y + 0.5) * voxelScale, (v.z + 0.5 - cz) * voxelScale);
    col.setHex(v.colorHex);
    const n = g.attributes.position.count;
    const colors = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      colors[i * 3] = col.r;
      colors[i * 3 + 1] = col.g;
      colors[i * 3 + 2] = col.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    parts.push(g);
  }

  const merged = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return merged;
}
