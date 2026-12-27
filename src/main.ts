import * as THREE from 'three';
import { BenchmarkRunner } from './benchmark';
import { CONFIG } from './config';
import { BlobShadowView } from './render/blobShadows';
import { CameraRig } from './render/cameraRig';
import { CityEffectsView } from './render/cityEffects';
import { InterceptorView } from './render/interceptorView';
import { MissileView } from './render/missileView';
import { PerfOverlay } from './render/perfOverlay';
import { buildScene } from './render/scene';
import { UnitView } from './render/unitView';
import { computeCoverageMask, type CoverageRadarInput } from './sim/coverage';
import type { CoverageWorkerResponse } from './sim/coverageWorker';
import { hasLineOfSight } from './sim/los';
import { generateTerrain, pickTerrainRay } from './sim/terrain';
import {
  canPlaceUnit,
  cityHealth,
  createWorld,
  fireInterceptor,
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
type GraphicsQuality = 'high' | 'low';

const params = new URLSearchParams(window.location.search);
const savedQuality = (() => {
  try {
    const q = localStorage.getItem('skyfall-graphics');
    return q === 'low' || q === 'high' ? q : null;
  } catch {
    return null;
  }
})();
let graphicsQuality: GraphicsQuality =
  params.get('quality') === 'low' ? 'low' : savedQuality ?? 'high';

const app = document.getElementById('app')!;

const initialPreset = CONFIG.render.presets[graphicsQuality];
const renderer = new THREE.WebGLRenderer({
  antialias: initialPreset.antialias,
  powerPreference: 'high-performance',
});
// Cap pixel ratio at 1 (and scale down on Low preset) to protect integrated GPUs.
renderer.setPixelRatio(Math.min(window.devicePixelRatio, CONFIG.render.maxPixelRatio) * initialPreset.resolutionScale);
renderer.shadowMap.enabled = initialPreset.shadows;
renderer.shadowMap.type = THREE.BasicShadowMap;
// Static terrain/unit shadows: bake only when the scene layout changes.
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.needsUpdate = true;
app.appendChild(renderer.domElement);

const terrain = generateTerrain();
const world = createWorld(terrain);
const { scene, terrainChunks, sun } = buildScene(terrain);
const missileView = new MissileView();
const unitView = new UnitView();
const interceptorView = new InterceptorView();
const cityEffects = new CityEffectsView();
const blobShadows = new BlobShadowView();
scene.add(missileView.group, unitView.group, interceptorView.group, cityEffects.group, blobShadows.mesh);

function rebakeShadows(): void {
  if (renderer.shadowMap.enabled) {
    renderer.shadowMap.needsUpdate = true;
  }
}

// Web Worker for asynchronous radar coverage baking (never stalls a frame on placement).
let coverageWorker: Worker | null = null;
let coverageReqId = 0;
try {
  coverageWorker = new Worker(new URL('./sim/coverageWorker.ts', import.meta.url), { type: 'module' });
  coverageWorker.onmessage = (e: MessageEvent<CoverageWorkerResponse>) => {
    if (e.data.requestId !== coverageReqId) return;
    terrainChunks.updateCoverage(e.data.mask);
    const hasRadar = world.units.some((u) => u.type === 'radar');
    terrainChunks.setCoverageEnabled(hasRadar);
  };
} catch {
  coverageWorker = null;
}

function rebakeRadarCoverage(): void {
  const radars: CoverageRadarInput[] = world.units
    .filter((u) => u.type === 'radar')
    .map((u) => ({ eyePos: u.eyePos, range: u.range }));

  coverageReqId++;
  if (radars.length === 0) {
    terrainChunks.setCoverageEnabled(false);
    return;
  }

  if (coverageWorker) {
    coverageWorker.postMessage({
      requestId: coverageReqId,
      width: terrain.width,
      depth: terrain.depth,
      heights: terrain.heights,
      radars,
      flightAltitude: CONFIG.missiles.flightAltitude,
    });
  } else {
    const mask = computeCoverageMask(terrain, radars, CONFIG.missiles.flightAltitude);
    terrainChunks.updateCoverage(mask);
    terrainChunks.setCoverageEnabled(true);
  }
}

let selectedTool: ToolMode = 'radar';
let selectedUnitId: number | null = null;
let hoveredMissileId: number | null = null;
let hoverPoint: { x: number; y: number; z: number } | null = null;
let lastAlpha = 1;
let seenExplosionId = 0;

const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const projVec = new THREE.Vector3();

function pickTerrain(clientX: number, clientY: number): { x: number; y: number; z: number } | null {
  const rect = renderer.domElement.getBoundingClientRect();
  ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, rig.camera);
  // Step directly through the heightmap instead of raycasting Three.js terrain meshes.
  return pickTerrainRay(terrain, raycaster.ray.origin, raycaster.ray.direction);
}

