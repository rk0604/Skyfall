import * as THREE from 'three';
import {
  countTriangles,
  getCachedVoxelGeometry,
  getSharedS400Material,
  type MovingPartControl,
  type S400ModelRig,
  type VoxelPrimitive,
} from '../s400/voxelEngine';

/**
 * 9D Voxel Ship-to-Shore Port Gantry Crane — Full Detail & Low-Detail LOD.
 * Uses 1.0 m voxel grid (~62 m boom span x 46 m apex height x 24 m portal width),
 * with separate moving Trolley (slides along boom) and Spreader Hoist (lifts container).
 */
const CRANE_VOXEL = 1.0;

const C_YELLOW = 0xfacc15; // signature port crane yellow
const C_YELLOW_DARK = 0xca8a04;
const C_STEEL = 0x334155; // bogies & braces
const C_CAB = 0x0f172a; // machinery house & operator cab
const C_RED = 0xef4444; // trolley carriage
const C_CABLE = 0x94a3b8;
const C_CONTAINER = 0x2563eb;

function buildFramePrimitives(): VoxelPrimitive[] {
  const p: VoxelPrimitive[] = [];
  // Rail bogie trucks (4 corners)
  for (const lx of [-8, 6]) {
    for (const lz of [-11, 7]) {
      p.push({ kind: 'box', min: [lx - 1, 0, lz], size: [4, 3, 4], color: C_STEEL });
      // Vertical portal legs
      p.push({ kind: 'box', min: [lx, 3, lz + 1], size: [2, 26, 2], color: C_YELLOW });
    }
  }
  // Portal horizontal tie-beams & cross-braces
  p.push({ kind: 'box', min: [-8, 12, -10], size: [16, 2, 2], color: C_STEEL });
  p.push({ kind: 'box', min: [-8, 12, 8], size: [16, 2, 2], color: C_STEEL });
  p.push({ kind: 'box', min: [-8, 27, -11], size: [16, 3, 22], color: C_YELLOW_DARK });

  // Machinery house on portal deck
  p.push({ kind: 'box', min: [-12, 30, -5], size: [12, 6, 10], color: C_CAB });

  // Main cantilevered boom (backreach -20m to seaside tip +42m)
  p.push({ kind: 'box', min: [-20, 29, -3], size: [62, 3, 6], color: C_YELLOW });

  // Upper A-frame tower & tension stays
  p.push({ kind: 'box', min: [-2, 32, -8], size: [4, 14, 2], color: C_YELLOW });
  p.push({ kind: 'box', min: [-2, 32, 6], size: [4, 14, 2], color: C_YELLOW });
  p.push({ kind: 'box', min: [-2, 44, -8], size: [4, 2, 16], color: C_YELLOW_DARK });
  // Diagonal stay beams (stepped voxel bars toward boom tip and backreach)
  for (let i = 0; i < 6; i++) {
    p.push({ kind: 'box', min: [2 + i * 6, 42 - i * 2, -2], size: [6, 1, 4], color: C_STEEL });
  }
  for (let i = 0; i < 3; i++) {
    p.push({ kind: 'box', min: [-8 - i * 5, 41 - i * 3, -2], size: [5, 1, 4], color: C_STEEL });
  }
  return p;
}

function buildTrolleyPrimitives(): VoxelPrimitive[] {
  return [
    { kind: 'box', min: [-3, 0, -3], size: [6, 3, 6], color: C_RED },
    { kind: 'box', min: [-2, -3, -2], size: [4, 3, 4], color: C_CAB }, // operator cab under trolley
  ];
}

function buildSpreaderPrimitives(): VoxelPrimitive[] {
  return [
    // Hoist cables
    { kind: 'box', min: [-2, 2, -2], size: [1, 12, 1], color: C_CABLE },
    { kind: 'box', min: [1, 2, 1], size: [1, 12, 1], color: C_CABLE },
    // Spreader frame
    { kind: 'box', min: [-3, 1, -6], size: [6, 1, 12], color: C_YELLOW_DARK },
    // Lifted TEU container
    { kind: 'box', min: [-3, -3, -6], size: [6, 4, 12], color: C_CONTAINER },
  ];
}

