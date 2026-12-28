import * as THREE from 'three';
import { box, countTriangles, type VoxelPrimitive } from '../s400/voxelEngine';
import {
  NAVAL_ROLE as R,
  buildDestroyerControls,
  createLaunchPoint,
  getCachedNavalGeometry,
  getNavalSchemeMaterials,
  type DestroyerModelRig,
  type DestroyerState,
  type LowerHullColorId,
  type NavalSchemeId,
} from './navalMaterial';

/**
 * Large Stealth Destroyer — Zumwalt-class (DDG-1000) inspired.
 *
 * Proportions (1 voxel = 1.0 m, waterline Y = 0, amidships Z = 0, Bow = -Z):
 *   - Length: 186 m (iz = -93..+92)
 *   - Beam:    24 m (ix = -12..+11, tumblehome inward-sloping sides!)
 *   - Height:  32 m (monolithic faceted pyramid superstructure)
 *
 * Distinct top-down silhouette:
 *   - Razor-sharp wave-piercing bow & tumblehome stealth hull
 *   - ONE giant monolithic faceted deckhouse amidships
 *   - TWO angular stealth forward gun turrets in tandem
 *   - Peripheral VLS missile cells along deck edges + wide clean aft helipad
 */

const V = 1.0;

function createZumwaltHullPrimitives(): VoxelPrimitive[] {
  const p: VoxelPrimitive[] = [];

  // 1. Wave-piercing tumblehome hull (widest at waterline iy = 0..2, sloping INWARD at iy = 3..7!)
  const hullPlan: readonly [number, number, number][] = [
    // [zStart, zLen, waterlineHalfWidth]
    [-93, 10, 2],
    [-83, 12, 4],
    [-71, 14, 6],
    [-57, 16, 9],
    [-41, 16, 11],
    [-25, 68, 12], // 24 m max beam amidships
    [43, 24, 11],
    [67, 16, 10],
    [83, 10, 9], // angular stealth transom stern
  ];

  for (const [zs, zl, hw] of hullPlan) {
    // Lower waterline boot stripe (red or black)
    p.push(box(-hw, 0, zs, hw * 2, 2, zl, R.LOWER_HULL));
    // Lower hull tumblehome tier (iy = 2..4)
    const hwMid = Math.max(1, hw - 1);
    p.push(box(-hwMid, 2, zs, hwMid * 2, 3, zl, R.HULL));
    // Upper inward-sloped stealth hull tier (iy = 5..7)
    const hwTop = Math.max(1, hw - 2);
    p.push(box(-hwTop, 5, zs, hwTop * 2, 3, zl, R.HULL));
    // Dark weather deck surface (iy = 8)
    p.push(box(-hwTop, 8, zs, hwTop * 2, 1, zl, R.DECK));
  }

  // 2. ONE giant monolithic faceted stealth superstructure (iz = -34..+36, tapering sharply upward!)
  // Base deckhouse tier (iy = 9..13)
  p.push(box(-9, 9, -34, 18, 5, 70, R.SUPER));
  // Bridge & sloped SPY radar tier (iy = 14..18)
  p.push(box(-8, 14, -29, 16, 5, 58, R.SUPER));
  // Recessed wraparound stealth bridge windows
  p.push(box(-6, 16, -29, 12, 2, 1, R.GLASS));
  p.push(box(-8, 16, -28, 1, 2, 6, R.GLASS));
  p.push(box(7, 16, -28, 1, 2, 6, R.GLASS));
  // Flush flat stealth phased-array radar faces on forward & aft superstructure facets
  p.push(box(-6, 19, -24, 12, 4, 1, R.RADAR_FACE));
  p.push(box(-7, 19, -20, 1, 4, 8, R.RADAR_FACE));
  p.push(box(6, 19, -20, 1, 4, 8, R.RADAR_FACE));
  // Upper pyramid stealth masthouse (iy = 19..24)
  p.push(box(-6, 19, -23, 12, 6, 44, R.SUPER));
  // Top integrated stealth mast cap (iy = 25..30)
  p.push(box(-4, 25, -16, 8, 5, 26, R.SUPER));
  p.push(box(-2, 30, -10, 4, 2, 14, R.DARK_METAL));

  // Flush dark exhaust louver vents integrated into upper deckhouse (no external funnels!)
  p.push(box(-5, 24, 6, 10, 1, 8, R.DARK_METAL));

  // Rear recessed helicopter hangar bay door on aft face of monolithic deckhouse
  p.push(box(-5, 9, 36, 10, 6, 1, R.DARK_METAL));

  // 3. Peripheral VLS missile cell bays (port & starboard flush deck recesses)
  p.push(box(-9, 8, -42, 3, 1, 22, R.DARK_METAL));
  p.push(box(6, 8, -42, 3, 1, 22, R.DARK_METAL));

  // 4. Wide stealth aft helipad & crisp deck markings (iz = +44..+86)
  p.push(box(-7, 8, 48, 14, 1, 1, R.MARKING_WHITE));
  p.push(box(-7, 8, 84, 14, 1, 1, R.MARKING_WHITE));
  p.push(box(-7, 8, 48, 1, 1, 37, R.MARKING_WHITE));
  p.push(box(6, 8, 48, 1, 1, 37, R.MARKING_WHITE));
  // Landing "H" in yellow
  p.push(box(-3, 8, 62, 1, 1, 9, R.MARKING_YELLOW));
  p.push(box(2, 8, 62, 1, 1, 9, R.MARKING_YELLOW));
  p.push(box(-2, 8, 66, 4, 1, 1, R.MARKING_YELLOW));

  return p;
}

