import * as THREE from 'three';
import { buildRafaleModel } from '../rafale';
import {
  box,
  countTriangles,
  getCachedVoxelGeometry,
  getSharedS400Material,
  type MovingPartControl,
  type S400ModelRig,
  type VoxelPrimitive,
} from '../s400/voxelEngine';

/**
 * STOBAR Ski-Jump Aircraft Carrier (INS Vikrant R11 / Vikramaditya inspired).
 *
 * Sized specifically for Skyfall's in-game Rafale C (scale 2.6 => 39.5 m x 28.1 m)
 * and the Airport runway (440 m long in src/config.ts):
 *   - Flight deck length: 308 m (exact 30% shorter than the 440 m airport runway!)
 *   - Flight deck beam:    76 m (comfortably fits 28 m in-game Rafales + island)
 *   - Freeboard (deck Y):  18 m above waterline (Y = 0), ski-jump crest at 26 m
 *   - Masthead height:     60 m above waterline
 *
 * Uses 2.0 m voxel resolution so the 308 m carrier builds in <5 ms with minimal
 * RAM and stays well under 5,000 triangles for no-GPU browsers.
 *
 * Coordinate convention (matching Skyfall):
 *   - Forward (Bow / Ski-Jump) = -Z, Stern = +Z, Up = +Y, Waterline = Y = 0
 *   - Starboard (Island side) = +X, Port (Angled deck overhang) = -X
 */

export const CARRIER_VOXEL = 2.0;

/** Ready-to-use flight-deck coordinates in meters for Rafale takeoff & parking. */
export const CARRIER_DECK_METRICS = {
  lengthM: 308, // 30% shorter than 440 m airport runway
  beamM: 76,
  deckHeightY: 18,
  skiJumpCrestY: 26,
  bowZ: -154,
  sternZ: 154,
  /** Ski-jump takeoff run along centerline/port-center (heading -Z). */
  launchStartZ: 96,
  launchRampStartZ: -92,
  launchReleaseZ: -150,
  launchLaneX: -6,
  /** In-game Rafale scale used in AirForceView. */
  rafaleGameScale: 2.6,
} as const;

export const CARRIER_PALETTE = {
  hullLight: 0x9aa6b2,
  hullBase: 0x87939f,
  hullDark: 0x6c7783,
  waterlineRed: 0x7c3232,
  deckAsphalt: 0x444c55,
  deckDark: 0x353c44,
  lineWhite: 0xeaf0f6,
  lineYellow: 0xe6b83a,
  lineRed: 0xc9453b,
  islandLight: 0xa6b2bd,
  islandMid: 0x8c98a4,
  bridgeGlass: 0x1c252f,
  funnelBlack: 0x262b31,
  radomeWhite: 0xf1f5f9,
  radarFace: 0x3b6ea5,
  metalDark: 0x3c444d,
  pennantRed: 0xc83e36,
} as const;

