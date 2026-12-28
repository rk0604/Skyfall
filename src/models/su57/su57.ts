import * as THREE from 'three';
import {
  VOXEL_SIZE,
  box,
  countTriangles,
  cyl,
  getCachedVoxelGeometry,
  getSharedS400Material,
  type MovingPartControl,
  type S400ModelRig,
  type VoxelPrimitive,
} from '../s400/voxelEngine';
import { getRafaleBurnerMaterials } from '../rafale/rafale';

/**
 * Sukhoi Su-57 (Felon) 5th-Generation Stealth Adversary Fighter.
 *
 * Coordinate convention (matching Skyfall):
 *   - Origin [0, 0, 0] at Centre of Mass
 *   - Forward = -Z, Up = +Y, Right Wing = +X
 *   - Scale: 1 voxel = 0.2 m
 *
 * Real-world target vs voxel build:
 *   - Length:   20.1 m -> 100 voxels (20.0 m, iz = -50..+49)
 *   - Wingspan: 14.1 m ->  70 voxels (14.0 m, ix = -35..+34)
 *   - Height:    4.6 m ->  23 voxels (4.6 m with gear down)
 *
 * Designed as an incoming adversary that launches its own missiles:
 *   - Ventral centerline internal weapons bay with opening bay doors + 2 internal missiles
 *   - Iconic Su-57 dark-slate / pale-grey digital pixel-camo livery & red adversary markings
 */

export const SU57_PALETTE = {
  camoDark: 0x3b4a56,
  camoMid: 0x4d5e6b,
  camoLight: 0xcbd4da,
  bellyLight: 0xd6dee3,
  radomeWhite: 0xe2e8ec,
  canopyTint: 0x4e7594,
  canopyFrame: 0x262e36,
  intakeDark: 0x181c22,
  titaniumShroud: 0x8a7964,
  nozzleDark: 0x2a2d32,
  nozzleInner: 0x14171c,
  bayInterior: 0x242a30,
  markingRed: 0xc83737,
  missileBody: 0xe8edf2,
  missileNose: 0xd9483b,
  strutLight: 0xb0bac4,
  tire: 0x1c2026,
  hub: 0x5c6670,
} as const;