/** Angular stealth 155 mm AGS gun turret with shrouded barrel. */
function createStealthGunPrimitives(): VoxelPrimitive[] {
  return [
    box(-3, 0, -4, 6, 3, 9, R.SUPER),
    box(-2, 3, -3, 4, 2, 7, R.SUPER),
    box(-1, 2, -11, 2, 1, 8, R.DARK_METAL), // stealth shrouded barrel
  ];
}

/** Low-profile rotating navigation/X-band radar bar atop integrated mast. */
function createStealthRadarPrimitives(): VoxelPrimitive[] {
  return [
    box(-1, 0, -1, 2, 2, 2, R.DARK_METAL),
    box(-4, 2, -1, 8, 1, 2, R.RADAR_FACE),
  ];
}

/** Close-in 30 mm stealth autocannon mount (mounted aft atop hangar roof). */
function createStealthCiwsPrimitives(): VoxelPrimitive[] {
  return [
    box(-2, 0, -2, 4, 2, 4, R.SUPER),
    box(-1, 1, -6, 2, 1, 4, R.DARK_METAL),
  ];
}

/** Peripheral VLS missile cell hatch cover (pivots outward). */
function createVlsHatchPrimitives(side: 'left' | 'right'): VoxelPrimitive[] {
  const minX = side === 'right' ? -3 : 0;
  return [box(minX, 0, -10, 3, 1, 20, R.HULL)];
}

