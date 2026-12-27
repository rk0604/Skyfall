import type * as THREE from 'three';
import type { CameraRig } from './render/cameraRig';
import type { PerfOverlay } from './render/perfOverlay';
import { placeUnit, type SimWorld } from './sim/world';

export interface BenchmarkResult {
  readonly label: string;
  readonly gpu: string;
  readonly viewport: string;
  readonly dpr: number;
  readonly frames: number;
  readonly durationSec: number;
  readonly avgFps: number;
  readonly minFps: number;
  readonly p1Fps: number;
  readonly avgFrameMs: number;
  readonly p95FrameMs: number;
  readonly maxFrameMs: number;
  readonly avgWorkMs: number;
  readonly avgSimMs: number;
  readonly maxSimMs: number;
  readonly avgDrawCalls: number;
  readonly maxDrawCalls: number;
  readonly avgTriangles: number;
  readonly maxTriangles: number;
  readonly geometriesEnd: number;
  readonly texturesEnd: number;
  readonly waveOutcome: string;
  readonly resetMemoryCheck?: {
    resets: number;
    geometriesBefore: number;
    geometriesAfter: number;
    texturesBefore: number;
    texturesAfter: number;
    flat: boolean;
  };
}

export interface BenchmarkHooks {
  world: SimWorld;
  rig: CameraRig;
  renderer: THREE.WebGLRenderer;
  overlay: PerfOverlay;
  beginWave: () => void;
  fullRestart: () => void;
  syncViews: () => void;
}

/**
 * Repeatable full-wave benchmark: fixed seed, fixed unit placement, fixed
 * sweeping camera path, auto-fire wave to completion.
 */
export class BenchmarkRunner {
  active = false;
  private elapsedReal = 0;
  private warmupFrames = 0;
  private frameTimes: number[] = [];
  private workTimes: number[] = [];
  private simTimes: number[] = [];
  private drawCalls: number[] = [];
  private triangles: number[] = [];
  private label = 'default';
  private onComplete?: (res: BenchmarkResult) => void;

  constructor(private readonly hooks: BenchmarkHooks) {}

  start(label = 'bench', onComplete?: (res: BenchmarkResult) => void): void {
    const { world, overlay, fullRestart, beginWave } = this.hooks;
    this.label = label;
    this.onComplete = onComplete;
    this.active = true;
    this.elapsedReal = 0;
    this.warmupFrames = 12;
    this.frameTimes = [];
    this.workTimes = [];
    this.simTimes = [];
    this.drawCalls = [];
    this.triangles = [];

    fullRestart();
    // Fixed deterministic tri-biome layout on the 288x288 map ($1,600 budget):
    // Radars across Mountain foothills, Jungle clearing, and Coastal bluff + layered batteries.
    placeUnit(world, 'radar', 88.5, 198.5, 'search'); // West Mountain overlook ($110)
    placeUnit(world, 'radar', 162.5, 158.5, 'mobile'); // Central Jungle clearing ($60)
    placeUnit(world, 'radar', 194.5, 198.5, 'fire-control', 0.35); // East Beach/Sea bluff ($100)
    placeUnit(world, 'launcher', 110.5, 224.5, 'short'); // ($65)
    placeUnit(world, 'launcher', 178.5, 224.5, 'short'); // ($65)
    placeUnit(world, 'launcher', 124.5, 214.5, 'long'); // ($110)
    placeUnit(world, 'launcher', 166.5, 214.5, 'long'); // ($110)
    placeUnit(world, 'launcher', 144.5, 206.5, 'high'); // ($135)
    world.autoFire = true;
    beginWave();

    overlay.setVisible(true);
    overlay.setBenchStatus(`BENCH RUNNING (${label})...`);
    this.applyCameraPath(0);
  }

  /** Called every frame while active, right after rendering. */
  tick(dtReal: number, rawFrameMs: number, workMs: number, simMs: number): void {
    if (!this.active) return;

    this.elapsedReal += dtReal;
    this.applyCameraPath(this.elapsedReal);

    if (this.warmupFrames > 0) {
      this.warmupFrames--;
      return;
    }

    const { renderer, world } = this.hooks;
    this.frameTimes.push(rawFrameMs);
    this.workTimes.push(workMs);
    this.simTimes.push(simMs);
    this.drawCalls.push(renderer.info.render.calls);
    this.triangles.push(renderer.info.render.triangles);

    // Finish once wave completes (won or lost) or after 22s safety cap.
    if (world.phase !== 'wave' || this.elapsedReal >= 22) {
      this.finish();
    }
  }

  /** Run 10 full resets and verify WebGL geometry & texture counts stay flat. */
  runResetMemoryCheck(resets = 10): NonNullable<BenchmarkResult['resetMemoryCheck']> {
    const { renderer, world, fullRestart, beginWave, syncViews } = this.hooks;

    const cycle = () => {
      fullRestart();
      placeUnit(world, 'radar', 150.5, 204.5, 'search');
      placeUnit(world, 'launcher', 132.5, 224.5, 'long');
      beginWave();
      syncViews();
      fullRestart();
      syncViews();
    };

    // Warm up one cycle so pooled resources are allocated before measuring.
    cycle();
    const geometriesBefore = renderer.info.memory.geometries;
    const texturesBefore = renderer.info.memory.textures;

    for (let i = 0; i < resets; i++) {
      cycle();
    }

    const geometriesAfter = renderer.info.memory.geometries;
    const texturesAfter = renderer.info.memory.textures;

    return {
      resets,
      geometriesBefore,
      geometriesAfter,
      texturesBefore,
      texturesAfter,
      flat: geometriesAfter <= geometriesBefore && texturesAfter <= texturesBefore,
    };
  }

