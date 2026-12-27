import * as THREE from 'three';
import { CONFIG } from './config';
import { CameraRig } from './render/cameraRig';
import { MissileView } from './render/missileView';
import { buildScene } from './render/scene';
import { generateTerrain } from './sim/terrain';
import { createWorld, isWaveComplete, resetWave, stepWorld } from './sim/world';

const app = document.getElementById('app')!;

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
app.appendChild(renderer.domElement);

const terrain = generateTerrain();
const world = createWorld(terrain);
const scene = buildScene(terrain);
const missileView = new MissileView();
scene.add(missileView.group);

const rig = new CameraRig(renderer.domElement, {
  bounds: { width: terrain.width, depth: terrain.depth },
});

const statusEl = document.createElement('div');
statusEl.className = 'status-badge';
document.body.appendChild(statusEl);

const hint = document.createElement('div');
hint.className = 'hint';
hint.textContent =
  'Drag: pan · Scroll / pinch: zoom · Sideways scroll / Q E: rotate · Space: pause · Hold Shift: slow-mo · Enter: replay wave';
document.body.appendChild(hint);

window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !e.repeat) {
    e.preventDefault();
    world.paused = !world.paused;
  } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
    world.slowMo = true;
  } else if (e.code === 'Enter' && !e.repeat) {
    resetWave(world);
    accumulator = 0;
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
    world.slowMo = false;
  }
});

window.addEventListener('blur', () => {
  world.slowMo = false;
});

function resize(): void {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h, false);
  rig.resize(w, h);
}
window.addEventListener('resize', resize);
resize();

let last = performance.now();
let accumulator = 0;
const fixedDt = CONFIG.sim.fixedDt;

function updateStatusBadge(): void {
  const flying = world.missiles.filter((m) => m.status === 'flying').length;
  const remaining = world.missiles.filter((m) => m.status === 'pending' || m.status === 'flying').length;
  const timeTag = world.paused ? 'PAUSED' : world.slowMo ? 'SLOW-MO' : 'LIVE';
  const done = isWaveComplete(world) ? ' · Wave finished (press Enter to replay)' : '';
  statusEl.textContent = `${timeTag} · Missiles left: ${remaining} (${flying} in air) · City hits: ${world.cityHits}${done}`;
}

function frame(now: number): void {
  const dtReal = Math.min(CONFIG.sim.maxFrameDt, (now - last) / 1000);
  last = now;

  rig.update(dtReal);

  if (!world.paused) {
    const scale = world.slowMo ? CONFIG.sim.slowMoScale : 1;
    accumulator += dtReal * scale;
    while (accumulator >= fixedDt) {
      stepWorld(world, fixedDt);
      accumulator -= fixedDt;
    }
  }

  const alpha = world.paused ? 1 : accumulator / fixedDt;
  missileView.sync(world, alpha);
  updateStatusBadge();

  renderer.render(scene, rig.camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