export function buildLargeDestroyerModel(
  scheme: NavalSchemeId = 'dark-stealth',
  lowerHull: LowerHullColorId = 'black',
  castShadow = true,
): DestroyerModelRig {
  const mats = getNavalSchemeMaterials(scheme, lowerHull);
  const root = new THREE.Group();
  root.name = 'destroyer-large-zumwalt';

  const meshes: THREE.Mesh[] = [];
  const makeMesh = (geom: THREE.BufferGeometry, name: string): THREE.Mesh => {
    const m = new THREE.Mesh(geom, mats);
    m.name = name;
    m.castShadow = castShadow;
    m.receiveShadow = castShadow;
    meshes.push(m);
    return m;
  };

  // 1. Hull & monolithic superstructure
  const hull = makeMesh(getCachedNavalGeometry('ddg-large-hull', createZumwaltHullPrimitives, V), 'hull');
  root.add(hull);

  // 2. Two tandem stealth forward gun turrets
  const gunGeom = getCachedNavalGeometry('ddg-large-gun', createStealthGunPrimitives, V);
  const gunFwd1 = new THREE.Group();
  gunFwd1.name = 'gunFwd1';
  gunFwd1.position.set(0, 9 * V, -62 * V);
  gunFwd1.add(makeMesh(gunGeom, 'gunFwd1Mesh'));

  const gunFwd2 = new THREE.Group();
  gunFwd2.name = 'gunFwd2';
  gunFwd2.position.set(0, 9 * V, -46 * V);
  gunFwd2.add(makeMesh(gunGeom, 'gunFwd2Mesh'));
  root.add(gunFwd1, gunFwd2);

  // 3. Rotating masthead radar
  const searchRadar = new THREE.Group();
  searchRadar.name = 'searchRadar';
  searchRadar.position.set(0, 32 * V, -3 * V);
  searchRadar.add(makeMesh(getCachedNavalGeometry('ddg-large-radar', createStealthRadarPrimitives, V), 'radarMesh'));
  root.add(searchRadar);

  // 4. Twin aft close-in gun mounts (port & starboard on hangar roof)
  const ciwsGeom = getCachedNavalGeometry('ddg-large-ciws', createStealthCiwsPrimitives, V);
  const ciwsPort = new THREE.Group();
  ciwsPort.name = 'ciwsPort';
  ciwsPort.position.set(-5 * V, 19 * V, 26 * V);
  ciwsPort.add(makeMesh(ciwsGeom, 'ciwsPortMesh'));

  const ciwsStbd = new THREE.Group();
  ciwsStbd.name = 'ciwsStbd';
  ciwsStbd.position.set(5 * V, 19 * V, 26 * V);
  ciwsStbd.add(makeMesh(ciwsGeom, 'ciwsStbdMesh'));
  root.add(ciwsPort, ciwsStbd);

  // 5. Peripheral VLS missile cell hatches (port & starboard)
  const vlsHatchLeft = new THREE.Group();
  vlsHatchLeft.name = 'vlsHatchLeft';
  vlsHatchLeft.position.set(-9 * V, 9 * V, -31 * V);
  vlsHatchLeft.add(
    makeMesh(getCachedNavalGeometry('ddg-large-vls-l', () => createVlsHatchPrimitives('left'), V), 'vlsLMesh'),
  );

  const vlsHatchRight = new THREE.Group();
  vlsHatchRight.name = 'vlsHatchRight';
  vlsHatchRight.position.set(9 * V, 9 * V, -31 * V);
  vlsHatchRight.add(
    makeMesh(getCachedNavalGeometry('ddg-large-vls-r', () => createVlsHatchPrimitives('right'), V), 'vlsRMesh'),
  );
  root.add(vlsHatchLeft, vlsHatchRight);

  // 6. Named missile launch points (peripheral Mk 57 VLS banks)
  const vlsPort = createLaunchPoint('vlsPort', -7.5 * V, 9.5 * V, -31 * V);
  const vlsStbd = createLaunchPoint('vlsStbd', 7.5 * V, 9.5 * V, -31 * V);
  root.add(vlsPort, vlsStbd);

  const state: DestroyerState = {
    scheme,
    lowerHull,
    turretYawDeg: 0,
    radarDeg: 20,
    ciwsYawDeg: 0,
    vlsOpen: 0,
  };

  function setColorScheme(nextScheme: NavalSchemeId, nextLower?: LowerHullColorId): void {
    state.scheme = nextScheme;
    if (nextLower) state.lowerHull = nextLower;
    const nextMats = getNavalSchemeMaterials(state.scheme, state.lowerHull);
    for (const m of meshes) m.material = nextMats;
  }

  function applyState(): void {
    const tRad = THREE.MathUtils.degToRad(state.turretYawDeg);
    gunFwd1.rotation.y = tRad;
    gunFwd2.rotation.y = tRad;

    searchRadar.rotation.y = THREE.MathUtils.degToRad(state.radarDeg);

    const cRad = THREE.MathUtils.degToRad(state.ciwsYawDeg);
    ciwsPort.rotation.y = cRad;
    ciwsStbd.rotation.y = cRad;

    const openRad = THREE.MathUtils.clamp(state.vlsOpen, 0, 1) * THREE.MathUtils.degToRad(82);
    vlsHatchLeft.rotation.z = openRad;
    vlsHatchRight.rotation.z = -openRad;
  }

  applyState();

  function setDestroyerState(partial: Partial<DestroyerState>): void {
    Object.assign(state, partial);
    if (partial.scheme !== undefined || partial.lowerHull !== undefined) {
      setColorScheme(state.scheme, state.lowerHull);
    }
    applyState();
  }

  return {
    id: 'destroyer-large',
    name: 'Destroyer — Large Stealth (Zumwalt ~186 m)',
    root,
    parts: {
      hull,
      gunFwd1,
      gunFwd2,
      searchRadar,
      ciwsPort,
      ciwsStbd,
      vlsHatchLeft,
      vlsHatchRight,
    },
    launchPoints: { vlsPort, vlsStbd },
    controls: buildDestroyerControls(
      { turret: gunFwd1, radar: searchRadar, ciws: ciwsPort, vls: vlsHatchLeft },
      state,
      setDestroyerState,
    ),
    triangleCount: countTriangles(root),
    state,
    setColorScheme,
    setDestroyerState,
  };
}