/** Build static aircraft carrier hull, ski-jump flight deck, markings, island & aft mast. */
function createCarrierHullPrimitives(): VoxelPrimitive[] {
  const p: VoxelPrimitive[] = [];
  const C = CARRIER_PALETTE;

  // 1. Waterline & main ship hull (iz = -77..+76 => 154 voxels = 308 m)
  // Lower hull tapers cleanly at the bow (-Z) and stern (+Z), sitting on Y = 0 waterline.
  const hullSections: readonly [number, number, number][] = [
    // [zStart, zLen, halfWidth]
    [-77, 8, 5], // sharp flared bow stem
    [-69, 10, 7],
    [-59, 12, 9],
    [-47, 14, 11],
    [-33, 82, 13], // broad midships hull (52 m waterline beam)
    [49, 16, 12],
    [65, 12, 10], // wide transom stern
  ];

  for (const [zs, zl, hw] of hullSections) {
    // Red anti-fouling boot stripe at waterline (iy = 0)
    p.push(box(-hw, 0, zs, hw * 2, 1, zl, C.waterlineRed));
    // Lower & upper steel hull sides (iy = 1..6)
    p.push(box(-hw, 1, zs, hw * 2, 6, zl, C.hullBase));
  }

  // Hangar bay gallery deck & recessed dark hangar openings on starboard/stern
  p.push(box(-14, 6, -42, 28, 2, 114, C.hullDark));
  p.push(box(-6, 2, 76, 12, 3, 1, C.bridgeGlass)); // stern boat bay opening

  // 2. Overhanging Flight Deck Sponsons & Main Flight Deck (iy = 7..8 => top at 18 m)
  // Bow ski-jump section (iz = -77..-46, width 22 voxels = 44 m)
  p.push(box(-12, 7, -77, 22, 1, 31, C.hullLight));

  // Broad mid & aft angled flight deck (iz = -46..+76, port overhang to -20, starboard to +18 => 76 m beam!)
  p.push(box(-16, 7, -46, 34, 1, 14, C.hullLight)); // angled deck lead-in flare
  p.push(box(-20, 7, -32, 38, 1, 86, C.hullLight)); // full 76 m beam mid-deck
  p.push(box(-18, 7, 54, 35, 1, 23, C.hullLight)); // aft stern deck

  // Dark non-skid asphalt flight deck surface (iy = 8)
  p.push(box(-16, 8, -46, 34, 1, 14, C.deckAsphalt));
  p.push(box(-20, 8, -32, 38, 1, 86, C.deckAsphalt));
  p.push(box(-18, 8, 54, 35, 1, 23, C.deckAsphalt));

  // 3. Upward-Curving STOBAR Ski-Jump Bow Ramp (iz = -77..-46, rises iy = 9 -> 12 => 18 m to 26 m!)
  // Side support cheeks under the curved ramp
  p.push(box(-11, 7, -77, 20, 2, 31, C.hullBase));
  p.push(box(-10, 9, -77, 18, 1, 22, C.hullBase));
  p.push(box(-10, 10, -77, 18, 1, 14, C.hullBase));
  p.push(box(-10, 11, -77, 18, 1, 7, C.hullBase));

  // Stepped curved ski-jump ramp asphalt surface
  p.push(box(-12, 8, -54, 22, 1, 8, C.deckAsphalt));
  p.push(box(-11, 9, -62, 20, 1, 8, C.deckAsphalt));
  p.push(box(-11, 10, -69, 20, 1, 7, C.deckAsphalt));
  p.push(box(-10, 11, -74, 18, 1, 5, C.deckAsphalt));
  p.push(box(-10, 12, -77, 18, 1, 3, C.deckAsphalt));

  // Yellow ski-jump takeoff guide centerline & white ramp edge lines (as in aircraft-carrier.jpg!)
  p.push(box(-3, 8, -54, 1, 1, 8, C.lineYellow));
  p.push(box(-3, 9, -62, 1, 1, 8, C.lineYellow));
  p.push(box(-3, 10, -69, 1, 1, 7, C.lineYellow));
  p.push(box(-3, 11, -74, 1, 1, 5, C.lineYellow));
  p.push(box(-3, 12, -77, 1, 1, 3, C.lineYellow));
  // Ski-jump white outer edge stripes
  p.push(box(-10, 12, -77, 1, 1, 3, C.lineWhite));
  p.push(box(7, 12, -77, 1, 1, 3, C.lineWhite));

  // 4. Flight Deck Runway Markings (angled landing strip + takeoff guide + arresting wires)
  // Main takeoff lane yellow guide line extending back from ski-jump to iz = +48
  p.push(box(-3, 8, -46, 1, 1, 94, C.lineYellow));

  // Angled landing strip double white boundary lines (canting slightly port-forward from stern)
  for (let s = 0; s < 10; s++) {
    const zs = 67 - s * 10;
    const xOff = -Math.floor(s * 0.7);
    p.push(box(-11 + xOff, 8, zs, 1, 1, 10, C.lineWhite)); // port edge line
    p.push(box(2 + xOff, 8, zs, 1, 1, 10, C.lineWhite)); // starboard edge line
    if (s % 2 === 0) {
      p.push(box(-5 + xOff, 8, zs + 2, 1, 1, 6, C.lineWhite)); // dashed centerline
    }
  }

  // Red/yellow foul line along starboard parking apron (separates parked jets from active runway)
  p.push(box(6, 8, -28, 1, 1, 96, C.lineRed));
  // Three dark arresting wire strips across aft landing zone (iz = +42, +50, +58)
  p.push(box(-12, 8, 42, 14, 1, 1, C.deckDark));
  p.push(box(-12, 8, 50, 14, 1, 1, C.deckDark));
  p.push(box(-12, 8, 58, 14, 1, 1, C.deckDark));

  // Starboard aft aircraft elevator cutout recess (fore/aft of island, iz = +20..+32)
  p.push(box(12, 8, 20, 6, 1, 12, C.deckDark));

  // 5. Starboard Island Superstructure (ix = +11..+18, iz = -16..+16, iy = 9..26)
  // Lower island hull & hangar control decks
  p.push(box(11, 9, -16, 7, 5, 32, C.islandLight));
  // Red hull pennant stripe along island base (matching INS Vikrant R11 in aircraft-carrier.jpg)
  p.push(box(11, 9, -6, 1, 1, 10, C.pennantRed));

  // Navigation bridge & Pri-Fly (air control) overhang with wraparound dark glass
  p.push(box(10, 14, -14, 8, 4, 24, C.islandLight));
  p.push(box(10, 15, -14, 8, 2, 4, C.bridgeGlass)); // forward bridge windows
  p.push(box(10, 15, -10, 1, 2, 16, C.bridgeGlass)); // flight-deck Pri-Fly windows

  // Upper superstructure & black-capped exhaust funnel/smokestack (iz = -2..+10)
  p.push(box(12, 18, -10, 5, 4, 20, C.islandMid));
  p.push(box(12, 22, 0, 5, 3, 9, C.funnelBlack)); // iconic dark funnel stack

  // White SATCOM radome spheres on island terraces (as in aircraft-carrier3.jpg)
  p.push(box(11, 18, -12, 2, 2, 2, C.radomeWhite));
  p.push(box(14, 18, -12, 2, 2, 2, C.radomeWhite));
  p.push(box(12, 18, 11, 2, 2, 2, C.radomeWhite));

  // Forward main radar tower mast (ix = +13..+16, iz = -10..-6, rising to iy = 28)
  p.push(box(13, 22, -10, 3, 6, 4, C.islandLight));
  // Yardarm signal crossbars
  p.push(box(10, 25, -8, 9, 1, 1, C.metalDark));

  // 6. Separate Aft Lattice Radar Mast behind the island (iz = +34..+38, as in aircraft-carrier.jpg!)
  p.push(box(13, 9, 34, 4, 10, 4, C.islandMid));
  p.push(box(14, 19, 35, 2, 5, 2, C.islandLight));
  p.push(box(12, 21, 36, 6, 1, 1, C.metalDark));

  return p;
}

