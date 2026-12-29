import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Terrain } from '../sim/terrain';
import { buildEnvironmentProps, type EnvironmentPropsGroup } from './environmentProps';
import { buildOceanMesh, type OceanMesh } from './oceanMesh';
import type { TerrainChunkGroup } from './terrainMesh';
import { buildRiverWaterMesh, type RiverWaterMesh } from './waterMesh';

const R = CONFIG.render;

export interface BuiltScene {
  scene: THREE.Scene;
  terrainChunks: TerrainChunkGroup;
  envProps: EnvironmentPropsGroup;
  riverWater: RiverWaterMesh;
  ocean: OceanMesh;
  sun: THREE.DirectionalLight;
  /** Dispose current terrain/props/river/ocean GPU buffers and swap in a freshly generated map. */
  replaceTerrain(newTerrain: Terrain, newTerrainChunks: TerrainChunkGroup): void;
}

/**
 * Static scene for the 1000x1000 m theatre: hemisphere + directional lighting,
 * pre-built worker 3-LOD terrain chunks (with baked AO & sun shadows), instanced
 * environment props, flat scrolling river water mesh, horizon ocean plane, and
 * instanced city.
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
  const sunDist = Math.max(400, terrain.width * 0.45);
  sun.position.set(cx + dir.x * sunDist, dir.y * sunDist, cz + dir.z * sunDist);
  sun.target.position.set(cx, 0, cz);
  sun.castShadow = false;
  scene.add(sun, sun.target);

  let activeChunks = terrainChunks;
  let activeEnvProps = buildEnvironmentProps(terrain);
  let activeRiverWater = buildRiverWaterMesh(terrain);
  let activeOcean = buildOceanMesh(terrain, activeChunks.coverageTexture);
  scene.add(activeChunks.group, activeEnvProps.group, activeRiverWater.mesh, activeOcean.group);

  const built: BuiltScene = {
    scene,
    get terrainChunks() {
      return activeChunks;
    },
    get envProps() {
      return activeEnvProps;
    },
    get riverWater() {
      return activeRiverWater;
    },
    get ocean() {
      return activeOcean;
    },
    sun,
    replaceTerrain(newTerrain: Terrain, newTerrainChunks: TerrainChunkGroup) {
      scene.remove(activeChunks.group, activeEnvProps.group, activeRiverWater.mesh, activeOcean.group);
      activeChunks.dispose();
      activeEnvProps.dispose();
      activeRiverWater.dispose();
      activeOcean.dispose();

      activeChunks = newTerrainChunks;
      activeEnvProps = buildEnvironmentProps(newTerrain);
      activeRiverWater = buildRiverWaterMesh(newTerrain);
      activeOcean = buildOceanMesh(newTerrain, newTerrainChunks.coverageTexture);
      scene.add(activeChunks.group, activeEnvProps.group, activeRiverWater.mesh, activeOcean.group);
    },
  };

  return built;
}
