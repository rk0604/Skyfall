import { buildRafaleLowModel, buildRafaleModel } from '../rafale';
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
