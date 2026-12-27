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
import { RAFALE_PALETTE, getRafaleBurnerMaterials } from './rafale';

/**
 * Low-detail LOD Dassault Rafale C for zoomed-out flight views.
 * - Exact same real-world dimensions (~15.2 m long, 10.8 m wingspan) and CoM origin [0,0,0]
 * - Under 500 triangles, 1 merged airframe mesh + optional afterburner glow
 */
function createLowDetailRafalePrimitives(): VoxelPrimitive[] {
  const C = RAFALE_PALETTE;
  const p: VoxelPrimitive[] = [];

  // Tapered fuselage & pointed nose
  p.push(box(-1, 0, -38, 2, 1, 7, C.radome));
  p.push(box(-2, -1, -31, 4, 3, 12, C.bodyTop));
  p.push(box(-4, -2, -19, 8, 4, 52, C.bodyTop));
  // Side intake bulges
  p.push(box(-6, -2, -15, 2, 3, 46, C.bodyMid));
  p.push(box(4, -2, -15, 2, 3, 46, C.bodyMid));

  // Single-seat gold bubble canopy
  p.push(box(-2, 2, -21, 4, 3, 12, C.canopyGold));

  // Simplified 3-step delta wing silhouette (left & right)
  p.push(box(-13, -1, -2, 6, 1, 29, C.bodyTop));
  p.push(box(7, -1, -2, 6, 1, 29, C.bodyTop));
  p.push(box(-20, -1, 7, 7, 1, 20, C.bodyTop));
  p.push(box(13, -1, 7, 7, 1, 20, C.bodyTop));
  p.push(box(-27, -1, 15, 7, 1, 12, C.bodyTop));
  p.push(box(20, -1, 15, 7, 1, 12, C.bodyTop));

  // Canards
  p.push(box(-14, 1, -13, 8, 1, 4, C.bodyMid));
  p.push(box(6, 1, -13, 8, 1, 4, C.bodyMid));

  // Single swept vertical tail (3 steps)
  p.push(box(-1, 2, 16, 2, 5, 18, C.bodyMid));
  p.push(box(-1, 7, 23, 2, 5, 12, C.bodyMid));
  p.push(box(-1, 12, 28, 2, 4, 8, C.spineDark));

  // Twin M88 nozzles
  p.push(box(-5, -2, 33, 4, 3, 4, C.nozzleDark));
  p.push(box(1, -2, 33, 4, 3, 4, C.nozzleDark));

  return p;
}

/** Build the zoomed-out LOD Rafale C (< 500 triangles). */
export function buildRafaleLowModel(castShadow = false): S400ModelRig {
  const mat = getSharedS400Material();
  const root = new THREE.Group();
  root.name = 'rafale-c-low';

  const airframeGeom = getCachedVoxelGeometry('rafale-low-airframe', createLowDetailRafalePrimitives);
  const airframe = new THREE.Mesh(airframeGeom, mat);
  airframe.name = 'airframe';
  airframe.castShadow = castShadow;
  airframe.receiveShadow = false;
  root.add(airframe);

  // Simple twin exhaust glow cones
  const { outer } = getRafaleBurnerMaterials();
  const burnerGroup = new THREE.Group();
  burnerGroup.name = 'afterburners';
  const coneGeom = new THREE.ConeGeometry(0.3, 1.8, 5);
  coneGeom.rotateX(Math.PI / 2);
  coneGeom.translate(0, 0, 0.9);
  const bL = new THREE.Mesh(coneGeom, outer);
  bL.position.set(-3 * VOXEL_SIZE, -0.5 * VOXEL_SIZE, 37 * VOXEL_SIZE);
  const bR = new THREE.Mesh(coneGeom, outer);
  bR.position.set(3 * VOXEL_SIZE, -0.5 * VOXEL_SIZE, 37 * VOXEL_SIZE);
  burnerGroup.add(bL, bR);
  root.add(burnerGroup);

  const defaultThrottle = 0.5;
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
    id: 'rafale-low',
    name: 'Dassault Rafale C (Low-Detail LOD)',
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
