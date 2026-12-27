import * as THREE from 'three';
import { CameraRig } from './render/cameraRig';
import { buildScene } from './render/scene';
import { generateTerrain } from './sim/terrain';

const app = document.getElementById('app')!;

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
app.appendChild(renderer.domElement);

const terrain = generateTerrain();
const scene = buildScene(terrain);
const rig = new CameraRig(renderer.domElement);

const hint = document.createElement('div');
hint.className = 'hint';
hint.textContent = 'Right-drag / Q E: rotate · Wheel: zoom';
document.body.appendChild(hint);

function resize(): void {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h, false);
  rig.resize(w, h);
}
window.addEventListener('resize', resize);
resize();

let last = performance.now();
function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  rig.update(dt);
  renderer.render(scene, rig.camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
