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
 * 9D Voxel Cargo Ship (Container Vessel) — Full Detail & Low-Detail LOD.
 * Uses 1.0 m voxel grid for crisp maritime scale (~22 m beam x 26 m height x 76 m length),
 * separate moving parts (rotating navigation radar mast + unloadable container stack).
 */
const SHIP_VOXEL = 1.0;

const C_HULL_LOW = 0x881337; // anti-fouling crimson waterline
const C_HULL_UP = 0x1e293b; // dark navy freeboard
const C_DECK = 0x475569; // steel main deck
const C_WHITE = 0xf1f5f9; // superstructure
const C_GLASS = 0x0f172a; // bridge windows
const C_FUNNEL = 0xd97706; // amber-orange stack
const C_RADAR = 0xe2e8f0;
const C_LIFEBOAT = 0xf97316;
const CONTAINER_COLORS = [0xdc2626, 0x2563eb, 0xf59e0b, 0x16a34a, 0x0891b2, 0x7c3aed];

function buildHullPrimitives(): VoxelPrimitive[] {
  const p: VoxelPrimitive[] = [];
  // Lower crimson anti-fouling hull (tapered bow & stern)
  p.push({ kind: 'box', min: [-10, 0, -28], size: [20, 4, 52], color: C_HULL_LOW });
  p.push({ kind: 'box', min: [-8, 0, 24], size: [16, 4, 7], color: C_HULL_LOW });
  p.push({ kind: 'box', min: [-5, 0, 31], size: [10, 4, 5], color: C_HULL_LOW });
  p.push({ kind: 'box', min: [-2, 0, 36], size: [4, 4, 3], color: C_HULL_LOW }); // bulbous bow
  p.push({ kind: 'box', min: [-8, 0, -34], size: [16, 4, 6], color: C_HULL_LOW });

  // Upper dark-navy freeboard
  p.push({ kind: 'box', min: [-11, 4, -29], size: [22, 6, 54], color: C_HULL_UP });
  p.push({ kind: 'box', min: [-9, 4, 25], size: [18, 6, 7], color: C_HULL_UP });
  p.push({ kind: 'box', min: [-6, 4, 32], size: [12, 6, 4], color: C_HULL_UP });
  p.push({ kind: 'box', min: [-3, 4, 36], size: [6, 7, 3], color: C_HULL_UP }); // flared forecastle bow
  p.push({ kind: 'box', min: [-9, 4, -35], size: [18, 6, 6], color: C_HULL_UP });

  // Main deck + raised forecastle deck + side coamings
  p.push({ kind: 'box', min: [-10, 10, -34], size: [20, 1, 66], color: C_DECK });
  p.push({ kind: 'box', min: [-6, 10, 32], size: [12, 2, 5], color: C_DECK });
  p.push({ kind: 'box', min: [-11, 10, -28], size: [1, 2, 52], color: C_WHITE });
  p.push({ kind: 'box', min: [10, 10, -28], size: [1, 2, 52], color: C_WHITE });

  // Aft accommodation superstructure & bridge wings
  p.push({ kind: 'box', min: [-8, 11, -30], size: [16, 8, 11], color: C_WHITE });
  p.push({ kind: 'box', min: [-7, 19, -29], size: [14, 4, 9], color: C_WHITE });
  p.push({ kind: 'box', min: [-11, 21, -26], size: [22, 3, 5], color: C_WHITE }); // wide bridge wings
  p.push({ kind: 'box', min: [-9, 22, -21], size: [18, 2, 1], color: C_GLASS }); // forward bridge windows
  p.push({ kind: 'box', min: [-2, 24, -26], size: [4, 3, 4], color: C_WHITE }); // mast base

  // Funnel stack & lifeboats
  p.push({ kind: 'box', min: [-3, 19, -33], size: [6, 6, 4], color: C_FUNNEL });
  p.push({ kind: 'box', min: [-3, 25, -33], size: [6, 1, 4], color: C_GLASS });
  p.push({ kind: 'box', min: [-10, 14, -27], size: [2, 2, 5], color: C_LIFEBOAT });
  p.push({ kind: 'box', min: [8, 14, -27], size: [2, 2, 5], color: C_LIFEBOAT });
  return p;
}

