import * as THREE from 'three';
import { CONFIG } from '../config';
import { mulberry32 } from '../sim/rng';
import type { CityDistrictId, CityDistrictState } from '../sim/world';

interface CityBox {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  readonly colorHex: number;
  readonly district: CityDistrictId | 'road';
  /** True for low-detail LOD silhouette blocks (kept when zoomed out). */
  readonly keepInLowLod: boolean;
  /** True if this is a roof/window/spire detail that disappears when damaged. */
  readonly isDetail: boolean;
}

const MAX_CITY_BOXES = 460;

/**
 * 9B 2x Bigger City Renderer:
 * - Downtown (glass skyscrapers + spire), Residential (warm mid-rises + park blocks),
 *   and Industrial (warehouses, silos, smokestacks) connected by internal city avenues.
 * - Single InstancedMesh for High-Detail (close/mid) and single InstancedMesh for Low-Detail
 *   (zoomed out) -> 1 draw call at any zoom, zero per-frame allocations!
 * - Rebuilds instance colors/heights ONLY when a district's HP changes.
 */
export class CityView {
  readonly group = new THREE.Group();
  private readonly unitBox: THREE.BoxGeometry;
  private readonly mat: THREE.MeshLambertMaterial;
  private readonly highMesh: THREE.InstancedMesh;
  private readonly lowMesh: THREE.InstancedMesh;
  private readonly boxes: CityBox[] = [];
  private readonly dummy = new THREE.Object3D();
  private readonly col = new THREE.Color();
  private lastDamageKey = '';

  constructor() {
    this.group.name = 'city-2x-districts';
    this.unitBox = new THREE.BoxGeometry(1, 1, 1);
    this.mat = new THREE.MeshLambertMaterial({ color: 0xffffff });

    this.buildDistrictLayout();

    this.highMesh = new THREE.InstancedMesh(this.unitBox, this.mat, Math.max(1, this.boxes.length));
    this.highMesh.frustumCulled = false;
    this.highMesh.castShadow = false;
    this.highMesh.receiveShadow = false;

    const lowCount = this.boxes.filter((b) => b.keepInLowLod).length;
    this.lowMesh = new THREE.InstancedMesh(this.unitBox, this.mat, Math.max(1, lowCount));
    this.lowMesh.frustumCulled = false;
    this.lowMesh.castShadow = false;
    this.lowMesh.receiveShadow = false;
    this.lowMesh.visible = false;

    this.group.add(this.highMesh, this.lowMesh);
  }

  private pushBox(
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    colorHex: number,
    district: CityDistrictId | 'road',
    keepInLowLod: boolean,
    isDetail = false,
  ): void {
    if (this.boxes.length >= MAX_CITY_BOXES) return;
    this.boxes.push({ x, y, z, sx, sy, sz, colorHex, district, keepInLowLod, isDetail });
  }