/** Build static Su-57 airframe: chined stealth nose, blended lifting body, twin spaced nacelles, wings. */
function createSu57FuselagePrimitives(): VoxelPrimitive[] {
  const p: VoxelPrimitive[] = [];
  const C = SU57_PALETTE;

  // 1. Sharp chined white/pale-grey stealth radome & forward fuselage (iz = -50..-22)
  p.push(box(-1, 0, -50, 2, 1, 4, C.radomeWhite)); // sharp nose tip
  p.push(box(-2, -1, -46, 4, 2, 5, C.radomeWhite));
  p.push(box(-3, -1, -41, 6, 3, 5, C.camoLight));
  p.push(box(-4, -2, -36, 8, 4, 7, C.camoDark));
  p.push(box(-5, -2, -29, 10, 4, 9, C.camoDark));
  // Pale belly under forward fuselage
  p.push(box(-3, -2, -41, 6, 1, 5, C.bellyLight));
  p.push(box(-4, -2, -36, 8, 1, 16, C.bellyLight));
  // Pixel-camo patches on forward nose sides
  p.push(box(-4, 0, -34, 1, 1, 4, C.camoLight));
  p.push(box(3, 0, -34, 1, 1, 4, C.camoLight));
  p.push(box(-5, 0, -26, 1, 1, 3, C.camoLight));
  p.push(box(4, 0, -26, 1, 1, 3, C.camoLight));

  // Small IRST sensor ball just ahead of windscreen (starboard offset)
  p.push(box(1, 2, -36, 1, 1, 2, C.canopyFrame));

  // 2. Frameless single-seat bubble canopy (iz = -34..-18)
  p.push(box(-2, 2, -34, 4, 1, 16, C.canopyFrame));
  p.push(box(-2, 3, -32, 4, 2, 12, C.canopyTint));
  p.push(box(-1, 5, -29, 2, 1, 7, C.canopyTint));

  // Smooth stealth dorsal spine behind canopy (iz = -18..+30)
  p.push(box(-3, 2, -18, 6, 2, 24, C.camoDark));
  p.push(box(-2, 3, -18, 4, 1, 14, C.camoMid));

  // 3. Flat blended lifting-body center deck (iz = -20..+36)
  // Upper deck spans cleanly across the central weapons-bay tunnel
  p.push(box(-10, 0, -20, 20, 2, 56, C.camoDark));
  // Centerline weapons-bay roof recess (underneath at iy = -2..-1, leaving bay cavity between x = -4..+3)
  p.push(box(-4, -1, -18, 8, 1, 42, C.bayInterior));

  // 4. Widely-spaced twin engine intake trunks & nacelles (left: ix = -11..-5, right: ix = +5..+10)
  // Under-wing stealth intake mouths at iz = -18..-15 (recessed dark openings under LEVCONs)
  p.push(box(-11, -3, -18, 6, 3, 3, C.bellyLight));
  p.push(box(5, -3, -18, 6, 3, 3, C.bellyLight));
  p.push(box(-10, -2, -18, 4, 2, 1, C.intakeDark));
  p.push(box(6, -2, -18, 4, 2, 1, C.intakeDark));

  // Twin long engine nacelles running back to iz = +36
  p.push(box(-11, -3, -15, 6, 3, 45, C.bellyLight));
  p.push(box(5, -3, -15, 6, 3, 45, C.bellyLight));
  p.push(box(-10, 1, 6, 5, 2, 24, C.camoMid)); // raised dorsal engine humps
  p.push(box(5, 1, 6, 5, 2, 24, C.camoMid));

  // Iconic exposed metallic bronze/titanium rear engine shrouds (iz = +28..+38)
  p.push(cyl(-7.5, -0.5, 28, 'z', 2.6, 10, C.titaniumShroud));
  p.push(cyl(7.5, -0.5, 28, 'z', 2.6, 10, C.titaniumShroud));

  // Twin dark thrust-vectoring exhaust nozzles (iz = +38..+42)
  p.push(cyl(-7.5, -0.5, 38, 'z', 2.4, 4, C.nozzleDark));
  p.push(cyl(7.5, -0.5, 38, 'z', 2.4, 4, C.nozzleDark));
  p.push(cyl(-7.5, -0.5, 41, 'z', 1.6, 1, C.nozzleInner));
  p.push(cyl(7.5, -0.5, 41, 'z', 1.6, 1, C.nozzleInner));

  // Long central rear radar tailcone sting extending PAST the nozzles (iz = +26..+49)
  p.push(box(-4, -2, 24, 8, 3, 18, C.camoDark));
  p.push(box(-4, -2, 24, 8, 1, 18, C.bellyLight));
  p.push(box(-3, -1, 42, 6, 2, 5, C.camoLight));
  p.push(box(-2, -1, 47, 4, 2, 3, C.radomeWhite));

  // 5. Wide Trapezoidal Stealth Main Wings (span ix = -35..+34 -> 14.0 m)
  // Root starts at |x| = 10 (z = -12..+24), sweeps back to clipped stealth tip at |x| = 35 (z = +14..+23)
  // Trailing edge leaves a clean cutout at iz = +21..+24 for movable ailerons!
  const wingSlices: readonly [number, number, number, number, boolean][] = [
    // [absXStart, width, zLead, zTrail, isLightOuter]
    [10, 3, -12, 24, false],
    [13, 3, -8, 24, false],
    [16, 3, -4, 21, false],
    [19, 3, -1, 21, true],
    [22, 3, 3, 21, true],
    [25, 3, 6, 21, true],
    [28, 3, 9, 21, true],
    [31, 2, 12, 22, true],
    [33, 2, 14, 22, true],
  ];

  for (const [ax, w, zLead, zTrail, isLightOuter] of wingSlices) {
    const chord = zTrail - zLead;
    const topCol = isLightOuter ? C.camoLight : C.camoDark;
    const thick = ax <= 13 ? 2 : 1;
    const yMin = ax <= 13 ? -1 : 0;

    // Left & right upper wing
    p.push(box(-(ax + w), yMin, zLead, w, thick, chord, topCol));
    p.push(box(ax, yMin, zLead, w, thick, chord, topCol));

    // Pale underside layer on thicker inner wing root
    if (thick === 2) {
      p.push(box(-(ax + w), -1, zLead, w, 1, chord, C.bellyLight));
      p.push(box(ax, -1, zLead, w, 1, chord, C.bellyLight));
    }
  }

  // Digital pixel-camo transition blocks along mid-wings (iconic Su-57 look!)
  p.push(box(-22, 0, 8, 3, 1, 7, C.camoDark));
  p.push(box(19, 0, 8, 3, 1, 7, C.camoDark));
  p.push(box(-26, 0, 12, 4, 1, 5, C.camoDark));
  p.push(box(22, 0, 12, 4, 1, 5, C.camoDark));
  p.push(box(-16, 0, -4, 3, 1, 6, C.camoLight));
  p.push(box(13, 0, -4, 3, 1, 6, C.camoLight));

  // Red adversary star/chevron markings on outer wings (visible from top & underside)
  p.push(box(-31, 0, 16, 3, 1, 3, C.markingRed));
  p.push(box(28, 0, 16, 3, 1, 3, C.markingRed));

  // 6. Tail boom shoulders mounting the twin canted vertical stabilizers (iz = +18..+35)
  p.push(box(-13, 0, 18, 3, 2, 18, C.camoDark));
  p.push(box(10, 0, 18, 3, 2, 18, C.camoDark));

  return p;
}

