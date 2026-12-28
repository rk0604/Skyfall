import * as THREE from 'three';
import { buildS400LauncherModel } from '../models/s400/launcher';
import { parseVoxBuffer, voxToBufferGeometry } from './voxLoader';
import { VoxelBuilder } from './voxelModels';

export interface BuiltUnitRig {
  readonly root: THREE.Group;
  readonly spinner?: THREE.Object3D;
}

let sharedMat: THREE.MeshLambertMaterial | null = null;
function getMaterial(): THREE.MeshLambertMaterial {
  if (!sharedMat) sharedMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  return sharedMat;
}

const geomCache = new Map<string, THREE.BufferGeometry>();
const voxOverrides = new Map<string, THREE.BufferGeometry>();

/**
 * Replace any procedural unit/missile model geometry at runtime with a
 * MagicaVoxel `.vox` binary buffer.
 */
export function registerVoxOverride(modelId: string, buffer: ArrayBuffer, voxelScale = 0.25): void {
  const parsed = parseVoxBuffer(buffer);
  const geom = voxToBufferGeometry(parsed, voxelScale);
  const prev = voxOverrides.get(modelId);
  if (prev) prev.dispose();
  voxOverrides.set(modelId, geom);
}

/** Fetch and register a `.vox` file URL to replace a model ID. */
export async function loadVoxOverride(modelId: string, url: string, voxelScale = 0.25): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to load .vox "${url}": HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  registerVoxOverride(modelId, buf, voxelScale);
}

export function clearVoxOverride(modelId: string): void {
  const prev = voxOverrides.get(modelId);
  if (prev) {
    prev.dispose();
    voxOverrides.delete(modelId);
  }
}

function getOrBuild(modelId: string, buildFn: () => THREE.BufferGeometry): THREE.BufferGeometry {
  const override = voxOverrides.get(modelId);
  if (override) return override;
  let g = geomCache.get(modelId);
  if (!g) {
    g = buildFn();
    geomCache.set(modelId, g);
  }
  return g;
}

/** Helper: add heavy military truck wheels & chassis facing -Z (north). */
function addTruckChassis(
  b: VoxelBuilder,
  axles: number[],
  bodyColor: number,
  cabColor: number,
  length = 4.2,
  width = 1.8,
): void {
  const tire = 0x1f2429;
  const hub = 0x4b5563;
  // Flatbed frame
  b.box(0, 0.72, 0, width, 0.42, length, bodyColor);
  // Armored front cab (+Z or -Z; front at -Z facing north)
  b.box(0, 1.25, -length * 0.36, width * 0.96, 0.85, length * 0.26, cabColor);
  // Windshield visor
  b.box(0, 1.38, -length * 0.5, width * 0.76, 0.3, 0.08, 0x93c5fd);
  // Wheels on both sides
  for (const az of axles) {
    b.box(-width * 0.54, 0.42, az, 0.34, 0.84, 0.84, tire);
    b.box(width * 0.54, 0.42, az, 0.34, 0.84, 0.84, tire);
    b.box(-width * 0.72, 0.42, az, 0.06, 0.38, 0.38, hub);
    b.box(width * 0.72, 0.42, az, 0.06, 0.38, 0.38, hub);
  }
}

// ============================================================================
// RADAR MODELS (3 distinct silhouettes)
// ============================================================================

