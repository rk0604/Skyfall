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

/**
 * Dassault Rafale C (single seat) voxel-style 3D model.
 *
 * Coordinate convention (matching Skyfall):
 *   - Origin [0, 0, 0] at Centre of Mass (mid-fuselage / wing AC)
 *   - Forward = -Z, Up = +Y, Right Wing = +X
 *   - Scale: 1 voxel = 0.2 m
 *
 * Real-world target vs voxel build:
 *   - Length:   15.27 m -> 76 voxels (15.2 m, iz = -38..+37)
 *   - Wingspan: 10.90 m -> 54 voxels (10.8 m, ix = -27..+26)
 *   - Height:    5.34 m -> 26 voxels (5.2 m with gear down, iy = -9..+16)
 */

export const RAFALE_PALETTE = {
  bodyTop: 0x87929e,
  bodyMid: 0x7b8692,
  bodyBottom: 0x9aa4af,
  radome: 0x67727e,
  spineDark: 0x6e7884,
  intakeDark: 0x1b2026,
  nozzleDark: 0x2c323a,
  nozzleInner: 0x16191e,
  canopyGold: 0xc2a163,
  canopyFrame: 0x3b434c,
  markingBlue: 0x3b6ea5,
  markingLight: 0xdbe4ee,
  markingAccent: 0xc94a38,
  strutLight: 0xb8c2cc,
  tire: 0x1d2126,
  hub: 0x646e78,
  probe: 0x454e58,
  burnerOuter: 0xff7b1c,
  burnerCore: 0x93e5ff,
} as const;

let sharedBurnerOuterMat: THREE.MeshBasicMaterial | null = null;
let sharedBurnerCoreMat: THREE.MeshBasicMaterial | null = null;

export function getRafaleBurnerMaterials(): {
  outer: THREE.MeshBasicMaterial;
  core: THREE.MeshBasicMaterial;
} {
  if (!sharedBurnerOuterMat) {
    sharedBurnerOuterMat = new THREE.MeshBasicMaterial({
      color: RAFALE_PALETTE.burnerOuter,
      transparent: true,
      opacity: 0.85,
    });
  }
  if (!sharedBurnerCoreMat) {
    sharedBurnerCoreMat = new THREE.MeshBasicMaterial({
      color: RAFALE_PALETTE.burnerCore,
      transparent: true,
      opacity: 0.95,
    });
  }
  return { outer: sharedBurnerOuterMat, core: sharedBurnerCoreMat };
}