function buildLowCranePrimitives(): VoxelPrimitive[] {
  return [
    { kind: 'box', min: [-8, 0, -10], size: [3, 29, 3], color: C_YELLOW },
    { kind: 'box', min: [5, 0, -10], size: [3, 29, 3], color: C_YELLOW },
    { kind: 'box', min: [-8, 0, 7], size: [3, 29, 3], color: C_YELLOW },
    { kind: 'box', min: [5, 0, 7], size: [3, 29, 3], color: C_YELLOW },
    { kind: 'box', min: [-20, 29, -3], size: [62, 4, 6], color: C_YELLOW },
    { kind: 'box', min: [-2, 33, -7], size: [4, 12, 14], color: C_YELLOW_DARK },
    { kind: 'box', min: [14, 25, -3], size: [6, 4, 6], color: C_RED },
  ];
}

export function buildPortCraneModel(castShadow = true): S400ModelRig {
  const mat = getSharedS400Material();
  const root = new THREE.Group();
  root.name = 'port-crane-root';

  const frameMesh = new THREE.Mesh(
    getCachedVoxelGeometry('port-crane-frame-v1', buildFramePrimitives, CRANE_VOXEL),
    mat,
  );
  frameMesh.name = 'frame';
  frameMesh.castShadow = castShadow;
  frameMesh.receiveShadow = true;
  root.add(frameMesh);

  const trolley = new THREE.Group();
  trolley.name = 'trolley';
  trolley.position.set(16, 26, 0);
  const trolleyMesh = new THREE.Mesh(
    getCachedVoxelGeometry('port-crane-trolley-v1', buildTrolleyPrimitives, CRANE_VOXEL),
    mat,
  );
  trolleyMesh.castShadow = castShadow;
  trolley.add(trolleyMesh);

  const spreader = new THREE.Group();
  spreader.name = 'spreader';
  spreader.position.set(0, -14, 0);
  const spreaderMesh = new THREE.Mesh(
    getCachedVoxelGeometry('port-crane-spreader-v1', buildSpreaderPrimitives, CRANE_VOXEL),
    mat,
  );
  spreaderMesh.castShadow = castShadow;
  spreader.add(spreaderMesh);
  trolley.add(spreader);

  root.add(trolley);

  const controls: MovingPartControl[] = [
    {
      name: 'trolley',
      label: 'Trolley Travel',
      object: trolley,
      property: 'positionY',
      min: -12,
      max: 36,
      step: 1,
      defaultValue: 16,
      unit: 'm',
      apply: (x) => {
        trolley.position.x = x;
      },
    },
    {
      name: 'hoist',
      label: 'Spreader Hoist',
      object: spreader,
      property: 'positionY',
      min: -20,
      max: -4,
      step: 1,
      defaultValue: -14,
      unit: 'm',
      apply: (y) => {
        spreader.position.y = y;
      },
    },
  ];

  return {
    id: 'port-crane',
    name: 'Port Gantry Crane (Full Detail)',
    root,
    parts: { frame: frameMesh, trolley, spreader },
    controls,
    triangleCount: countTriangles(root),
  };
}

export function buildPortCraneLowModel(castShadow = false): S400ModelRig {
  const mat = getSharedS400Material();
  const root = new THREE.Group();
  root.name = 'port-crane-low-root';

  const mesh = new THREE.Mesh(
    getCachedVoxelGeometry('port-crane-low-v1', buildLowCranePrimitives, CRANE_VOXEL),
    mat,
  );
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  root.add(mesh);

  return {
    id: 'port-crane-low',
    name: 'Port Gantry Crane (Low-Detail LOD)',
    root,
    parts: { frame: mesh },
    controls: [],
    triangleCount: countTriangles(root),
  };
}
