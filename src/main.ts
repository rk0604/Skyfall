import * as THREE from 'three';
import { CONFIG } from './config';
import { CameraRig } from './render/cameraRig';
import { MissileView } from './render/missileView';
import { buildScene } from './render/scene';
import { UnitView } from './render/unitView';
import { generateTerrain, heightAt } from './sim/terrain';
import {
  canPlaceUnit,
  createWorld,
  isWaveComplete,
  placeUnit,
  resetToSetup,
  startWave,
  stepWorld,
  undoLastUnit,
  unitCost,
  unitRange,
  type UnitType,
} from './sim/world';

const app = document.getElementById('app')!;

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
app.appendChild(renderer.domElement);

const terrain = generateTerrain();
const world = createWorld(terrain);
const { scene, terrainMesh } = buildScene(terrain);
const missileView = new MissileView();
const unitView = new UnitView();
scene.add(missileView.group, unitView.group);

let selectedTool: UnitType = 'radar';
let hoverPoint: { x: number; y: number; z: number } | null = null;

const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();

function pickTerrain(clientX: number, clientY: number): { x: number; y: number; z: number } | null {
  const rect = renderer.domElement.getBoundingClientRect();
  ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, rig.camera);
  const hits = raycaster.intersectObject(terrainMesh, false);
  if (hits.length === 0) return null;
  const pt = hits[0].point;
  const x = Math.floor(pt.x) + 0.5;
  const z = Math.floor(pt.z) + 0.5;
  const y = heightAt(terrain, x, z);
  return { x, y, z };
}

const rig = new CameraRig(renderer.domElement, {
  bounds: { width: terrain.width, depth: terrain.depth },
  onHover: (clientX, clientY) => {
    if (world.phase !== 'setup') {
      hoverPoint = null;
      return;
    }
    hoverPoint = pickTerrain(clientX, clientY);
  },
  onClick: (clientX, clientY) => {
    if (world.phase !== 'setup') return;
    const pt = pickTerrain(clientX, clientY);
    if (!pt) return;
    placeUnit(world, selectedTool, pt.x, pt.z);
    updateUI();
  },
});

// Top-left status badge
const statusEl = document.createElement('div');
statusEl.className = 'status-badge';
document.body.appendChild(statusEl);

// Setup toolbar (visible during setup phase)
const setupBar = document.createElement('div');
setupBar.className = 'setup-bar';
setupBar.innerHTML = `
  <div class="budget-pill" id="budget-pill"></div>
  <button class="tool-btn active" id="btn-radar" type="button">[1] Radar ($${CONFIG.radar.cost})</button>
  <button class="tool-btn" id="btn-launcher" type="button">[2] Launcher ($${CONFIG.launcher.cost})</button>
  <button class="tool-btn secondary" id="btn-undo" type="button">[Z] Undo</button>
  <button class="start-btn" id="btn-start" type="button">Start Wave</button>
`;
document.body.appendChild(setupBar);

const budgetPill = setupBar.querySelector<HTMLDivElement>('#budget-pill')!;
const btnRadar = setupBar.querySelector<HTMLButtonElement>('#btn-radar')!;
const btnLauncher = setupBar.querySelector<HTMLButtonElement>('#btn-launcher')!;
const btnUndo = setupBar.querySelector<HTMLButtonElement>('#btn-undo')!;
const btnStart = setupBar.querySelector<HTMLButtonElement>('#btn-start')!;

// Reset button during wave phase
const resetBtn = document.createElement('button');
resetBtn.className = 'reset-btn';
resetBtn.type = 'button';
resetBtn.textContent = 'Reset Setup';
document.body.appendChild(resetBtn);

function setTool(tool: UnitType): void {
  selectedTool = tool;
  btnRadar.classList.toggle('active', tool === 'radar');
  btnLauncher.classList.toggle('active', tool === 'launcher');
}