function buildSearchRadar(castShadow: boolean): BuiltUnitRig {
  const baseGeom = getOrBuild('radar-search-base', () => {
    const b = new VoxelBuilder();
    addTruckChassis(b, [-1.4, -0.4, 0.6, 1.5], 0x3f4f3c, 0x4b5d47, 4.4, 1.9);
    // Generator shelter + rotating turntable mast
    b.box(0, 1.45, 0.55, 1.75, 1.05, 2.2, 0x4c5c49);
    b.box(0, 2.35, 0.55, 0.9, 0.8, 0.9, 0x64748b);
    return b.build();
  });

  const arrayGeom = getOrBuild('radar-search', () => {
    const d = new VoxelBuilder();
    // Wide rotating Big Bird-inspired planar bar array
    d.box(0, 0, 0, 3.6, 1.35, 0.42, 0x475569);
    d.box(0, 0, -0.24, 3.3, 1.1, 0.14, 0xdbeafe);
    d.box(0, 0, 0.24, 2.6, 0.8, 0.14, 0x94a3b8);
    // Cyan active emitter strips
    d.box(-1.1, 0, -0.32, 0.85, 0.22, 0.08, 0x38bdf8);
    d.box(0, 0, -0.32, 0.85, 0.22, 0.08, 0x38bdf8);
    d.box(1.1, 0, -0.32, 0.85, 0.22, 0.08, 0x38bdf8);
    return d.build();
  });

  const mat = getMaterial();
  const root = new THREE.Group();
  const base = new THREE.Mesh(baseGeom, mat);
  base.castShadow = castShadow;
  base.receiveShadow = castShadow;
  root.add(base);

  const spinner = new THREE.Group();
  spinner.position.set(0, 3.35, 0.55);
  const dish = new THREE.Mesh(arrayGeom, mat);
  dish.castShadow = castShadow;
  spinner.add(dish);
  root.add(spinner);
  return { root, spinner };
}

function buildFireControlRadar(castShadow: boolean): BuiltUnitRig {
  const geom = getOrBuild('radar-fire-control', () => {
    const b = new VoxelBuilder();
    // Heavy truck + elevated boom mast (inspired by reference image 2 Detection System)
    addTruckChassis(b, [-1.3, 0.2, 1.4], 0x525d46, 0x606c52, 4.1, 1.85);
    b.box(0, 1.5, 0.45, 1.7, 1.15, 2.2, 0x5c684f);
    // Outrigger stabilizers
    b.box(-1.35, 0.28, 1.2, 0.6, 0.55, 0.35, 0x334155);
    b.box(1.35, 0.28, 1.2, 0.6, 0.55, 0.35, 0x334155);
    // Tall telescoping lattice boom
    b.box(-0.28, 3.8, 0.65, 0.22, 3.8, 0.26, 0x64748b);
    b.box(0.28, 3.8, 0.65, 0.22, 3.8, 0.26, 0x64748b);
    b.box(0, 3.0, 0.65, 0.6, 0.2, 0.22, 0x475569);
    b.box(0, 4.5, 0.65, 0.6, 0.2, 0.22, 0x475569);
    // Directional phased-array panel at mast top facing -Z (north)
    b.box(0, 5.85, 0.5, 1.9, 1.45, 0.45, 0x334155);
    b.box(0, 5.85, 0.22, 1.65, 1.2, 0.14, 0x60a5fa);
    b.box(0, 5.85, 0.14, 0.55, 0.55, 0.08, 0xe0f2fe);
    return b.build();
  });

  const root = new THREE.Group();
  const mesh = new THREE.Mesh(geom, getMaterial());
  mesh.castShadow = castShadow;
  mesh.receiveShadow = castShadow;
  root.add(mesh);
  return { root };
}

function buildMobileRadar(castShadow: boolean): BuiltUnitRig {
  const baseGeom = getOrBuild('radar-mobile-base', () => {
    const b = new VoxelBuilder();
    // Compact 4x4 fast scout radar truck
    addTruckChassis(b, [-0.9, 0.9], 0x5c6858, 0x6c7a67, 3.0, 1.6);
    b.box(0, 1.35, 0.35, 1.45, 0.85, 1.45, 0x475569);
    b.box(0, 2.05, 0.35, 0.45, 0.6, 0.45, 0x94a3b8);
    return b.build();
  });

  const dishGeom = getOrBuild('radar-mobile', () => {
    const d = new VoxelBuilder();
    d.box(0, 0, 0, 1.6, 0.9, 0.22, 0xe2e8f0);
    d.box(-0.95, 0, -0.18, 0.35, 0.75, 0.2, 0x22d3ee);
    d.box(0.95, 0, -0.18, 0.35, 0.75, 0.2, 0x22d3ee);
    d.box(0, 0, -0.42, 0.22, 0.22, 0.55, 0x334155);
    return d.build();
  });

  const mat = getMaterial();
  const root = new THREE.Group();
  const base = new THREE.Mesh(baseGeom, mat);
  base.castShadow = castShadow;
  base.receiveShadow = castShadow;
  root.add(base);

  const spinner = new THREE.Group();
  spinner.position.set(0, 2.7, 0.35);
  const dish = new THREE.Mesh(dishGeom, mat);
  dish.castShadow = castShadow;
  spinner.add(dish);
  root.add(spinner);
  return { root, spinner };
}

