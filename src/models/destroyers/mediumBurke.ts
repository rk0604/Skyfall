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
 * Medium Guided-Missile Destroyer — Arleigh Burke-class (DDG-51) inspired.
 *
 * Proportions (1 voxel = 1.0 m, waterline Y = 0, amidships Z = 0, Bow = -Z):
 *   - Length: 156 m (iz = -78..+77)
 *   - Beam:    20 m (ix = -10..+9)
 *   - Height:  34 m (to top of raked Aegis tripod mast)
 *
 * Distinct top-down silhouette:
 *   - Classic flared destroyer bow + single forward 5-inch naval gun
 *   - Forward Mk 41 VLS missile bay + octagonal Aegis bridge tower with 4 flat SPY radar faces
 *   - Raked mast with rotating search radar + TWO tandem raked funnels
 *   - Aft Mk 41 VLS bay + twin hangar + crisp rear helipad
 */

const V = 1.0;

function createBurkeHullPrimitives(): VoxelPrimitive[] {
  const p: VoxelPrimitive[] = [];

  // 1. Classic flared destroyer hull (iz = -78..+77 => 156 m, max beam 20 m)
  const hullPlan: readonly [number, number, number][] = [
    [-78, 8, 2],
    [-70, 10, 4],
    [-60, 12, 6],
    [-48, 14, 8],
    [-34, 80, 10], // 20 m midships beam
    [46, 18, 9],
    [64, 14, 8], // transom stern
  ];

  for (const [zs, zl, hw] of hullPlan) {
    p.push(box(-hw, 0, zs, hw * 2, 2, zl, R.LOWER_HULL));
    p.push(box(-hw, 2, zs, hw * 2, 5, zl, R.HULL));
    p.push(box(-hw, 7, zs, hw * 2, 1, zl, R.DECK));
  }

  // Raised forecastle bow step (iz = -78..-42)
  p.push(box(-6, 7, -64, 12, 1, 22, R.HULL));
  p.push(box(-6, 8, -64, 12, 1, 22, R.DECK));

  // 2. Forward Mk 41 VLS missile bay recess (iz = -42..-30)
  p.push(box(-5, 8, -42, 10, 1, 12, R.DARK_METAL));

  // 3. Octagonal Aegis Bridge Tower with 4 distinct flat SPY radar faces (iz = -28..-4)
  p.push(box(-7, 8, -28, 14, 10, 24, R.SUPER));
  // Recessed wraparound bridge windows (iy = 15..16)
  p.push(box(-6, 15, -28, 12, 2, 1, R.GLASS));
  p.push(box(-7, 15, -27, 1, 2, 6, R.GLASS));
  p.push(box(6, 15, -27, 1, 2, 6, R.GLASS));

  // 4 flat hexagonal/square SPY-1/SPY-6 phased-array radar faces (iconic Burke hallmark!)
  p.push(box(-5, 10, -28, 4, 4, 1, R.RADAR_FACE)); // forward-port SPY face
  p.push(box(1, 10, -28, 4, 4, 1, R.RADAR_FACE)); // forward-stbd SPY face
  p.push(box(-7, 10, -14, 1, 4, 5, R.RADAR_FACE)); // port-aft SPY face
  p.push(box(6, 10, -14, 1, 4, 5, R.RADAR_FACE)); // stbd-aft SPY face

  // Upper bridge & raked Aegis tripod mast (iz = -20..-8, rising to iy = 32)
  p.push(box(-5, 18, -24, 10, 3, 14, R.SUPER));
  p.push(box(-2, 21, -18, 4, 6, 4, R.SUPER));
  p.push(box(-1, 27, -16, 2, 5, 3, R.SUPER));
  p.push(box(-6, 26, -16, 12, 1, 1, R.DARK_METAL)); // mast yardarms

  // 4. Midships superstructure + TWO distinctive raked funnels in tandem (iz = -4..+28)
  p.push(box(-7, 8, -4, 14, 6, 32, R.SUPER));
  // Funnel 1 (forward, iz = -2..+6)
  p.push(box(-4, 14, -2, 8, 6, 8, R.SUPER));
  p.push(box(-4, 20, -1, 8, 2, 7, R.DARK_METAL));
  // Funnel 2 (aft, iz = +14..+22)
  p.push(box(-4, 14, 14, 8, 6, 8, R.SUPER));
  p.push(box(-4, 20, 15, 8, 2, 7, R.DARK_METAL));

  // 5. Aft hangar deckhouse & Aft Mk 41 VLS missile bay (iz = +28..+50)
  p.push(box(-7, 8, 28, 14, 6, 20, R.SUPER));
  // Aft VLS bay on hangar roof (iz = +30..+42)
  p.push(box(-5, 14, 30, 10, 1, 12, R.DARK_METAL));
  // Twin helicopter hangar doors facing rear helipad (iz = +48)
  p.push(box(-5, 8, 48, 4, 5, 1, R.DARK_METAL));
  p.push(box(1, 8, 48, 4, 5, 1, R.DARK_METAL));

  // 6. Rear Helipad with white landing circle & yellow H (iz = +50..+75)
  p.push(box(-6, 7, 54, 12, 1, 1, R.MARKING_WHITE));
  p.push(box(-6, 7, 72, 12, 1, 1, R.MARKING_WHITE));
  p.push(box(-6, 7, 54, 1, 1, 19, R.MARKING_WHITE));
  p.push(box(5, 7, 54, 1, 1, 19, R.MARKING_WHITE));
  p.push(box(-2, 7, 60, 1, 1, 7, R.MARKING_YELLOW));
  p.push(box(1, 7, 60, 1, 1, 7, R.MARKING_YELLOW));
  p.push(box(-1, 7, 63, 2, 1, 1, R.MARKING_YELLOW));

  return p;
}

