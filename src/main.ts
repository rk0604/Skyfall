import * as THREE from 'three';
import { CONFIG } from './config';
import { CameraRig } from './render/cameraRig';
import { InterceptorView } from './render/interceptorView';
import { MissileView } from './render/missileView';
import { buildScene } from './render/scene';
import { UnitView } from './render/unitView';
import { hasLineOfSight } from './sim/los';
import { generateTerrain, heightAt } from './sim/terrain';
import {
  canPlaceUnit,
  createWorld,
  fireInterceptor,
  isWaveComplete,
  placeUnit,
  resetToSetup,
  startWave,
  stepWorld,
  totalAmmoRemaining,
  undoLastUnit,
  unitCost,
  unitRange,
  type PlacedUnit,
  type UnitType,
} from './sim/world';

type ToolMode = 'select' | UnitType;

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
const interceptorView = new InterceptorView();
scene.add(missileView.group, unitView.group, interceptorView.group);

let selectedTool: ToolMode = 'radar';
let selectedUnitId: number | null = null;
let hoveredMissileId: number | null = null;
let hoverPoint: { x: number; y: number; z: number } | null = null;
let lastAlpha = 1;

const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const projVec = new THREE.Vector3();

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

/** Screen-space pick for a placed radar or launcher within `maxPx` pixels. */
function pickUnit(clientX: number, clientY: number, maxPx = 24): PlacedUnit | null {
  const rect = renderer.domElement.getBoundingClientRect();
  let best: PlacedUnit | null = null;
  let bestDistSq = maxPx * maxPx;

  for (const u of world.units) {
    projVec.set(u.pos.x, u.pos.y + 2.2, u.pos.z).project(rig.camera);
    if (projVec.z > 1) continue;
    const sx = rect.left + (projVec.x * 0.5 + 0.5) * rect.width;
    const sy = rect.top + (-projVec.y * 0.5 + 0.5) * rect.height;
    const dSq = (sx - clientX) ** 2 + (sy - clientY) ** 2;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      best = u;
    }
  }
  return best;
}

const rig = new CameraRig(renderer.domElement, {
  bounds: { width: terrain.width, depth: terrain.depth },
  onHover: (clientX, clientY) => {
    if (world.phase === 'setup') {
      hoveredMissileId = null;
      hoverPoint = selectedTool === 'select' ? null : pickTerrain(clientX, clientY);
      renderer.domElement.style.cursor = selectedTool === 'select' && pickUnit(clientX, clientY) ? 'pointer' : '';
    } else {
      hoverPoint = null;
      const m = missileView.pickTrackedMissile(
        clientX,
        clientY,
        rig.camera,
        renderer.domElement,
        world,
        lastAlpha,
      );
      hoveredMissileId = m ? m.id : null;
      if (m) {
        renderer.domElement.style.cursor = 'crosshair';
      } else if (pickUnit(clientX, clientY)) {
        renderer.domElement.style.cursor = 'pointer';
      } else {
        renderer.domElement.style.cursor = '';
      }
    }
  },
  onClick: (clientX, clientY) => {
    if (world.phase === 'setup') {
      if (selectedTool === 'select') {
        const u = pickUnit(clientX, clientY);
        selectedUnitId = u ? u.id : null;
        updateUI();
        return;
      }
      const pt = pickTerrain(clientX, clientY);
      if (!pt) return;
      const placed = placeUnit(world, selectedTool, pt.x, pt.z);
      if (placed) {
        selectedUnitId = null;
      } else {
        const check = canPlaceUnit(world, selectedTool, pt.x, pt.z);
        if (check.reason) showToast(check.reason);
      }
      updateUI();
      return;
    }

    // Wave phase: clicking a tracked missile fires an interceptor; otherwise select a placed unit.
    const missile = missileView.pickTrackedMissile(
      clientX,
      clientY,
      rig.camera,
      renderer.domElement,
      world,
      lastAlpha,
    );
    if (missile) {
      const res = fireInterceptor(world, missile.id);
      if (!res.ok && res.reason) {
        showToast(res.reason);
      }
      updateUI();
      return;
    }

    const u = pickUnit(clientX, clientY);
    selectedUnitId = u ? u.id : null;
    updateUI();
  },
});