// ============================================================================
// LAUNCHER MODELS (Iron Dome / S-400 / THAAD silhouettes)
// ============================================================================

function buildShortLauncher(castShadow: boolean): BuiltUnitRig {
  // Inspired by reference image 3: desert-tan 6x6 truck with angled multi-cell Iron Dome box pod
  const hullGeom = getOrBuild('launcher-short-hull', () => {
    const b = new VoxelBuilder();
    addTruckChassis(b, [-1.2, 0.3, 1.3], 0xb59e6b, 0xc2ab76, 3.8, 1.75);
    b.box(0, 1.15, 0.6, 1.5, 0.45, 1.6, 0x8f7a4d);
    return b.build();
  });

  const podGeom = getOrBuild('launcher-short', () => {
    const p = new VoxelBuilder();
    p.box(0, 0, 0, 1.75, 1.35, 2.0, 0x9c8759);
    // Multi-cell grid face (green-tipped compact cells)
    for (let ix = -1; ix <= 1; ix++) {
      for (let iy = -1; iy <= 1; iy++) {
        p.box(ix * 0.48, iy * 0.36, -1.02, 0.34, 0.26, 0.14, 0x4ade80);
      }
    }
    return p.build();
  });

  const mat = getMaterial();
  const root = new THREE.Group();
  const hull = new THREE.Mesh(hullGeom, mat);
  hull.castShadow = castShadow;
  hull.receiveShadow = castShadow;
  root.add(hull);

  const pod = new THREE.Group();
  pod.position.set(0, 1.95, 0.55);
  pod.rotation.x = Math.PI / 4.2;
  const podMesh = new THREE.Mesh(podGeom, mat);
  podMesh.castShadow = castShadow;
  pod.add(podMesh);
  root.add(pod);
  return { root };
}

function buildLongLauncher(castShadow: boolean): BuiltUnitRig {
  // Inspired by reference image 1: S-400 heavy 8x8 olive TELAR truck with 4 huge banded canisters!
  const hullGeom = getOrBuild('launcher-long-hull', () => {
    const b = new VoxelBuilder();
    addTruckChassis(b, [-1.6, -0.55, 0.55, 1.6], 0x3b4d38, 0x465a42, 4.6, 2.0);
    // Heavy hydraulic lift cradle
    b.box(0, 1.25, 0.7, 1.65, 0.65, 2.0, 0x2c3a29);
    return b.build();
  });

  const tubesGeom = getOrBuild('launcher-long', () => {
    const p = new VoxelBuilder();
    const tubeCol = 0x4f684b;
    const bandCol = 0xdbe4ee;
    const capCol = 0x38bdf8;
    const hazardCol = 0xf97316;
    const offsets: [number, number][] = [
      [-0.58, 0.38],
      [0.58, 0.38],
      [-0.58, -0.34],
      [0.58, -0.34],
    ];
    for (const [ox, oy] of offsets) {
      // Long chunky S-400 canister
      p.box(ox, oy, 0, 0.54, 0.54, 3.8, tubeCol);
      // Ribbed structural bands
      p.box(ox, oy, -1.1, 0.6, 0.6, 0.14, bandCol);
      p.box(ox, oy, 0.0, 0.6, 0.6, 0.14, bandCol);
      p.box(ox, oy, 1.1, 0.6, 0.6, 0.14, bandCol);
      // Hazard diamond + nose cap
      p.box(ox, oy + 0.28, 0.5, 0.18, 0.06, 0.18, hazardCol);
      p.box(ox, oy, -1.94, 0.48, 0.48, 0.16, capCol);
    }
    return p.build();
  });

  const mat = getMaterial();
  const root = new THREE.Group();
  const hull = new THREE.Mesh(hullGeom, mat);
  hull.castShadow = castShadow;
  hull.receiveShadow = castShadow;
  root.add(hull);

  const pod = new THREE.Group();
  pod.position.set(0, 2.45, 0.8);
  pod.rotation.x = Math.PI / 3.4; // iconic S-400 high-angle launch elevation facing north
  const tubes = new THREE.Mesh(tubesGeom, mat);
  tubes.castShadow = castShadow;
  pod.add(tubes);
  root.add(pod);
  return { root };
}