/** Screen-space pick for a placed radar or launcher within `maxPx` pixels. */
function pickUnit(clientX: number, clientY: number, maxPx = 26): PlacedUnit | null {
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
      renderer.domElement.style.cursor =
        selectedTool === 'select' && pickUnit(clientX, clientY) ? 'pointer' : '';
    } else if (world.phase === 'wave') {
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
    } else {
      hoveredMissileId = null;
      hoverPoint = null;
      renderer.domElement.style.cursor = '';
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
        rebakeShadows();
        if (placed.type === 'radar') rebakeRadarCoverage();
      } else {
        const check = canPlaceUnit(world, selectedTool, pt.x, pt.z);
        if (check.reason) showToast(check.reason);
      }
      updateUI();
      return;
    }

    if (world.phase !== 'wave') return;

    // Wave phase: clicking near a tracked missile fires an interceptor; otherwise select a placed unit.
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

// Red vignette flash on city impact
const damageFlashEl = document.createElement('div');
damageFlashEl.className = 'damage-flash';
document.body.appendChild(damageFlashEl);
let damageFlashTimer = 0;
function triggerDamageFlash(): void {
  damageFlashEl.classList.add('visible');
  window.clearTimeout(damageFlashTimer);
  damageFlashTimer = window.setTimeout(() => damageFlashEl.classList.remove('visible'), 280);
}

// Top HUD bar (City Health, Interceptors Left, Missiles Remaining, Time & Auto-Fire controls)
const hudEl = document.createElement('div');
hudEl.className = 'hud';
hudEl.innerHTML = `
  <div class="hud-left">
    <div class="hud-card" id="hud-health-card">
      <div class="hud-label">City Health</div>
      <div class="health-pips" id="hud-health-pips"></div>
    </div>
    <div class="hud-card">
      <div class="hud-label">Interceptors</div>
      <div class="hud-value" id="hud-ammo">0</div>
    </div>
    <div class="hud-card">
      <div class="hud-label">Missiles Left</div>
      <div class="hud-value" id="hud-missiles">6 / 6</div>
    </div>
    <div class="time-pill" id="hud-time">SETUP</div>
  </div>
  <div class="hud-right">
    <button class="hud-btn" id="btn-graphics" type="button">[G] Graphics: High</button>
    <button class="hud-btn" id="btn-autofire" type="button">[T] Auto-Fire: OFF</button>
    <button class="hud-btn" id="btn-restart-top" type="button" style="display:none">Restart</button>
  </div>
`;
document.body.appendChild(hudEl);

const hudHealthPips = hudEl.querySelector<HTMLDivElement>('#hud-health-pips')!;
const hudAmmo = hudEl.querySelector<HTMLDivElement>('#hud-ammo')!;
const hudMissiles = hudEl.querySelector<HTMLDivElement>('#hud-missiles')!;
const hudTime = hudEl.querySelector<HTMLDivElement>('#hud-time')!;
const btnGraphics = hudEl.querySelector<HTMLButtonElement>('#btn-graphics')!;
const btnAutoFire = hudEl.querySelector<HTMLButtonElement>('#btn-autofire')!;
const btnRestartTop = hudEl.querySelector<HTMLButtonElement>('#btn-restart-top')!;