  private buildDistrictLayout(): void {
    const rand = mulberry32(90210);
    const cx = CONFIG.city.x;
    const cz = CONFIG.city.z;
    const gy = CONFIG.terrain.cityGroundHeight;

    // 1. Urban concrete foundation slab (~340 x 250 m = 2x footprint) + internal avenues
    this.pushBox(cx, gy + 0.35, cz + 6, 336, 0.7, 244, 0x7c848d, 'road', true);

    // Main East-West boulevard & North-South cross avenues connecting all 3 districts
    this.pushBox(cx, gy + 0.85, cz + 12, 332, 0.35, 16, 0x334155, 'road', true);
    this.pushBox(cx - 56, gy + 0.85, cz + 6, 14, 0.35, 238, 0x334155, 'road', true);
    this.pushBox(cx + 56, gy + 0.85, cz + 6, 14, 0.35, 238, 0x334155, 'road', true);
    this.pushBox(cx, gy + 0.85, cz - 58, 320, 0.35, 10, 0x334155, 'road', false);
    this.pushBox(cx, gy + 0.85, cz + 76, 320, 0.35, 10, 0x334155, 'road', false);

    // Yellow dashed road markings (high detail only)
    for (let rx = cx - 148; rx <= cx + 148; rx += 24) {
      this.pushBox(rx, gy + 1.08, cz + 12, 10, 0.1, 1.4, 0xfacc15, 'road', false, true);
    }
    for (let rz = cz - 96; rz <= cz + 106; rz += 24) {
      this.pushBox(cx - 56, gy + 1.08, rz, 1.4, 0.1, 10, 0xfacc15, 'road', false, true);
      this.pushBox(cx + 56, gy + 1.08, rz, 1.4, 0.1, 10, 0xfacc15, 'road', false, true);
    }

    // 2. DOWNTOWN DISTRICT (center: tall towers, glass facades, central spire)
    const dtCols = [0xd9d4c7, 0xc4ccd6, 0xb8b0a2, 0xe3dccb, 0xa9b4bf];
    const dtTowers: [number, number, number, number, number][] = [
      [0, -18, 24, 24, 92],
      [-28, -32, 20, 22, 64],
      [28, -30, 22, 20, 74],
      [-26, 38, 22, 18, 52],
      [26, 40, 20, 22, 58],
      [0, 44, 24, 18, 46],
      [-30, -82, 18, 18, 42],
      [0, -86, 20, 18, 50],
      [30, -82, 18, 18, 40],
      [-28, 96, 18, 16, 36],
      [24, 96, 20, 16, 38],
    ];
    for (const [ox, oz, w, d, h] of dtTowers) {
      const col = dtCols[Math.floor(rand() * dtCols.length)];
      this.pushBox(cx + ox, gy + h * 0.5, cz + oz, w, h, d, col, 'downtown', true);
      this.pushBox(cx + ox, gy + h + 1.4, cz + oz, w * 0.88, 2.6, d * 0.88, 0x475569, 'downtown', false, true);
      // Illuminated warm window bands (high detail only)
      for (let wy = 14; wy < h - 8; wy += 16) {
        this.pushBox(cx + ox, gy + wy, cz + oz + d * 0.5 + 0.3, w * 0.72, 3.2, 0.6, 0xffd77a, 'downtown', false, true);
        this.pushBox(cx + ox, gy + wy, cz + oz - d * 0.5 - 0.3, w * 0.72, 3.2, 0.6, 0xffd77a, 'downtown', false, true);
      }
    }
    // Iconic Downtown communications spire & red aviation beacon
    this.pushBox(cx, gy + 98, cz - 18, 6, 12, 6, 0xcbd5e1, 'downtown', true, true);
    this.pushBox(cx, gy + 111, cz - 18, 2.2, 16, 2.2, 0x94a3b8, 'downtown', false, true);
    this.pushBox(cx, gy + 120, cz - 18, 3.6, 3.6, 3.6, 0xff4a3d, 'downtown', false, true);

    // 3. RESIDENTIAL DISTRICT (west: warm mid-rise apartments, townhouses, green parks)
    const resWalls = [0xe2c7a4, 0xd9b894, 0xcfb295, 0xe8d5bc, 0xc7a387];
    const resRoofs = [0x9a4a38, 0x8c503a, 0x64748b, 0x7c4a3a];
    // Neighborhood green park plaza
    this.pushBox(cx - 114, gy + 0.8, cz + 42, 36, 0.4, 30, 0x4d8b3c, 'residential', true);
    this.pushBox(cx - 114, gy + 0.8, cz - 26, 28, 0.4, 24, 0x569644, 'residential', true);

    const resBlocks: [number, number, number, number, number][] = [
      [-86, -84, 18, 16, 24],
      [-114, -84, 20, 16, 20],
      [-142, -82, 18, 18, 22],
      [-86, -34, 18, 20, 28],
      [-144, -26, 20, 22, 26],
      [-86, 40, 18, 22, 30],
      [-146, 44, 18, 20, 22],
      [-86, 94, 20, 18, 26],
      [-116, 94, 22, 18, 20],
      [-146, 94, 18, 18, 18],
      [-116, -2, 22, 14, 24],
    ];
    for (const [ox, oz, w, d, h] of resBlocks) {
      const wall = resWalls[Math.floor(rand() * resWalls.length)];
      const roof = resRoofs[Math.floor(rand() * resRoofs.length)];
      this.pushBox(cx + ox, gy + h * 0.5, cz + oz, w, h, d, wall, 'residential', true);
      this.pushBox(cx + ox, gy + h + 1.5, cz + oz, w * 0.94, 3.0, d * 0.94, roof, 'residential', false, true);
      this.pushBox(cx + ox, gy + h * 0.55, cz + oz + d * 0.5 + 0.3, w * 0.65, 2.8, 0.6, 0xfef08a, 'residential', false, true);
    }

    // 4. INDUSTRIAL DISTRICT (east: steel warehouses, factories, cylindrical silos, smokestacks)
    const indWalls = [0x64748b, 0x737d87, 0x52525b, 0x85909c];
    const indBlocks: [number, number, number, number, number][] = [
      [88, -82, 28, 22, 20],
      [126, -82, 32, 22, 18],
      [92, -26, 34, 24, 22],
      [136, -24, 26, 26, 26],
      [90, 44, 32, 26, 20],
      [134, 46, 30, 24, 24],
      [92, 96, 30, 20, 18],
      [134, 96, 28, 20, 22],
    ];
    for (const [ox, oz, w, d, h] of indBlocks) {
      const wall = indWalls[Math.floor(rand() * indWalls.length)];
      this.pushBox(cx + ox, gy + h * 0.5, cz + oz, w, h, d, wall, 'industrial', true);
      this.pushBox(cx + ox, gy + h + 1.6, cz + oz, w * 0.96, 3.2, d * 0.96, 0x334155, 'industrial', false, true);
      // Amber industrial bay trim
      this.pushBox(cx + ox, gy + h * 0.72, cz + oz + d * 0.5 + 0.3, w * 0.8, 2.0, 0.6, 0xf59e0b, 'industrial', false, true);
    }
    // Twin industrial smokestacks & storage tanks
    this.pushBox(cx + 148, gy + 26, cz - 46, 6.5, 52, 6.5, 0x94a3b8, 'industrial', true, true);
    this.pushBox(cx + 148, gy + 49, cz - 46, 7.2, 4.5, 7.2, 0xef4444, 'industrial', false, true);
    this.pushBox(cx + 148, gy + 22, cz - 34, 6.0, 44, 6.0, 0x94a3b8, 'industrial', true, true);
    this.pushBox(cx + 112, gy + 12, cz + 72, 14, 24, 14, 0xcbd5e1, 'industrial', true);
    this.pushBox(cx + 132, gy + 12, cz + 72, 14, 24, 14, 0xcbd5e1, 'industrial', true);
  }

