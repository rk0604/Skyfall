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
 * Small Escort Destroyer — Japanese Hatsuyuki-class (DD-122) inspired.
 *
 * Proportions (1 voxel = 1.0 m, waterline Y = 0, amidships Z = 0, Bow = -Z):
 *   - Length: 130 m (iz = -65..+64)
 *   - Beam:    14 m (ix = -7..+6)
 *   - Height:  28 m (to top of tall lattice mast)
 *
 * Distinct top-down silhouette:
 *   - Slim, narrow classic destroyer hull (14 m beam vs 20 m Burke & 24 m Zumwalt)
 *   - Single forward 76 mm gun + forward ASROC box launcher
 *   - Stepped bridge, tall lattice mast, ONE central funnel
 *   - Amidships angled Harpoon anti-ship box launchers + blocky helicopter hangar + stern pad
 */

const V = 1.0;

function createHatsuyukiHullPrimitives(): VoxelPrimitive[] {
  const p: VoxelPrimitive[] = [];

  // 1. Slim classic destroyer hull (iz = -65..+64 => 130 m, max beam 14 m)
  const hullPlan: readonly [number, number, number][] = [
    [-65, 8, 2],
    [-57, 10, 3],
    [-47, 12, 5],
    [-35, 12, 6],
    [-23, 66, 7], // slim 14 m beam amidships
    [43, 14, 6],
    [57, 8, 5], // compact stern
  ];

  for (const [zs, zl, hw] of hullPlan) {
    p.push(box(-hw, 0, zs, hw * 2, 2, zl, R.LOWER_HULL));
    p.push(box(-hw, 2, zs, hw * 2, 4, zl, R.HULL));
    p.push(box(-hw, 6, zs, hw * 2, 1, zl, R.DECK));
  }

  // 2. Stepped forward bridge deckhouse (iz = -26..-8)
  p.push(box(-5, 7, -26, 10, 6, 18, R.SUPER));
  p.push(box(-4, 13, -24, 8, 3, 12, R.SUPER));
  // Wraparound bridge windows
  p.push(box(-4, 14, -24, 8, 1, 1, R.GLASS));
  p.push(box(-4, 14, -23, 1, 1, 4, R.GLASS));
  p.push(box(3, 14, -23, 1, 1, 4, R.GLASS));

  // 3. Tall lattice mast behind bridge (iz = -12..-6, rising to iy = 26)
  p.push(box(-2, 16, -12, 4, 5, 4, R.SUPER));
  p.push(box(-1, 21, -11, 2, 5, 2, R.SUPER));
  p.push(box(-5, 22, -10, 10, 1, 1, R.DARK_METAL)); // cross yardarm

  // 4. ONE central smokestack funnel (iz = -4..+6)
  p.push(box(-5, 7, -8, 10, 4, 22, R.SUPER));
  p.push(box(-3, 11, -3, 6, 7, 8, R.SUPER));
  p.push(box(-3, 18, -2, 6, 2, 7, R.DARK_METAL)); // black funnel cap

  // Amidships angled Harpoon anti-ship quad box launchers (port & starboard, iz = +6..+12)
  p.push(box(-6, 11, 6, 3, 2, 6, R.DARK_METAL));
  p.push(box(3, 11, 6, 3, 2, 6, R.DARK_METAL));

  // 5. Boxy helicopter hangar deckhouse (iz = +14..+36)
  p.push(box(-5, 7, 14, 10, 6, 22, R.SUPER));
  p.push(box(-3, 7, 36, 6, 5, 1, R.DARK_METAL)); // hangar bay door

  // 6. Compact rear helipad with crisp markings (iz = +38..+56)
  p.push(box(-4, 6, 40, 8, 1, 1, R.MARKING_WHITE));
  p.push(box(-4, 6, 54, 8, 1, 1, R.MARKING_WHITE));
  p.push(box(-4, 6, 40, 1, 1, 15, R.MARKING_WHITE));
  p.push(box(3, 6, 40, 1, 1, 15, R.MARKING_WHITE));
  p.push(box(-1, 6, 45, 2, 1, 5, R.MARKING_YELLOW));

  return p;
}