function applyGraphicsQuality(q: GraphicsQuality): void {
  graphicsQuality = q;
  try {
    localStorage.setItem('skyfall-graphics', q);
  } catch {
    // ignore storage errors
  }
  const preset = CONFIG.render.presets[q];
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, CONFIG.render.maxPixelRatio) * preset.resolutionScale);
  renderer.shadowMap.enabled = preset.shadows;
  sun.castShadow = preset.shadows;
  scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.material && !Array.isArray(mesh.material)) {
      mesh.material.needsUpdate = true;
    }
  });
  renderer.shadowMap.needsUpdate = true;
  resize();
  updateUI();
}

// Brief toast feedback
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

// End-of-wave Win / Lose overlay
const outcomeEl = document.createElement('div');
outcomeEl.className = 'outcome-overlay';
outcomeEl.innerHTML = `
  <div class="outcome-card">
    <div class="outcome-badge" id="outcome-badge">VICTORY</div>
    <h1 class="outcome-title" id="outcome-title">City Defended</h1>
    <p class="outcome-sub" id="outcome-sub"></p>
    <div class="outcome-stats" id="outcome-stats"></div>
    <div class="outcome-actions">
      <button class="start-btn" id="btn-replay-layout" type="button">Replay Wave (Keep Layout)</button>
      <button class="tool-btn" id="btn-new-setup" type="button">New Setup</button>
    </div>
  </div>
`;
document.body.appendChild(outcomeEl);

const outcomeBadge = outcomeEl.querySelector<HTMLDivElement>('#outcome-badge')!;
const outcomeTitle = outcomeEl.querySelector<HTMLHeadingElement>('#outcome-title')!;
const outcomeSub = outcomeEl.querySelector<HTMLParagraphElement>('#outcome-sub')!;
const outcomeStats = outcomeEl.querySelector<HTMLDivElement>('#outcome-stats')!;
const btnReplayLayout = outcomeEl.querySelector<HTMLButtonElement>('#btn-replay-layout')!;
const btnNewSetup = outcomeEl.querySelector<HTMLButtonElement>('#btn-new-setup')!;

function toggleAutoFire(): void {
  world.autoFire = !world.autoFire;
  updateUI();
}

function beginWave(): void {
  if (startWave(world)) {
    hoverPoint = null;
    hoveredMissileId = null;
    seenExplosionId = 0;
    accumulator = 0;
    rebakeShadows();
    rebakeRadarCoverage();
    updateUI();
  }
}

function fullRestart(): void {
  resetToSetup(world);
  selectedUnitId = null;
  hoveredMissileId = null;
  seenExplosionId = 0;
  accumulator = 0;
  rebakeShadows();
  rebakeRadarCoverage();
  updateUI();
}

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
  if (removed) {
    rebakeShadows();
    if (removed.type === 'radar') rebakeRadarCoverage();
  }
  updateUI();
});
btnStart.addEventListener('click', beginWave);
btnGraphics.addEventListener('click', () => applyGraphicsQuality(graphicsQuality === 'high' ? 'low' : 'high'));
btnAutoFire.addEventListener('click', toggleAutoFire);
btnRestartTop.addEventListener('click', fullRestart);
btnReplayLayout.addEventListener('click', beginWave);
btnNewSetup.addEventListener('click', fullRestart);

const perfOverlay = new PerfOverlay(params.has('perf') || params.has('bench'));

const hint = document.createElement('div');
hint.className = 'hint';
hint.textContent =
  'Drag: pan · Scroll/pinch: zoom · Sideways scroll / Q E: rotate · Click missile: fire · T: auto-fire · P: perf · B: bench · Space: pause · Shift: slow-mo';
document.body.appendChild(hint);

const benchRunner = new BenchmarkRunner({
  world,
  rig,
  renderer,
  overlay: perfOverlay,
  beginWave,
  fullRestart,
  syncViews: () => {
    unitView.sync(world, 0);
    missileView.sync(world, 1, rig.camera, hoveredMissileId);
    interceptorView.sync(world, 1);
    blobShadows.sync(world, 1);
    cityEffects.update(world.cityHits, 0, true);
    rebakeShadows();
    renderer.render(scene, rig.camera);
  },
});
(window as unknown as { __skyfallBench?: BenchmarkRunner }).__skyfallBench = benchRunner;