/** Low-detail LOD Large Stealth Destroyer (< 500 triangles, shares naval colour schemes). */
export function buildLargeDestroyerLowModel(
  scheme: NavalSchemeId = 'dark-stealth',
  lowerHull: LowerHullColorId = 'black',
): DestroyerModelRig {
  const VLOW = 2.0;
  const mats = getNavalSchemeMaterials(scheme, lowerHull);
  const root = new THREE.Group();
  root.name = 'destroyer-large-zumwalt-low';

  const geom = getCachedNavalGeometry(
    'ddg-large-low',
    () => [
      box(-5, 0, -40, 10, 1, 84, R.LOWER_HULL),
      box(-5, 1, -40, 10, 3, 84, R.HULL),
      box(-2, 0, -46, 4, 4, 6, R.HULL),
      box(-5, 4, -40, 10, 1, 84, R.DECK),
      // Monolithic faceted pyramid superstructure
      box(-4, 5, -17, 8, 5, 34, R.SUPER),
      box(-3, 10, -11, 6, 4, 22, R.SUPER),
      box(-2, 14, -6, 4, 2, 10, R.DARK_METAL),
      // Two forward stealth guns
      box(-1, 5, -32, 2, 2, 4, R.SUPER),
      box(-1, 5, -24, 2, 2, 4, R.SUPER),
    ],
    VLOW,
  );
  const hull = new THREE.Mesh(geom, mats);
  hull.name = 'hull';
  root.add(hull);

  const vlsPort = createLaunchPoint('vlsPort', -7.5, 9.5, -31);
  const vlsStbd = createLaunchPoint('vlsStbd', 7.5, 9.5, -31);
  root.add(vlsPort, vlsStbd);

  const state: DestroyerState = {
    scheme,
    lowerHull,
    turretYawDeg: 0,
    radarDeg: 0,
    ciwsYawDeg: 0,
    vlsOpen: 0,
  };

  const setColorScheme = (nextScheme: NavalSchemeId, nextLower?: LowerHullColorId): void => {
    state.scheme = nextScheme;
    if (nextLower) state.lowerHull = nextLower;
    hull.material = getNavalSchemeMaterials(state.scheme, state.lowerHull);
  };

  return {
    id: 'destroyer-large-low',
    name: 'Destroyer — Large Stealth (Low-Detail LOD)',
    root,
    parts: { hull },
    launchPoints: { vlsPort, vlsStbd },
    controls: [],
    triangleCount: countTriangles(root),
    state,
    setColorScheme,
    setDestroyerState(partial) {
      Object.assign(state, partial);
      if (partial.scheme !== undefined || partial.lowerHull !== undefined) {
        setColorScheme(state.scheme, state.lowerHull);
      }
    },
  };
}