/** Compact forward 76 mm OTO Melara gun turret. */
function createSmallGunPrimitives(): VoxelPrimitive[] {
  return [
    box(-2, 0, -2, 4, 2, 5, R.SUPER),
    box(0, 1, -8, 1, 1, 6, R.DARK_METAL),
  ];
}

/** Rotating air-search radar bar atop tall lattice mast. */
function createSmallRadarPrimitives(): VoxelPrimitive[] {
  return [
    box(-1, 0, -1, 2, 1, 2, R.DARK_METAL),
    box(-4, 1, -1, 8, 1, 2, R.RADAR_FACE),
  ];
}

/** Phalanx CIWS close-in weapon mount. */
function createSmallCiwsPrimitives(): VoxelPrimitive[] {
  return [
    box(-1, 0, -1, 2, 2, 2, R.DARK_METAL),
    box(-1, 2, -1, 2, 2, 2, R.MARKING_WHITE),
    box(0, 1, -3, 1, 1, 2, R.DARK_METAL),
  ];
}

/** Box missile launcher (ASROC forward / Sea Sparrow aft) that elevates when firing. */
function createBoxLauncherPrimitives(): VoxelPrimitive[] {
  return [
    box(-2, 0, -3, 4, 3, 6, R.SUPER),
    box(-2, 0, -3, 4, 3, 1, R.DARK_METAL), // front launch cell doors
  ];
}

export function buildSmallDestroyerModel(
  scheme: NavalSchemeId = 'light-grey',
  lowerHull: LowerHullColorId = 'red',
  castShadow = true,
): DestroyerModelRig {
  const mats = getNavalSchemeMaterials(scheme, lowerHull);
  const root = new THREE.Group();
  root.name = 'destroyer-small-hatsuyuki';

  const meshes: THREE.Mesh[] = [];
  const makeMesh = (geom: THREE.BufferGeometry, name: string): THREE.Mesh => {
    const m = new THREE.Mesh(geom, mats);
    m.name = name;
    m.castShadow = castShadow;
    m.receiveShadow = castShadow;
    meshes.push(m);
    return m;
  };

  const hull = makeMesh(getCachedNavalGeometry('ddg-small-hull', createHatsuyukiHullPrimitives, V), 'hull');
  root.add(hull);

  // Forward 76 mm gun turret
  const gunFwd = new THREE.Group();
  gunFwd.name = 'gunFwd';
  gunFwd.position.set(0, 7 * V, -48 * V);
  gunFwd.add(makeMesh(getCachedNavalGeometry('ddg-small-gun', createSmallGunPrimitives, V), 'gunFwdMesh'));
  root.add(gunFwd);

  // Rotating masthead radar
  const searchRadar = new THREE.Group();
  searchRadar.name = 'searchRadar';
  searchRadar.position.set(0, 26 * V, -10 * V);
  searchRadar.add(makeMesh(getCachedNavalGeometry('ddg-small-radar', createSmallRadarPrimitives, V), 'radarMesh'));
  root.add(searchRadar);

  // Twin CIWS close-in guns flanking the bridge wings
  const ciwsGeom = getCachedNavalGeometry('ddg-small-ciws', createSmallCiwsPrimitives, V);
  const ciwsPort = new THREE.Group();
  ciwsPort.name = 'ciwsPort';
  ciwsPort.position.set(-5 * V, 13 * V, -16 * V);
  ciwsPort.add(makeMesh(ciwsGeom, 'ciwsPortMesh'));

  const ciwsStbd = new THREE.Group();
  ciwsStbd.name = 'ciwsStbd';
  ciwsStbd.position.set(5 * V, 13 * V, -16 * V);
  ciwsStbd.add(makeMesh(ciwsGeom, 'ciwsStbdMesh'));
  root.add(ciwsPort, ciwsStbd);

  // Elevating box missile launchers (ASROC forward + Sea Sparrow stern)
  const boxGeom = getCachedNavalGeometry('ddg-small-box-launcher', createBoxLauncherPrimitives, V);
  const boxLauncherFwd = new THREE.Group();
  boxLauncherFwd.name = 'boxLauncherFwd';
  boxLauncherFwd.position.set(0, 7 * V, -34 * V);
  boxLauncherFwd.add(makeMesh(boxGeom, 'asrocMesh'));

  const boxLauncherAft = new THREE.Group();
  boxLauncherAft.name = 'boxLauncherAft';
  boxLauncherAft.position.set(0, 7 * V, 59 * V);
  boxLauncherAft.rotation.y = Math.PI; // faces aft
  boxLauncherAft.add(makeMesh(boxGeom, 'seaSparrowMesh'));
  root.add(boxLauncherFwd, boxLauncherAft);

  // Named missile launch points
  const asrocFwd = createLaunchPoint('asrocFwd', 0, 9.5 * V, -36 * V);
  const harpoonPort = createLaunchPoint('harpoonPort', -5 * V, 13 * V, 9 * V);
  const harpoonStbd = createLaunchPoint('harpoonStbd', 5 * V, 13 * V, 9 * V);
  const seaSparrowAft = createLaunchPoint('seaSparrowAft', 0, 9.5 * V, 61 * V);
  root.add(asrocFwd, harpoonPort, harpoonStbd, seaSparrowAft);

  const state: DestroyerState = {
    scheme,
    lowerHull,
    turretYawDeg: 0,
    radarDeg: 70,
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
    gunFwd.rotation.y = THREE.MathUtils.degToRad(state.turretYawDeg);
    searchRadar.rotation.y = THREE.MathUtils.degToRad(state.radarDeg);
    const cRad = THREE.MathUtils.degToRad(state.ciwsYawDeg);
    ciwsPort.rotation.y = cRad;
    ciwsStbd.rotation.y = cRad;

    // Elevating box launchers pitch up 0..45 deg when armed/open
    const elevRad = THREE.MathUtils.clamp(state.vlsOpen, 0, 1) * THREE.MathUtils.degToRad(45);
    boxLauncherFwd.rotation.x = elevRad;
    boxLauncherAft.rotation.x = elevRad;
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
    id: 'destroyer-small',
    name: 'Destroyer — Small Escort (Hatsuyuki ~130 m)',
    root,
    parts: {
      hull,
      gunFwd,
      searchRadar,
      ciwsPort,
      ciwsStbd,
      boxLauncherFwd,
      boxLauncherAft,
    },
    launchPoints: { asrocFwd, harpoonPort, harpoonStbd, seaSparrowAft },
    controls: buildDestroyerControls(
      { turret: gunFwd, radar: searchRadar, ciws: ciwsPort, vls: boxLauncherFwd },
      state,
      setDestroyerState,
    ),
    triangleCount: countTriangles(root),
    state,
    setColorScheme,
    setDestroyerState,
  };
}

