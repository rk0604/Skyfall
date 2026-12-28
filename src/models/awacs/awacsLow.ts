import * as THREE from 'three';
import {
  box,
  countTriangles,
  getCachedVoxelGeometry,
  getSharedS400Material,
  type S400ModelRig,
  type VoxelPrimitive,
} from '../s400/voxelEngine';
import { AWACS_PALETTE } from './awacs';

const AWACS_LOW_VOXEL = 0.8; // 2x coarser for ultra-low-poly LOD (< 500 tris)

/** Low-detail E-3 Sentry airframe (exact 46.4 m x 44.0 m silhouette). */
function createLowAwacsAirframePrimitives(): VoxelPrimitive[] {
  const C = AWACS_PALETTE;
  const p: VoxelPrimitive[] = [];

  // Fuselage tube + tapered nose & tail
  p.push(box(-2, -2, -24, 4, 4, 46, C.fuselageTop));
  p.push(box(-1, -1, -29, 2, 2, 5, C.fuselageMid));
  p.push(box(-2, 0, -25, 4, 1, 2, C.cockpitGlass));
  p.push(box(-1, 0, 22, 2, 2, 7, C.fuselageMid));

  // Swept wings (3 steps per side)
  p.push(box(-12, -1, -6, 10, 1, 12, C.wingTop));
  p.push(box(2, -1, -6, 10, 1, 12, C.wingTop));
  p.push(box(-20, -1, 1, 8, 1, 8, C.wingTop));
  p.push(box(12, -1, 1, 8, 1, 8, C.wingTop));
  p.push(box(-27, -1, 8, 7, 1, 6, C.wingTop));
  p.push(box(20, -1, 8, 7, 1, 6, C.wingTop));

  // 4 podded engines
  for (const [ex, ez] of [
    [-10, -4],
    [8, -4],
    [-17, 2],
    [15, 2],
  ]) {
    p.push(box(ex, -3, ez, 2, 2, 5, C.engineBody));
  }

  // Swept vertical tail + horizontal tailplanes
  p.push(box(-1, 2, 16, 2, 5, 10, C.fuselageTop));
  p.push(box(-1, 7, 21, 2, 5, 6, C.fuselageTop));
  p.push(box(-10, 0, 22, 20, 1, 5, C.wingTop));

  // Rotodome strut pylon
  p.push(box(-1, 2, 8, 2, 6, 3, C.fuselageMid));

  return p;
}

/** Low-detail octagonal rotating rotodome dish with white center stripe. */
function createLowRotodomePrimitives(): VoxelPrimitive[] {
  const C = AWACS_PALETTE;
  return [
    box(-6, 0, -4, 12, 2, 8, C.domeBlack),
    box(-4, 0, -6, 8, 2, 12, C.domeBlack),
    box(-6, 0, -1, 12, 2, 2, C.domeWhite),
  ];
}

/** Build the zoomed-out LOD Boeing E-3 Sentry AWACS (< 500 triangles, rotating rotodome). */
export function buildAwacsLowModel(castShadow = false): S400ModelRig {
  const mat = getSharedS400Material();
  const root = new THREE.Group();
  root.name = 'awacs-e3-low';

  const airframe = new THREE.Mesh(
    getCachedVoxelGeometry('awacs-low-airframe', createLowAwacsAirframePrimitives, AWACS_LOW_VOXEL),
    mat,
  );
  airframe.name = 'airframe';
  airframe.castShadow = castShadow;
  root.add(airframe);

  const rotodome = new THREE.Group();
  rotodome.name = 'rotodome';
  rotodome.position.set(0, 8 * AWACS_LOW_VOXEL, 9.5 * AWACS_LOW_VOXEL);
  rotodome.add(
    new THREE.Mesh(
      getCachedVoxelGeometry('awacs-low-rotodome', createLowRotodomePrimitives, AWACS_LOW_VOXEL),
      mat,
    ),
  );
  root.add(rotodome);

  return {
    id: 'awacs-low',
    name: 'Boeing E-3 Sentry AWACS (Low-Detail LOD)',
    root,
    parts: {
      airframe,
      rotodome,
    },
    controls: [
      {
        name: 'rotodome',
        label: 'Rotodome Spin Angle',
        object: rotodome,
        property: 'rotationY',
        min: 0,
        max: 360,
        step: 5,
        defaultValue: 35,
        unit: '°',
        apply(deg: number) {
          rotodome.rotation.y = THREE.MathUtils.degToRad(deg);
        },
      },
    ],
    triangleCount: countTriangles(root),
  };
}