/** Build the static Rafale C airframe (fuselage, intakes, delta wings, tail fin, twin nozzles). */
function createFuselagePrimitives(): VoxelPrimitive[] {
  const p: VoxelPrimitive[] = [];
  const C = RAFALE_PALETTE;

  // 1. Pointed nose radome & forward fuselage (iz = -38..-16)
  p.push(box(-1, 0, -38, 2, 1, 3, C.radome)); // sharp nose tip
  p.push(box(-1, -1, -35, 2, 2, 4, C.radome));
  p.push(box(-2, -1, -31, 4, 3, 4, C.radome));
  p.push(box(-2, -2, -27, 4, 4, 4, C.bodyMid));
  p.push(box(-3, -2, -23, 6, 4, 8, C.bodyTop));

  // Fixed starboard air-to-air refueling probe (iconic Rafale feature)
  p.push(box(2, 2, -26, 1, 1, 4, C.probe));
  p.push(box(3, 3, -29, 1, 1, 4, C.probe));

  // 2. Single-seat Rafale C tear-drop bubble canopy (iz = -23..-9)
  p.push(box(-2, 2, -22, 4, 1, 13, C.canopyFrame)); // canopy sill
  p.push(box(-2, 3, -21, 4, 2, 11, C.canopyGold)); // main gold-tinted bubble
  p.push(box(-1, 5, -19, 2, 1, 7, C.canopyGold)); // bubble crown
  p.push(box(-2, 3, -18, 4, 2, 1, C.canopyFrame)); // windscreen bow

  // Smooth dorsal spine behind single-seat cockpit tapering into vertical tail
  p.push(box(-2, 2, -9, 4, 2, 21, C.spineDark));
  p.push(box(-1, 4, -9, 2, 1, 11, C.bodyTop));

  // 3. Central fuselage body & lower belly (iz = -15..+33)
  p.push(box(-4, -2, -15, 8, 4, 48, C.bodyTop));
  p.push(box(-3, -3, -14, 6, 1, 45, C.bodyBottom)); // smooth underside belly

  // 4. Distinctive kidney-shaped side engine intakes tucked under the canards (iz = -16..+33)
  // Left & right intake mouths (recessed dark ducts with sculpted grey fairings)
  p.push(box(-7, -3, -16, 3, 3, 2, C.bodyMid));
  p.push(box(4, -3, -16, 3, 3, 2, C.bodyMid));
  p.push(box(-6, -2, -16, 2, 2, 1, C.intakeDark));
  p.push(box(4, -2, -16, 2, 2, 1, C.intakeDark));

  // Intake trunks running cleanly into twin rear engine nacelles
  p.push(box(-7, -3, -14, 3, 4, 46, C.bodyMid));
  p.push(box(4, -3, -14, 3, 4, 46, C.bodyMid));
  p.push(box(-6, -3, -14, 2, 1, 45, C.bodyBottom));
  p.push(box(4, -3, -14, 2, 1, 45, C.bodyBottom));

  // 5. Twin M88 engine exhaust nozzles (side-by-side at iz = +32..+37)
  // Left nozzle centered at (-3, -1), Right nozzle centered at (+3, -1)
  p.push(cyl(-3, -0.5, 32, 'z', 2.45, 5, C.nozzleDark));
  p.push(cyl(3, -0.5, 32, 'z', 2.45, 5, C.nozzleDark));
  p.push(cyl(-3, -0.5, 36, 'z', 1.6, 1, C.nozzleInner));
  p.push(cyl(3, -0.5, 36, 'z', 1.6, 1, C.nozzleInner));

  // Rear ECM / tailcone sting between the twin nozzles
  p.push(box(-1, 0, 33, 2, 2, 5, C.spineDark));

  // 6. Compound-sweep Delta Wings (left & right symmetric, span ix = -26..+25 -> 10.4m + rails = 10.8m)
  // Built in clean 2-voxel-wide chord strips so the leading edge sweeps smoothly without excessive tris.
  // Root starts at |x| = 7 (z = -8..+24) and tapers to tip at |x| = 26 (z = +17..+24).
  const wingSlices: readonly [number, number, number, number][] = [
    // [absXStart, width, zLead, zTrail]
    [7, 2, -6, 24],
    [9, 2, -3, 24],
    [11, 2, 0, 24],
    [13, 2, 2, 24],
    [15, 2, 5, 24],
    [17, 2, 7, 24],
    [19, 2, 10, 24],
    [21, 2, 12, 24],
    [23, 2, 15, 24],
    [25, 1, 17, 24],
  ];

  for (const [ax, w, zLead, zTrail] of wingSlices) {
    const chord = zTrail - zLead;
    // Thicker 2-voxel wing root blending into sleek 1-voxel outer delta wing
    const thick = ax <= 11 ? 2 : 1;
    const yMin = ax <= 11 ? -2 : -1;
    // Left wing
    p.push(box(-(ax + w), yMin, zLead, w, thick, chord, C.bodyTop));
    // Right wing
    p.push(box(ax, yMin, zLead, w, thick, chord, C.bodyTop));
  }

  // Original Skyfall tactical wing markings (upper & lower readable blue/white chevrons)
  p.push(box(-20, -1, 16, 4, 1, 3, C.markingBlue));
  p.push(box(-19, -1, 17, 2, 1, 1, C.markingLight));
  p.push(box(16, -1, 16, 4, 1, 3, C.markingBlue));
  p.push(box(17, -1, 17, 2, 1, 1, C.markingLight));

  // Wingtip missile launch rails (iconic Rafale profile at ix = -27 and ix = +26)
  p.push(box(-27, -1, 15, 1, 1, 12, C.spineDark));
  p.push(box(26, -1, 15, 1, 1, 12, C.spineDark));

  // 7. Single swept vertical tail stabilizer (iz = +11..+35, iy = +2..+16)
  // Cutout at trailing edge (iz = +32..+35, iy = +4..+14) for the movable rudder!
  const finSteps: readonly [number, number, number][] = [
    // [iy, zLead, zTrail]
    [2, 11, 34],
    [3, 14, 34],
    [4, 17, 32],
    [5, 19, 32],
    [6, 20, 32],
    [7, 22, 32],
    [8, 23, 32],
    [9, 25, 32],
    [10, 26, 32],
    [11, 27, 32],
    [12, 28, 32],
    [13, 29, 32],
    [14, 30, 32],
    [15, 30, 35], // fin cap above rudder
  ];

  for (const [iy, zL, zT] of finSteps) {
    p.push(box(-1, iy, zL, 2, 1, zT - zL, C.bodyMid));
  }

  // Top-of-fin SPECTRA EW pod fairing (iy = +16)
  p.push(box(-1, 16, 29, 2, 1, 8, C.spineDark));

  // Original Skyfall vertical tail fin flash (blue + white + crimson accent stripe)
  p.push(box(-1, 11, 29, 2, 3, 2, C.markingBlue));
  p.push(box(-1, 12, 30, 2, 1, 1, C.markingAccent));

  return p;
}