window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyP' && !e.repeat) {
    perfOverlay.toggle();
  } else if (e.code === 'KeyG' && !e.repeat) {
    applyGraphicsQuality(graphicsQuality === 'high' ? 'low' : 'high');
  } else if (e.code === 'KeyB' && !e.repeat && !benchRunner.active) {
    benchRunner.start('manual');
  } else if (e.code === 'KeyT' && !e.repeat) {
    toggleAutoFire();
  } else if (e.code === 'Digit0' || e.code === 'Escape') {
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
    if (removed) {
      rebakeShadows();
      if (removed.type === 'radar') rebakeRadarCoverage();
    }
    updateUI();
  } else if (e.code === 'Space' && !e.repeat && world.phase === 'wave') {
    e.preventDefault();
    world.paused = !world.paused;
  } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
    world.slowMo = true;
  } else if (e.code === 'Enter' && !e.repeat) {
    if (world.phase === 'setup' && !btnStart.disabled) {
      beginWave();
    } else if (world.phase === 'won' || world.phase === 'lost') {
      beginWave();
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

let prevInspectorKey = '';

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
    const key = `m:${hoveredMissile.id}:${hoveredMissile.pos.y.toFixed(1)}:${distCity.toFixed(0)}:${world.autoFire}`;
    if (key === prevInspectorKey) return;
    prevInspectorKey = key;
    inspectorEl.innerHTML = `
      <div class="inspector-title missile-title">Incoming #${hoveredMissile.id} · ${kindLabel}</div>
      <div class="inspector-row"><span>Speed</span><span>${hoveredMissile.speed.toFixed(1)} vox/s</span></div>
      <div class="inspector-row"><span>Altitude</span><span>${hoveredMissile.pos.y.toFixed(1)} m</span></div>
      <div class="inspector-row"><span>To City</span><span>${distCity.toFixed(0)} m</span></div>
      <div class="inspector-foot">${world.autoFire ? 'Auto-Fire active · Click to fire manually' : 'Click to launch interceptor'}</div>
    `;
    inspectorEl.classList.add('visible');
    return;
  }

  const unit = selectedUnitId !== null ? world.units.find((u) => u.id === selectedUnitId) : undefined;
  if (!unit || world.phase === 'won' || world.phase === 'lost') {
    if (prevInspectorKey !== '') {
      prevInspectorKey = '';
      inspectorEl.classList.remove('visible');
    }
    return;
  }

  if (unit.type === 'radar') {
    const trackingCount =
      world.phase === 'wave'
        ? world.missiles.filter(
            (m) => m.status === 'flying' && hasLineOfSight(world.terrain, unit.eyePos, m.pos, unit.range),
          ).length
        : 0;
    const key = `r:${unit.id}:${world.phase}:${trackingCount}`;
    if (key === prevInspectorKey) return;
    prevInspectorKey = key;
    inspectorEl.innerHTML = `
      <div class="inspector-title radar-title">Radar #${unit.id}</div>
      <div class="inspector-row"><span>Range</span><span>${unit.range} m</span></div>
      <div class="inspector-row"><span>Dish Elevation</span><span>${unit.eyePos.y.toFixed(1)} m</span></div>
      <div class="inspector-row"><span>Tracking</span><span>${world.phase === 'wave' ? `${trackingCount} active` : 'Standby'}</span></div>
      <div class="inspector-row"><span>Cost</span><span>$${unit.cost}</span></div>
    `;
  } else {
    const key = `l:${unit.id}:${unit.ammo}`;
    if (key === prevInspectorKey) return;
    prevInspectorKey = key;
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

function renderHealthPips(hp: number, maxHp: number): void {
  const tone = hp >= 3 ? 'good' : hp === 2 ? 'warn' : 'crit';
  let html = '';
  for (let i = 0; i < maxHp; i++) {
    html += `<span class="pip ${i < hp ? `filled ${tone}` : ''}"></span>`;
  }
  html += `<span class="pip-text">${hp}/${maxHp}</span>`;
  hudHealthPips.innerHTML = html;
}

// Dirty-check cache so HUD DOM nodes are never written unless values change.
const hudCache = {
  phase: '',
  hp: -1,
  ammoText: '',
  missilesText: '',
  timeKey: '',
  graphics: '',
  autoFire: '',
  budgetKey: '',
  outcomeVisible: false,
  lastOutcomePhase: 'setup',
};

function updateUI(): void {
  const isSetup = world.phase === 'setup';
  const isEnded = world.phase === 'won' || world.phase === 'lost';

  if (hudCache.phase !== world.phase) {
    hudCache.phase = world.phase;
    setupBar.style.display = isSetup ? 'flex' : 'none';
    btnRestartTop.style.display = isSetup ? 'none' : 'inline-block';
  }

  const hp = cityHealth(world);
  if (hudCache.hp !== hp) {
    hudCache.hp = hp;
    renderHealthPips(hp, CONFIG.city.maxHealth);
  }

  const ammo = totalAmmoRemaining(world);
  const inAir = world.interceptors.filter((ic) => ic.status === 'flying').length;
  const ammoText = inAir > 0 ? `${ammo} (${inAir} in air)` : `${ammo}`;
  if (hudCache.ammoText !== ammoText) {
    hudCache.ammoText = ammoText;
    hudAmmo.textContent = ammoText;
  }

  const remaining = world.missiles.filter((m) => m.status === 'pending' || m.status === 'flying').length;
  const tracked = world.missiles.filter((m) => m.status === 'flying' && m.tracked).length;
  const missilesText =
    world.phase === 'wave' && tracked > 0
      ? `${remaining} / ${CONFIG.missiles.count} (${tracked} tracked)`
      : `${remaining} / ${CONFIG.missiles.count}`;
  if (hudCache.missilesText !== missilesText) {
    hudCache.missilesText = missilesText;
    hudMissiles.textContent = missilesText;
  }

  const timeTag = isSetup
    ? 'SETUP'
    : world.phase === 'won'
      ? 'VICTORY'
      : world.phase === 'lost'
        ? 'DEFEAT'
        : world.paused
          ? 'PAUSED'
          : world.slowMo
            ? 'SLOW-MO'
            : 'LIVE';
  const timeCls = isSetup
    ? 'setup'
    : world.phase === 'won'
      ? 'won'
      : world.phase === 'lost'
        ? 'lost'
        : world.paused
          ? 'paused'
          : world.slowMo
            ? 'slowmo'
            : 'live';
  if (hudCache.timeKey !== timeTag) {
    hudCache.timeKey = timeTag;
    hudTime.className = `time-pill ${timeCls}`;
    hudTime.textContent = timeTag;
  }

  const gfxText = `[G] Graphics: ${graphicsQuality === 'high' ? 'High' : 'Low'}`;
  if (hudCache.graphics !== gfxText) {
    hudCache.graphics = gfxText;
    btnGraphics.textContent = gfxText;
  }

  const afText = `[T] Auto-Fire: ${world.autoFire ? 'ON' : 'OFF'}`;
  if (hudCache.autoFire !== afText) {
    hudCache.autoFire = afText;
    btnAutoFire.textContent = afText;
    btnAutoFire.classList.toggle('active-toggle', world.autoFire);
  }

  if (isSetup) {
    const radars = world.units.filter((u) => u.type === 'radar').length;
    const budgetKey = `${world.budget}:${world.units.length}:${radars}`;
    if (hudCache.budgetKey !== budgetKey) {
      hudCache.budgetKey = budgetKey;
      budgetPill.textContent = `Budget: $${world.budget}`;
      btnRadar.disabled = world.budget < unitCost('radar');
      btnLauncher.disabled = world.budget < unitCost('launcher');
      btnUndo.disabled = world.units.length === 0;
      btnStart.disabled = radars === 0;
      btnStart.title = radars === 0 ? 'Place at least one radar to detect incoming missiles' : '';
    }
  }

  if (hudCache.outcomeVisible !== isEnded) {
    hudCache.outcomeVisible = isEnded;
    outcomeEl.classList.toggle('visible', isEnded);
  }
  if (isEnded && hudCache.lastOutcomePhase !== world.phase) {
    const won = world.phase === 'won';
    const destroyed = world.missiles.filter((m) => m.status === 'destroyed').length;
    const spent = CONFIG.economy.startingBudget - world.budget;
    outcomeBadge.textContent = won ? 'VICTORY' : 'DEFEAT';
    outcomeBadge.className = `outcome-badge ${won ? 'won' : 'lost'}`;
    outcomeTitle.textContent = won ? 'City Defended' : 'City Destroyed';
    outcomeSub.textContent = won
      ? 'You cleared the wave with the city still standing.'
      : 'Four missiles struck the city. Adjust your radar & launcher positions and try again.';
    outcomeStats.innerHTML = `
      <div class="stat-box"><span>Intercepted</span><strong>${destroyed} / ${CONFIG.missiles.count}</strong></div>
      <div class="stat-box"><span>City Health</span><strong>${hp} / ${CONFIG.city.maxHealth}</strong></div>
      <div class="stat-box"><span>Interceptors Fired</span><strong>${world.interceptorsFired}</strong></div>
      <div class="stat-box"><span>Budget Spent</span><strong>$${spent} / $${CONFIG.economy.startingBudget}</strong></div>
    `;
  }
  hudCache.lastOutcomePhase = world.phase;

  updateInspector();
}

function handleNewExplosions(): void {
  for (const ex of world.explosions) {
    if (ex.id <= seenExplosionId) continue;
    seenExplosionId = ex.id;
    if (ex.kind === 'city') {
      rig.addShake(CONFIG.explosions.cityHitShake);
      triggerDamageFlash();
    } else if (ex.kind === 'intercept') {
      rig.addShake(CONFIG.explosions.interceptShake);
    }
  }
}

updateUI();

if (params.has('bench')) {
  benchRunner.start(params.get('bench') || 'auto');
}

function frame(now: number): void {
  const frameStart = performance.now();
  const rawFrameMs = now - last;
  const dtReal = Math.min(CONFIG.sim.maxFrameDt, rawFrameMs / 1000);
  last = now;

  if (!benchRunner.active) {
    rig.update(dtReal);
  }

  const simStart = performance.now();
  if (world.phase === 'wave' && !world.paused) {
    const scale = world.slowMo ? CONFIG.sim.slowMoScale : 1;
    accumulator += dtReal * scale;
    while (accumulator >= fixedDt) {
      stepWorld(world, fixedDt);
      accumulator -= fixedDt;
      if (world.phase !== 'wave') break;
    }
  }
  const simMs = performance.now() - simStart;

  handleNewExplosions();

  // Update holographic placement dome preview during setup.
  if (world.phase === 'setup' && selectedTool !== 'select' && hoverPoint) {
    const check = canPlaceUnit(world, selectedTool, hoverPoint.x, hoverPoint.z);
    unitView.setPreview(true, selectedTool, hoverPoint, unitRange(selectedTool), check.ok);
  } else {
    unitView.setPreview(false, 'radar');
  }

  // Show holographic dome for selected unit.
  const selectedUnit =
    selectedUnitId !== null && (world.phase === 'setup' || world.phase === 'wave')
      ? (world.units.find((u) => u.id === selectedUnitId) ?? null)
      : null;
  unitView.setSelectedUnit(selectedUnit);

  lastAlpha = world.paused || world.phase !== 'wave' ? 1 : accumulator / fixedDt;
  unitView.sync(world, dtReal);
  missileView.sync(world, lastAlpha, rig.camera, hoveredMissileId);
  interceptorView.sync(world, lastAlpha);
  blobShadows.sync(world, lastAlpha);
  cityEffects.update(world.cityHits, dtReal, world.paused);
  updateUI();

  renderer.render(scene, rig.camera);
  const workMs = performance.now() - frameStart;
  perfOverlay.record(now, rawFrameMs, simMs, renderer);
  benchRunner.tick(dtReal, rawFrameMs, workMs, simMs);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
