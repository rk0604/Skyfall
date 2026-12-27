import * as THREE from 'three';
import {
  VOXEL_SIZE,
  box,
  countTriangles,
  cyl,
  getCachedVoxelGeometry,
  getSharedS400Material,
  type S400ModelRig,
  type VoxelPrimitive,
} from './voxelEngine';

/**
 * S-400 5P85SM2 / 5P85SE2 Self-Propelled 8x8 TEL Launcher (MZKT-7930 chassis).
 *
 * Coordinate convention (matching Skyfall):
 *   -Z = forward (cab nose), +Z = rear (tube pivot), +Y = up, Y = 0 = ground.
 *   Scale: 1 voxel = 0.2 m.
 *
 * Optimized for low-triangle browser rendering (CPU / integrated GPU friendly):
 *   - Clean octagonal stepped cylinders (no 1-voxel spiky corners)
 *   - Merged greedy-meshed parts with zero hidden faces
 *   - Cached BufferGeometries + single shared MeshLambertMaterial
 */

const PALETTE = {
  hullDark: 0x2d3a2a,
  hullBase: 0x3b4d36,
  hullMid: 0x475c40,
  cabLight: 0x4e6447,
  tubeBody: 0x5d7654,
  tubeRing: 0x465b3f,
  tubeCap: 0x67805d,
  tubeEndRim: 0x374732,
  tire: 0x1e2226,
  hub: 0x3c4c37,
  metalDark: 0x2c3238,
  metalMid: 0x4a525a,
  windshield: 0x7aa2c4,
  headlight: 0xe6e2c8,
  reflectorRed: 0xc23b2b,
  hazardOrange: 0xd96b1f,
  winchCable: 0x5c4f3d,
} as const;

