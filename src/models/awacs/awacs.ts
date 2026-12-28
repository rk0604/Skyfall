import * as THREE from 'three';
import {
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
 * Boeing E-3 Sentry AWACS Airborne Early Warning & Control Aircraft.
 *
 * Uses 0.4 m voxel resolution (exact 2x of the 0.2 m fighter grid) so the
 * full 46.6 m x 44.4 m airliner airframe builds in <10 ms with minimal RAM
 * and stays well under 5,000 triangles for no-GPU browser performance.
 *
 * Coordinate convention (matching Skyfall):
 *   - Origin [0, 0, 0] at Centre of Mass
 *   - Forward = -Z, Up = +Y, Right Wing = +X
 *
 * Real-world E-3 Sentry vs voxel build:
 *   - Length:    46.6 m -> 116 voxels (46.4 m, iz = -58..+57)
 *   - Wingspan:  44.4 m -> 110 voxels (44.0 m, ix = -55..+54)
 *   - Height:    12.6 m ->  32 voxels (12.8 m with gear down)
 *   - Rotodome:   9.1 m ->  23 voxels ( 9.2 m diameter, rotating 360 deg)
 */

const AWACS_VOXEL = 0.4;

export const AWACS_PALETTE = {
  fuselageTop: 0xd4dce3,
  fuselageMid: 0xc2ccd5,
  fuselageBelly: 0xa2aeb9,
  wingTop: 0xc8d1da,
  wingTrim: 0x9aa6b2,
  cockpitGlass: 0x1d2630,
  domeBlack: 0x1c2128,
  domeWhite: 0xf1f5f9,
  domeRib: 0x3b4552,
  engineBody: 0xbac4ce,
  engineIntake: 0x1a1f26,
  engineExhaust: 0x4b535c,
  markingBlue: 0x3b6ea5,
  markingRed: 0xc94a38,
  strutLight: 0xb0bac4,
  tire: 0x1d2126,
} as const;

/** Build static E-3 Sentry airliner airframe (fuselage, 4 podded engines, swept wings, tail, rotodome pylons). */
function createAwacsFuselagePrimitives(): VoxelPrimitive[] {
  const p: VoxelPrimitive[] = [];
  const C = AWACS_PALETTE;

  // 1. Cylindrical 707 fuselage (10 voxels = 4.0 m diameter, iz = -46..+36)
  p.push(cyl(0, 0, -46, 'z', 4.8, 82, C.fuselageTop));
  // Subtle darker lower belly stripe along fuselage underside
  p.push(box(-3, -5, -44, 6, 2, 78, C.fuselageBelly));

  // Rounded nose cone (iz = -58..-46)
  p.push(cyl(0, -0.5, -50, 'z', 3.9, 4, C.fuselageTop));
  p.push(cyl(0, -1, -54, 'z', 2.9, 4, C.fuselageTop));
  p.push(cyl(0, -1.5, -57, 'z', 1.9, 3, C.fuselageMid));
  p.push(box(-1, -2, -58, 2, 2, 1, C.fuselageMid));

  // Wraparound 707 cockpit windshield panes
  p.push(box(-3, 1, -50, 6, 2, 2, C.cockpitGlass));
  p.push(box(-4, 1, -48, 8, 2, 2, C.cockpitGlass));

  // Tapered rear tailcone (iz = +36..+57)
  p.push(cyl(0, 0.5, 36, 'z', 4.1, 7, C.fuselageTop));
  p.push(cyl(0, 1, 43, 'z', 3.2, 6, C.fuselageTop));
  p.push(cyl(0, 1.5, 49, 'z', 2.2, 5, C.fuselageMid));
  p.push(box(-1, 1, 54, 2, 2, 4, C.fuselageMid));

  // Subtle tactical fuselage accent markings
  p.push(box(-5, 0, -34, 1, 1, 4, C.markingBlue));
  p.push(box(4, 0, -34, 1, 1, 4, C.markingBlue));

  // 2. Swept low wings (span ix = -55..+54 -> 44.0 m, 35 deg sweep)
  // Built in clean 4-voxel span strips to keep triangle count super low.
  const wingSlices: readonly [number, number, number, number][] = [
    // [absXStart, width, zLead, zTrail]
    [4, 5, -14, 12],
    [9, 5, -10, 12],
    [14, 5, -6, 12],
    [19, 5, -2, 13],
    [24, 5, 2, 15],
    [29, 5, 6, 17],
    [34, 5, 10, 19],
    [39, 5, 14, 22],
    [44, 5, 18, 25],
    [49, 4, 22, 28],
    [53, 2, 25, 30],
  ];

  for (const [ax, w, zLead, zTrail] of wingSlices) {
    const chord = zTrail - zLead;
    const thick = ax <= 14 ? 2 : 1;
    const yMin = ax <= 14 ? -3 : -2;
    p.push(box(-(ax + w), yMin, zLead, w, thick, chord, C.wingTop));
    p.push(box(ax, yMin, zLead, w, thick, chord, C.wingTop));
  }

  // Wingtip ESM sensor pods (as seen on the E-3D in awacs.jpg)
  p.push(box(-55, -2, 23, 1, 1, 9, C.wingTrim));
  p.push(box(54, -2, 23, 1, 1, 9, C.wingTrim));

  // Tactical wing markings
  p.push(box(-38, -2, 14, 4, 1, 3, C.markingBlue));
  p.push(box(34, -2, 14, 4, 1, 3, C.markingBlue));

  // 3. Four under-wing podded turbofan engines (inboard at |x| = 19, outboard at |x| = 34)
  const engines: readonly [number, number][] = [
    [-19, -8],
    [19, -8],
    [-34, 4],
    [34, 4],
  ];
  for (const [ex, ez] of engines) {
    // Pylon strut attaching nacelle to wing underside
    p.push(box(ex - 1, -5, ez + 3, 2, 3, 7, C.wingTrim));
    // Cylindrical engine nacelle (4-voxel octagonal pod, 10 voxels = 4.0 m long)
    p.push(box(ex - 2, -8, ez, 4, 4, 10, C.engineBody));
    // Dark front fan intake mouth & rear exhaust nozzle
    p.push(box(ex - 1, -7, ez - 1, 2, 2, 1, C.engineIntake));
    p.push(box(ex - 1, -7, ez + 10, 2, 2, 2, C.engineExhaust));
  }

  // 4. Swept vertical tail fin (iz = +31..+56, iy = +3..+24 -> tall E-3 fin)
  // Cutout at trailing edge (iz = +50..+55, iy = +5..+22) for movable rudder!
  const finSteps: readonly [number, number, number][] = [
    [3, 30, 52],
    [5, 34, 50],
    [8, 37, 50],
    [11, 40, 50],
    [14, 43, 50],
    [17, 46, 51],
    [20, 48, 53],
    [23, 50, 56], // fin cap with HF probe
  ];
  for (const [iy, zL, zT] of finSteps) {
    const h = iy === 3 ? 2 : iy === 23 ? 2 : 3;
    p.push(box(-1, iy, zL, 2, h, zT - zL, C.fuselageTop));
  }
  // Tail fin flash
  p.push(box(-1, 17, 48, 2, 3, 2, C.markingBlue));
  p.push(box(-1, 18, 49, 2, 1, 1, C.markingRed));

  // 5. Swept horizontal tailplanes (left & right, |x| = 2..19)
  const hStabSlices: readonly [number, number, number, number][] = [
    [2, 4, 41, 52],
    [6, 4, 44, 53],
    [10, 4, 47, 54],
    [14, 5, 50, 56],
  ];
  for (const [ax, w, zL, zT] of hStabSlices) {
    p.push(box(-(ax + w), 1, zL, w, 1, zT - zL, C.wingTop));
    p.push(box(ax, 1, zL, w, 1, zT - zL, C.wingTop));
  }

  // 6. Twin aft-angled rotodome support struts rising from aft fuselage (iz = +14..+22)
  p.push(box(-4, 4, 15, 2, 6, 5, C.fuselageMid));
  p.push(box(2, 4, 15, 2, 6, 5, C.fuselageMid));
  p.push(box(-4, 10, 17, 2, 5, 5, C.fuselageMid));
  p.push(box(2, 10, 17, 2, 5, 5, C.fuselageMid));
  // Central rotodome bearing pedestal at top of struts
  p.push(box(-3, 14, 17, 6, 2, 5, C.wingTrim));

  return p;
}

/**
 * Iconic E-3 Sentry rotating radar rotodome (9.2 m diameter = 23 voxels, 1.6 m thick).
 * Matte black saucer with the wide crisp white radar-array stripe across its diameter!
 */
function createRotodomePrimitives(): VoxelPrimitive[] {
  const p: VoxelPrimitive[] = [];
  const C = AWACS_PALETTE;

  // Lenticular stepped saucer profile:
  // Outer rim (radius 11.4 voxels = 9.1 m diameter, 2 voxels thick at center)
  p.push(cyl(0, 1, 0, 'y', 11.4, 2, C.domeBlack));
  // Upper & lower tapered dome caps (radius 9.2 voxels)
  p.push(cyl(0, 0, 0, 'y', 9.2, 1, C.domeBlack));
  p.push(cyl(0, 3, 0, 'y', 9.2, 1, C.domeBlack));

  // Unmistakable wide white central radar-array band spanning full diameter along X
  p.push(box(-11, 1, -2, 22, 2, 4, C.domeWhite));
  p.push(box(-9, 3, -2, 18, 1, 4, C.domeWhite));
  p.push(box(-9, 0, -2, 18, 1, 4, C.domeWhite));

  // Subtle dark grey rib lines bordering the white radar stripe (as in awacs3.jpg)
  p.push(box(-9, 3, -3, 18, 1, 1, C.domeRib));
  p.push(box(-9, 3, 2, 18, 1, 1, C.domeRib));

  return p;
}

/** Wing trailing-edge aileron. */
function createAileronPrimitives(side: 'left' | 'right'): VoxelPrimitive[] {
  const minX = side === 'right' ? 0 : -14;
  return [box(minX, 0, 0, 14, 1, 2, AWACS_PALETTE.wingTrim)];
}

/** Horizontal tail elevator. */
function createElevatorPrimitives(side: 'left' | 'right'): VoxelPrimitive[] {
  const minX = side === 'right' ? 0 : -12;
  return [box(minX, 0, 0, 12, 1, 2, AWACS_PALETTE.wingTrim)];
}

/** Vertical tail rudder. */
function createRudderPrimitives(): VoxelPrimitive[] {
  return [box(-1, 0, 0, 2, 16, 4, AWACS_PALETTE.fuselageMid)];
}

/** Retractable tricycle landing gear. */
function createNoseGearPrimitives(): VoxelPrimitive[] {
  const C = AWACS_PALETTE;
  return [
    box(-1, -5, -1, 2, 5, 2, C.strutLight),
    box(-2, -7, -2, 4, 3, 3, C.tire),
  ];
}

function createMainGearPrimitives(): VoxelPrimitive[] {
  const C = AWACS_PALETTE;
  return [
    box(-1, -5, -1, 2, 5, 2, C.strutLight),
    box(-2, -7, -3, 4, 3, 6, C.tire), // 4-wheel main bogie truck
  ];
}

export interface AwacsFlightState {
  rotodomeDeg: number; // 0..360 deg radar dish rotation
  gear: number; // 0 = up (in-flight), 1 = down (parked)
  pitch: number; // -1..+1
  roll: number; // -1..+1
  yaw: number; // -1..+1
}

export interface AwacsModelRig extends S400ModelRig {
  readonly state: AwacsFlightState;
  readonly rotodome: THREE.Object3D;
  setFlightState(partial: Partial<AwacsFlightState>): void;
}

/**
 * Build the full-detail Boeing E-3 Sentry AWACS rig.
 * Origin at Centre of Mass [0, 0, 0], facing -Z, +Y up.
 */
export function buildAwacsModel(castShadow = true): AwacsModelRig {
  const mat = getSharedS400Material();
  const root = new THREE.Group();
  root.name = 'awacs-e3';

  // 1. Airframe
  const fuselage = new THREE.Mesh(
    getCachedVoxelGeometry('awacs-fuselage', createAwacsFuselagePrimitives, AWACS_VOXEL),
    mat,
  );
  fuselage.name = 'fuselage';
  fuselage.castShadow = castShadow;
  fuselage.receiveShadow = castShadow;
  root.add(fuselage);

  // 2. Rotating Radar Rotodome (pivoted atop twin aft struts)
  const rotodome = new THREE.Group();
  rotodome.name = 'rotodome';
  rotodome.position.set(0, 15.5 * AWACS_VOXEL, 19.5 * AWACS_VOXEL);
  const rotodomeMesh = new THREE.Mesh(
    getCachedVoxelGeometry('awacs-rotodome', createRotodomePrimitives, AWACS_VOXEL),
    mat,
  );
  rotodomeMesh.castShadow = castShadow;
  rotodomeMesh.receiveShadow = castShadow;
  rotodome.add(rotodomeMesh);
  root.add(rotodome);

  // 3. Ailerons
  const aileronLeft = new THREE.Group();
  aileronLeft.name = 'aileronLeft';
  aileronLeft.position.set(-34 * AWACS_VOXEL, -2 * AWACS_VOXEL, 22 * AWACS_VOXEL);
  aileronLeft.add(
    new THREE.Mesh(
      getCachedVoxelGeometry('awacs-aileron-l', () => createAileronPrimitives('left'), AWACS_VOXEL),
      mat,
    ),
  );
  root.add(aileronLeft);

  const aileronRight = new THREE.Group();
  aileronRight.name = 'aileronRight';
  aileronRight.position.set(34 * AWACS_VOXEL, -2 * AWACS_VOXEL, 22 * AWACS_VOXEL);
  aileronRight.add(
    new THREE.Mesh(
      getCachedVoxelGeometry('awacs-aileron-r', () => createAileronPrimitives('right'), AWACS_VOXEL),
      mat,
    ),
  );
  root.add(aileronRight);

  // 4. Elevators
  const elevatorLeft = new THREE.Group();
  elevatorLeft.name = 'elevatorLeft';
  elevatorLeft.position.set(-4 * AWACS_VOXEL, 1 * AWACS_VOXEL, 54 * AWACS_VOXEL);
  elevatorLeft.add(
    new THREE.Mesh(
      getCachedVoxelGeometry('awacs-elev-l', () => createElevatorPrimitives('left'), AWACS_VOXEL),
      mat,
    ),
  );
  root.add(elevatorLeft);

  const elevatorRight = new THREE.Group();
  elevatorRight.name = 'elevatorRight';
  elevatorRight.position.set(4 * AWACS_VOXEL, 1 * AWACS_VOXEL, 54 * AWACS_VOXEL);
  elevatorRight.add(
    new THREE.Mesh(
      getCachedVoxelGeometry('awacs-elev-r', () => createElevatorPrimitives('right'), AWACS_VOXEL),
      mat,
    ),
  );
  root.add(elevatorRight);

  // 5. Rudder
  const rudder = new THREE.Group();
  rudder.name = 'rudder';
  rudder.position.set(0, 5 * AWACS_VOXEL, 50 * AWACS_VOXEL);
  rudder.add(
    new THREE.Mesh(
      getCachedVoxelGeometry('awacs-rudder', createRudderPrimitives, AWACS_VOXEL),
      mat,
    ),
  );
  root.add(rudder);

  // 6. Retractable tricycle landing gear
  const landingGear = new THREE.Group();
  landingGear.name = 'landingGear';

  const noseGear = new THREE.Group();
  noseGear.name = 'noseGear';
  noseGear.position.set(0, -4 * AWACS_VOXEL, -42 * AWACS_VOXEL);
  noseGear.add(
    new THREE.Mesh(
      getCachedVoxelGeometry('awacs-gear-nose', createNoseGearPrimitives, AWACS_VOXEL),
      mat,
    ),
  );

  const mainGearGeom = getCachedVoxelGeometry('awacs-gear-main', createMainGearPrimitives, AWACS_VOXEL);
  const mainGearLeft = new THREE.Group();
  mainGearLeft.name = 'mainGearLeft';
  mainGearLeft.position.set(-9 * AWACS_VOXEL, -4 * AWACS_VOXEL, 6 * AWACS_VOXEL);
  mainGearLeft.add(new THREE.Mesh(mainGearGeom, mat));

  const mainGearRight = new THREE.Group();
  mainGearRight.name = 'mainGearRight';
  mainGearRight.position.set(9 * AWACS_VOXEL, -4 * AWACS_VOXEL, 6 * AWACS_VOXEL);
  mainGearRight.add(new THREE.Mesh(mainGearGeom, mat));

  landingGear.add(noseGear, mainGearLeft, mainGearRight);
  root.add(landingGear);

  const state: AwacsFlightState = {
    rotodomeDeg: 35,
    gear: 0, // Default in-flight patrol
    pitch: 0,
    roll: 0,
    yaw: 0,
  };

  function applyState(): void {
    const g = THREE.MathUtils.clamp(state.gear, 0, 1);
    const pitchRad = THREE.MathUtils.clamp(state.pitch, -1, 1) * THREE.MathUtils.degToRad(20);
    const rollRad = THREE.MathUtils.clamp(state.roll, -1, 1) * THREE.MathUtils.degToRad(20);
    const yawRad = THREE.MathUtils.clamp(state.yaw, -1, 1) * THREE.MathUtils.degToRad(24);

    rotodome.rotation.y = THREE.MathUtils.degToRad(state.rotodomeDeg);
    aileronLeft.rotation.x = rollRad;
    aileronRight.rotation.x = -rollRad;
    elevatorLeft.rotation.x = -pitchRad;
    elevatorRight.rotation.x = -pitchRad;
    rudder.rotation.y = yawRad;

    const retract = 1 - g;
    noseGear.rotation.x = retract * (Math.PI * 0.5);
    mainGearLeft.rotation.z = retract * (Math.PI * 0.48);
    mainGearRight.rotation.z = -retract * (Math.PI * 0.48);
    landingGear.visible = g > 0.02;
  }

  applyState();

  function setFlightState(partial: Partial<AwacsFlightState>): void {
    Object.assign(state, partial);
    applyState();
  }

  const controls: MovingPartControl[] = [
    {
      name: 'rotodome',
      label: 'Rotodome Spin Angle',
      object: rotodome,
      property: 'rotationY',
      min: 0,
      max: 360,
      step: 5,
      defaultValue: state.rotodomeDeg,
      unit: '°',
      apply(deg: number) {
        setFlightState({ rotodomeDeg: deg });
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
      label: 'Pitch (Elevators)',
      object: elevatorLeft,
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
      label: 'Roll (Ailerons)',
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
  ];

  return {
    id: 'awacs',
    name: 'Boeing E-3 Sentry AWACS (Full Detail)',
    root,
    parts: {
      fuselage,
      rotodome,
      aileronLeft,
      aileronRight,
      elevatorLeft,
      elevatorRight,
      rudder,
      landingGear,
      noseGear,
      mainGearLeft,
      mainGearRight,
    },
    controls,
    triangleCount: countTriangles(root),
    state,
    rotodome,
    setFlightState,
  };
}