function buildCargoPrimitives(): VoxelPrimitive[] {
  const p: VoxelPrimitive[] = [];
  // 3 longitudinal bays x 3 across x 2 tiers of colorful TEU containers
  const bayZs = [-14, 0, 14];
  const colXs = [-8, -2, 4];
  let ci = 0;
  for (let b = 0; b < bayZs.length; b++) {
    for (let c = 0; c < colXs.length; c++) {
      const tiers = (b + c) % 2 === 0 ? 3 : 2;
      for (let t = 0; t < tiers; t++) {
        p.push({
          kind: 'box',
          min: [colXs[c], 11 + t * 3, bayZs[b]],
          size: [5, 3, 12],
          color: CONTAINER_COLORS[ci++ % CONTAINER_COLORS.length],
        });
      }
    }
  }
  return p;
}

function buildRadarMastPrimitives(): VoxelPrimitive[] {
  return [
    { kind: 'box', min: [-1, 0, -1], size: [2, 3, 2], color: C_WHITE },
    { kind: 'box', min: [-4, 3, -1], size: [8, 1, 2], color: C_RADAR },
  ];
}

function buildLowHullPrimitives(): VoxelPrimitive[] {
  return [
    { kind: 'box', min: [-10, 0, -32], size: [20, 4, 66], color: C_HULL_LOW },
    { kind: 'box', min: [-11, 4, -33], size: [22, 6, 68], color: C_HULL_UP },
    { kind: 'box', min: [-6, 4, 35], size: [12, 6, 4], color: C_HULL_UP },
    { kind: 'box', min: [-9, 10, -30], size: [18, 13, 12], color: C_WHITE },
    { kind: 'box', min: [-11, 20, -26], size: [22, 3, 5], color: C_GLASS },
    { kind: 'box', min: [-8, 10, -14], size: [16, 7, 38], color: 0xdc2626 },
  ];
}

export function buildCargoShipModel(castShadow = true): S400ModelRig {
  const mat = getSharedS400Material();
  const root = new THREE.Group();
  root.name = 'cargo-ship-root';

  const hullMesh = new THREE.Mesh(
    getCachedVoxelGeometry('port-ship-hull-v1', buildHullPrimitives, SHIP_VOXEL),
    mat,
  );
  hullMesh.name = 'hull';
  hullMesh.castShadow = castShadow;
  hullMesh.receiveShadow = true;
  root.add(hullMesh);

  const cargoStack = new THREE.Group();
  cargoStack.name = 'cargoStack';
  const cargoMesh = new THREE.Mesh(
    getCachedVoxelGeometry('port-ship-cargo-v1', buildCargoPrimitives, SHIP_VOXEL),
    mat,
  );
  cargoMesh.castShadow = castShadow;
  cargoMesh.receiveShadow = true;
  cargoStack.add(cargoMesh);
  root.add(cargoStack);

  const radarMast = new THREE.Group();
  radarMast.name = 'radarMast';
  radarMast.position.set(0, 27, -24);
  const radarMesh = new THREE.Mesh(
    getCachedVoxelGeometry('port-ship-radar-v1', buildRadarMastPrimitives, SHIP_VOXEL),
    mat,
  );
  radarMesh.castShadow = castShadow;
  radarMast.add(radarMesh);
  root.add(radarMast);

  const controls: MovingPartControl[] = [
    {
      name: 'radarMast',
      label: 'Nav Radar Mast',
      object: radarMast,
      property: 'rotationY',
      min: -180,
      max: 180,
      step: 5,
      defaultValue: 0,
      unit: '°',
      apply: (deg) => {
        radarMast.rotation.y = THREE.MathUtils.degToRad(deg);
      },
    },
    {
      name: 'cargoLoad',
      label: 'Cargo Load',
      object: cargoStack,
      property: 'positionY',
      min: 0,
      max: 1,
      step: 0.05,
      defaultValue: 1,
      unit: '',
      apply: (frac) => {
        cargoStack.visible = frac > 0.04;
        cargoStack.scale.y = Math.max(0.05, frac);
        cargoStack.position.y = (1 - Math.max(0.05, frac)) * 11;
      },
    },
  ];

  return {
    id: 'cargo-ship',
    name: 'Cargo Container Ship (Full Detail)',
    root,
    parts: { hull: hullMesh, cargoStack, radarMast },
    controls,
    triangleCount: countTriangles(root),
  };
}

export function buildCargoShipLowModel(castShadow = false): S400ModelRig {
  const mat = getSharedS400Material();
  const root = new THREE.Group();
  root.name = 'cargo-ship-low-root';

  const mesh = new THREE.Mesh(
    getCachedVoxelGeometry('port-ship-low-v1', buildLowHullPrimitives, SHIP_VOXEL),
    mat,
  );
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  root.add(mesh);

  return {
    id: 'cargo-ship-low',
    name: 'Cargo Container Ship (Low-Detail LOD)',
    root,
    parts: { hull: mesh },
    controls: [],
    triangleCount: countTriangles(root),
  };
}
