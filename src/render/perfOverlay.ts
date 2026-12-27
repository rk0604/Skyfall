import type * as THREE from 'three';

export interface FrameSample {
  frameMs: number;
  simMs: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
}

/**
 * Toggleable performance overlay (`P` key). Throttled to 4 Hz DOM updates
 * using direct textContent writes so it adds negligible overhead.
 */
export class PerfOverlay {
  readonly el: HTMLDivElement;
  private visible: boolean;
  private readonly fields: Record<string, HTMLSpanElement> = {};
  private readonly benchLine: HTMLDivElement;

  private readonly frameHistory: number[] = [];
  private readonly simHistory: number[] = [];
  private readonly maxWindow = 60;
  private lastPaintMs = 0;

  constructor(initiallyVisible = false) {
    this.visible = initiallyVisible;
    this.el = document.createElement('div');
    this.el.className = 'perf-overlay';
    this.el.style.display = this.visible ? 'block' : 'none';

    const rows: [string, string][] = [
      ['fps', 'FPS'],
      ['frame', 'Frame'],
      ['sim', 'Sim'],
      ['calls', 'Draw Calls'],
      ['tris', 'Triangles'],
      ['geo', 'Geometries'],
      ['tex', 'Textures'],
    ];

    for (const [key, label] of rows) {
      const row = document.createElement('div');
      row.className = 'perf-row';
      const lbl = document.createElement('span');
      lbl.textContent = label;
      const val = document.createElement('span');
      val.textContent = '—';
      row.append(lbl, val);
      this.el.appendChild(row);
      this.fields[key] = val;
    }

    this.benchLine = document.createElement('div');
    this.benchLine.className = 'perf-bench';
    this.benchLine.style.display = 'none';
    this.el.appendChild(this.benchLine);

    document.body.appendChild(this.el);
  }

  toggle(): void {
    this.visible = !this.visible;
    this.el.style.display = this.visible ? 'block' : 'none';
  }

  setVisible(v: boolean): void {
    this.visible = v;
    this.el.style.display = v ? 'block' : 'none';
  }

  setBenchStatus(text: string | null): void {
    if (!text) {
      this.benchLine.style.display = 'none';
      return;
    }
    this.benchLine.style.display = 'block';
    this.benchLine.textContent = text;
  }

  record(nowMs: number, frameMs: number, simMs: number, renderer: THREE.WebGLRenderer): void {
    this.frameHistory.push(frameMs);
    this.simHistory.push(simMs);
    if (this.frameHistory.length > this.maxWindow) {
      this.frameHistory.shift();
      this.simHistory.shift();
    }

    if (!this.visible || nowMs - this.lastPaintMs < 250) return;
    this.lastPaintMs = nowMs;

    let sumF = 0;
    let maxF = 0;
    let sumS = 0;
    for (let i = 0; i < this.frameHistory.length; i++) {
      const f = this.frameHistory[i];
      sumF += f;
      if (f > maxF) maxF = f;
      sumS += this.simHistory[i];
    }
    const n = Math.max(1, this.frameHistory.length);
    const avgF = sumF / n;
    const avgS = sumS / n;
    const fps = avgF > 0.01 ? 1000 / avgF : 0;
    const minFps = maxF > 0.01 ? 1000 / maxF : 0;

    const info = renderer.info;
    this.fields.fps.textContent = `${fps.toFixed(1)} (min ${minFps.toFixed(0)})`;
    this.fields.frame.textContent = `${avgF.toFixed(2)} ms`;
    this.fields.sim.textContent = `${avgS.toFixed(2)} ms`;
    this.fields.calls.textContent = `${info.render.calls}`;
    this.fields.tris.textContent = `${info.render.triangles.toLocaleString()}`;
    this.fields.geo.textContent = `${info.memory.geometries}`;
    this.fields.tex.textContent = `${info.memory.textures}`;
  }
}
