import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { getSharedUnitMaterial } from '../../render/modelRegistry';
import {
  setNavalWireframe,
  type DestroyerModelRig,
  type LowerHullColorId,
  type NavalSchemeId,
} from '../destroyers';
import {
  S400_MODELS,
  getSharedS400Material,
  type S400ModelRig,
} from './index';

type ViewPreset = 'front' | 'side' | 'top' | 'underside' | 'threequarter';

const host = document.getElementById('canvas-host') as HTMLDivElement;
const modelSelect = document.getElementById('model-select') as HTMLSelectElement;
const navalColorPanel = document.getElementById('naval-color-panel') as HTMLDivElement;
const schemeSelect = document.getElementById('scheme-select') as HTMLSelectElement;
const lowerHullSelect = document.getElementById('lower-hull-select') as HTMLSelectElement;
const controlsContainer = document.getElementById('controls-container') as HTMLDivElement;
const toggleGrid = document.getElementById('toggle-grid') as HTMLInputElement;
const toggleWireframe = document.getElementById('toggle-wireframe') as HTMLInputElement;
const toggleTurntable = document.getElementById('toggle-turntable') as HTMLInputElement;
const triCountEl = document.getElementById('tri-count') as HTMLSpanElement;
const dimReadoutEl = document.getElementById('dim-readout') as HTMLSpanElement;
const viewButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-view]'));

// Scene setup matching Skyfall's bright daylight palette
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xcbd5e1);

const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.2, 1600);

// Low-power WebGL setup for laptops without a dedicated GPU
const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'low-power',
  preserveDrawingBuffer: true,
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.BasicShadowMap;
host.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = false; // Allows true 0%-CPU on-demand rendering when idle
controls.maxPolarAngle = Math.PI * 0.98; // Allow orbiting underneath aircraft
controls.minDistance = 3;
controls.maxDistance = 750;

// Lighting (aligned with src/render/scene.ts + underside fill light)
const hemi = new THREE.HemisphereLight(0xdfefff, 0x5c6b7a, 1.2);
scene.add(hemi);

const sun = new THREE.DirectionalLight(0xfff4dc, 2.0);
sun.position.set(16, 26, -14);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.camera.left = -14;
sun.shadow.camera.right = 14;
sun.shadow.camera.top = 14;
sun.shadow.camera.bottom = -14;
sun.shadow.camera.near = 2;
sun.shadow.camera.far = 70;
sun.shadow.bias = -0.0008;
scene.add(sun);

const fill = new THREE.DirectionalLight(0xc7dff8, 0.75);
fill.position.set(-14, -8, 16);
scene.add(fill);

// Ground plane + 1 m grid
const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(80, 80),
  new THREE.ShadowMaterial({ opacity: 0.22 }),
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

const grid = new THREE.GridHelper(30, 30, 0x475569, 0x94a3b8);
grid.position.y = 0.005;
scene.add(grid);

// Wrapper pivot so CoM-centered aircraft rest cleanly on the ground or bank in mid-air
const stagePivot = new THREE.Group();
scene.add(stagePivot);

let currentRig: S400ModelRig | null = null;
let currentTarget = new THREE.Vector3(0, 2.0, 0);
let currentRadius = 9;
let renderQueued = false;
let turntableActive = false;
let turntablePhase = 0;
let lastFrameTime = 0;

/** Render only when camera, model, or UI changes (0% idle CPU when turntable is off). */
function requestRender(): void {
  if (turntableActive || renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    controls.update();
    renderer.render(scene, camera);
  });
}