/** Main island top rotating 3D air-search radar bar array. */
function createSearchRadarPrimitives(): VoxelPrimitive[] {
  const C = CARRIER_PALETTE;
  return [
    box(-1, 0, -1, 2, 2, 2, C.metalDark),
    box(-4, 2, -1, 8, 2, 2, C.islandLight),
    box(-4, 2, -2, 8, 2, 1, C.radarFace),
  ];
}

/** Aft mast rotating navigation / approach radar array. */
function createAftRadarPrimitives(): VoxelPrimitive[] {
  const C = CARRIER_PALETTE;
  return [
    box(-1, 0, -1, 2, 1, 2, C.metalDark),
    box(-3, 1, -1, 6, 1, 2, C.radomeWhite),
  ];
}

/** Starboard aircraft deck elevator platform (moves between hangar and flight deck). */
function createElevatorPrimitives(): VoxelPrimitive[] {
  const C = CARRIER_PALETTE;
  return [
    box(-3, 0, -6, 6, 1, 12, C.deckAsphalt),
    box(-3, 0, -6, 6, 1, 1, C.lineYellow),
    box(-3, 0, 5, 6, 1, 1, C.lineYellow),
  ];
}

/** Jet Blast Deflector (JBD) behind ski-jump takeoff launch spot. */
function createBlastDeflectorPrimitives(): VoxelPrimitive[] {
  const C = CARRIER_PALETTE;
  return [
    box(-4, 0, 0, 8, 1, 4, C.metalDark),
    box(-4, 0, 3, 8, 1, 1, C.lineYellow),
  ];
}