/** Movable LEVCON (Leading-Edge Vortex Controller) forward strake. */
function createLevconPrimitives(side: 'left' | 'right'): VoxelPrimitive[] {
  const C = SU57_PALETTE;
  const s = side === 'right' ? 1 : -1;
  const p: VoxelPrimitive[] = [];
  // Swept forward strake blending ahead of wing root (6 voxels wide x 14 voxels long)
  const slices: readonly [number, number, number][] = [
    [0, -10, 14],
    [2, -6, 10],
    [4, -2, 6],
  ];
  for (const [d, zL, ch] of slices) {
    const x = s > 0 ? d : -(d + 2);
    p.push(box(x, 0, zL, 2, 1, ch, C.camoLight));
  }
  return p;
}

/** Trailing-edge aileron/flaperon (pivots along local X at iz = 0). */
function createAileronPrimitives(side: 'left' | 'right'): VoxelPrimitive[] {
  const C = SU57_PALETTE;
  const minX = side === 'right' ? 0 : -14;
  return [box(minX, 0, 0, 14, 1, 3, C.camoLight)];
}

/** All-moving stealth diamond horizontal stabilator (rear tailplane). */
function createStabilatorPrimitives(side: 'left' | 'right'): VoxelPrimitive[] {
  const C = SU57_PALETTE;
  const s = side === 'right' ? 1 : -1;
  const p: VoxelPrimitive[] = [];
  const slices: readonly [number, number, number][] = [
    [0, -3, 12],
    [3, -1, 11],
    [6, 1, 9],
    [9, 3, 7],
    [12, 5, 4],
  ];
  for (const [d, zL, ch] of slices) {
    const x = s > 0 ? d : -(d + 3);
    p.push(box(x, 0, zL, 3, 1, ch, C.camoLight));
  }
  // Dark pixel-camo inner corner on stabilator
  p.push(box(s > 0 ? 0 : -5, 0, -2, 5, 1, 5, C.camoDark));
  return p;
}

