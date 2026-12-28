import * as THREE from 'three';
import {
  box,
  countTriangles,
  getCachedVoxelGeometry,
  getSharedS400Material,
  type S400ModelRig,
  type VoxelPrimitive,
} from '../s400/voxelEngine';
import { CARRIER_PALETTE } from './carrier';

const CARRIER_LOW_VOXEL = 4.0; // 2x coarser for ultra-low-poly zoomed-out LOD (< 500 tris)

function createLowCarrierPrimitives(): VoxelPrimitive[] {
  const C = CARRIER_PALETTE;
  return [
    // Waterline + hull block
    box(-6, 0, -34, 12, 1, 72, C.waterlineRed),
    box(-6, 1, -34, 12, 3, 72, C.hullBase),
    // Overhanging flight deck (308 m x 76 m)
    box(-10, 4, -22, 19, 1, 60, C.deckAsphalt),
    // Ski-jump bow ramp
    box(-6, 4, -38, 11, 1, 16, C.deckAsphalt),
    box(-5, 5, -38, 9, 1, 8, C.deckAsphalt),
    box(-5, 6, -38, 9, 1, 3, C.deckAsphalt),
    // Deck stripes
    box(-2, 4, -22, 1, 1, 56, C.lineWhite),
    box(3, 4, -22, 1, 1, 56, C.lineYellow),
    // Starboard island + funnel + mast
    box(5, 5, -8, 4, 5, 16, C.islandLight),
    box(6, 10, 0, 3, 2, 5, C.funnelBlack),
    box(6, 10, -5, 2, 4, 2, C.islandMid),
    // Aft radar mast
    box(6, 5, 17, 2, 7, 2, C.islandMid),
  ];
}

/** Build the zoomed-out LOD Aircraft Carrier (< 500 triangles). */
export function buildAircraftCarrierLowModel(castShadow = false): S400ModelRig {
  const mat = getSharedS400Material();
  const root = new THREE.Group();
  root.name = 'aircraft-carrier-low';

  const hull = new THREE.Mesh(
    getCachedVoxelGeometry('carrier-low-hull', createLowCarrierPrimitives, CARRIER_LOW_VOXEL),
    mat,
  );
  hull.name = 'hull';
  hull.castShadow = castShadow;
  hull.receiveShadow = castShadow;
  root.add(hull);

  return {
    id: 'carrier-low',
    name: 'Aircraft Carrier — STOBAR (Low-Detail LOD)',
    root,
    parts: { hull },
    controls: [],
    triangleCount: countTriangles(root),
  };
}