/** Forward 5-inch Mk 45 naval deck gun turret. */
function createBurkeGunPrimitives(): VoxelPrimitive[] {
  return [
    box(-2, 0, -3, 4, 3, 6, R.SUPER),
    box(-1, 2, -10, 1, 1, 8, R.DARK_METAL),
  ];
}

/** Rotating air/surface search radar atop Aegis mast. */
function createBurkeRadarPrimitives(): VoxelPrimitive[] {
  return [
    box(-1, 0, -1, 2, 2, 2, R.DARK_METAL),
    box(-5, 2, -1, 10, 1, 2, R.RADAR_FACE),
  ];
}

/** Phalanx CIWS close-in weapon system (white R2D2 radome + gatling barrel). */
function createPhalanxCiwsPrimitives(): VoxelPrimitive[] {
  return [
    box(-1, 0, -1, 2, 2, 2, R.DARK_METAL),
    box(-1, 2, -1, 2, 2, 2, R.MARKING_WHITE), // iconic white dome
    box(0, 1, -4, 1, 1, 3, R.DARK_METAL),
  ];
}

/** Mk 41 VLS armored hatch cover. */
function createVlsHatchPrimitives(): VoxelPrimitive[] {
  return [box(-5, 0, 0, 10, 1, 12, R.DECK)];
}

