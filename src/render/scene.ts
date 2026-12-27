import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Terrain } from '../sim/terrain';
import { buildEnvironmentProps } from './environmentProps';
import { buildTerrainChunks, type TerrainChunkGroup } from './terrainMesh';
import { buildCityModel } from './voxelModels';

const R = CONFIG.render;

export interface BuiltScene {
  scene: THREE.Scene;
  terrainChunks: TerrainChunkGroup;
  sun: THREE.DirectionalLight;
}

/** Static scene: lights, sky, terrain chunks and city. */
export function buildScene(terrain: Terrain): BuiltScene {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(R.skyColor);
  scene.fog = new THREE.Fog(R.skyColor, R.fogNear, R.fogFar);

  const hemi = new THREE.HemisphereLight(0xdfefff, 0x4a5a3a, 1.1);
  scene.add(hemi);

  const cx = terrain.width / 2;
  const cz = terrain.depth / 2;
  const sun = new THREE.DirectionalLight(0xfff1d6, 2.2);
  const dir = new THREE.Vector3(R.sunDirection.x, R.sunDirection.y, R.sunDirection.z).normalize();
  sun.position.set(cx + dir.x * 80, dir.y * 80, cz + dir.z * 80);
  sun.target.position.set(cx, 0, cz);
  sun.castShadow = true;
  sun.shadow.mapSize.set(R.shadowMapSize, R.shadowMapSize);
  const s = Math.max(terrain.width, terrain.depth) * 0.72;
  sun.shadow.camera.left = -s;
  sun.shadow.camera.right = s;
  sun.shadow.camera.top = s;
  sun.shadow.camera.bottom = -s;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 420;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);

  const terrainChunks = buildTerrainChunks(terrain);
  scene.add(terrainChunks.group);
  scene.add(buildEnvironmentProps(terrain));

  // Large surrounding sea/horizon plane so the 288x288 coastal theatre blends cleanly.
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(3600, 3600),
    new THREE.MeshLambertMaterial({ color: 0x0369a1 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(cx, 0.2, cz);
  ground.receiveShadow = false;
  scene.add(ground);

  const city = buildCityModel();
  city.position.set(CONFIG.city.x, CONFIG.terrain.cityGroundHeight, CONFIG.city.z);
  city.scale.setScalar(CONFIG.city.modelScale);
  scene.add(city);

  return { scene, terrainChunks, sun };
}
