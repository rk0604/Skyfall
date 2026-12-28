import * as THREE from 'three';
import { buildAircraftCarrierModel } from '../naval';
import { countTriangles } from '../s400/voxelEngine';
import { buildLargeDestroyerModel } from './largeZumwalt';
import { buildMediumDestroyerModel } from './mediumBurke';
import {
  type DestroyerModelRig,
  type DestroyerState,
  type LowerHullColorId,
  type NavalSchemeId,
} from './navalMaterial';
import { buildSmallDestroyerModel } from './smallHatsuyuki';

/**
 * True-scale Fleet Comparison Rig:
 *   All 3 destroyers (Large 186 m Zumwalt, Medium 156 m Burke, Small 130 m Hatsuyuki)
 *   sailing side-by-side beside the 308 m STOBAR Aircraft Carrier at exact 1:1 scale.
 */
export function buildFleetComparisonModel(
  scheme: NavalSchemeId = 'haze-grey',
  lowerHull: LowerHullColorId = 'red',
  castShadow = true,
): DestroyerModelRig {
  const root = new THREE.Group();
  root.name = 'fleet-comparison';

  const carrier = buildAircraftCarrierModel(castShadow);
  carrier.setCarrierState({ showDeckRafale: 1 });
  carrier.root.position.set(-72, 0, 0);

  const large = buildLargeDestroyerModel('dark-stealth', 'black', castShadow);
  large.root.position.set(16, 0, 0);

  const medium = buildMediumDestroyerModel(scheme, lowerHull, castShadow);
  medium.root.position.set(70, 0, 0);

  const small = buildSmallDestroyerModel('light-grey', lowerHull, castShadow);
  small.root.position.set(116, 0, 0);

  root.add(carrier.root, large.root, medium.root, small.root);

  const destroyers = [large, medium, small];

  const state: DestroyerState = {
    scheme,
    lowerHull,
    turretYawDeg: 0,
    radarDeg: 30,
    ciwsYawDeg: 0,
    vlsOpen: 0,
  };

  function setColorScheme(nextScheme: NavalSchemeId, nextLower?: LowerHullColorId): void {
    state.scheme = nextScheme;
    if (nextLower) state.lowerHull = nextLower;
    for (const d of destroyers) d.setColorScheme(state.scheme, state.lowerHull);
  }

  function setDestroyerState(partial: Partial<DestroyerState>): void {
    Object.assign(state, partial);
    for (const d of destroyers) d.setDestroyerState(partial);
    if (partial.radarDeg !== undefined) {
      carrier.setCarrierState({ radarDeg: partial.radarDeg });
    }
  }

  return {
    id: 'fleet-comparison',
    name: 'Fleet Comparison (Carrier + 3 Destroyers at True Scale)',
    root,
    parts: {
      carrier: carrier.root,
      destroyerLarge: large.root,
      destroyerMedium: medium.root,
      destroyerSmall: small.root,
      searchRadar: carrier.searchRadar,
      aftRadar: carrier.aftRadar,
    },
    launchPoints: {
      ...large.launchPoints,
      ...medium.launchPoints,
      ...small.launchPoints,
    },
    controls: [
      {
        name: 'turretYawDeg',
        label: 'All Gun Turrets Yaw',
        object: large.parts.gunFwd1,
        property: 'rotationY',
        min: -120,
        max: 120,
        step: 5,
        defaultValue: 0,
        unit: '°',
        apply(v: number) {
          setDestroyerState({ turretYawDeg: v });
        },
      },
      {
        name: 'radarDeg',
        label: 'All Fleet Radars Spin',
        object: carrier.searchRadar,
        property: 'rotationY',
        min: 0,
        max: 360,
        step: 5,
        defaultValue: 30,
        unit: '°',
        apply(v: number) {
          setDestroyerState({ radarDeg: v });
        },
      },
      {
        name: 'vlsOpen',
        label: 'All Missile Hatches / Launchers',
        object: medium.parts.vlsHatchFwd,
        property: 'rotationX',
        min: 0,
        max: 1,
        step: 0.05,
        defaultValue: 0,
        unit: '',
        apply(v: number) {
          setDestroyerState({ vlsOpen: v });
        },
      },
    ],
    triangleCount: countTriangles(root),
    state,
    setColorScheme,
    setDestroyerState,
  };
}

export { buildLargeDestroyerLowModel, buildLargeDestroyerModel } from './largeZumwalt';
export { buildMediumDestroyerLowModel, buildMediumDestroyerModel } from './mediumBurke';
export * from './navalMaterial';
export { buildSmallDestroyerLowModel, buildSmallDestroyerModel } from './smallHatsuyuki';
