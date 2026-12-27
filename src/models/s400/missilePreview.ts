import * as THREE from 'three';
import {
  getInterceptorGeometry,
  getSharedUnitMaterial,
  getThreatGeometry,
} from '../../render/modelRegistry';
import { countTriangles, type S400ModelRig } from './voxelEngine';

export interface MissilePreviewSpec {
  readonly id: string;
  readonly name: string;
  readonly kind: 'threat' | 'interceptor';
  readonly modelId: string;
}

export const CURRENT_MISSILE_SPECS: readonly MissilePreviewSpec[] = [
  { id: 'threat-ballistic', name: 'Threat: Ballistic', kind: 'threat', modelId: 'threat-ballistic' },
  { id: 'threat-cruise', name: 'Threat: Cruise', kind: 'threat', modelId: 'threat-cruise' },
  { id: 'threat-hypersonic', name: 'Threat: Hypersonic Glider', kind: 'threat', modelId: 'threat-hypersonic' },
  { id: 'threat-evasive', name: 'Threat: Evasive Striker', kind: 'threat', modelId: 'threat-evasive' },
  { id: 'threat-decoy', name: 'Threat: Decoy', kind: 'threat', modelId: 'threat-decoy' },
  { id: 'ic-short', name: 'Interceptor: Short-Range (Iron Dome)', kind: 'interceptor', modelId: 'ic-short' },
  { id: 'ic-long', name: 'Interceptor: Long-Range (S-400 / Patriot)', kind: 'interceptor', modelId: 'ic-long' },
  { id: 'ic-high', name: 'Interceptor: High-Altitude (THAAD)', kind: 'interceptor', modelId: 'ic-high' },
];

function getMissileGeometry(spec: MissilePreviewSpec): THREE.BufferGeometry {
  return spec.kind === 'threat'
    ? getThreatGeometry(spec.modelId)
    : getInterceptorGeometry(spec.modelId);
}

/** Build a single existing Skyfall missile rig for inspection in model-viewer.html. */
export function buildMissilePreviewRig(spec: MissilePreviewSpec, castShadow = true): S400ModelRig {
  const root = new THREE.Group();
  root.name = spec.id;

  const pivot = new THREE.Group();
  pivot.name = 'missileBody';
  pivot.position.set(0, 1.6, 0);

  const mesh = new THREE.Mesh(getMissileGeometry(spec), getSharedUnitMaterial());
  mesh.name = spec.modelId;
  mesh.castShadow = castShadow;
  mesh.receiveShadow = castShadow;
  // Flip +Z nose to face -Z (matching vehicle viewer front preset)
  mesh.rotation.y = Math.PI;
  pivot.add(mesh);
  root.add(pivot);

  const triangleCount = countTriangles(root);

  return {
    id: spec.id,
    name: spec.name,
    root,
    parts: { missileBody: pivot },
    controls: [
      {
        name: 'roll',
        label: 'Roll Angle',
        object: pivot,
        property: 'rotationY',
        min: 0,
        max: 360,
        step: 5,
        defaultValue: 0,
        unit: '°',
        apply(deg: number) {
          pivot.rotation.z = THREE.MathUtils.degToRad(deg);
        },
      },
      {
        name: 'pitch',
        label: 'Pitch Angle',
        object: pivot,
        property: 'rotationX',
        min: -45,
        max: 90,
        step: 5,
        defaultValue: 0,
        unit: '°',
        apply(deg: number) {
          pivot.rotation.x = THREE.MathUtils.degToRad(deg);
        },
      },
    ],
    triangleCount,
  };
}

/**
 * Side-by-side lineup of all 8 current Skyfall missiles:
 *   Back row (z = -2.2): 5 Threat Missiles (left to right: Ballistic, Cruise, Hypersonic, Evasive, Decoy)
 *   Front row (z = +2.2): 3 Interceptors (left to right: Short, Long, High-Alt)
 */
export function buildAllMissilesLineupRig(castShadow = true): S400ModelRig {
  const root = new THREE.Group();
  root.name = 'all-missiles-lineup';

  const lineupPivot = new THREE.Group();
  lineupPivot.name = 'lineup';
  root.add(lineupPivot);

  const threats = CURRENT_MISSILE_SPECS.filter((s) => s.kind === 'threat');
  const interceptors = CURRENT_MISSILE_SPECS.filter((s) => s.kind === 'interceptor');
  const mat = getSharedUnitMaterial();

  const spacing = 3.2;
  const parts: Record<string, THREE.Object3D> = {};

  threats.forEach((spec, idx) => {
    const x = (idx - (threats.length - 1) / 2) * spacing;
    const holder = new THREE.Group();
    holder.name = spec.id;
    holder.position.set(x, 1.8, -2.2);
    const mesh = new THREE.Mesh(getMissileGeometry(spec), mat);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = castShadow;
    mesh.rotation.y = Math.PI;
    holder.add(mesh);
    lineupPivot.add(holder);
    parts[spec.id] = holder;
  });

  interceptors.forEach((spec, idx) => {
    const x = (idx - (interceptors.length - 1) / 2) * spacing;
    const holder = new THREE.Group();
    holder.name = spec.id;
    holder.position.set(x, 1.8, 2.2);
    const mesh = new THREE.Mesh(getMissileGeometry(spec), mat);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = castShadow;
    mesh.rotation.y = Math.PI;
    holder.add(mesh);
    lineupPivot.add(holder);
    parts[spec.id] = holder;
  });

  const triangleCount = countTriangles(root);

  return {
    id: 'missiles-lineup',
    name: 'All Current Missiles (5 Threats + 3 Interceptors)',
    root,
    parts,
    controls: [
      {
        name: 'pitch',
        label: 'Pitch All Missiles',
        object: lineupPivot,
        property: 'rotationX',
        min: -30,
        max: 90,
        step: 5,
        defaultValue: 0,
        unit: '°',
        apply(deg: number) {
          const rad = THREE.MathUtils.degToRad(deg);
          for (const holder of Object.values(parts)) {
            holder.rotation.x = rad;
          }
        },
      },
    ],
    triangleCount,
  };
}