function buildHighLauncher(castShadow: boolean): BuiltUnitRig {
  // User's custom high-detail greedy-meshed S-400 5P85SM2 8x8 TEL launcher (elevated for high-alt launch).
  const s400 = buildS400LauncherModel(castShadow);
  const tubePack = s400.parts.tubePack;
  if (tubePack) {
    tubePack.rotation.x = THREE.MathUtils.degToRad(78);
  }
  return { root: s400.root };
}

// ============================================================================
// THREAT & INTERCEPTOR MODELS (+Z forward)
// ============================================================================

export function getThreatGeometry(modelId: string): THREE.BufferGeometry {
  return getOrBuild(modelId, () => {
    const b = new VoxelBuilder();
    if (modelId === 'threat-ballistic') {
      // Tall sleek two-stage ballistic warhead
      b.box(0, 0, -0.3, 0.52, 0.52, 2.5, 0x262b33);
      b.box(0, 0, 1.15, 0.44, 0.44, 0.5, 0xf8fafc);
      b.box(0, 0, 1.6, 0.34, 0.34, 0.5, 0xef4444);
      b.box(0, 0, 2.0, 0.2, 0.2, 0.4, 0xdc2626);
      // Small cruciform fins at tail
      b.box(0, 0, -1.3, 1.15, 0.12, 0.45, 0x64748b);
      b.box(0, 0, -1.3, 0.12, 1.15, 0.45, 0x64748b);
      b.box(0, 0, -1.7, 0.42, 0.42, 0.4, 0xff7b00);
      return b.build();
    }
    if (modelId === 'threat-hypersonic') {
      // 8C: Avangard-inspired hypersonic boost-glide wedge (stepped triangular lifting body,
      // dark carbon-carbon heat shield, white-hot nose, incandescent plasma leading edges).
      // Stepped wedge core tapering sharply from aft base (-Z) to glowing nose (+Z)
      b.box(0, 0, -0.75, 1.55, 0.28, 0.95, 0x0f172a);
      b.box(0, 0.02, 0.05, 1.12, 0.26, 0.85, 0x1e293b);
      b.box(0, 0.02, 0.78, 0.72, 0.22, 0.72, 0x334155);
      b.box(0, 0.01, 1.38, 0.38, 0.18, 0.56, 0xf97316);
      b.box(0, 0.0, 1.82, 0.18, 0.14, 0.42, 0xfef08a); // white-hot ceramic nose tip
      // Faceted dorsal lifting ridge spine
      b.box(0, 0.22, -0.25, 0.44, 0.18, 1.65, 0x334155);
      b.box(0, 0.2, 0.75, 0.26, 0.14, 0.75, 0x475569);
      // Incandescent swept leading-edge plasma chevrons
      b.box(-0.92, -0.02, -0.68, 0.46, 0.14, 0.95, 0x38bdf8);
      b.box(0.92, -0.02, -0.68, 0.46, 0.14, 0.95, 0x38bdf8);
      b.box(-0.66, -0.02, 0.12, 0.34, 0.13, 0.78, 0x7dd3fc);
      b.box(0.66, -0.02, 0.12, 0.34, 0.13, 0.78, 0x7dd3fc);
      // Canted twin dorsal tail strakes + glowing plasma wake base
      b.box(-0.56, 0.26, -1.02, 0.12, 0.38, 0.52, 0xf43f5e);
      b.box(0.56, 0.26, -1.02, 0.12, 0.38, 0.52, 0xf43f5e);
      b.box(0, 0, -1.32, 0.72, 0.24, 0.32, 0xe0f2fe);
      return b.build();
    }
    if (modelId === 'threat-evasive') {
      // Agile twin-thruster evasive striker with forward canards and orange/dark-steel livery
      b.box(0, 0, 0.0, 0.62, 0.36, 2.0, 0x27272a);
      b.box(0, 0, 1.2, 0.42, 0.28, 0.55, 0xf97316);
      b.box(0, 0, 1.62, 0.22, 0.2, 0.36, 0xfef08a);
      // Forward maneuvering canards
      b.box(-0.55, 0, 0.72, 0.55, 0.1, 0.34, 0xf97316);
      b.box(0.55, 0, 0.72, 0.55, 0.1, 0.34, 0xf97316);
      // Swept main wings
      b.box(-0.9, 0, -0.35, 1.05, 0.14, 0.72, 0x52525b);
      b.box(0.9, 0, -0.35, 1.05, 0.14, 0.72, 0x52525b);
      // Twin vectoring nozzles
      b.box(-0.24, 0, -1.18, 0.24, 0.24, 0.32, 0xfb923c);
      b.box(0.24, 0, -1.18, 0.24, 0.24, 0.32, 0xfb923c);
      return b.build();
    }
    if (modelId === 'threat-hunter') {
      // 8D: Anti-radiation SEAD Launcher Hunter (charcoal/crimson fuselage, bright amber seeker dome)
      b.box(0, 0, -0.1, 0.54, 0.54, 2.3, 0x18181b);
      b.box(0, 0, 1.18, 0.44, 0.44, 0.45, 0xdc2626);
      b.box(0, 0, 1.56, 0.28, 0.28, 0.36, 0xfacc15); // passive radar-homing seeker nose
      b.box(-0.78, 0, -0.25, 0.92, 0.12, 0.65, 0xb91c1c);
      b.box(0.78, 0, -0.25, 0.92, 0.12, 0.65, 0xb91c1c);
      b.box(0, 0, -1.15, 1.05, 0.12, 0.42, 0xef4444);
      b.box(0, 0, -1.15, 0.12, 1.05, 0.42, 0xef4444);
      b.box(0, 0, -1.5, 0.36, 0.36, 0.34, 0xff6b00);
      return b.build();
    }
    if (modelId === 'threat-decoy') {
      // Sleek lightweight decoy glider
      b.box(0, 0, -0.1, 0.46, 0.46, 1.9, 0x52525b);
      b.box(0, 0, 1.0, 0.38, 0.38, 0.4, 0xf59e0b);
      b.box(0, 0, 1.35, 0.22, 0.22, 0.35, 0xfbbf24);
      b.box(-0.85, 0, 0.0, 1.2, 0.12, 0.55, 0x71717a);
      b.box(0.85, 0, 0.0, 1.2, 0.12, 0.55, 0x71717a);
      b.box(0, 0.38, -0.85, 0.12, 0.45, 0.4, 0xf59e0b);
      b.box(0, 0, -1.2, 0.3, 0.3, 0.28, 0xfde047);
      return b.build();
    }
    // Default / threat-cruise
    b.box(0, 0, -0.2, 0.55, 0.55, 2.2, 0x3b424c);
    b.box(0, 0, 1.0, 0.52, 0.52, 0.35, 0xf4f1de);
    b.box(0, 0, 1.35, 0.44, 0.44, 0.4, 0xe63946);
    b.box(0, 0, 1.7, 0.26, 0.26, 0.35, 0xe63946);
    b.box(-0.7, 0, 0.0, 0.9, 0.14, 0.7, 0x5c6673);
    b.box(0.7, 0, 0.0, 0.9, 0.14, 0.7, 0x5c6673);
    b.box(-1.2, 0, -0.25, 0.35, 0.14, 0.45, 0xd62828);
    b.box(1.2, 0, -0.25, 0.35, 0.14, 0.45, 0xd62828);
    b.box(0, 0.45, -1.05, 0.14, 0.55, 0.55, 0xd62828);
    b.box(0, 0, -1.45, 0.36, 0.36, 0.3, 0xff9f1c);
    return b.build();
  });
}