export function buildMediumDestroyerModel(
  scheme: NavalSchemeId = 'haze-grey',
  lowerHull: LowerHullColorId = 'red',
  castShadow = true,
): DestroyerModelRig {
  const mats = getNavalSchemeMaterials(scheme, lowerHull);
  const root = new THREE.Group();
  root.name = 'destroyer-medium-burke';

  const meshes: THREE.Mesh[] = [];
  const makeMesh = (geom: THREE.BufferGeometry, name: string): THREE.Mesh => {
    const m = new THREE.Mesh(geom, mats);
    m.name = name;
    m.castShadow = castShadow;
    m.receiveShadow = castShadow;
    meshes.push(m);
    return m;
  };

  const hull = makeMesh(getCachedNavalGeometry('ddg-med-hull', createBurkeHullPrimitives, V), 'hull');
  root.add(hull);

  // Forward 5-inch gun turret
  const gunFwd = new THREE.Group();
  gunFwd.name = 'gunFwd';
  gunFwd.position.set(0, 9 * V, -56 * V);
  gunFwd.add(makeMesh(getCachedNavalGeometry('ddg-med-gun', createBurkeGunPrimitives, V), 'gunFwdMesh'));
  root.add(gunFwd);

  // Rotating masthead search radar
  const searchRadar = new THREE.Group();
  searchRadar.name = 'searchRadar';
  searchRadar.position.set(0, 32 * V, -15 * V);
  searchRadar.add(makeMesh(getCachedNavalGeometry('ddg-med-radar', createBurkeRadarPrimitives, V), 'radarMesh'));
  root.add(searchRadar);

  // Twin Phalanx CIWS mounts (forward below bridge + aft above hangar)
  const ciwsGeom = getCachedNavalGeometry('ddg-med-ciws', createPhalanxCiwsPrimitives, V);
  const ciwsFwd = new THREE.Group();
  ciwsFwd.name = 'ciwsFwd';
  ciwsFwd.position.set(0, 18 * V, -26 * V);
  ciwsFwd.add(makeMesh(ciwsGeom, 'ciwsFwdMesh'));

  const ciwsAft = new THREE.Group();
  ciwsAft.name = 'ciwsAft';
  ciwsAft.position.set(0, 14 * V, 44 * V);
  ciwsAft.add(makeMesh(ciwsGeom, 'ciwsAftMesh'));
  root.add(ciwsFwd, ciwsAft);

  // Forward & Aft Mk 41 VLS missile cell hatches
  const hatchGeom = getCachedNavalGeometry('ddg-med-vls', createVlsHatchPrimitives, V);
  const vlsHatchFwd = new THREE.Group();
  vlsHatchFwd.name = 'vlsHatchFwd';
  vlsHatchFwd.position.set(0, 9 * V, -42 * V);
  vlsHatchFwd.add(makeMesh(hatchGeom, 'vlsFwdMesh'));

  const vlsHatchAft = new THREE.Group();
  vlsHatchAft.name = 'vlsHatchAft';
  vlsHatchAft.position.set(0, 15 * V, 30 * V);
  vlsHatchAft.add(makeMesh(hatchGeom, 'vlsAftMesh'));
  root.add(vlsHatchFwd, vlsHatchAft);

  // Named missile launch points
  const vlsFwd = createLaunchPoint('vlsFwd', 0, 9.5 * V, -36 * V);
  const vlsAft = createLaunchPoint('vlsAft', 0, 15.5 * V, 36 * V);
  root.add(vlsFwd, vlsAft);

  const state: DestroyerState = {
    scheme,
    lowerHull,
    turretYawDeg: 0,
    radarDeg: 45,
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
    ciwsFwd.rotation.y = cRad;
    ciwsAft.rotation.y = cRad;

    const openRad = THREE.MathUtils.clamp(state.vlsOpen, 0, 1) * THREE.MathUtils.degToRad(82);
    vlsHatchFwd.rotation.x = openRad;
    vlsHatchAft.rotation.x = openRad;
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
    id: 'destroyer-medium',
    name: 'Destroyer — Medium Aegis (Arleigh Burke ~156 m)',
    root,
    parts: {
      hull,
      gunFwd,
      searchRadar,
      ciwsFwd,
      ciwsAft,
      vlsHatchFwd,
      vlsHatchAft,
    },
    launchPoints: { vlsFwd, vlsAft },
    controls: buildDestroyerControls(
      { turret: gunFwd, radar: searchRadar, ciws: ciwsFwd, vls: vlsHatchFwd },
      state,
      setDestroyerState,
    ),
    triangleCount: countTriangles(root),
    state,
    setColorScheme,
    setDestroyerState,
  };
}

/** Low-detail LOD Medium Aegis Destroyer (< 500 triangles). */
export function buildMediumDestroyerLowModel(
  scheme: NavalSchemeId = 'haze-grey',
  lowerHull: LowerHullColorId = 'red',
): DestroyerModelRig {
  const VLOW = 2.0;
  const mats = getNavalSchemeMaterials(scheme, lowerHull);
  const root = new THREE.Group();
  root.name = 'destroyer-medium-burke-low';

  const geom = getCachedNavalGeometry(
    'ddg-med-low',
    () => [
      box(-5, 0, -32, 10, 1, 70, R.LOWER_HULL),
      box(-5, 1, -32, 10, 2, 70, R.HULL),
      box(-2, 0, -39, 4, 3, 7, R.HULL),
      box(-5, 3, -32, 10, 1, 70, R.DECK),
      // Bridge tower + SPY radar faces + mast
      box(-4, 4, -14, 8, 5, 12, R.SUPER),
      box(-3, 5, -14, 6, 2, 1, R.RADAR_FACE),
      box(-1, 9, -9, 2, 7, 2, R.SUPER),
      // Two tandem funnels
      box(-2, 4, -1, 4, 6, 4, R.SUPER),
      box(-2, 10, -1, 4, 1, 4, R.DARK_METAL),
      box(-2, 4, 7, 4, 6, 4, R.SUPER),
      box(-2, 10, 7, 4, 1, 4, R.DARK_METAL),
      // Aft hangar
      box(-4, 4, 14, 8, 3, 10, R.SUPER),
    ],
    VLOW,
  );
  const hull = new THREE.Mesh(geom, mats);
  hull.name = 'hull';
  root.add(hull);

  const vlsFwd = createLaunchPoint('vlsFwd', 0, 9.5, -36);
  const vlsAft = createLaunchPoint('vlsAft', 0, 15.5, 36);
  root.add(vlsFwd, vlsAft);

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
    id: 'destroyer-medium-low',
    name: 'Destroyer — Medium Aegis (Low-Detail LOD)',
    root,
    parts: { hull },
    launchPoints: { vlsFwd, vlsAft },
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