/** Close-coupled forward canard blade (mirrored for left/right around local hinge [0,0,0]). */
function createCanardPrimitives(side: 'left' | 'right'): VoxelPrimitive[] {
  const p: VoxelPrimitive[] = [];
  const C = RAFALE_PALETTE;
  const s = side === 'right' ? 1 : -1;

  // Swept delta-trapezoid canard extending 9 voxels (1.8 m) outward from hinge
  const slices: readonly [number, number, number][] = [
    // [distOut, zLead, chord]
    [0, -3, 6],
    [2, -1, 5],
    [4, 0, 4],
    [6, 1, 3],
    [8, 2, 2],
  ];
  for (const [d, zL, ch] of slices) {
    const x = s > 0 ? d : -(d + 2);
    p.push(box(x, 0, zL, 2, 1, ch, C.bodyTop));
  }
  return p;
}

/** Trailing-edge delta elevon (pivots along local X hinge at iz = 0). */
function createElevonPrimitives(side: 'left' | 'right'): VoxelPrimitive[] {
  const C = RAFALE_PALETTE;
  // 16 voxels wide (3.2 m), 1 voxel thick, 4 voxels chord (0.8 m) behind wing trailing edge
  const minX = side === 'right' ? 0 : -16;
  return [box(minX, 0, 0, 16, 1, 4, C.bodyMid)];
}

/** Vertical tail rudder (pivots around local Y hinge at iz = 0). */
function createRudderPrimitives(): VoxelPrimitive[] {
  const C = RAFALE_PALETTE;
  return [
    box(-1, 0, 0, 2, 11, 3, C.bodyTop),
    box(-1, 8, 1, 2, 2, 2, C.markingBlue),
  ];
}

/** Retractable nose landing gear (twin small tires + oleo strut + door). */
function createNoseGearPrimitives(): VoxelPrimitive[] {
  const C = RAFALE_PALETTE;
  return [
    // Main strut extending downward 6 voxels from bay pivot (iy = 0 down to -6)
    box(-1, -5, -1, 2, 5, 2, C.strutLight),
    // Twin nose tires (3-voxel octagonal wheels)
    box(-2, -7, -2, 1, 3, 3, C.tire),
    box(1, -7, -2, 1, 3, 3, C.tire),
    // Axle hub
    box(-1, -6, -1, 2, 1, 1, C.hub),
  ];
}

/** Retractable main landing gear leg (single rugged wheel + diagonal strut). */
function createMainGearPrimitives(side: 'left' | 'right'): VoxelPrimitive[] {
  const C = RAFALE_PALETTE;
  const s = side === 'right' ? 1 : -1;
  const wheelX = s > 0 ? 1 : -3;
  const doorX = s > 0 ? 2 : -3;
  return [
    // Vertical oleo strut
    box(-1, -5, -1, 2, 5, 2, C.strutLight),
    // Main tire (4-voxel diameter, 2 voxels wide)
    box(wheelX, -7, -2, 2, 4, 4, C.tire),
    // Wheel hub
    box(s > 0 ? 2 : -3, -6, -1, 1, 2, 2, C.hub),
    // Gear bay door fairing
    box(doorX, -3, -2, 1, 3, 4, C.bodyBottom),
  ];
}

/** Create an afterburner exhaust plume group (outer orange cone + inner blue core). */
function createAfterburnerPlume(name: string): THREE.Group {
  const { outer, core } = getRafaleBurnerMaterials();
  const group = new THREE.Group();
  group.name = name;

  const outerGeom = new THREE.ConeGeometry(0.32, 2.2, 6);
  outerGeom.rotateX(Math.PI / 2); // point along +Z
  outerGeom.translate(0, 0, 1.1);
  const outerMesh = new THREE.Mesh(outerGeom, outer);
  outerMesh.castShadow = false;

  const coreGeom = new THREE.ConeGeometry(0.18, 1.4, 6);
  coreGeom.rotateX(Math.PI / 2);
  coreGeom.translate(0, 0, 0.7);
  const coreMesh = new THREE.Mesh(coreGeom, core);
  coreMesh.castShadow = false;

  group.add(outerMesh, coreMesh);
  return group;
}

