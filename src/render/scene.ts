import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Terrain } from '../sim/terrain';
import { buildEnvironmentProps, type EnvironmentPropsGroup } from './environmentProps';
import type { TerrainChunkGroup } from './terrainMesh';
import { buildCityModel } from './voxelModels';
import { buildRiverWaterMesh, type RiverWaterMesh } from './waterMesh';

const R = CONFIG.render;

export interface BuiltScene {
  scene: THREE.Scene;
  terrainChunks: TerrainChunkGroup;
  envProps: EnvironmentPropsGroup;
  riverWater: RiverWaterMesh;
  sun: THREE.DirectionalLight;
  /** Dispose current terrain/props/river GPU buffers and swap in a freshly generated map. */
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
  scene.add(activeChunks.group, activeEnvProps.group, activeRiverWater.mesh);

  // Surrounding horizon ocean built as 4 non-overlapping border planes framing [0, width] x [0, depth].
  // Because nothing sits underneath the terrain chunks, depth-buffer Z-fighting along the coastline is impossible!
  const oceanPad = Math.max(4500, terrain.width * 4.5);
  const oceanMat = new THREE.MeshLambertMaterial({ color: 0x0369a1 });
  const seaY = CONFIG.terrain.seaLevel;
  const totalSpanX = terrain.width + oceanPad * 2;
  const addOceanStrip = (w: number, d: number, px: number, pz: number) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), oceanMat);
    m.rotation.x = -Math.PI / 2;
    m.position.set(px, seaY, pz);
    m.receiveShadow = false;
    scene.add(m);
  };
  // North & South outer bands (spanning full width + side wings)
  addOceanStrip(totalSpanX, oceanPad, cx, -oceanPad * 0.5);
  addOceanStrip(totalSpanX, oceanPad, cx, terrain.depth + oceanPad * 0.5);
  // West & East outer bands (spanning [0, depth] cleanly flush with map edge)
  addOceanStrip(oceanPad, terrain.depth, -oceanPad * 0.5, cz);
  addOceanStrip(oceanPad, terrain.depth, terrain.width + oceanPad * 0.5, cz);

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
    sun,
    replaceTerrain(newTerrain: Terrain, newTerrainChunks: TerrainChunkGroup) {
      scene.remove(activeChunks.group, activeEnvProps.group, activeRiverWater.mesh);
      activeChunks.dispose();
      activeEnvProps.dispose();
      activeRiverWater.dispose();

      activeChunks = newTerrainChunks;
      activeEnvProps = buildEnvironmentProps(newTerrain);
      activeRiverWater = buildRiverWaterMesh(newTerrain);
      scene.add(activeChunks.group, activeEnvProps.group, activeRiverWater.mesh);
    },
  };

  return built;
}
