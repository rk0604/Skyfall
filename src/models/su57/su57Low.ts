import * as THREE from 'three';
import {
  VOXEL_SIZE,
  box,
  countTriangles,
  getCachedVoxelGeometry,
  getSharedS400Material,
  type S400ModelRig,
  type VoxelPrimitive,
} from '../s400/voxelEngine';
import { getRafaleBurnerMaterials } from '../rafale/rafale';
import { SU57_PALETTE } from './su57';

/**
 * Low-detail LOD Sukhoi Su-57 (Felon) for zoomed-out radar/flight views.
 * - Same real-world size (~20.0 m long, 14.0 m wingspan) and CoM origin [0,0,0]
 * - Under 500 triangles, 1 merged airframe mesh + twin afterburner cones
 */
function createLowDetailSu57Primitives(): VoxelPrimitive[] {
  const C = SU57_PALETTE;
  const p: VoxelPrimitive[] = [];

  // Chined nose + wide stealth lifting body + central tailcone sting
  p.push(box(-2, -1, -50, 4, 2, 12, C.radomeWhite));
  p.push(box(-5, -2, -38, 10, 4, 18, C.camoDark));
  p.push(box(-10, -2, -20, 20, 4, 58, C.camoDark));
  p.push(box(-3, -1, 38, 6, 2, 11, C.camoLight)); // rear sting

  // Single-seat canopy
  p.push(box(-2, 2, -33, 4, 3, 14, C.canopyTint));

  // Simplified wide trapezoidal stealth wings (3 steps per side)
  p.push(box(-19, -1, -12, 9, 1, 36, C.camoDark));
  p.push(box(10, -1, -12, 9, 1, 36, C.camoDark));
  p.push(box(-27, -1, 2, 8, 1, 22, C.camoLight));
  p.push(box(19, -1, 2, 8, 1, 22, C.camoLight));
  p.push(box(-35, -1, 12, 8, 1, 11, C.camoLight));
  p.push(box(27, -1, 12, 8, 1, 11, C.camoLight));

  // Rear horizontal stabilators
  p.push(box(-24, -1, 31, 14, 1, 10, C.camoLight));
  p.push(box(10, -1, 31, 14, 1, 10, C.camoLight));

  // Twin vertical fins (stepped outward slightly to read as canted twin tails)
  p.push(box(-12, 2, 22, 2, 5, 13, C.camoDark));
  p.push(box(-14, 7, 26, 2, 5, 9, C.camoLight));
  p.push(box(10, 2, 22, 2, 5, 13, C.camoDark));
  p.push(box(12, 7, 26, 2, 5, 9, C.camoLight));

  // Twin spaced M88/AL-41 nozzles
  p.push(box(-10, -2, 38, 5, 3, 4, C.nozzleDark));
  p.push(box(5, -2, 38, 5, 3, 4, C.nozzleDark));

  return p;
}

/** Build the zoomed-out LOD Sukhoi Su-57 (< 500 triangles). */
export function buildSu57LowModel(castShadow = false): S400ModelRig {
  const mat = getSharedS400Material();
  const root = new THREE.Group();
  root.name = 'su57-felon-low';

  const airframe = new THREE.Mesh(
    getCachedVoxelGeometry('su57-low-airframe', createLowDetailSu57Primitives),
    mat,
  );
  airframe.name = 'airframe';
  airframe.castShadow = castShadow;
  airframe.receiveShadow = false;
  root.add(airframe);

  const { outer } = getRafaleBurnerMaterials();
  const burnerGroup = new THREE.Group();
  burnerGroup.name = 'afterburners';
  const coneGeom = new THREE.ConeGeometry(0.34, 2.2, 5);
  coneGeom.rotateX(Math.PI / 2);
  coneGeom.translate(0, 0, 1.1);
  const bL = new THREE.Mesh(coneGeom, outer);
  bL.position.set(-7.5 * VOXEL_SIZE, -0.5 * VOXEL_SIZE, 42 * VOXEL_SIZE);
  const bR = new THREE.Mesh(coneGeom, outer);
  bR.position.set(7.5 * VOXEL_SIZE, -0.5 * VOXEL_SIZE, 42 * VOXEL_SIZE);
  burnerGroup.add(bL, bR);
  root.add(burnerGroup);

  const defaultThrottle = 0.65;
  const applyThrottle = (thr: number): void => {
    const t = THREE.MathUtils.clamp(thr, 0, 1);
    burnerGroup.visible = t > 0.03;
    if (burnerGroup.visible) {
      const len = 0.3 + t * 1.1;
      bL.scale.set(1, 1, len);
      bR.scale.set(1, 1, len);
    } else {
      bL.scale.setScalar(0.0001);
      bR.scale.setScalar(0.0001);
    }
  };
  applyThrottle(defaultThrottle);

  return {
    id: 'su57-low',
    name: 'Sukhoi Su-57 Felon (Adversary — Low-Detail LOD)',
    root,
    parts: {
      airframe,
      afterburners: burnerGroup,
    },
    controls: [
      {
        name: 'throttle',
        label: 'Throttle (Afterburner Glow)',
        object: burnerGroup,
        property: 'positionY',
        min: 0,
        max: 1,
        step: 0.05,
        defaultValue: defaultThrottle,
        unit: '',
        apply: applyThrottle,
      },
    ],
    triangleCount: countTriangles(root),
  };
}
