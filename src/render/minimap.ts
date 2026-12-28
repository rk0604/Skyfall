import { CONFIG } from '../config';
import { getNodeById } from '../sim/roads';
import { BIOME, type Terrain } from '../sim/terrain';
import type { SimWorld } from '../sim/world';
import type { CameraRig } from './cameraRig';

const MAP_PX = 188;

/**
 * Interactive tactical minimap (bottom-right) with click/drag-to-jump camera
 * control. Pre-bakes terrain and coverage into offscreen canvases so per-frame
 * updates cost < 0.05 ms with zero allocations.
 */
export class MinimapView {
  readonly container: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly terrainCanvas: HTMLCanvasElement;
  private readonly coverageCanvas: HTMLCanvasElement;
  private readonly covCtx: CanvasRenderingContext2D;
  private hasCoverage = false;
  private dragging = false;
  private terrain: Terrain;
  private lastDrawMs = 0;
  private readonly viewportQuad = [
    { x: 0, z: 0 },
    { x: 0, z: 0 },
    { x: 0, z: 0 },
    { x: 0, z: 0 },
  ];

  constructor(
    terrain: Terrain,
    colorRgba: Uint8Array,
    private readonly onJump: (worldX: number, worldZ: number) => void,
  ) {
    this.terrain = terrain;

    this.container = document.createElement('div');
    this.container.className = 'minimap-wrap';
    this.container.innerHTML = `<div class="minimap-header"><span>MAP ${CONFIG.naval.seaMaxX}×${terrain.depth} m</span><span class="minimap-sub">Click to jump</span></div>`;

    this.canvas = document.createElement('canvas');
    this.canvas.width = Math.round(MAP_PX * (CONFIG.naval.seaMaxX / terrain.depth));
    this.canvas.height = MAP_PX;
    this.canvas.className = 'minimap-canvas';
    this.container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;

    this.terrainCanvas = document.createElement('canvas');
    this.coverageCanvas = document.createElement('canvas');
    this.covCtx = this.coverageCanvas.getContext('2d')!;

    this.setTerrain(terrain, colorRgba);

    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);
    this.container.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    document.body.appendChild(this.container);
  }

  /** Re-bake the static terrain minimap bitmap (only called on load or New Map). */
  setTerrain(terrain: Terrain, colorRgba: Uint8Array): void {
    this.terrain = terrain;
    const gw = terrain.gridWidth;
    const gd = terrain.gridDepth;

    this.terrainCanvas.width = gw;
    this.terrainCanvas.height = gd;
    const tCtx = this.terrainCanvas.getContext('2d')!;
    const img = tCtx.createImageData(gw, gd);
    const dst = img.data;
    const total = gw * gd;

    for (let i = 0; i < total; i++) {
      const o = i * 4;
      if (terrain.biomes[i] === BIOME.RIVER) {
        dst[o] = 56;
        dst[o + 1] = 189;
        dst[o + 2] = 248;
        dst[o + 3] = 255;
        continue;
      }
      // Modulate RGB gently by baked AO/sun-shadow alpha so mountains read clearly on minimap.
      const light = 0.35 + 0.65 * (colorRgba[o + 3] / 255);
      dst[o] = Math.min(255, Math.round(colorRgba[o] * light));
      dst[o + 1] = Math.min(255, Math.round(colorRgba[o + 1] * light));
      dst[o + 2] = Math.min(255, Math.round(colorRgba[o + 2] * light));
      dst[o + 3] = 255;
    }
    tCtx.putImageData(img, 0, 0);

    this.coverageCanvas.width = gw;
    this.coverageCanvas.height = gd;
    this.hasCoverage = false;
    this.lastDrawMs = 0;
  }

  /** Re-bake coverage overlay bitmap (only called when radars change). */
  updateCoverage(mask: Uint8Array | null): void {
    if (!mask) {
      this.hasCoverage = false;
      return;
    }
    const gw = this.terrain.gridWidth;
    const gd = this.terrain.gridDepth;
    const img = this.covCtx.createImageData(gw, gd);
    const dst = img.data;
    const n = Math.min(mask.length, gw * gd);
    for (let i = 0; i < n; i++) {
      const v = mask[i];
      const o = i * 4;
      if (v > 200) {
        dst[o] = 56;
        dst[o + 1] = 189;
        dst[o + 2] = 248;
        dst[o + 3] = 72;
      } else if (v > 64) {
        dst[o] = 245;
        dst[o + 1] = 158;
        dst[o + 2] = 11;
        dst[o + 3] = 76;
      } else {
        dst[o] = 6;
        dst[o + 1] = 10;
        dst[o + 2] = 18;
        dst[o + 3] = 64;
      }
    }
    this.covCtx.putImageData(img, 0, 0);
    this.hasCoverage = true;
    this.lastDrawMs = 0;
  }

  update(world: SimWorld, rig: CameraRig, nowMs: number): void {
    // Throttle minimap repaint to ~20 Hz to keep frame budget razor-thin.
    if (nowMs - this.lastDrawMs < 50) return;
    this.lastDrawMs = nowMs;

    const ctx = this.ctx;
    const totalW = CONFIG.naval.seaMaxX;
    const sx = this.canvas.width / totalW;
    const sz = this.canvas.height / this.terrain.depth;
    const terrainPxW = this.terrain.width * sx;

    // Deep offshore eastern ocean background for [terrain.width, seaMaxX]
    ctx.fillStyle = '#0369a1';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    ctx.drawImage(this.terrainCanvas, 0, 0, terrainPxW, this.canvas.height);
    if (this.hasCoverage) {
      ctx.drawImage(this.coverageCanvas, 0, 0, terrainPxW, this.canvas.height);
    }

    // City marker
    const cx = CONFIG.city.x * sx;
    const cz = CONFIG.city.z * sz;
    ctx.fillStyle = '#facc15';
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1.5;
    ctx.fillRect(cx - 4, cz - 4, 8, 8);
    ctx.strokeRect(cx - 4, cz - 4, 8, 8);

    // Airport runway & Power Plant markers
    const rw0x = CONFIG.airport.runwayStartX * sx;
    const rw1x = CONFIG.airport.runwayEndX * sx;
    const rwy = CONFIG.airport.runwayZ * sz;
    ctx.strokeStyle = world.airport.runwayDamaged ? '#ef4444' : '#e2e8f0';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(rw0x, rwy);
    ctx.lineTo(rw1x, rwy);
    ctx.stroke();

    const ppx = CONFIG.powerPlant.x * sx;
    const ppz = CONFIG.powerPlant.z * sz;
    ctx.fillStyle =
      world.powerPlant.hp <= 0
        ? '#ef4444'
        : world.powerPlant.hp < world.powerPlant.maxHp
          ? '#f59e0b'
          : '#38bdf8';
    ctx.fillRect(ppx - 3.5, ppz - 3.5, 7, 7);

    // 9C Coastal Port quay, cranes & active cargo ships
    const pqx = CONFIG.port.quayX * sx;
    const pqz = CONFIG.port.z * sz;
    ctx.fillStyle = '#94a3b8';
    ctx.fillRect(pqx - 3, pqz - 7, 5, 14);
    for (const c of world.port.cranes) {
      ctx.fillStyle = c.destroyed ? '#ef4444' : '#facc15';
      ctx.fillRect(c.pos.x * sx - 1.5, c.pos.z * sz - 1.5, 3, 3);
    }
    for (const s of world.port.ships) {
      if (s.phase !== 'approaching' && s.phase !== 'docked' && s.phase !== 'departing') continue;
      ctx.fillStyle = s.phase === 'docked' ? '#4ade80' : '#fb923c';
      ctx.fillRect(s.pos.x * sx - 2, s.pos.z * sz - 2, 4, 4);
    }

    // Placed road & bridge network
    for (const edge of world.roadGraph.edges) {
      const na = getNodeById(world.roadGraph, edge.a);
      const nb = getNodeById(world.roadGraph, edge.b);
      if (!na || !nb) continue;
      ctx.beginPath();
      ctx.moveTo(na.x * sx, na.z * sz);
      ctx.lineTo(nb.x * sx, nb.z * sz);
      if (edge.isBridge) {
        ctx.strokeStyle = edge.destroyed ? '#ef4444' : '#fbbf24';
        ctx.lineWidth = 2.6;
        if (edge.destroyed) ctx.setLineDash([2, 2]);
      } else {
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1.6;
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Supply depot marker
    const dx = CONFIG.depot.x * sx;
    const dz = CONFIG.depot.z * sz;
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(dx - 2.5, dz - 2.5, 5, 5);

    // Active resupply trucks
    ctx.fillStyle = '#fde047';
    for (const tr of world.trucks) {
      if (tr.status !== 'en-route' && tr.status !== 'reloading' && tr.status !== 'returning') continue;
      ctx.fillRect(tr.pos.x * sx - 2, tr.pos.z * sz - 2, 4, 4);
    }

    // Radar-tracked friendly civilian & Rafale aircraft (teal/green)
    for (const ac of world.aircraft) {
      if (ac.phase === 'destroyed' || !ac.tracked) continue;
      const ax = ac.pos.x * sx;
      const az = ac.pos.z * sz;
      ctx.fillStyle = ac.kind === 'rafale' ? '#4ade80' : '#2dd4bf';
      ctx.beginPath();
      ctx.arc(ax, az, 2.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // 9E Buyable Player Rafales & AWACS (+ AWACS radar range ring)
    for (const au of world.airUnits) {
      if (au.phase === 'destroyed') continue;
      const ax = au.pos.x * sx;
      const az = au.pos.z * sz;
      if (au.kind === 'awacs') {
        if (au.phase === 'transit' || au.phase === 'patrol' || au.phase === 'rtb') {
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(ax, az, CONFIG.airforce.awacs.radarRange * sx, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.arc(ax, az, 3.2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = '#4ade80';
        ctx.beginPath();
        ctx.arc(ax, az, 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 10A/10C/10D Friendly & Detected Enemy Naval Warships + Carrier Aircraft on minimap
    for (const ns of world.navalShips) {
      if (ns.status === 'sunk') continue;
      if (ns.side === 'enemy' && !ns.detectedByFriendly && world.phase === 'wave') continue;
      const nx = ns.pos.x * sx;
      const nz = ns.pos.z * sz;
      const szPx = ns.shipClass === 'carrier' ? 5 : 3.5;
      ctx.fillStyle = ns.side === 'friendly' ? '#38bdf8' : '#ef4444';
      ctx.fillRect(nx - szPx * 0.5, nz - szPx * 0.5, szPx, szPx);
    }
    for (const ca of world.carrierAircraft) {
      if (ca.phase === 'hangered' || ca.phase === 'rearming' || ca.phase === 'destroyed') continue;
      if (ca.side === 'enemy' && !ca.tracked && world.phase === 'wave') continue;
      ctx.fillStyle = ca.side === 'friendly' ? '#4ade80' : '#fb7185';
      ctx.beginPath();
      ctx.arc(ca.pos.x * sx, ca.pos.z * sz, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Placed radars & launchers (destroyed units shown as red X)
    for (const u of world.units) {
      const ux = u.pos.x * sx;
      const uz = u.pos.z * sz;
      if (u.destroyed) {
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(ux - 3, uz - 3);
        ctx.lineTo(ux + 3, uz + 3);
        ctx.moveTo(ux + 3, uz - 3);
        ctx.lineTo(ux - 3, uz + 3);
        ctx.stroke();
        continue;
      }
      if (u.type === 'radar') {
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.32)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(ux, uz, u.range * sx, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.arc(ux, uz, 3, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle =
          u.ammo === 0
            ? '#64748b'
            : u.variantId === 'short'
              ? '#4ade80'
              : u.variantId === 'high'
                ? '#c084fc'
                : '#38bdf8';
        ctx.beginPath();
        ctx.moveTo(ux, uz - 3.5);
        ctx.lineTo(ux + 3, uz + 2.5);
        ctx.lineTo(ux - 3, uz + 2.5);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Active tracked threats
    for (const m of world.missiles) {
      if (m.status !== 'flying' || !m.tracked) continue;
      const mx = m.reportedPos.x * sx;
      const mz = m.reportedPos.z * sz;
      ctx.fillStyle = m.revealedDecoy ? '#9ca3af' : m.def.maxDodges > 0 ? '#f97316' : '#ff4d4f';
      ctx.beginPath();
      ctx.arc(mx, mz, 2.7, 0, Math.PI * 2);
      ctx.fill();
    }

    // Flying interceptors
    ctx.fillStyle = '#e0f2fe';
    for (const ic of world.interceptors) {
      if (ic.status !== 'flying') continue;
      ctx.fillRect(ic.pos.x * sx - 1.5, ic.pos.z * sz - 1.5, 3, 3);
    }

    // Camera viewport ground frustum outline
    rig.getViewportGroundQuad(this.viewportQuad);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(this.viewportQuad[0].x * sx, this.viewportQuad[0].z * sz);
    for (let i = 1; i < 4; i++) {
      ctx.lineTo(this.viewportQuad[i].x * sx, this.viewportQuad[i].z * sz);
    }
    ctx.closePath();
    ctx.stroke();
  }

  private jumpFromEvent(e: PointerEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    const u = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const v = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    this.onJump(u * CONFIG.naval.seaMaxX, v * this.terrain.depth);
  }

  private onPointerDown = (e: PointerEvent): void => {
    e.stopPropagation();
    if (e.button !== 0) return;
    this.dragging = true;
    this.canvas.setPointerCapture(e.pointerId);
    this.jumpFromEvent(e);
  };

  private onPointerMove = (e: PointerEvent): void => {
    e.stopPropagation();
    if (!this.dragging) return;
    this.jumpFromEvent(e);
  };

  private onPointerUp = (e: PointerEvent): void => {
    e.stopPropagation();
    this.dragging = false;
    if (this.canvas.hasPointerCapture(e.pointerId)) {
      this.canvas.releasePointerCapture(e.pointerId);
    }
  };

  dispose(): void {
    this.container.remove();
  }
}
