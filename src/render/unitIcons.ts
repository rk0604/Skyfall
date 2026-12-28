import * as THREE from 'three';
import { CONFIG } from '../config';
import type { PlacedUnit, SimWorld } from '../sim/world';

const MAX_ICONS = 96;
const ATLAS_COLS = 4;
const ATLAS_ROWS = 2;

// Icon tile indices in the 4x2 atlas:
const TILE_RADAR_SEARCH = 0;
const TILE_RADAR_FC = 1;
const TILE_RADAR_MOBILE = 2;
const TILE_CITY = 3;
const TILE_LAUNCHER_SHORT = 4;
const TILE_LAUNCHER_LONG = 5;
const TILE_LAUNCHER_HIGH = 6;
const TILE_THREAT = 7;

/**
 * Generates an offscreen 4x2 tactical NATO-inspired icon atlas for zoomed-out
 * readability (radars, launchers, city, and tracked threats) in 1 texture.
 */
function buildIconAtlasTexture(): THREE.CanvasTexture {
  const tile = 64;
  const canvas = document.createElement('canvas');
  canvas.width = tile * ATLAS_COLS;
  canvas.height = tile * ATLAS_ROWS;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const drawTile = (
    idx: number,
    bg: string,
    border: string,
    drawGlyph: (cx: number, cy: number) => void,
  ) => {
    const col = idx % ATLAS_COLS;
    const row = Math.floor(idx / ATLAS_COLS);
    const ox = col * tile;
    const oy = row * tile;
    const cx = ox + tile * 0.5;
    const cy = oy + tile * 0.5;

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, 24, 0, Math.PI * 2);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = border;
    ctx.stroke();
    drawGlyph(cx, cy);
    ctx.restore();
  };

  // 0: Search Radar (cyan rings + dish bar)
  drawTile(TILE_RADAR_SEARCH, 'rgba(8,24,42,0.92)', '#38bdf8', (cx, cy) => {
    ctx.strokeStyle = '#e0f2fe';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, 13, -Math.PI * 0.75, -Math.PI * 0.25);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 7, -Math.PI * 0.75, -Math.PI * 0.25);
    ctx.stroke();
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(cx - 10, cy + 4, 20, 6);
  });

  // 1: Fire Control Radar (blue diamond sector + crosshair)
  drawTile(TILE_RADAR_FC, 'rgba(12,24,48,0.92)', '#60a5fa', (cx, cy) => {
    ctx.strokeStyle = '#bfdbfe';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx, cy + 10);
    ctx.lineTo(cx - 12, cy - 8);
    ctx.lineTo(cx + 12, cy - 8);
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = '#60a5fa';
    ctx.beginPath();
    ctx.arc(cx, cy - 1, 4, 0, Math.PI * 2);
    ctx.fill();
  });

  // 2: Mobile Radar (teal compact wave)
  drawTile(TILE_RADAR_MOBILE, 'rgba(8,30,36,0.92)', '#22d3ee', (cx, cy) => {
    ctx.strokeStyle = '#cffafe';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, 10, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#22d3ee';
    ctx.beginPath();
    ctx.arc(cx, cy, 4, 0, Math.PI * 2);
    ctx.fill();
  });

  // 3: City (gold shield/tower)
  drawTile(TILE_CITY, 'rgba(34,26,10,0.92)', '#facc15', (cx, cy) => {
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(cx - 11, cy - 2, 6, 14);
    ctx.fillRect(cx - 3, cy - 11, 7, 23);
    ctx.fillRect(cx + 6, cy + 2, 6, 10);
  });

  // 4: Short-Range Launcher (green upward missile chevron)
  drawTile(TILE_LAUNCHER_SHORT, 'rgba(10,32,20,0.92)', '#4ade80', (cx, cy) => {
    ctx.fillStyle = '#bbf7d0';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 14);
    ctx.lineTo(cx + 10, cy + 8);
    ctx.lineTo(cx, cy + 3);
    ctx.lineTo(cx - 10, cy + 8);
    ctx.closePath();
    ctx.fill();
  });

  // 5: Long-Range Launcher (sky blue twin missiles)
  drawTile(TILE_LAUNCHER_LONG, 'rgba(10,28,44,0.92)', '#38bdf8', (cx, cy) => {
    ctx.fillStyle = '#bae6fd';
    ctx.fillRect(cx - 8, cy - 11, 5, 22);
    ctx.fillRect(cx + 3, cy - 11, 5, 22);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(cx - 11, cy + 6, 22, 4);
  });

  // 6: High-Altitude THAAD Launcher (violet tall rocket)
  drawTile(TILE_LAUNCHER_HIGH, 'rgba(30,14,44,0.92)', '#c084fc', (cx, cy) => {
    ctx.fillStyle = '#f3e8ff';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 15);
    ctx.lineTo(cx + 6, cy - 4);
    ctx.lineTo(cx + 6, cy + 12);
    ctx.lineTo(cx - 6, cy + 12);
    ctx.lineTo(cx - 6, cy - 4);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#c084fc';
    ctx.fillRect(cx - 11, cy + 6, 22, 5);
  });

  // 7: Tracked Threat (crimson diamond)
  drawTile(TILE_THREAT, 'rgba(48,10,14,0.92)', '#fb7185', (cx, cy) => {
    ctx.fillStyle = '#fecdd3';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 12);
    ctx.lineTo(cx + 12, cy);
    ctx.lineTo(cx, cy + 12);
    ctx.lineTo(cx - 12, cy);
    ctx.closePath();
    ctx.fill();
  });

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function tileForUnit(u: PlacedUnit): number {
  if (u.type === 'radar') {
    if (u.variantId === 'fire-control') return TILE_RADAR_FC;
    if (u.variantId === 'mobile') return TILE_RADAR_MOBILE;
    return TILE_RADAR_SEARCH;
  }
  if (u.variantId === 'short') return TILE_LAUNCHER_SHORT;
  if (u.variantId === 'high') return TILE_LAUNCHER_HIGH;
  return TILE_LAUNCHER_LONG;
}