/** Build the static 8x8 MZKT-7930 carrier chassis data. */
function createChassisPrimitives(): VoxelPrimitive[] {
  const p: VoxelPrimitive[] = [];

  // 1. Main longitudinal frame rails & flatbed deck (iy = 4..8)
  p.push(box(-5, 4, -31, 10, 3, 61, PALETTE.hullDark));
  p.push(box(-7, 7, -30, 14, 2, 60, PALETTE.hullBase));

  // Raised deck side rails + red reflector strips (as in photo)
  p.push(box(-8, 8, -28, 1, 1, 57, PALETTE.hullMid));
  p.push(box(7, 8, -28, 1, 1, 57, PALETTE.hullMid));
  p.push(box(-8, 8, 6, 1, 1, 4, PALETTE.reflectorRed));
  p.push(box(7, 8, 6, 1, 1, 4, PALETTE.reflectorRed));

  // 2. Mid-chassis side equipment lockers (between front & rear wheel pairs)
  p.push(box(-8, 4, -6, 3, 4, 10, PALETTE.hullBase));
  p.push(box(5, 4, -6, 3, 4, 10, PALETTE.hullBase));

  // Rear overhang equipment bay & heavy rear bumper
  p.push(box(-7, 5, 25, 14, 3, 5, PALETTE.hullDark));
  p.push(box(-8, 5, 30, 16, 2, 2, PALETTE.metalDark));

  // 3. Four pairs of 8x8 off-road wheels (clean 8-voxel octagonal tires + 4x4 hubs)
  const axleZ = [-22, -11, 9, 20];
  for (const az of axleZ) {
    // Octagonal 8-voxel tire profile (4-8-8-8-8-4 stepped silhouette = 8 sides, super low-poly)
    p.push(box(-8, 2, az - 4, 3, 4, 8, PALETTE.tire));
    p.push(box(-8, 0, az - 2, 3, 8, 4, PALETTE.tire));
    p.push(box(-8, 1, az - 3, 3, 6, 6, PALETTE.tire));

    p.push(box(5, 2, az - 4, 3, 4, 8, PALETTE.tire));
    p.push(box(5, 0, az - 2, 3, 8, 4, PALETTE.tire));
    p.push(box(5, 1, az - 3, 3, 6, 6, PALETTE.tire));

    // Clean 4x4 olive wheel hubs on outer faces
    p.push(box(-8, 2, az - 2, 1, 4, 4, PALETTE.hub));
    p.push(box(7, 2, az - 2, 1, 4, 4, PALETTE.hub));

    // Underbody axle beam
    p.push(box(-5, 3, az - 1, 10, 2, 2, PALETTE.metalDark));
  }

  // Wheel-arch fenders above front & rear wheel pairs
  p.push(box(-8, 9, -26, 2, 1, 19, PALETTE.hullDark));
  p.push(box(6, 9, -26, 2, 1, 19, PALETTE.hullDark));
  p.push(box(-8, 9, 5, 2, 1, 19, PALETTE.hullDark));
  p.push(box(6, 9, 5, 2, 1, 19, PALETTE.hullDark));

  // 4. Four deployed hydraulic leveling outrigger jacks (between axles 1-2 and 3-4)
  const jackZ = [-17, 14];
  for (const jz of jackZ) {
    p.push(box(-7, 1, jz, 2, 6, 2, PALETTE.metalMid));
    p.push(box(5, 1, jz, 2, 6, 2, PALETTE.metalMid));
    // Ground footpads at y = 0
    p.push(box(-8, 0, jz - 1, 4, 1, 4, PALETTE.metalDark));
    p.push(box(4, 0, jz - 1, 4, 1, 4, PALETTE.metalDark));
  }

  // 5. Forward armored cab (MZKT-7930 sloped nose, iz = -32..-21)
  p.push(box(-8, 4, -32, 16, 2, 2, PALETTE.metalDark));
  p.push(box(-7, 5, -32, 2, 1, 1, PALETTE.headlight));
  p.push(box(5, 5, -32, 2, 1, 1, PALETTE.headlight));

  p.push(box(-7, 6, -31, 14, 4, 10, PALETTE.cabLight));
  p.push(box(-7, 10, -29, 14, 2, 8, PALETTE.cabLight));
  p.push(box(-7, 12, -27, 14, 3, 6, PALETTE.cabLight));
  p.push(box(-6, 15, -26, 12, 1, 5, PALETTE.hullMid));

  // Twin armored windshields + side windows + radiator grille
  p.push(box(-6, 11, -28, 5, 3, 1, PALETTE.windshield));
  p.push(box(1, 11, -28, 5, 3, 1, PALETTE.windshield));
  p.push(box(-7, 12, -26, 1, 2, 3, PALETTE.windshield));
  p.push(box(6, 12, -26, 1, 2, 3, PALETTE.windshield));
  p.push(box(-5, 7, -31, 10, 2, 1, PALETTE.metalDark));

  // Side-view mirrors
  p.push(box(-8, 12, -27, 1, 2, 1, PALETTE.metalDark));
  p.push(box(7, 12, -27, 1, 2, 1, PALETTE.metalDark));

  // 6. Winch bay & tall electronics/generator cabinet behind cab (iz = -20..-6)
  p.push(box(-6, 9, -20, 12, 4, 6, PALETTE.hullDark));
  p.push(box(1, 10, -19, 4, 3, 4, PALETTE.winchCable));
  p.push(box(-5, 13, -19, 6, 2, 4, PALETTE.hullBase));

  // Tall boxy electronics shelter + side ladder + top sensor mast
  p.push(box(-6, 9, -14, 12, 8, 8, PALETTE.hullBase));
  p.push(box(-5, 17, -13, 10, 1, 6, PALETTE.hullMid));
  p.push(box(-7, 10, -11, 1, 6, 2, PALETTE.metalMid));
  p.push(box(6, 10, -11, 1, 6, 2, PALETTE.metalMid));
  p.push(box(-4, 18, -12, 1, 2, 1, PALETTE.metalDark));
  p.push(box(3, 18, -12, 1, 2, 1, PALETTE.metalDark));
  p.push(box(-4, 20, -12, 8, 1, 1, PALETTE.metalDark));
  p.push(box(0, 18, -10, 1, 4, 1, PALETTE.metalMid));

  // 7. Flatbed launch cradle rails, rest saddle & rear trunnion pivot
  p.push(box(-5, 9, -5, 2, 1, 32, PALETTE.hullDark));
  p.push(box(3, 9, -5, 2, 1, 32, PALETTE.hullDark));
  p.push(box(-5, 9, -4, 10, 3, 3, PALETTE.hullDark));
  p.push(box(-3, 9, 4, 6, 2, 10, PALETTE.metalDark));
  p.push(box(-6, 9, 25, 2, 3, 4, PALETTE.metalDark));
  p.push(box(4, 9, 25, 2, 3, 4, PALETTE.metalDark));
  p.push(box(-4, 10, 26, 8, 2, 2, PALETTE.metalMid));

  return p;
}

/**
 * Build the movable 4-tube launch canister pack in local pivot coordinates.
 * Local origin [0, 0, 0] is the rear trunnion hinge axis.
 * At rotation.x = 0 (stowed), tubes extend forward along -Z (iz = 0..-40).
 * Positive rotation.x elevates muzzles upward toward +Y (90 deg = vertical launch).
 */