  private applyCameraPath(t: number): void {
    const { rig, world } = this.hooks;
    const cx = world.terrain.width * 0.5;
    const cz = world.terrain.depth * 0.55;
    // Smooth figure-8 sweep + zoom in/out over the valley so frustum culling & fill rate are both exercised.
    const yaw = Math.sin(t * 0.35) * 0.55;
    const pitch = (48 + Math.sin(t * 0.5) * 14) * (Math.PI / 180);
    const baseDist = Math.max(world.terrain.width, world.terrain.depth) * 1.05;
    const dist = baseDist * (0.85 + 0.25 * Math.cos(t * 0.42));
    const tx = cx + Math.sin(t * 0.28) * (world.terrain.width * 0.1);
    const tz = cz + Math.cos(t * 0.28) * (world.terrain.depth * 0.08);
    rig.setPose(yaw, pitch, dist, tx, tz);
  }

  private finish(): void {
    this.active = false;
    const { renderer, world, overlay } = this.hooks;
    const n = Math.max(1, this.frameTimes.length);

    const sortedF = [...this.frameTimes].sort((a, b) => a - b);
    const avgFrameMs = this.frameTimes.reduce((a, b) => a + b, 0) / n;
    const p95FrameMs = sortedF[Math.min(n - 1, Math.floor(n * 0.95))] ?? avgFrameMs;
    const p99FrameMs = sortedF[Math.min(n - 1, Math.floor(n * 0.99))] ?? avgFrameMs;
    const maxFrameMs = sortedF[n - 1] ?? avgFrameMs;

    const avgWorkMs = this.workTimes.reduce((a, b) => a + b, 0) / n;
    const avgSimMs = this.simTimes.reduce((a, b) => a + b, 0) / n;
    const maxSimMs = Math.max(0, ...this.simTimes);
    const avgDrawCalls = this.drawCalls.reduce((a, b) => a + b, 0) / n;
    const maxDrawCalls = Math.max(0, ...this.drawCalls);
    const avgTriangles = this.triangles.reduce((a, b) => a + b, 0) / n;
    const maxTriangles = Math.max(0, ...this.triangles);

    const waveOutcome = world.phase;
    const resetMemoryCheck = this.runResetMemoryCheck(10);

    const gl = renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const gpu = dbg
      ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER));

    const result: BenchmarkResult = {
      label: this.label,
      gpu,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      dpr: renderer.getPixelRatio(),
      frames: n,
      durationSec: Number(this.elapsedReal.toFixed(2)),
      avgFps: Number((1000 / Math.max(0.01, avgFrameMs)).toFixed(1)),
      minFps: Number((1000 / Math.max(0.01, maxFrameMs)).toFixed(1)),
      p1Fps: Number((1000 / Math.max(0.01, p99FrameMs)).toFixed(1)),
      avgFrameMs: Number(avgFrameMs.toFixed(2)),
      p95FrameMs: Number(p95FrameMs.toFixed(2)),
      maxFrameMs: Number(maxFrameMs.toFixed(2)),
      avgWorkMs: Number(avgWorkMs.toFixed(2)),
      avgSimMs: Number(avgSimMs.toFixed(3)),
      maxSimMs: Number(maxSimMs.toFixed(3)),
      avgDrawCalls: Number(avgDrawCalls.toFixed(1)),
      maxDrawCalls,
      avgTriangles: Math.round(avgTriangles),
      maxTriangles,
      geometriesEnd: renderer.info.memory.geometries,
      texturesEnd: renderer.info.memory.textures,
      waveOutcome,
      resetMemoryCheck,
    };

    (window as unknown as { __skyfallBenchResult?: BenchmarkResult }).__skyfallBenchResult = result;
    overlay.setBenchStatus(
      `BENCH [${result.label}] (${gpu}): ${result.avgFps} FPS (min ${result.minFps}, 1% ${result.p1Fps}) | frame ${result.avgFrameMs}ms (p95 ${result.p95FrameMs}ms, work ${result.avgWorkMs}ms) | sim ${result.avgSimMs}ms | calls ${result.avgDrawCalls} (max ${result.maxDrawCalls}) | tris ${result.avgTriangles.toLocaleString()} (max ${result.maxTriangles.toLocaleString()}) | geo ${resetMemoryCheck.geometriesBefore}->${resetMemoryCheck.geometriesAfter} tex ${resetMemoryCheck.texturesBefore}->${resetMemoryCheck.texturesAfter} flat:${resetMemoryCheck.flat}`,
    );
    console.info('[Skyfall Benchmark]', JSON.stringify(result));
    this.onComplete?.(result);
  }
}