// Top-left status badge
const statusEl = document.createElement('div');
statusEl.className = 'status-badge';
document.body.appendChild(statusEl);

// Brief toast feedback (e.g. "Target out of launcher range")
const toastEl = document.createElement('div');
toastEl.className = 'toast';
document.body.appendChild(toastEl);
let toastTimer = 0;
function showToast(msg: string): void {
  toastEl.textContent = msg;
  toastEl.classList.add('visible');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('visible'), 1800);
}

// Bottom-right inspector card for selected unit or hovered tracked missile
const inspectorEl = document.createElement('div');
inspectorEl.className = 'inspector';
document.body.appendChild(inspectorEl);

// Setup toolbar (visible during setup phase)
const setupBar = document.createElement('div');
setupBar.className = 'setup-bar';
setupBar.innerHTML = `
  <div class="budget-pill" id="budget-pill"></div>
  <button class="tool-btn" id="btn-select" type="button">[0] Select</button>
  <button class="tool-btn active" id="btn-radar" type="button">[1] Radar ($${CONFIG.radar.cost})</button>
  <button class="tool-btn" id="btn-launcher" type="button">[2] Launcher ($${CONFIG.launcher.cost})</button>
  <button class="tool-btn secondary" id="btn-undo" type="button">[Z] Undo</button>
  <button class="start-btn" id="btn-start" type="button">Start Wave</button>
`;
document.body.appendChild(setupBar);

const budgetPill = setupBar.querySelector<HTMLDivElement>('#budget-pill')!;
const btnSelect = setupBar.querySelector<HTMLButtonElement>('#btn-select')!;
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

function setTool(tool: ToolMode): void {
  selectedTool = tool;
  if (tool !== 'select') {
    selectedUnitId = null;
  } else {
    hoverPoint = null;
  }
  btnSelect.classList.toggle('active', tool === 'select');
  btnRadar.classList.toggle('active', tool === 'radar');
  btnLauncher.classList.toggle('active', tool === 'launcher');
  updateUI();
}

btnSelect.addEventListener('click', () => setTool('select'));
btnRadar.addEventListener('click', () => setTool('radar'));
btnLauncher.addEventListener('click', () => setTool('launcher'));
btnUndo.addEventListener('click', () => {
  const removed = undoLastUnit(world);
  if (removed && removed.id === selectedUnitId) selectedUnitId = null;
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
  selectedUnitId = null;
  hoveredMissileId = null;
  accumulator = 0;
  updateUI();
});

const hint = document.createElement('div');
hint.className = 'hint';
hint.textContent =
  'Drag: pan · Scroll/pinch: zoom · Sideways scroll / Q E: rotate · Click missile: fire · Click unit: inspect dome · Space: pause · Shift: slow-mo';
document.body.appendChild(hint);

