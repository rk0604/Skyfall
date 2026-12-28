import { buildAwacsLowModel, buildAwacsModel } from '../awacs';
import {
  buildFleetComparisonModel,
  buildLargeDestroyerLowModel,
  buildLargeDestroyerModel,
  buildMediumDestroyerLowModel,
  buildMediumDestroyerModel,
  buildSmallDestroyerLowModel,
  buildSmallDestroyerModel,
} from '../destroyers';
import { buildAircraftCarrierLowModel, buildAircraftCarrierModel } from '../naval';
import { buildRafaleLowModel, buildRafaleModel } from '../rafale';
import { buildSu57LowModel, buildSu57Model } from '../su57';
import { buildS400LauncherModel } from './launcher';
import {
  CURRENT_MISSILE_SPECS,
  buildAllMissilesLineupRig,
  buildMissilePreviewRig,
} from './missilePreview';
import type { S400ModelRig } from './voxelEngine';

export interface S400ModelEntry {
  readonly id: string;
  readonly name: string;
  readonly maxTriangles?: number;
  readonly build: (castShadow?: boolean) => S400ModelRig;
}

export const S400_MODELS: readonly S400ModelEntry[] = [
  {
    id: 'fleet-comparison',
    name: 'Fleet Comparison (Carrier + 3 Destroyers)',
    maxTriangles: 15000,
    build: (castShadow = true) => buildFleetComparisonModel('haze-grey', 'red', castShadow),
  },
  {
    id: 'destroyer-large',
    name: 'Destroyer 1. Large Stealth (Zumwalt ~186 m)',
    maxTriangles: 5000,
    build: (castShadow = true) => buildLargeDestroyerModel('dark-stealth', 'black', castShadow),
  },
  {
    id: 'destroyer-large-low',
    name: 'Destroyer 1. Large Stealth (Low-Detail LOD)',
    maxTriangles: 500,
    build: () => buildLargeDestroyerLowModel('dark-stealth', 'black'),
  },
  {
    id: 'destroyer-medium',
    name: 'Destroyer 2. Medium Aegis (Arleigh Burke ~156 m)',
    maxTriangles: 5000,
    build: (castShadow = true) => buildMediumDestroyerModel('haze-grey', 'red', castShadow),
  },
  {
    id: 'destroyer-medium-low',
    name: 'Destroyer 2. Medium Aegis (Low-Detail LOD)',
    maxTriangles: 500,
    build: () => buildMediumDestroyerLowModel('haze-grey', 'red'),
  },
  {
    id: 'destroyer-small',
    name: 'Destroyer 3. Small Escort (Hatsuyuki ~130 m)',
    maxTriangles: 5000,
    build: (castShadow = true) => buildSmallDestroyerModel('light-grey', 'red', castShadow),
  },
  {
    id: 'destroyer-small-low',
    name: 'Destroyer 3. Small Escort (Low-Detail LOD)',
    maxTriangles: 500,
    build: () => buildSmallDestroyerLowModel('light-grey', 'red'),
  },
  {
    id: 'carrier',
    name: 'Aircraft Carrier — STOBAR (308 m Deck)',
    maxTriangles: 5000,
    build: buildAircraftCarrierModel,
  },
  {
    id: 'carrier-low',
    name: 'Aircraft Carrier — STOBAR (Low-Detail LOD)',
    maxTriangles: 500,
    build: buildAircraftCarrierLowModel,
  },
  {
    id: 'awacs',
    name: 'Boeing E-3 Sentry AWACS (Full Detail)',
    maxTriangles: 5000,
    build: buildAwacsModel,
  },
  {
    id: 'awacs-low',
    name: 'Boeing E-3 Sentry AWACS (Low-Detail LOD)',
    maxTriangles: 500,
    build: buildAwacsLowModel,
  },
  {
    id: 'su57',
    name: 'Sukhoi Su-57 Felon (Adversary — Full Detail)',
    maxTriangles: 5000,
    build: buildSu57Model,
  },
  {
    id: 'su57-low',
    name: 'Sukhoi Su-57 Felon (Adversary — Low-Detail LOD)',
    maxTriangles: 500,
    build: buildSu57LowModel,
  },
  {
    id: 'rafale',
    name: 'Dassault Rafale C (Full Detail)',
    maxTriangles: 5000,
    build: buildRafaleModel,
  },
  {
    id: 'rafale-low',
    name: 'Dassault Rafale C (Low-Detail LOD)',
    maxTriangles: 500,
    build: buildRafaleLowModel,
  },
  {
    id: 'launcher',
    name: 'S-400 1. Launcher (5P85SM2 8x8 TEL)',
    maxTriangles: 5000,
    build: buildS400LauncherModel,
  },
  {
    id: 'missiles-lineup',
    name: 'All Current Missiles (5 Threats + 3 Interceptors)',
    maxTriangles: 5000,
    build: buildAllMissilesLineupRig,
  },
  ...CURRENT_MISSILE_SPECS.map((spec) => ({
    id: spec.id,
    name: spec.name,
    maxTriangles: 500,
    build: (castShadow = true) => buildMissilePreviewRig(spec, castShadow),
  })),
];

export { buildS400LauncherModel } from './launcher';
export * from './missilePreview';
export * from './voxelEngine';