/** All-moving canted vertical tail stabilizer (mounted on outer engine shoulder). */
function createCantedTailPrimitives(): VoxelPrimitive[] {
  const C = SU57_PALETTE;
  const p: VoxelPrimitive[] = [];
  const steps: readonly [number, number, number, number][] = [
    // [iy, zLead, zTrail, color]
    [0, -9, 7, C.camoDark],
    [2, -7, 7, C.camoDark],
    [4, -5, 6, C.camoLight],
    [6, -3, 6, C.camoLight],
    [8, -1, 5, C.camoLight],
    [10, 1, 5, C.camoLight],
  ];
  for (const [iy, zL, zT, col] of steps) {
    p.push(box(-1, iy, zL, 2, 2, zT - zL, col));
  }
  // Pixel-camo dark patch & red adversary marking on fin
  p.push(box(-1, 4, -1, 2, 4, 4, C.camoDark));
  p.push(box(-1, 5, 1, 2, 2, 2, C.markingRed));
  return p;
}

/** Ventral internal weapons bay door (left or right). */
function createBayDoorPrimitives(side: 'left' | 'right'): VoxelPrimitive[] {
  const C = SU57_PALETTE;
  const minX = side === 'right' ? -4 : 0;
  return [box(minX, 0, -18, 4, 1, 38, C.bellyLight)];
}

/** Two internal adversary air-to-surface/air-to-air missiles tucked inside the ventral bay. */
function createBayMissilesPrimitives(): VoxelPrimitive[] {
  const C = SU57_PALETTE;
  const p: VoxelPrimitive[] = [];
  for (const mx of [-2, 1]) {
    // Sleek missile body + red seeker nose + tail fins
    p.push(box(mx, 0, -13, 1, 1, 22, C.missileBody));
    p.push(box(mx, 0, -16, 1, 1, 3, C.missileNose));
    p.push(box(mx, -1, 6, 1, 1, 3, C.camoDark));
  }
  return p;
}

/** Retractable nose landing gear. */
function createNoseGearPrimitives(): VoxelPrimitive[] {
  const C = SU57_PALETTE;
  return [
    box(-1, -5, -1, 2, 5, 2, C.strutLight),
    box(-2, -7, -2, 1, 3, 3, C.tire),
    box(1, -7, -2, 1, 3, 3, C.tire),
    box(-1, -6, -1, 2, 1, 1, C.hub),
  ];
}

/** Retractable main landing gear leg. */
function createMainGearPrimitives(side: 'left' | 'right'): VoxelPrimitive[] {
  const C = SU57_PALETTE;
  const s = side === 'right' ? 1 : -1;
  const wheelX = s > 0 ? 1 : -3;
  return [
    box(-1, -5, -1, 2, 5, 2, C.strutLight),
    box(wheelX, -7, -2, 2, 4, 4, C.tire),
    box(s > 0 ? 2 : -3, -6, -1, 1, 2, 2, C.hub),
  ];
}

/** Create twin thrust-vectoring afterburner plume cone. */
function createAfterburnerPlume(name: string): THREE.Group {
  const { outer, core } = getRafaleBurnerMaterials();
  const group = new THREE.Group();
  group.name = name;

  const outerGeom = new THREE.ConeGeometry(0.36, 2.5, 6);
  outerGeom.rotateX(Math.PI / 2);
  outerGeom.translate(0, 0, 1.25);
  const outerMesh = new THREE.Mesh(outerGeom, outer);
  outerMesh.castShadow = false;

  const coreGeom = new THREE.ConeGeometry(0.2, 1.6, 6);
  coreGeom.rotateX(Math.PI / 2);
  coreGeom.translate(0, 0, 0.8);
  const coreMesh = new THREE.Mesh(coreGeom, core);
  coreMesh.castShadow = false;

  group.add(outerMesh, coreMesh);
  return group;
}

export interface Su57FlightState {
  weaponsBay: number; // 0 = closed (stealth), 1 = open (launching missiles)
  gear: number; // 0 = up (in-flight), 1 = down (parked)
  pitch: number; // -1..+1
  roll: number; // -1..+1
  yaw: number; // -1..+1
  throttle: number; // 0..1
}

