import type * as THREE from 'three';
import type { CameraRig } from './render/cameraRig';
import type { PerfOverlay } from './render/perfOverlay';
import type { InterceptorVariantId, RadarVariantId } from './sim/catalog';
import { placeRoadSegment, placeUnit, type SimWorld, type UnitType } from './sim/world';

/** Place a unit at (x, z) or the nearest valid spot if river/canopy overlaps on a random seed. */
function placeUnitSafe(
  world: SimWorld,
  type: UnitType,
  x: number,
  z: number,
  variantId: RadarVariantId | InterceptorVariantId,
  facingRad = 0,
): void {
  if (placeUnit(world, type, x, z, variantId, facingRad)) return;
  for (let r = 16; r <= 120; r += 16) {
    for (let a = 0; a < 8; a++) {
      const ang = (a / 8) * Math.PI * 2;
      if (placeUnit(world, type, x + Math.cos(ang) * r, z + Math.sin(ang) * r, variantId, facingRad)) {
        return;
      }
    }
  }
}

export interface ZoomTierStats {
  readonly tier: 'zoomed-out' | 'mid' | 'zoomed-in';
  readonly distanceM: number;
  readonly frames: number;
  readonly avgFps: number;
  readonly minFps: number;
  readonly avgFrameMs: number;
  readonly avgWorkMs: number;
  readonly avgSimMs: number;
  readonly avgDrawCalls: number;
  readonly maxDrawCalls: number;
  readonly avgTriangles: number;
  readonly maxTriangles: number;
}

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
  readonly zoomTiers: ZoomTierStats[];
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

interface TierAccumulator {
  tier: ZoomTierStats['tier'];
  distanceM: number;
  frameTimes: number[];
  workTimes: number[];
  simTimes: number[];
  drawCalls: number[];
  triangles: number[];
}

function summarizeTier(acc: TierAccumulator): ZoomTierStats {
  const n = Math.max(1, acc.frameTimes.length);
  const avgFrameMs = acc.frameTimes.reduce((a, b) => a + b, 0) / n;
  const maxFrameMs = Math.max(0.01, ...acc.frameTimes);
  const avgWorkMs = acc.workTimes.reduce((a, b) => a + b, 0) / n;
  const avgSimMs = acc.simTimes.reduce((a, b) => a + b, 0) / n;
  const avgDrawCalls = acc.drawCalls.reduce((a, b) => a + b, 0) / n;
  const maxDrawCalls = Math.max(0, ...acc.drawCalls);
  const avgTriangles = acc.triangles.reduce((a, b) => a + b, 0) / n;
  const maxTriangles = Math.max(0, ...acc.triangles);
  return {
    tier: acc.tier,
    distanceM: acc.distanceM,
    frames: acc.frameTimes.length,
    avgFps: Number((1000 / Math.max(0.01, avgFrameMs)).toFixed(1)),
    minFps: Number((1000 / Math.max(0.01, maxFrameMs)).toFixed(1)),
    avgFrameMs: Number(avgFrameMs.toFixed(2)),
    avgWorkMs: Number(avgWorkMs.toFixed(2)),
    avgSimMs: Number(avgSimMs.toFixed(3)),
    avgDrawCalls: Number(avgDrawCalls.toFixed(1)),
    maxDrawCalls,
    avgTriangles: Math.round(avgTriangles),
    maxTriangles,
  };
}