export interface RafaleFlightState {
  gear: number; // 0 = up (retracted), 1 = down (parked)
  pitch: number; // -1..+1
  roll: number; // -1..+1
  yaw: number; // -1..+1
  throttle: number; // 0..1
}

export interface RafaleModelRig extends S400ModelRig {
  readonly state: RafaleFlightState;
  setFlightState(partial: Partial<RafaleFlightState>): void;
}

/**
 * Build the full-detail Dassault Rafale C (single seat) rig.
 * Origin is at Centre of Mass [0, 0, 0], facing -Z, +Y up.
 */
export function buildRafaleModel(castShadow = true): RafaleModelRig {
  const mat = getSharedS400Material();
  const root = new THREE.Group();
  root.name = 'rafale-c';

  // 1. Fuselage & wings
  const fuselageGeom = getCachedVoxelGeometry('rafale-fuselage', createFuselagePrimitives);
  const fuselage = new THREE.Mesh(fuselageGeom, mat);
  fuselage.name = 'fuselage';
  fuselage.castShadow = castShadow;
  fuselage.receiveShadow = castShadow;
  root.add(fuselage);

  // 2. Canards (pivoted on upper intake shoulders beside cockpit)
  const canardLeft = new THREE.Group();
  canardLeft.name = 'canardLeft';
  canardLeft.position.set(-7 * VOXEL_SIZE, 1 * VOXEL_SIZE, -13 * VOXEL_SIZE);
  const canardLeftMesh = new THREE.Mesh(
    getCachedVoxelGeometry('rafale-canard-l', () => createCanardPrimitives('left')),
    mat,
  );
  canardLeftMesh.castShadow = castShadow;
  canardLeft.add(canardLeftMesh);
  root.add(canardLeft);

  const canardRight = new THREE.Group();
  canardRight.name = 'canardRight';
  canardRight.position.set(7 * VOXEL_SIZE, 1 * VOXEL_SIZE, -13 * VOXEL_SIZE);
  const canardRightMesh = new THREE.Mesh(
    getCachedVoxelGeometry('rafale-canard-r', () => createCanardPrimitives('right')),
    mat,
  );
  canardRightMesh.castShadow = castShadow;
  canardRight.add(canardRightMesh);
  root.add(canardRight);

  // 3. Elevons (pivoted along delta wing trailing edge at iz = +24)
  const elevonLeft = new THREE.Group();
  elevonLeft.name = 'elevonLeft';
  elevonLeft.position.set(-8 * VOXEL_SIZE, -1 * VOXEL_SIZE, 24 * VOXEL_SIZE);
  const elevonLeftMesh = new THREE.Mesh(
    getCachedVoxelGeometry('rafale-elevon-l', () => createElevonPrimitives('left')),
    mat,
  );
  elevonLeftMesh.castShadow = castShadow;
  elevonLeft.add(elevonLeftMesh);
  root.add(elevonLeft);

  const elevonRight = new THREE.Group();
  elevonRight.name = 'elevonRight';
  elevonRight.position.set(8 * VOXEL_SIZE, -1 * VOXEL_SIZE, 24 * VOXEL_SIZE);
  const elevonRightMesh = new THREE.Mesh(
    getCachedVoxelGeometry('rafale-elevon-r', () => createElevonPrimitives('right')),
    mat,
  );
  elevonRightMesh.castShadow = castShadow;
  elevonRight.add(elevonRightMesh);
  root.add(elevonRight);

  // 4. Vertical tail rudder (pivoted along fin trailing edge at iz = +32)
  const rudder = new THREE.Group();
  rudder.name = 'rudder';
  rudder.position.set(0, 4 * VOXEL_SIZE, 32 * VOXEL_SIZE);
  const rudderMesh = new THREE.Mesh(
    getCachedVoxelGeometry('rafale-rudder', createRudderPrimitives),
    mat,
  );
  rudderMesh.castShadow = castShadow;
  rudder.add(rudderMesh);
  root.add(rudder);

  // 5. Retractable tricycle landing gear group
  const landingGear = new THREE.Group();
  landingGear.name = 'landingGear';

  const noseGear = new THREE.Group();
  noseGear.name = 'noseGear';
  noseGear.position.set(0, -2 * VOXEL_SIZE, -18 * VOXEL_SIZE);
  const noseGearMesh = new THREE.Mesh(
    getCachedVoxelGeometry('rafale-gear-nose', createNoseGearPrimitives),
    mat,
  );
  noseGearMesh.castShadow = castShadow;
  noseGear.add(noseGearMesh);

  const mainGearLeft = new THREE.Group();
  mainGearLeft.name = 'mainGearLeft';
  mainGearLeft.position.set(-8 * VOXEL_SIZE, -2 * VOXEL_SIZE, 9 * VOXEL_SIZE);
  const mainGearLeftMesh = new THREE.Mesh(
    getCachedVoxelGeometry('rafale-gear-main-l', () => createMainGearPrimitives('left')),
    mat,
  );
  mainGearLeftMesh.castShadow = castShadow;
  mainGearLeft.add(mainGearLeftMesh);

  const mainGearRight = new THREE.Group();
  mainGearRight.name = 'mainGearRight';
  mainGearRight.position.set(8 * VOXEL_SIZE, -2 * VOXEL_SIZE, 9 * VOXEL_SIZE);
  const mainGearRightMesh = new THREE.Mesh(
    getCachedVoxelGeometry('rafale-gear-main-r', () => createMainGearPrimitives('right')),
    mat,
  );
  mainGearRightMesh.castShadow = castShadow;
  mainGearRight.add(mainGearRightMesh);

  landingGear.add(noseGear, mainGearLeft, mainGearRight);
  root.add(landingGear);

  // 6. Twin M88 afterburner exhaust plumes
  const afterburnerLeft = createAfterburnerPlume('afterburnerLeft');
  afterburnerLeft.position.set(-3 * VOXEL_SIZE, -0.5 * VOXEL_SIZE, 36.5 * VOXEL_SIZE);
  const afterburnerRight = createAfterburnerPlume('afterburnerRight');
  afterburnerRight.position.set(3 * VOXEL_SIZE, -0.5 * VOXEL_SIZE, 36.5 * VOXEL_SIZE);
  root.add(afterburnerLeft, afterburnerRight);

  // Flight control state
  const state: RafaleFlightState = {
    gear: 1, // Default parked on ground
    pitch: 0,
    roll: 0,
    yaw: 0,
    throttle: 0.35,
  };

  function applyState(): void {
    const g = THREE.MathUtils.clamp(state.gear, 0, 1);
    const pitchRad = THREE.MathUtils.clamp(state.pitch, -1, 1) * THREE.MathUtils.degToRad(24);
    const rollRad = THREE.MathUtils.clamp(state.roll, -1, 1) * THREE.MathUtils.degToRad(22);
    const yawRad = THREE.MathUtils.clamp(state.yaw, -1, 1) * THREE.MathUtils.degToRad(26);
    const thr = THREE.MathUtils.clamp(state.throttle, 0, 1);

    // Canards pitch with nose-up positive pitch
    canardLeft.rotation.x = pitchRad * 0.85;
    canardRight.rotation.x = pitchRad * 0.85;

    // Elevons combine pitch (both up for nose-up) + differential roll
    elevonLeft.rotation.x = -pitchRad + rollRad;
    elevonRight.rotation.x = -pitchRad - rollRad;

    // Rudder yaws around +Y
    rudder.rotation.y = yawRad;

    // Landing gear retracts upward/inward cleanly and hides when fully stowed
    const retract = 1 - g;
    noseGear.rotation.x = retract * (Math.PI * 0.52);
    mainGearLeft.rotation.z = retract * (Math.PI * 0.48);
    mainGearRight.rotation.z = -retract * (Math.PI * 0.48);
    landingGear.visible = g > 0.02;

    // Twin afterburner glow scales with throttle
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

  function setFlightState(partial: Partial<RafaleFlightState>): void {
    Object.assign(state, partial);
    applyState();
  }

  const controls: MovingPartControl[] = [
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
      label: 'Pitch (Canards + Elevons)',
      object: canardLeft,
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
      label: 'Roll (Differential Elevons)',
      object: elevonLeft,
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
      label: 'Yaw (Rudder)',
      object: rudder,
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

  const triangleCount = countTriangles(root);

  return {
    id: 'rafale',
    name: 'Dassault Rafale C (Full Detail)',
    root,
    parts: {
      fuselage,
      canardLeft,
      canardRight,
      elevonLeft,
      elevonRight,
      rudder,
      landingGear,
      noseGear,
      mainGearLeft,
      mainGearRight,
      afterburnerLeft,
      afterburnerRight,
    },
    controls,
    triangleCount,
    state,
    setFlightState,
  };
}