window.addEventListener('keydown', (e) => {
  if (e.code === 'Digit0' || e.code === 'Escape') {
    if (world.phase === 'setup') {
      setTool('select');
    } else {
      selectedUnitId = null;
      updateUI();
    }
  } else if (e.code === 'Digit1' && world.phase === 'setup') {
    setTool('radar');
  } else if (e.code === 'Digit2' && world.phase === 'setup') {
    setTool('launcher');
  } else if (e.code === 'KeyZ' && !e.repeat && world.phase === 'setup') {
    const removed = undoLastUnit(world);
    if (removed && removed.id === selectedUnitId) selectedUnitId = null;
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
      selectedUnitId = null;
      hoveredMissileId = null;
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

function updateInspector(): void {
  const hoveredMissile =
    world.phase === 'wave' && hoveredMissileId !== null
      ? world.missiles.find((m) => m.id === hoveredMissileId && m.status === 'flying' && m.tracked)
      : undefined;

  if (hoveredMissile) {
    const distCity = Math.hypot(hoveredMissile.pos.x - CONFIG.city.x, hoveredMissile.pos.z - CONFIG.city.z);
    const kindLabel =
      hoveredMissile.kind === 'boost-glide'
        ? 'Boost-Glide'
        : hoveredMissile.kind === 'aeroballistic'
          ? 'Aeroballistic'
          : 'Cruise';
    inspectorEl.innerHTML = `
      <div class="inspector-title missile-title">Incoming #${hoveredMissile.id} · ${kindLabel}</div>
      <div class="inspector-row"><span>Speed</span><span>${hoveredMissile.speed.toFixed(1)} vox/s</span></div>
      <div class="inspector-row"><span>Altitude</span><span>${hoveredMissile.pos.y.toFixed(1)} m</span></div>
      <div class="inspector-row"><span>To City</span><span>${distCity.toFixed(0)} m</span></div>
      <div class="inspector-foot">Click to launch interceptor</div>
    `;
    inspectorEl.classList.add('visible');
    return;
  }

  const unit = selectedUnitId !== null ? world.units.find((u) => u.id === selectedUnitId) : undefined;
  if (!unit) {
    inspectorEl.classList.remove('visible');
    return;
  }

  if (unit.type === 'radar') {
    const trackingCount =
      world.phase === 'wave'
        ? world.missiles.filter(
            (m) => m.status === 'flying' && hasLineOfSight(world.terrain, unit.eyePos, m.pos, unit.range),
          ).length
        : 0;
    inspectorEl.innerHTML = `
      <div class="inspector-title radar-title">Radar #${unit.id}</div>
      <div class="inspector-row"><span>Range</span><span>${unit.range} m</span></div>
      <div class="inspector-row"><span>Dish Elevation</span><span>${unit.eyePos.y.toFixed(1)} m</span></div>
      <div class="inspector-row"><span>Tracking</span><span>${world.phase === 'wave' ? `${trackingCount} active` : 'Standby'}</span></div>
      <div class="inspector-row"><span>Cost</span><span>$${unit.cost}</span></div>
    `;
  } else {
    inspectorEl.innerHTML = `
      <div class="inspector-title launcher-title">Launcher #${unit.id}</div>
      <div class="inspector-row"><span>Interceptors</span><span>${unit.ammo} / ${unit.maxAmmo}</span></div>
      <div class="inspector-row"><span>Range</span><span>${unit.range} m</span></div>
      <div class="inspector-row"><span>Elevation</span><span>${unit.pos.y.toFixed(1)} m</span></div>
      <div class="inspector-row"><span>Cost</span><span>$${unit.cost}</span></div>
    `;
  }
  inspectorEl.classList.add('visible');
}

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
    const ammo = totalAmmoRemaining(world);
    const timeTag = world.paused ? 'PAUSED' : world.slowMo ? 'SLOW-MO' : 'LIVE';
    const done = isWaveComplete(world) ? ' · Wave finished' : '';
    statusEl.textContent = `${timeTag} · Interceptors: ${ammo} · Tracked: ${tracked} · Missiles left: ${remaining} · City hits: ${world.cityHits}${done}`;
  }

  updateInspector();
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
  if (world.phase === 'setup' && selectedTool !== 'select' && hoverPoint) {
    const check = canPlaceUnit(world, selectedTool, hoverPoint.x, hoverPoint.z);
    unitView.setPreview(true, selectedTool, hoverPoint, unitRange(selectedTool), check.ok);
  } else {
    unitView.setPreview(false, 'radar');
  }

  // Show holographic dome for selected unit.
  const selectedUnit =
    selectedUnitId !== null ? (world.units.find((u) => u.id === selectedUnitId) ?? null) : null;
  unitView.setSelectedUnit(selectedUnit);

  lastAlpha = world.paused || world.phase !== 'wave' ? 1 : accumulator / fixedDt;
  unitView.sync(world, dtReal);
  missileView.sync(world, lastAlpha, rig.camera, hoveredMissileId);
  interceptorView.sync(world, lastAlpha);
  updateUI();

  renderer.render(scene, rig.camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