function turntableLoop(now: number): void {
  if (!turntableActive) return;
  const dt = lastFrameTime > 0 ? Math.min(0.05, (now - lastFrameTime) / 1000) : 0;
  lastFrameTime = now;
  turntablePhase += dt;

  // Smooth banking flight showcase for aircraft; level turntable for ships/vehicles
  const isAirborne =
    currentRig &&
    !currentRig.id.startsWith('carrier') &&
    !currentRig.id.startsWith('destroyer') &&
    !currentRig.id.startsWith('fleet') &&
    !currentRig.id.startsWith('launcher');
  stagePivot.rotation.y = turntablePhase * (isAirborne ? 0.55 : 0.3);
  stagePivot.rotation.z = isAirborne
    ? Math.sin(turntablePhase * 1.0) * THREE.MathUtils.degToRad(26)
    : 0;
  stagePivot.rotation.x = isAirborne
    ? Math.sin(turntablePhase * 0.7) * THREE.MathUtils.degToRad(6)
    : 0;
  if (currentRig?.parts.rotodome) {
    currentRig.parts.rotodome.rotation.y = turntablePhase * 1.4;
  }
  if (currentRig?.parts.searchRadar) {
    currentRig.parts.searchRadar.rotation.y = turntablePhase * 1.2;
  }
  if (currentRig?.parts.aftRadar) {
    currentRig.parts.aftRadar.rotation.y = -turntablePhase * 1.8;
  }

  controls.update();
  renderer.render(scene, camera);
  requestAnimationFrame(turntableLoop);
}

controls.addEventListener('change', requestRender);

function alignModelToStage(): void {
  if (!currentRig) return;
  stagePivot.rotation.set(0, 0, 0);
  stagePivot.position.set(0, 0, 0);
  currentRig.root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(currentRig.root);

  if (turntableActive) {
    // Hover cleanly in mid-air while banking so wingtips never clip the ground grid
    stagePivot.position.y = Math.max(3.6, -box.min.y + 2.2);
  } else if (box.min.y < -0.01) {
    // CoM-origin aircraft: rest tires directly on y = 0 when parked, or hover at y = 2.4m when gear is up
    const gearCtrl = currentRig.controls.find((c) => c.name === 'gear');
    const gearSlider = controlsContainer.querySelector<HTMLInputElement>('input[data-control="gear"]');
    const isGearUp = gearCtrl && gearSlider && Number(gearSlider.value) <= 0.05;
    stagePivot.position.y = isGearUp ? 2.4 : -box.min.y;
  }
}

function computeBounds(obj: THREE.Object3D): {
  center: THREE.Vector3;
  size: THREE.Vector3;
  radius: number;
} {
  obj.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(obj);
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);
  const radius = Math.max(size.x, size.y, size.z) * 0.62;
  return { center, size, radius: Math.max(radius, 1.8) };
}

function setCameraView(preset: ViewPreset): void {
  viewButtons.forEach((btn) => btn.classList.toggle('active', btn.dataset.view === preset));

  const d = currentRadius * 2.1;
  const t = currentTarget;
  controls.target.copy(t);

  if (preset === 'front') {
    camera.position.set(t.x, t.y + 0.5, t.z - d);
  } else if (preset === 'side') {
    camera.position.set(t.x + d * 1.05, t.y + 0.4, t.z);
  } else if (preset === 'top') {
    camera.position.set(t.x, t.y + d * 1.25, t.z + 0.01);
  } else if (preset === 'underside') {
    // Low upward angle showing belly, intakes, delta wings, and gear bays
    camera.position.set(t.x + d * 0.25, Math.max(-d * 0.75, t.y - d * 0.9), t.z - d * 0.45);
  } else {
    camera.position.set(t.x + d * 0.78, t.y + d * 0.36, t.z + d * 0.72);
  }
  requestRender();
}

function updateDimensionsReadout(): void {
  if (!currentRig) return;
  const { size } = computeBounds(currentRig.root);
  dimReadoutEl.textContent = `${size.x.toFixed(1)} × ${size.y.toFixed(1)} × ${size.z.toFixed(1)} m`;
}