export function getInterceptorGeometry(modelId: string): THREE.BufferGeometry {
  return getOrBuild(modelId, () => {
    const b = new VoxelBuilder();
    if (modelId === 'ic-short') {
      // Compact agile Tamir-inspired white/green interceptor
      b.box(0, 0, 0, 0.34, 0.34, 1.5, 0xf1f5f9);
      b.box(0, 0, 0.95, 0.24, 0.24, 0.42, 0x4ade80);
      b.box(0, 0, -0.62, 0.9, 0.1, 0.36, 0x22c55e);
      b.box(0, 0, -0.62, 0.1, 0.9, 0.36, 0x22c55e);
      b.box(0, 0, -0.9, 0.26, 0.26, 0.24, 0x86efac);
      return b.build();
    }
    if (modelId === 'ic-high') {
      // Long sleek THAAD-inspired two-stage white/violet interceptor
      b.box(0, 0, -0.1, 0.36, 0.36, 2.35, 0xf8fafc);
      b.box(0, 0, 1.25, 0.28, 0.28, 0.55, 0xc084fc);
      b.box(0, 0, 1.68, 0.16, 0.16, 0.38, 0xe9d5ff);
      b.box(0, 0, -1.05, 1.1, 0.1, 0.45, 0xa855f7);
      b.box(0, 0, -1.05, 0.1, 1.1, 0.45, 0xa855f7);
      b.box(0, 0, -1.42, 0.34, 0.34, 0.36, 0xd8b4fe);
      return b.build();
    }
    // Default / ic-long (Patriot / S-400 interceptor)
    b.box(0, 0, 0, 0.4, 0.4, 2.0, 0xf1f5f9);
    b.box(0, 0, 1.2, 0.3, 0.3, 0.48, 0x38bdf8);
    b.box(0, 0, 1.56, 0.18, 0.18, 0.28, 0x38bdf8);
    b.box(0, 0, -0.82, 1.1, 0.1, 0.44, 0x0ea5e9);
    b.box(0, 0, -0.82, 0.1, 1.1, 0.44, 0x0ea5e9);
    b.box(0, 0, -1.16, 0.32, 0.32, 0.3, 0x7dd3fc);
    return b.build();
  });
}

/** Build any placed unit rig by its data-driven `modelId`. */
export function buildUnitModelById(modelId: string, castShadow = true): BuiltUnitRig {
  // If user registered a .vox override for this modelId, instantiate it directly.
  const override = voxOverrides.get(modelId);
  if (override) {
    const root = new THREE.Group();
    const mesh = new THREE.Mesh(override, getMaterial());
    mesh.castShadow = castShadow;
    mesh.receiveShadow = castShadow;
    root.add(mesh);
    return { root };
  }

  switch (modelId) {
    case 'radar-search':
      return buildSearchRadar(castShadow);
    case 'radar-fire-control':
      return buildFireControlRadar(castShadow);
    case 'radar-mobile':
      return buildMobileRadar(castShadow);
    case 'launcher-short':
      return buildShortLauncher(castShadow);
    case 'launcher-long':
      return buildLongLauncher(castShadow);
    case 'launcher-high':
      return buildHighLauncher(castShadow);
    default:
      return buildLongLauncher(castShadow);
  }
}

export function getSharedUnitMaterial(): THREE.MeshLambertMaterial {
  return getMaterial();
}
