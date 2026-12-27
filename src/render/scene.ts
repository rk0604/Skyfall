import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Terrain } from '../sim/terrain';
import { buildEnvironmentProps, type EnvironmentPropsGroup } from './environmentProps';
import type { TerrainChunkGroup } from './terrainMesh';
import { buildCityModel } from './voxelModels';

const R = CONFIG.render;

export interface BuiltScene {
  scene: THREE.Scene;
  terrainChunks: TerrainChunkGroup;
  envProps: EnvironmentPropsGroup;
  sun: THREE.DirectionalLight;
}

/**
 * Static scene for the 1000x1000 m theatre: hemisphere + directional lighting,
 * pre-built worker 3-LOD terrain chunks (with baked AO & sun shadows), instanced
 * environment props, horizon ocean plane, and instanced city.
 */
export function buildScene(terrain: Terrain, terrainChunks: TerrainChunkGroup): BuiltScene {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(R.skyColor);
  scene.fog = new THREE.Fog(R.skyColor, R.fogNear, R.fogFar);

  const hemi = new THREE.HemisphereLight(0xdfefff, 0x4a5a3a, 1.15);
  scene.add(hemi);

  const cx = terrain.width / 2;
  const cz = terrain.depth / 2;
  const sun = new THREE.DirectionalLight(0xfff1d6, 2.05);
  const dir = new THREE.Vector3(R.sunDirection.x, R.sunDirection.y, R.sunDirection.z).normalize();
  sun.position.set(cx + dir.x * 400, dir.y * 400, cz + dir.z * 400);
  sun.target.position.set(cx, 0, cz);
  // Terrain uses baked static sun-occlusion + voxel AO (0 ms/frame) across all 1000 m.
  sun.castShadow = false;
  scene.add(sun, sun.target);

  scene.add(terrainChunks.group);
  const envProps = buildEnvironmentProps(terrain);
  scene.add(envProps.group);

  // Vast surrounding ocean plane so the 1000x1000 m theatre blends cleanly at max zoom-out.
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(9000, 9000),
    new THREE.MeshLambertMaterial({ color: 0x0369a1 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(cx, 0.5, cz);
  ground.receiveShadow = false;
  scene.add(ground);

  const city = buildCityModel();
  city.position.set(CONFIG.city.x, CONFIG.terrain.cityGroundHeight, CONFIG.city.z);
  city.scale.setScalar(CONFIG.city.modelScale);
  city.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = false;
      m.receiveShadow = false;
    }
  });
  scene.add(city);

  return { scene, terrainChunks, envProps, sun };
}