  get highInstanceCount(): number {
    return this.boxes.length;
  }

  get lowInstanceCount(): number {
    return this.lowMesh.count || this.boxes.filter((b) => b.keepInLowLod).length;
  }

  /** Update LOD visibility (0 cost) and rebuild district rubble ONLY when district HP changes. */
  sync(districts: readonly CityDistrictState[], cameraDistance: number): void {
    const useLowLod = cameraDistance >= CONFIG.lod.hideSmallPropsDist;
    this.highMesh.visible = !useLowLod;
    this.lowMesh.visible = useLowLod;

    const key = districts.map((d) => `${d.id}:${d.hp}`).join('|');
    if (key === this.lastDamageKey) return;
    this.lastDamageKey = key;

    const dmgMap = new Map<CityDistrictId, number>();
    for (const d of districts) {
      // 0 = intact, 0.5 = damaged, 1.0 = ruined
      dmgMap.set(d.id, d.maxHp > 0 ? 1 - d.hp / d.maxHp : 0);
    }

    const gy = CONFIG.terrain.cityGroundHeight;
    let hiIdx = 0;
    let loIdx = 0;

    for (let i = 0; i < this.boxes.length; i++) {
      const b = this.boxes[i];
      const dmg = b.district === 'road' ? 0 : (dmgMap.get(b.district) ?? 0);

      let sy = b.sy;
      let y = b.y;
      let hex = b.colorHex;

      if (dmg >= 0.99) {
        // District ruined: collapse buildings into low charred rubble, hide spires/windows.
        if (b.isDetail) {
          sy = 0.001;
          y = gy;
        } else {
          sy = Math.min(b.sy, Math.max(4, b.sy * 0.24));
          y = gy + sy * 0.5;
          hex = i % 2 === 0 ? 0x27272a : 0x3f3f46;
        }
      } else if (dmg > 0.01) {
        // Partially damaged (e.g. Downtown at 1/2 HP): shorten/scorch half the towers.
        if (i % 2 === 1) {
          if (b.isDetail) {
            sy = 0.001;
            y = gy;
          } else {
            sy = Math.max(6, b.sy * 0.55);
            y = gy + sy * 0.5;
            hex = 0x52525b;
          }
        }
      }

      this.dummy.position.set(b.x, y, b.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(b.sx, sy, b.sz);
      this.dummy.updateMatrix();
      this.col.setHex(hex);

      this.highMesh.setMatrixAt(hiIdx, this.dummy.matrix);
      this.highMesh.setColorAt(hiIdx, this.col);
      hiIdx++;

      if (b.keepInLowLod) {
        this.lowMesh.setMatrixAt(loIdx, this.dummy.matrix);
        this.lowMesh.setColorAt(loIdx, this.col);
        loIdx++;
      }
    }

    this.highMesh.count = hiIdx;
    this.highMesh.instanceMatrix.needsUpdate = true;
    if (this.highMesh.instanceColor) this.highMesh.instanceColor.needsUpdate = true;

    this.lowMesh.count = loIdx;
    this.lowMesh.instanceMatrix.needsUpdate = true;
    if (this.lowMesh.instanceColor) this.lowMesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.unitBox.dispose();
    this.mat.dispose();
  }
}