/**
 * Repeatable full-wave benchmark for the 1000x1000 m theatre:
 *   - Default (`B` or `?bench=1`): exercises all 3 zoom levels during a full wave:
 *       Zoomed Out (1280 m), Mid (640 m), and Zoomed In (240 m).
 *   - `?bench=zoomout`: locks camera fully zoomed out (1280 m) for the entire wave.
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
  private tierMap = new Map<ZoomTierStats['tier'], TierAccumulator>();
  private currentTier: ZoomTierStats['tier'] = 'zoomed-out';
  private label = 'default';
  private lockZoomOut = false;
  private onComplete?: (res: BenchmarkResult) => void;

  constructor(private readonly hooks: BenchmarkHooks) {}

  start(label = 'bench', onComplete?: (res: BenchmarkResult) => void): void {
    const { world, overlay, fullRestart, beginWave } = this.hooks;
    this.label = label;
    this.lockZoomOut = label === 'zoomout' || label === 'zoomed-out';
    this.onComplete = onComplete;
    this.active = true;
    this.elapsedReal = 0;
    this.warmupFrames = 12;
    this.frameTimes = [];
    this.workTimes = [];
    this.simTimes = [];
    this.drawCalls = [];
    this.triangles = [];
    this.tierMap = new Map([
      [
        'zoomed-out',
        {
          tier: 'zoomed-out',
          distanceM: 1280,
          frameTimes: [],
          workTimes: [],
          simTimes: [],
          drawCalls: [],
          triangles: [],
        },
      ],
      [
        'mid',
        {
          tier: 'mid',
          distanceM: 640,
          frameTimes: [],
          workTimes: [],
          simTimes: [],
          drawCalls: [],
          triangles: [],
        },
      ],
      [
        'zoomed-in',
        {
          tier: 'zoomed-in',
          distanceM: 240,
          frameTimes: [],
          workTimes: [],
          simTimes: [],
          drawCalls: [],
          triangles: [],
        },
      ],
    ]);

    fullRestart();
    // Fixed deterministic tri-biome layout on the 1000x1000 m map ($3,200 budget):
    placeUnitSafe(world, 'radar', 306, 686, 'search'); // West Mountain overlook ($220)
    placeUnitSafe(world, 'radar', 562, 518, 'mobile'); // Central Jungle clearing ($120)
    placeUnitSafe(world, 'radar', 674, 720, 'fire-control', 0.35); // East Coast bluff ($200)
    placeUnitSafe(world, 'launcher', 382, 778, 'short'); // ($130)
    placeUnitSafe(world, 'launcher', 618, 778, 'short'); // ($130)
    placeUnitSafe(world, 'launcher', 430, 742, 'long'); // ($220)
    placeUnitSafe(world, 'launcher', 576, 742, 'long'); // ($220)
    placeUnitSafe(world, 'launcher', 500, 714, 'high'); // ($270)
    // Build a deterministic road & river-bridge supply spine from Depot (500, 812) to launchers & across river.
    placeRoadSegment(world, 500, 812, 500, 714);
    placeRoadSegment(world, 500, 714, 430, 742);
    placeRoadSegment(world, 500, 714, 576, 742);
    placeRoadSegment(world, 500, 714, 500, 500);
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
    const calls = renderer.info.render.calls;
    const tris = renderer.info.render.triangles;

    this.frameTimes.push(rawFrameMs);
    this.workTimes.push(workMs);
    this.simTimes.push(simMs);
    this.drawCalls.push(calls);
    this.triangles.push(tris);

    const acc = this.tierMap.get(this.currentTier);
    if (acc) {
      acc.frameTimes.push(rawFrameMs);
      acc.workTimes.push(workMs);
      acc.simTimes.push(simMs);
      acc.drawCalls.push(calls);
      acc.triangles.push(tris);
    }

    // Finish once wave completes or after 24s safety cap.
    if (world.phase !== 'wave' || this.elapsedReal >= 24) {
      this.finish();
    }
  }

  /** Run 10 full resets and verify WebGL geometry & texture counts stay flat. */
  runResetMemoryCheck(resets = 10): NonNullable<BenchmarkResult['resetMemoryCheck']> {
    const { renderer, world, fullRestart, beginWave, syncViews } = this.hooks;

    const cycle = () => {
      fullRestart();
      placeUnitSafe(world, 'radar', 520, 720, 'search');
      placeUnitSafe(world, 'launcher', 458, 778, 'long');
      beginWave();
      syncViews();
      fullRestart();
      syncViews();
    };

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
    const cz = world.terrain.depth * 0.52;

    if (this.lockZoomOut) {
      this.currentTier = 'zoomed-out';
      const yaw = Math.sin(t * 0.25) * 0.35;
      const pitch = 56 * (Math.PI / 180);
      rig.setPose(yaw, pitch, 1280, cx, cz);
      return;
    }

    // 3 distinct zoom segments across the wave:
    //   0..10s: Fully Zoomed Out (1280 m) - whole 1000x1000 m theatre during heavy wave
    //  10..17s: Mid Zoom (640 m) - regional sweep across valley/jungle/coast
    //  17..24s: Zoomed In (240 m) - close-up detail over city & batteries (LOD0 + props + blobs)
    if (t < 10) {
      this.currentTier = 'zoomed-out';
      const yaw = Math.sin(t * 0.28) * 0.35;
      rig.setPose(yaw, 56 * (Math.PI / 180), 1280, cx, cz);
    } else if (t < 17) {
      this.currentTier = 'mid';
      const s = t - 10;
      const yaw = Math.sin(s * 0.4) * 0.45;
      rig.setPose(
        yaw,
        50 * (Math.PI / 180),
        640,
        cx + Math.sin(s * 0.5) * 140,
        cz + 110 + Math.cos(s * 0.5) * 90,
      );
    } else {
      this.currentTier = 'zoomed-in';
      const s = t - 17;
      const yaw = Math.sin(s * 0.5) * 0.4;
      rig.setPose(
        yaw,
        46 * (Math.PI / 180),
        240,
        500 + Math.sin(s * 0.6) * 80,
        740 + Math.cos(s * 0.6) * 60,
      );
    }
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

    const zoomTiers: ZoomTierStats[] = [];
    for (const acc of this.tierMap.values()) {
      if (acc.frameTimes.length > 0) zoomTiers.push(summarizeTier(acc));
    }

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
      zoomTiers,
      resetMemoryCheck,
    };

    const tierLines = zoomTiers
      .map(
        (z) =>
          `${z.tier}(${z.distanceM}m): work ${z.avgWorkMs}ms sim ${z.avgSimMs}ms calls ${z.avgDrawCalls}/${z.maxDrawCalls} tris ${z.avgTriangles.toLocaleString()}/${z.maxTriangles.toLocaleString()} fps ${z.avgFps}/${z.minFps}`,
      )
      .join(' || ');

    (window as unknown as { __skyfallBenchResult?: BenchmarkResult }).__skyfallBenchResult = result;
    overlay.setBenchStatus(
      `BENCH [${result.label}] (${gpu}) ${result.viewport}: ${result.avgFps} FPS (min ${result.minFps}, 1% ${result.p1Fps}) | work ${result.avgWorkMs}ms | sim ${result.avgSimMs}ms | calls ${result.avgDrawCalls} (max ${result.maxDrawCalls}) | tris ${result.avgTriangles.toLocaleString()} (max ${result.maxTriangles.toLocaleString()}) | geo ${resetMemoryCheck.geometriesBefore}->${resetMemoryCheck.geometriesAfter} tex ${resetMemoryCheck.texturesBefore}->${resetMemoryCheck.texturesAfter} flat:${resetMemoryCheck.flat} | TIERS: ${tierLines}`,
    );
    console.info('[Skyfall Benchmark]', JSON.stringify(result));
    this.onComplete?.(result);
  }
}