export interface CarrierState {
  radarDeg: number; // 0..360 deg spinning radars
  elevator: number; // 0 = hangar level, 1 = flight deck level
  blastDeflector: number; // 0 = flush, 1 = raised for Rafale takeoff
  showDeckRafale: number; // 0 = empty deck, 1 = show scale-2.6 Rafale at takeoff spot
}

export interface CarrierModelRig extends S400ModelRig {
  readonly state: CarrierState;
  readonly searchRadar: THREE.Object3D;
  readonly aftRadar: THREE.Object3D;
  setCarrierState(partial: Partial<CarrierState>): void;
}

/**
 * Build the full-detail 308 m STOBAR Aircraft Carrier rig.
 * Waterline sits at Y = 0, Bow faces -Z, Island on Starboard (+X).
 */
export function buildAircraftCarrierModel(castShadow = true): CarrierModelRig {
  const mat = getSharedS400Material();
  const root = new THREE.Group();
  root.name = 'aircraft-carrier';

  // 1. Hull, ski-jump flight deck & island
  const hull = new THREE.Mesh(
    getCachedVoxelGeometry('carrier-hull', createCarrierHullPrimitives, CARRIER_VOXEL),
    mat,
  );
  hull.name = 'hull';
  hull.castShadow = castShadow;
  hull.receiveShadow = castShadow;
  root.add(hull);

  // 2. Rotating main island 3D search radar
  const searchRadar = new THREE.Group();
  searchRadar.name = 'searchRadar';
  searchRadar.position.set(14.5 * CARRIER_VOXEL, 28 * CARRIER_VOXEL, -8 * CARRIER_VOXEL);
  searchRadar.add(
    new THREE.Mesh(
      getCachedVoxelGeometry('carrier-search-radar', createSearchRadarPrimitives, CARRIER_VOXEL),
      mat,
    ),
  );
  root.add(searchRadar);

  // 3. Rotating aft mast radar
  const aftRadar = new THREE.Group();
  aftRadar.name = 'aftRadar';
  aftRadar.position.set(15 * CARRIER_VOXEL, 24 * CARRIER_VOXEL, 36 * CARRIER_VOXEL);
  aftRadar.add(
    new THREE.Mesh(
      getCachedVoxelGeometry('carrier-aft-radar', createAftRadarPrimitives, CARRIER_VOXEL),
      mat,
    ),
  );
  root.add(aftRadar);

  // 4. Movable starboard aircraft elevator
  const elevator = new THREE.Group();
  elevator.name = 'elevator';
  elevator.position.set(15 * CARRIER_VOXEL, 8 * CARRIER_VOXEL, 26 * CARRIER_VOXEL);
  elevator.add(
    new THREE.Mesh(
      getCachedVoxelGeometry('carrier-elevator', createElevatorPrimitives, CARRIER_VOXEL),
      mat,
    ),
  );
  root.add(elevator);

  // 5. Movable Jet Blast Deflector (JBD) behind ski-jump takeoff spot
  const blastDeflector = new THREE.Group();
  blastDeflector.name = 'blastDeflector';
  blastDeflector.position.set(-3 * CARRIER_VOXEL, 9 * CARRIER_VOXEL, 20 * CARRIER_VOXEL);
  blastDeflector.add(
    new THREE.Mesh(
      getCachedVoxelGeometry('carrier-jbd', createBlastDeflectorPrimitives, CARRIER_VOXEL),
      mat,
    ),
  );
  root.add(blastDeflector);

  // 6. Optional in-game-scale Rafale C (scale 2.6) parked on the takeoff spot for scale preview!
  const deckRafaleGroup = new THREE.Group();
  deckRafaleGroup.name = 'deckRafale';
  const rafaleRig = buildRafaleModel(false);
  rafaleRig.setFlightState({ gear: 1, throttle: 0.7 });
  rafaleRig.root.scale.setScalar(CARRIER_DECK_METRICS.rafaleGameScale);
  // Tires rest cleanly on flight deck Y = 18 m (Rafale local gear bottom is at -1.8 m * 2.6 = -4.68 m)
  deckRafaleGroup.position.set(
    CARRIER_DECK_METRICS.launchLaneX,
    CARRIER_DECK_METRICS.deckHeightY + 4.68,
    4,
  );
  deckRafaleGroup.add(rafaleRig.root);
  root.add(deckRafaleGroup);

  // Count carrier-only triangles (excluding the optional preview Rafale)
  deckRafaleGroup.visible = false;
  const carrierOnlyTris = countTriangles(hull) +
    countTriangles(searchRadar) +
    countTriangles(aftRadar) +
    countTriangles(elevator) +
    countTriangles(blastDeflector);

  const state: CarrierState = {
    radarDeg: 25,
    elevator: 1,
    blastDeflector: 1,
    showDeckRafale: 1, // Visible in viewer by default so you can verify Rafale-to-deck scale!
  };

  function applyState(): void {
    const rad = THREE.MathUtils.degToRad(state.radarDeg);
    searchRadar.rotation.y = rad;
    aftRadar.rotation.y = -rad * 1.5;

    const elev = THREE.MathUtils.clamp(state.elevator, 0, 1);
    elevator.position.y = (5 + elev * 3) * CARRIER_VOXEL;

    const jbd = THREE.MathUtils.clamp(state.blastDeflector, 0, 1);
    blastDeflector.rotation.x = jbd * THREE.MathUtils.degToRad(52);

    deckRafaleGroup.visible = state.showDeckRafale >= 0.5;
  }

  applyState();

  function setCarrierState(partial: Partial<CarrierState>): void {
    Object.assign(state, partial);
    applyState();
  }

  const controls: MovingPartControl[] = [
    {
      name: 'radarDeg',
      label: 'Radar Spin Angle',
      object: searchRadar,
      property: 'rotationY',
      min: 0,
      max: 360,
      step: 5,
      defaultValue: state.radarDeg,
      unit: '°',
      apply(deg: number) {
        setCarrierState({ radarDeg: deg });
      },
    },
    {
      name: 'elevator',
      label: 'Aircraft Elevator (0=Hangar, 1=Deck)',
      object: elevator,
      property: 'positionY',
      min: 0,
      max: 1,
      step: 0.05,
      defaultValue: state.elevator,
      unit: '',
      apply(v: number) {
        setCarrierState({ elevator: v });
      },
    },
    {
      name: 'blastDeflector',
      label: 'Jet Blast Deflector (0=Down, 1=Up)',
      object: blastDeflector,
      property: 'rotationX',
      min: 0,
      max: 1,
      step: 0.05,
      defaultValue: state.blastDeflector,
      unit: '',
      apply(v: number) {
        setCarrierState({ blastDeflector: v });
      },
    },
    {
      name: 'showDeckRafale',
      label: 'Preview Rafale on Deck (0=Hide, 1=Show)',
      object: deckRafaleGroup,
      property: 'positionY',
      min: 0,
      max: 1,
      step: 1,
      defaultValue: state.showDeckRafale,
      unit: '',
      apply(v: number) {
        setCarrierState({ showDeckRafale: v });
      },
    },
  ];

  return {
    id: 'carrier',
    name: 'Aircraft Carrier — STOBAR (308 m Deck)',
    root,
    parts: {
      hull,
      searchRadar,
      aftRadar,
      elevator,
      blastDeflector,
      deckRafale: deckRafaleGroup,
    },
    controls,
    triangleCount: carrierOnlyTris,
    state,
    searchRadar,
    aftRadar,
    setCarrierState,
  };
}
