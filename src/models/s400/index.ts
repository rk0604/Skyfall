import { buildAwacsLowModel, buildAwacsModel } from '../awacs';
import {
  buildCargoShipLowModel,
  buildCargoShipModel,
  buildPortCraneLowModel,
  buildPortCraneModel,
} from '../port';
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
    id: 'cargo-ship',
    name: 'Cargo Container Ship (Full Detail)',
    maxTriangles: 5000,
    build: buildCargoShipModel,
  },
  {
    id: 'cargo-ship-low',
    name: 'Cargo Container Ship (Low-Detail LOD)',
    maxTriangles: 500,
    build: buildCargoShipLowModel,
  },
  {
    id: 'port-crane',
    name: 'Port Gantry Crane (Full Detail)',
    maxTriangles: 5000,
    build: buildPortCraneModel,
  },
  {
    id: 'port-crane-low',
    name: 'Port Gantry Crane (Low-Detail LOD)',
    maxTriangles: 500,
    build: buildPortCraneLowModel,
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