function loadModel(modelId: string): void {
  const entry = S400_MODELS.find((m) => m.id === modelId) ?? S400_MODELS[0];
  if (!entry) return;

  if (currentRig) {
    stagePivot.remove(currentRig.root);
  }

  currentRig = entry.build(true);
  stagePivot.add(currentRig.root);

  // Show Naval Colour Picker when viewing any destroyer or the fleet comparison
  const destroyerRig = currentRig as Partial<DestroyerModelRig>;
  const hasNavalSchemes = typeof destroyerRig.setColorScheme === 'function';
  navalColorPanel.style.display = hasNavalSchemes ? 'flex' : 'none';
  if (hasNavalSchemes && destroyerRig.state) {
    schemeSelect.value = destroyerRig.state.scheme;
    lowerHullSelect.value = destroyerRig.state.lowerHull;
  }

  // Build moving-part sliders first so gear state can inform stage alignment
  controlsContainer.innerHTML = '';
  for (const ctrl of currentRig.controls) {
    const row = document.createElement('div');
    row.className = 'row';

    const label = document.createElement('label');
    const titleSpan = document.createElement('span');
    titleSpan.textContent = ctrl.label;
    const valSpan = document.createElement('span');
    valSpan.textContent = `${ctrl.defaultValue}${ctrl.unit}`;
    label.append(titleSpan, valSpan);

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = String(ctrl.min);
    slider.max = String(ctrl.max);
    slider.step = String(ctrl.step);
    slider.value = String(ctrl.defaultValue);
    slider.dataset.control = ctrl.name;

    slider.addEventListener('input', () => {
      const val = Number(slider.value);
      ctrl.apply(val);
      valSpan.textContent = `${val}${ctrl.unit}`;
      if (ctrl.name === 'gear') {
        alignModelToStage();
      }
      updateDimensionsReadout();
      requestRender();
    });

    row.append(label, slider);
    controlsContainer.appendChild(row);
  }

  alignModelToStage();
  const bounds = computeBounds(stagePivot);
  currentTarget.copy(bounds.center);
  currentRadius = bounds.radius;

  // Dynamically fit directional shadow frustum & grid scale to current model (supports 308 m carrier!)
  const shadowSpan = Math.max(14, currentRadius * 1.35);
  sun.shadow.camera.left = -shadowSpan;
  sun.shadow.camera.right = shadowSpan;
  sun.shadow.camera.top = shadowSpan;
  sun.shadow.camera.bottom = -shadowSpan;
  sun.shadow.camera.far = Math.max(80, shadowSpan * 4);
  sun.shadow.camera.updateProjectionMatrix();
  const gridScale = currentRadius > 60 ? 12 : currentRadius > 20 ? 3 : 1;
  grid.scale.setScalar(gridScale);
  ground.scale.setScalar(gridScale);

  const tris = currentRig.triangleCount;
  const limit = entry.maxTriangles ?? 5000;
  triCountEl.textContent = `${tris.toLocaleString()} / ${limit.toLocaleString()}`;
  triCountEl.className = tris <= limit ? 'tri-ok' : 'tri-over';

  updateDimensionsReadout();
  requestRender();
}

for (const entry of S400_MODELS) {
  const opt = document.createElement('option');
  opt.value = entry.id;
  opt.textContent = entry.name;
  modelSelect.appendChild(opt);
}

modelSelect.addEventListener('change', () => {
  loadModel(modelSelect.value);
  setCameraView('threequarter');
});

toggleGrid.addEventListener('change', () => {
  grid.visible = toggleGrid.checked;
  requestRender();
});

toggleWireframe.addEventListener('change', () => {
  const wf = toggleWireframe.checked;
  getSharedS400Material().wireframe = wf;
  getSharedUnitMaterial().wireframe = wf;
  setNavalWireframe(wf);
  requestRender();
});

function applySelectedNavalColors(): void {
  const rig = currentRig as Partial<DestroyerModelRig> | null;
  if (rig && typeof rig.setColorScheme === 'function') {
    rig.setColorScheme(
      schemeSelect.value as NavalSchemeId,
      lowerHullSelect.value as LowerHullColorId,
    );
    requestRender();
  }
}
schemeSelect.addEventListener('change', applySelectedNavalColors);
lowerHullSelect.addEventListener('change', applySelectedNavalColors);

toggleTurntable.addEventListener('change', () => {
  turntableActive = toggleTurntable.checked;
  alignModelToStage();
  const bounds = computeBounds(stagePivot);
  currentTarget.copy(bounds.center);
  controls.target.copy(currentTarget);

  if (turntableActive) {
    lastFrameTime = 0;
    requestAnimationFrame(turntableLoop);
  } else {
    turntablePhase = 0;
    stagePivot.rotation.set(0, 0, 0);
    requestRender();
  }
});

viewButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    setCameraView(btn.dataset.view as ViewPreset);
  });
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  requestRender();
});

const params = new URLSearchParams(window.location.search);
const initModel = params.get('model') ?? S400_MODELS[0]?.id ?? 'rafale';
const initView = (params.get('view') as ViewPreset | null) ?? 'threequarter';

modelSelect.value = initModel;
loadModel(initModel);
setCameraView(initView);