function createTubePackPrimitives(): VoxelPrimitive[] {
  const p: VoxelPrimitive[] = [];

  // Rear trunnion pivot yoke & underside launch spine
  p.push(box(-5, -1, -3, 10, 3, 4, PALETTE.metalDark));
  p.push(box(-4, 1, -24, 8, 2, 22, PALETTE.metalDark));

  // 2x2 tube cluster centers (7 voxels = 1.4 m horizontally, 6 voxels = 1.2 m vertically)
  const tubeCenters: readonly [number, number][] = [
    [-3.5, 3.5],
    [3.5, 3.5],
    [-3.5, 9.5],
    [3.5, 9.5],
  ];

  // 5 evenly spaced stiffening rings + muzzle collar (clean 5x5 square collars on octagonal tubes)
  const ringZ = [-5, -12, -19, -26, -33, -39];

  for (const [cx, cy] of tubeCenters) {
    // Stepped octagonal cylindrical body: 5-voxel dia (3-5-5-5-3), 39 voxels long (-39..-1)
    p.push(cyl(cx, cy, -39, 'z', 2.55, 39, PALETTE.tubeBody));

    // Clean 5x5 raised corner stiffening rings (fills the 4 octagonal bevels -> crisp ribbed band, very low tris)
    const rx = Math.round(cx - 2.5);
    const ry = Math.round(cy - 2.5);
    for (const rz of ringZ) {
      p.push(box(rx, ry, rz, 5, 5, 1, PALETTE.tubeRing));
    }

    // Domed rear end cap (iz = 0..1)
    p.push(cyl(cx, cy, 0, 'z', 2.55, 1, PALETTE.tubeEndRim));
    p.push(box(rx + 1, ry + 1, 1, 3, 3, 1, PALETTE.tubeCap));

    // Muzzle end rim (iz = -40)
    p.push(cyl(cx, cy, -40, 'z', 2.4, 1, PALETTE.tubeEndRim));

    // Orange hazard diamond accent on outer side
    const sideX = cx < 0 ? rx : rx + 4;
    p.push(box(sideX, ry + 2, -14, 1, 1, 2, PALETTE.hazardOrange));
  }

  // Heavy structural clamping frames binding all 4 tubes at rear & mid-span
  p.push(box(-6, 2, -6, 12, 9, 2, PALETTE.hullDark));
  p.push(box(-6, 2, -21, 12, 9, 2, PALETTE.hullDark));

  return p;
}

/** Build the S-400 8x8 Launcher Three.js rig with named moving `tubePack`. */
export function buildS400LauncherModel(castShadow = true): S400ModelRig {
  const mat = getSharedS400Material();

  const root = new THREE.Group();
  root.name = 's400-launcher';

  const chassisGeom = getCachedVoxelGeometry('s400-launcher-chassis', createChassisPrimitives);
  const chassisMesh = new THREE.Mesh(chassisGeom, mat);
  chassisMesh.name = 'chassis';
  chassisMesh.castShadow = castShadow;
  chassisMesh.receiveShadow = castShadow;
  root.add(chassisMesh);

  // Rear trunnion pivot: x = 0, y = 10 * 0.2 = 2.0 m, z = 27 * 0.2 = 5.4 m
  const tubePack = new THREE.Group();
  tubePack.name = 'tubePack';
  tubePack.position.set(0, 10 * VOXEL_SIZE, 27 * VOXEL_SIZE);

  const tubeGeom = getCachedVoxelGeometry('s400-launcher-tubes', createTubePackPrimitives);
  const tubeMesh = new THREE.Mesh(tubeGeom, mat);
  tubeMesh.name = 'tubePackMesh';
  tubeMesh.castShadow = castShadow;
  tubeMesh.receiveShadow = castShadow;
  tubePack.add(tubeMesh);

  const defaultElevDeg = 50;
  tubePack.rotation.x = THREE.MathUtils.degToRad(defaultElevDeg);
  root.add(tubePack);

  const triangleCount = countTriangles(root);

  return {
    id: 'launcher',
    name: '1. Launcher (5P85SM2 8x8 TEL)',
    root,
    parts: {
      chassis: chassisMesh,
      tubePack,
    },
    controls: [
      {
        name: 'tubePack',
        label: 'Tube Pack Elevation',
        object: tubePack,
        property: 'rotationX',
        min: 0,
        max: 90,
        step: 1,
        defaultValue: defaultElevDeg,
        unit: '°',
        apply(deg: number) {
          tubePack.rotation.x = THREE.MathUtils.degToRad(deg);
        },
      },
    ],
    triangleCount,
  };
}