btnRadar.addEventListener('click', () => setTool('radar'));
btnLauncher.addEventListener('click', () => setTool('launcher'));
btnUndo.addEventListener('click', () => {
  undoLastUnit(world);
  updateUI();
});
btnStart.addEventListener('click', () => {
  if (startWave(world)) {
    hoverPoint = null;
    accumulator = 0;
    updateUI();
  }
});
resetBtn.addEventListener('click', () => {
  resetToSetup(world);
  accumulator = 0;
  updateUI();
});

const hint = document.createElement('div');
hint.className = 'hint';
hint.textContent =
  'Drag: pan · Scroll/pinch: zoom · Sideways scroll / Q E: rotate · Click: place unit · Space: pause · Shift: slow-mo';
document.body.appendChild(hint);

window.addEventListener('keydown', (e) => {
  if (e.code === 'Digit1') {
    setTool('radar');
  } else if (e.code === 'Digit2') {
    setTool('launcher');
  } else if (e.code === 'KeyZ' && !e.repeat && world.phase === 'setup') {
    undoLastUnit(world);
    updateUI();
  } else if (e.code === 'Space' && !e.repeat && world.phase === 'wave') {
    e.preventDefault();
    world.paused = !world.paused;
  } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
    world.slowMo = true;
  } else if (e.code === 'Enter' && !e.repeat) {
    if (world.phase === 'setup') {
      if (!btnStart.disabled && startWave(world)) {
        hoverPoint = null;
        accumulator = 0;
        updateUI();
      }
    } else {
      resetToSetup(world);
      accumulator = 0;
      updateUI();
    }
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

function updateUI(): void {
  const isSetup = world.phase === 'setup';
  setupBar.style.display = isSetup ? 'flex' : 'none';
  resetBtn.style.display = isSetup ? 'none' : 'block';

  const radars = world.units.filter((u) => u.type === 'radar').length;
  const launchers = world.units.filter((u) => u.type === 'launcher').length;

  if (isSetup) {
    budgetPill.textContent = `Budget: $${world.budget}`;
    btnRadar.disabled = world.budget < unitCost('radar');
    btnLauncher.disabled = world.budget < unitCost('launcher');
    btnUndo.disabled = world.units.length === 0;
    btnStart.disabled = radars === 0;
    btnStart.title = radars === 0 ? 'Place at least one radar to detect incoming missiles' : '';
    statusEl.textContent = `SETUP · Radars: ${radars} · Launchers: ${launchers} · Place units then press Start Wave`;
  } else {
    const tracked = world.missiles.filter((m) => m.status === 'flying' && m.tracked).length;
    const remaining = world.missiles.filter((m) => m.status === 'pending' || m.status === 'flying').length;
    const timeTag = world.paused ? 'PAUSED' : world.slowMo ? 'SLOW-MO' : 'LIVE';
    const done = isWaveComplete(world) ? ' · Wave finished' : '';
    statusEl.textContent = `${timeTag} · Tracked: ${tracked} · Missiles left: ${remaining} · City hits: ${world.cityHits}${done}`;
  }
}

updateUI();

function frame(now: number): void {
  const dtReal = Math.min(CONFIG.sim.maxFrameDt, (now - last) / 1000);
  last = now;

  rig.update(dtReal);

  if (world.phase === 'wave' && !world.paused) {
    const scale = world.slowMo ? CONFIG.sim.slowMoScale : 1;
    accumulator += dtReal * scale;
    while (accumulator >= fixedDt) {
      stepWorld(world, fixedDt);
      accumulator -= fixedDt;
    }
  }

  // Update holographic placement dome preview during setup.
  if (world.phase === 'setup' && hoverPoint) {
    const check = canPlaceUnit(world, selectedTool, hoverPoint.x, hoverPoint.z);
    unitView.setPreview(true, selectedTool, hoverPoint, unitRange(selectedTool), check.ok);
  } else {
    unitView.setPreview(false, selectedTool);
  }

  const alpha = world.paused || world.phase !== 'wave' ? 1 : accumulator / fixedDt;
  unitView.sync(world, dtReal);
  missileView.sync(world, alpha);
  updateUI();

  renderer.render(scene, rig.camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