/** Low-detail LOD Small Escort Destroyer (< 500 triangles). */
export function buildSmallDestroyerLowModel(
  scheme: NavalSchemeId = 'light-grey',
  lowerHull: LowerHullColorId = 'red',
): DestroyerModelRig {
  const VLOW = 2.0;
  const mats = getNavalSchemeMaterials(scheme, lowerHull);
  const root = new THREE.Group();
  root.name = 'destroyer-small-hatsuyuki-low';

  const geom = getCachedNavalGeometry(
    'ddg-small-low',
    () => [
      box(-3, 0, -26, 6, 1, 58, R.LOWER_HULL),
      box(-3, 1, -26, 6, 2, 58, R.HULL),
      box(-1, 0, -32, 2, 3, 6, R.HULL),
      box(-3, 3, -26, 6, 1, 58, R.DECK),
      // Bridge + tall mast + single funnel + rear hangar
      box(-2, 4, -13, 4, 4, 9, R.SUPER),
      box(-1, 8, -6, 2, 6, 2, R.SUPER),
      box(-2, 4, -2, 4, 5, 4, R.SUPER),
      box(-2, 9, -2, 4, 1, 4, R.DARK_METAL),
      box(-2, 4, 7, 4, 3, 11, R.SUPER),
    ],
    VLOW,
  );
  const hull = new THREE.Mesh(geom, mats);
  hull.name = 'hull';
  root.add(hull);

  const asrocFwd = createLaunchPoint('asrocFwd', 0, 9.5, -36);
  const seaSparrowAft = createLaunchPoint('seaSparrowAft', 0, 9.5, 61);
  root.add(asrocFwd, seaSparrowAft);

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
    id: 'destroyer-small-low',
    name: 'Destroyer — Small Escort (Low-Detail LOD)',
    root,
    parts: { hull },
    launchPoints: { asrocFwd, seaSparrowAft },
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