/**
 * Single-draw-call instanced billboard tactical unit icon renderer shown when
 * zoomed out across the 1000x1000 m theatre. Keeps every radar, launcher, and
 * the city crisp and readable while cutting 3D unit draw calls to 1!
 */
export class UnitIconView {
  readonly mesh: THREE.InstancedMesh;
  private readonly atlasTex: THREE.CanvasTexture;
  private readonly uvOffsetAttr: THREE.InstancedBufferAttribute;
  private readonly uvOffsets = new Float32Array(MAX_ICONS * 2);
  private readonly dummy = new THREE.Object3D();
  private readonly tmpCol = new THREE.Color();

  constructor() {
    this.atlasTex = buildIconAtlasTexture();

    const geom = new THREE.PlaneGeometry(1, 1);
    // Scale base quad UVs down to 1 tile (1/4 x 1/2), offset per instance via attribute.
    const uv = geom.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, uv.getX(i) / ATLAS_COLS, uv.getY(i) / ATLAS_ROWS);
    }

    this.uvOffsetAttr = new THREE.InstancedBufferAttribute(this.uvOffsets, 2);
    geom.setAttribute('aUvOffset', this.uvOffsetAttr);

    const mat = new THREE.MeshBasicMaterial({
      map: this.atlasTex,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    mat.customProgramCacheKey = () => 'skyfall-unit-icon-atlas-v1';
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          attribute vec2 aUvOffset;
          varying vec2 vAtlasOffset;`,
        )
        .replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
          vAtlasOffset = aUvOffset;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec2 vAtlasOffset;`,
        )
        .replace(
          '#include <map_fragment>',
          `#ifdef USE_MAP
            vec4 sampledDiffuseColor = texture2D( map, vMapUv + vAtlasOffset );
            diffuseColor *= sampledDiffuseColor;
          #endif`,
        );
    };

    this.mesh = new THREE.InstancedMesh(geom, mat, MAX_ICONS);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 25;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.name = 'unit-icons';
  }

  private setTile(idx: number, tileIndex: number): void {
    const col = tileIndex % ATLAS_COLS;
    const rowFromTop = Math.floor(tileIndex / ATLAS_COLS);
    // CanvasTexture flips Y by default, so row 0 is at V = 0.5..1.0 and row 1 is at V = 0.0..0.5.
    const rowFromBottom = ATLAS_ROWS - 1 - rowFromTop;
    this.uvOffsets[idx * 2] = col / ATLAS_COLS;
    this.uvOffsets[idx * 2 + 1] = rowFromBottom / ATLAS_ROWS;
  }

  sync(
    world: SimWorld,
    camera: THREE.Camera,
    cameraDistance: number,
    selectedUnitId: number | null,
  ): void {
    const showIcons = cameraDistance >= CONFIG.lod.unitIconDist;
    if (!showIcons) {
      this.mesh.visible = false;
      this.mesh.count = 0;
      return;
    }

    let idx = 0;
    const baseScale = Math.max(16, cameraDistance * 0.036);

    const iconLift = CONFIG.terrain.width >= 3000 ? 75 : 36;
    const unitLift = CONFIG.terrain.width >= 3000 ? 45 : 18;
    // 1. City marker icon
    this.dummy.position.set(CONFIG.city.x, CONFIG.terrain.cityGroundHeight + iconLift, CONFIG.city.z);
    this.dummy.quaternion.copy(camera.quaternion);
    this.dummy.scale.setScalar(baseScale * 1.15);
    this.dummy.updateMatrix();
    this.mesh.setMatrixAt(idx, this.dummy.matrix);
    this.setTile(idx, TILE_CITY);
    this.tmpCol.setHex(0xffffff);
    this.mesh.setColorAt(idx, this.tmpCol);
    idx++;

    // 2. All surviving placed radars & launchers
    for (const u of world.units) {
      if (u.destroyed) continue;
      if (idx >= MAX_ICONS) break;
      const isSelected = u.id === selectedUnitId;
      const isEmptyNoRoute = u.type === 'launcher' && u.ammo === 0 && u.resupplyState === 'no-route';
      const isResupplying =
        u.type === 'launcher' && (u.resupplyState === 'en-route' || u.resupplyState === 'reloading');
      this.dummy.position.set(u.pos.x, u.pos.y + unitLift, u.pos.z);
      this.dummy.quaternion.copy(camera.quaternion);
      this.dummy.scale.setScalar(isSelected ? baseScale * 1.25 : baseScale);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(idx, this.dummy.matrix);
      this.setTile(idx, tileForUnit(u));
      this.tmpCol.setHex(
        isSelected
          ? 0xfef08a
          : isEmptyNoRoute
            ? 0xf87171
            : isResupplying
              ? 0xfbbf24
              : 0xffffff,
      );
      this.mesh.setColorAt(idx, this.tmpCol);
      idx++;
    }

    this.mesh.count = idx;
    this.mesh.visible = idx > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.uvOffsetAttr.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.atlasTex.dispose();
  }
}