export interface Su57ModelRig extends S400ModelRig {
  readonly state: Su57FlightState;
  setFlightState(partial: Partial<Su57FlightState>): void;
}

const TAIL_CANT_RAD = THREE.MathUtils.degToRad(25);

/**
 * Build the full-detail Sukhoi Su-57 (Felon) adversary rig.
 * Origin is at Centre of Mass [0, 0, 0], facing -Z, +Y up.
 */
export function buildSu57Model(castShadow = true): Su57ModelRig {
  const mat = getSharedS400Material();
  const root = new THREE.Group();
  root.name = 'su57-felon';

  // 1. Main blended stealth fuselage & wings
  const fuselage = new THREE.Mesh(
    getCachedVoxelGeometry('su57-fuselage', createSu57FuselagePrimitives),
    mat,
  );
  fuselage.name = 'fuselage';
  fuselage.castShadow = castShadow;
  fuselage.receiveShadow = castShadow;
  root.add(fuselage);

  // 2. Movable LEVCONs (Leading-Edge Vortex Controllers)
  const levconLeft = new THREE.Group();
  levconLeft.name = 'levconLeft';
  levconLeft.position.set(-10 * VOXEL_SIZE, 0, -14 * VOXEL_SIZE);
  const levconLeftMesh = new THREE.Mesh(
    getCachedVoxelGeometry('su57-levcon-l', () => createLevconPrimitives('left')),
    mat,
  );
  levconLeftMesh.castShadow = castShadow;
  levconLeft.add(levconLeftMesh);
  root.add(levconLeft);

  const levconRight = new THREE.Group();
  levconRight.name = 'levconRight';
  levconRight.position.set(10 * VOXEL_SIZE, 0, -14 * VOXEL_SIZE);
  const levconRightMesh = new THREE.Mesh(
    getCachedVoxelGeometry('su57-levcon-r', () => createLevconPrimitives('right')),
    mat,
  );
  levconRightMesh.castShadow = castShadow;
  levconRight.add(levconRightMesh);
  root.add(levconRight);

  // 3. Trailing-edge ailerons
  const aileronLeft = new THREE.Group();
  aileronLeft.name = 'aileronLeft';
  aileronLeft.position.set(-16 * VOXEL_SIZE, 0, 21 * VOXEL_SIZE);
  const aileronLeftMesh = new THREE.Mesh(
    getCachedVoxelGeometry('su57-aileron-l', () => createAileronPrimitives('left')),
    mat,
  );
  aileronLeftMesh.castShadow = castShadow;
  aileronLeft.add(aileronLeftMesh);
  root.add(aileronLeft);

  const aileronRight = new THREE.Group();
  aileronRight.name = 'aileronRight';
  aileronRight.position.set(16 * VOXEL_SIZE, 0, 21 * VOXEL_SIZE);
  const aileronRightMesh = new THREE.Mesh(
    getCachedVoxelGeometry('su57-aileron-r', () => createAileronPrimitives('right')),
    mat,
  );
  aileronRightMesh.castShadow = castShadow;
  aileronRight.add(aileronRightMesh);
  root.add(aileronRight);

  // 4. All-moving horizontal stabilators
  const stabilatorLeft = new THREE.Group();
  stabilatorLeft.name = 'stabilatorLeft';
  stabilatorLeft.position.set(-13 * VOXEL_SIZE, 0, 31 * VOXEL_SIZE);
  const stabilatorLeftMesh = new THREE.Mesh(
    getCachedVoxelGeometry('su57-stab-l', () => createStabilatorPrimitives('left')),
    mat,
  );
  stabilatorLeftMesh.castShadow = castShadow;
  stabilatorLeft.add(stabilatorLeftMesh);
  root.add(stabilatorLeft);

  const stabilatorRight = new THREE.Group();
  stabilatorRight.name = 'stabilatorRight';
  stabilatorRight.position.set(13 * VOXEL_SIZE, 0, 31 * VOXEL_SIZE);
  const stabilatorRightMesh = new THREE.Mesh(
    getCachedVoxelGeometry('su57-stab-r', () => createStabilatorPrimitives('right')),
    mat,
  );
  stabilatorRightMesh.castShadow = castShadow;
  stabilatorRight.add(stabilatorRightMesh);
  root.add(stabilatorRight);

  // 5. Twin outward-canted all-moving vertical tail fins
  const tailGeom = getCachedVoxelGeometry('su57-tail', createCantedTailPrimitives);

  const tailLeftMount = new THREE.Group();
  tailLeftMount.position.set(-11.5 * VOXEL_SIZE, 1.5 * VOXEL_SIZE, 28 * VOXEL_SIZE);
  tailLeftMount.rotation.z = TAIL_CANT_RAD; // cant outward to left (-X)
  const tailLeft = new THREE.Group();
  tailLeft.name = 'tailLeft';
  const tailLeftMesh = new THREE.Mesh(tailGeom, mat);
  tailLeftMesh.castShadow = castShadow;
  tailLeft.add(tailLeftMesh);
  tailLeftMount.add(tailLeft);
  root.add(tailLeftMount);

  const tailRightMount = new THREE.Group();
  tailRightMount.position.set(11.5 * VOXEL_SIZE, 1.5 * VOXEL_SIZE, 28 * VOXEL_SIZE);
  tailRightMount.rotation.z = -TAIL_CANT_RAD; // cant outward to right (+X)
  const tailRight = new THREE.Group();
  tailRight.name = 'tailRight';
  const tailRightMesh = new THREE.Mesh(tailGeom, mat);
  tailRightMesh.castShadow = castShadow;
  tailRight.add(tailRightMesh);
  tailRightMount.add(tailRight);
  root.add(tailRightMount);

  // 6. Ventral internal weapons bay (opening doors + 2 internal missiles)
  const weaponsBay = new THREE.Group();
  weaponsBay.name = 'weaponsBay';

  const bayDoorLeft = new THREE.Group();
  bayDoorLeft.name = 'bayDoorLeft';
  bayDoorLeft.position.set(-4 * VOXEL_SIZE, -2.2 * VOXEL_SIZE, 0);
  bayDoorLeft.add(
    new THREE.Mesh(
      getCachedVoxelGeometry('su57-bay-door-l', () => createBayDoorPrimitives('left')),
      mat,
    ),
  );

  const bayDoorRight = new THREE.Group();
  bayDoorRight.name = 'bayDoorRight';
  bayDoorRight.position.set(4 * VOXEL_SIZE, -2.2 * VOXEL_SIZE, 0);
  bayDoorRight.add(
    new THREE.Mesh(
      getCachedVoxelGeometry('su57-bay-door-r', () => createBayDoorPrimitives('right')),
      mat,
    ),
  );

  const bayMissiles = new THREE.Group();
  bayMissiles.name = 'bayMissiles';
  bayMissiles.position.set(0, -1.6 * VOXEL_SIZE, 0);
  bayMissiles.add(
    new THREE.Mesh(getCachedVoxelGeometry('su57-bay-missiles', createBayMissilesPrimitives), mat),
  );

  weaponsBay.add(bayDoorLeft, bayDoorRight, bayMissiles);
  root.add(weaponsBay);

  // 7. Retractable tricycle landing gear
  const landingGear = new THREE.Group();
  landingGear.name = 'landingGear';

  const noseGear = new THREE.Group();
  noseGear.name = 'noseGear';
  noseGear.position.set(0, -2 * VOXEL_SIZE, -26 * VOXEL_SIZE);
  const noseGearMesh = new THREE.Mesh(
    getCachedVoxelGeometry('su57-gear-nose', createNoseGearPrimitives),
    mat,
  );
  noseGearMesh.castShadow = castShadow;
  noseGear.add(noseGearMesh);

  const mainGearLeft = new THREE.Group();
  mainGearLeft.name = 'mainGearLeft';
  mainGearLeft.position.set(-10 * VOXEL_SIZE, -2 * VOXEL_SIZE, 10 * VOXEL_SIZE);
  const mainGearLeftMesh = new THREE.Mesh(
    getCachedVoxelGeometry('su57-gear-main-l', () => createMainGearPrimitives('left')),
    mat,
  );
  mainGearLeftMesh.castShadow = castShadow;
  mainGearLeft.add(mainGearLeftMesh);

  const mainGearRight = new THREE.Group();
  mainGearRight.name = 'mainGearRight';
  mainGearRight.position.set(10 * VOXEL_SIZE, -2 * VOXEL_SIZE, 10 * VOXEL_SIZE);
  const mainGearRightMesh = new THREE.Mesh(
    getCachedVoxelGeometry('su57-gear-main-r', () => createMainGearPrimitives('right')),
    mat,
  );
  mainGearRightMesh.castShadow = castShadow;
  mainGearRight.add(mainGearRightMesh);

  landingGear.add(noseGear, mainGearLeft, mainGearRight);
  root.add(landingGear);

  // 8. Twin afterburner plumes
  const afterburnerLeft = createAfterburnerPlume('afterburnerLeft');
  afterburnerLeft.position.set(-7.5 * VOXEL_SIZE, -0.5 * VOXEL_SIZE, 41.5 * VOXEL_SIZE);
  const afterburnerRight = createAfterburnerPlume('afterburnerRight');
  afterburnerRight.position.set(7.5 * VOXEL_SIZE, -0.5 * VOXEL_SIZE, 41.5 * VOXEL_SIZE);
  root.add(afterburnerLeft, afterburnerRight);

  // Default state: incoming stealth adversary in flight (gear up, bay closed, active throttle)
  const state: Su57FlightState = {
    weaponsBay: 0,
    gear: 0,
    pitch: 0,
    roll: 0,
    yaw: 0,
    throttle: 0.65,
  };

  function applyState(): void {
    const bay = THREE.MathUtils.clamp(state.weaponsBay, 0, 1);
    const g = THREE.MathUtils.clamp(state.gear, 0, 1);
    const pitchRad = THREE.MathUtils.clamp(state.pitch, -1, 1) * THREE.MathUtils.degToRad(22);
    const rollRad = THREE.MathUtils.clamp(state.roll, -1, 1) * THREE.MathUtils.degToRad(22);
    const yawRad = THREE.MathUtils.clamp(state.yaw, -1, 1) * THREE.MathUtils.degToRad(24);
    const thr = THREE.MathUtils.clamp(state.throttle, 0, 1);

    // LEVCONs pitch smoothly with pitch command
    levconLeft.rotation.x = pitchRad * 0.6;
    levconRight.rotation.x = pitchRad * 0.6;

    // Ailerons roll differentially
    aileronLeft.rotation.x = rollRad;
    aileronRight.rotation.x = -rollRad;

    // All-moving horizontal stabilators combine pitch + roll assist
    stabilatorLeft.rotation.x = -pitchRad + rollRad * 0.45;
    stabilatorRight.rotation.x = -pitchRad - rollRad * 0.45;

    // Twin all-moving vertical tails pivot around their canted local Y axis
    tailLeft.rotation.y = yawRad;
    tailRight.rotation.y = yawRad;

    // Ventral stealth weapons bay doors swing outward (-95 deg / +95 deg) & drop missiles slightly
    bayDoorLeft.rotation.z = -bay * THREE.MathUtils.degToRad(95);
    bayDoorRight.rotation.z = bay * THREE.MathUtils.degToRad(95);
    bayMissiles.visible = bay > 0.08;
    bayMissiles.position.y = (-1.6 - bay * 0.6) * VOXEL_SIZE;

    // Retractable landing gear
    const retract = 1 - g;
    noseGear.rotation.x = retract * (Math.PI * 0.52);
    mainGearLeft.rotation.z = retract * (Math.PI * 0.48);
    mainGearRight.rotation.z = -retract * (Math.PI * 0.48);
    landingGear.visible = g > 0.02;

    // Twin afterburners
    const active = thr > 0.03;
    afterburnerLeft.visible = active;
    afterburnerRight.visible = active;
    if (active) {
      const lenScale = 0.25 + thr * 1.15;
      const radScale = 0.65 + thr * 0.45;
      afterburnerLeft.scale.set(radScale, radScale, lenScale);
      afterburnerRight.scale.set(radScale, radScale, lenScale);
      const { outer, core } = getRafaleBurnerMaterials();
      outer.opacity = 0.35 + thr * 0.6;
      core.opacity = 0.5 + thr * 0.5;
    } else {
      afterburnerLeft.scale.setScalar(0.0001);
      afterburnerRight.scale.setScalar(0.0001);
    }
  }

  applyState();

  function setFlightState(partial: Partial<Su57FlightState>): void {
    Object.assign(state, partial);
    applyState();
  }

  const controls: MovingPartControl[] = [
    {
      name: 'weaponsBay',
      label: 'Weapons Bay (0=Stealth, 1=Launch)',
      object: weaponsBay,
      property: 'positionY',
      min: 0,
      max: 1,
      step: 0.05,
      defaultValue: state.weaponsBay,
      unit: '',
      apply(v: number) {
        setFlightState({ weaponsBay: v });
      },
    },
    {
      name: 'gear',
      label: 'Landing Gear (0=Up, 1=Down)',
      object: landingGear,
      property: 'positionY',
      min: 0,
      max: 1,
      step: 0.05,
      defaultValue: state.gear,
      unit: '',
      apply(v: number) {
        setFlightState({ gear: v });
      },
    },
    {
      name: 'pitch',
      label: 'Pitch (LEVCONs + Stabilators)',
      object: stabilatorLeft,
      property: 'rotationX',
      min: -1,
      max: 1,
      step: 0.05,
      defaultValue: state.pitch,
      unit: '',
      apply(v: number) {
        setFlightState({ pitch: v });
      },
    },
    {
      name: 'roll',
      label: 'Roll (Ailerons + Stabilators)',
      object: aileronLeft,
      property: 'rotationX',
      min: -1,
      max: 1,
      step: 0.05,
      defaultValue: state.roll,
      unit: '',
      apply(v: number) {
        setFlightState({ roll: v });
      },
    },
    {
      name: 'yaw',
      label: 'Yaw (Twin Canted Tails)',
      object: tailLeft,
      property: 'rotationY',
      min: -1,
      max: 1,
      step: 0.05,
      defaultValue: state.yaw,
      unit: '',
      apply(v: number) {
        setFlightState({ yaw: v });
      },
    },
    {
      name: 'throttle',
      label: 'Throttle (Afterburner Glow)',
      object: afterburnerLeft,
      property: 'positionY',
      min: 0,
      max: 1,
      step: 0.05,
      defaultValue: state.throttle,
      unit: '',
      apply(v: number) {
        setFlightState({ throttle: v });
      },
    },
  ];

  return {
    id: 'su57',
    name: 'Sukhoi Su-57 Felon (Adversary — Full Detail)',
    root,
    parts: {
      fuselage,
      levconLeft,
      levconRight,
      aileronLeft,
      aileronRight,
      stabilatorLeft,
      stabilatorRight,
      tailLeft,
      tailRight,
      weaponsBay,
      bayDoorLeft,
      bayDoorRight,
      bayMissiles,
      landingGear,
      noseGear,
      mainGearLeft,
      mainGearRight,
      afterburnerLeft,
      afterburnerRight,
    },
    controls,
    triangleCount: countTriangles(root),
    state,
    setFlightState,
  };
}
