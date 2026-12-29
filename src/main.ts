import * as THREE from 'three';
import { BenchmarkRunner } from './benchmark';
import { CONFIG } from './config';
import { AirForceView } from './render/airForceView';
import { BlobShadowView } from './render/blobShadows';
import { CameraDirector } from './render/cameraDirector';
import { CameraRig } from './render/cameraRig';
import { CityEffectsView } from './render/cityEffects';
import { CityView } from './render/cityView';
import { FacilitiesView } from './render/facilitiesView';
import { InterceptorView } from './render/interceptorView';
import { MinimapView } from './render/minimap';
import { MissileView } from './render/missileView';
import { NavalView } from './render/navalView';
import { PerfOverlay } from './render/perfOverlay';
import { PortView } from './render/portView';
import { RoadView } from './render/roadView';
import { buildScene } from './render/scene';
import { Stress9View } from './render/stress9View';
import { buildTerrainChunksAsync } from './render/terrainMesh';
import { UnitIconView } from './render/unitIcons';
import { UnitView } from './render/unitView';
import { VersusView } from './render/versusView';
import {
  getInterceptorDef,
  getRadarDef,
  INTERCEPTOR_CATALOG,
  RADAR_CATALOG,
  type InterceptorVariantId,
  type RadarVariantId,
} from './sim/catalog';
import { computeCoverageMask, type CoverageRadarInput } from './sim/coverage';
import type { CoverageWorkerResponse } from './sim/coverageWorker';
import {
  powerPlantRadarRefreshMult,
  powerPlantReloadSpeedMult,
} from './sim/facilities';
import { hasRadarDetection } from './sim/los';
import {
  evaluateRoadSegment,
  snapRoadPoint,
  type RoadEvaluation,
} from './sim/roads';
import { SHIP_CLASS_LIST, type ShipClassId } from './sim/naval';
import { Stress9Scenario } from './sim/stress9';
import { workingCraneCount } from './sim/port';
import { generateTerrainAsync, pickTerrainRay } from './sim/terrain';
import { generateVersusTerrain } from './sim/versus/versusTerrain';
import type { VersusUnitKind } from './sim/versus/types';
import {
  applyVersusCommand,
  createVersusWorld,
  initializeVersusBases,
  stepVersusWorld,
  type VersusWorld,
} from './sim/versus/versusWorld';
import {
  createVersusAi,
  stepVersusAi,
  type VersusAiController,
  type VersusAiDifficulty,
} from './sim/versus/versusAi';
import {
  applySyncPacket,
  createGuestMirror,
  stepGuestSmoothing,
  type GuestMirror,
} from './sim/versus/versusSync';
import {
  hostVersusRoom,
  joinVersusRoom,
  type NetStatus,
  type VersusNetSession,
} from './net/versusNet';
import type { VersusCommand } from './sim/versus/commands';
import {
  ammoRemainingByVariant,
  buyAirUnit,
  buyFriendlyShip,
  canPlaceUnit,
  cityHealth,
  commandAirUnitPatrol,
  commandAirUnitRtb,
  commandAirUnitTarget,
  commandShipMove,
  commandShipTarget,
  createWorld,
  estimateHitChanceForMissile,
  fireInterceptor,
  fireInterceptorAtCarrierAir,
  getLauncherTruck,
  getReactionProgress,
  placeRoadSegment,
  placeUnit,
  removeUnitById,
  replaceWorldTerrain,
  resetToSetup,
  returnToSetupKeepLayout,
  setEnemyShipCount,
  startWave,
  stepAmbientAirport,
  stepWorld,
  totalAmmoRemaining,
  undoLastRoad,
  undoLastUnit,
  type PlacedUnit,
  type UnitType,
} from './sim/world';

type SetupTool =
  | { kind: 'select' }
  | { kind: 'road' }
  | { kind: 'radar'; variantId: RadarVariantId }
  | { kind: 'launcher'; variantId: InterceptorVariantId };

type PopupTarget =
  | { kind: 'radar'; variantId: RadarVariantId }
  | { kind: 'launcher'; variantId: InterceptorVariantId }
  | null;

type GraphicsQuality = 'high' | 'low';

// ============================================================================
// LOADING BAR OVERLAY (shown while Web Workers build 64 3-LOD chunks + AO)
// ============================================================================
const loadingEl = document.createElement('div');
loadingEl.className = 'loading-overlay';
loadingEl.innerHTML = `
  <div class="loading-card">
    <div class="loading-brand">SKYFALL</div>
    <div class="loading-sub">${CONFIG.terrain.width} × ${CONFIG.terrain.depth} m Theatre · ${CONFIG.terrain.cellSize} m Voxel Terrain</div>
    <div class="loading-bar-track"><div class="loading-bar-fill" id="loading-fill"></div></div>
    <div class="loading-status" id="loading-status">Generating terrain heightmap...</div>
  </div>
`;
document.body.appendChild(loadingEl);
const loadingFill = loadingEl.querySelector<HTMLDivElement>('#loading-fill')!;
const loadingStatus = loadingEl.querySelector<HTMLDivElement>('#loading-status')!;

function setLoadingProgress(fraction: number, text: string): void {
  loadingFill.style.width = `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`;
  loadingStatus.textContent = text;
}

async function bootstrap(): Promise<void> {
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
  renderer.setPixelRatio(
    Math.min(window.devicePixelRatio, CONFIG.render.maxPixelRatio) * initialPreset.resolutionScale,
  );
  // Terrain lighting & mountain shadows are baked in colorTex.a (0 ms/frame).
  renderer.shadowMap.enabled = false;
  app.appendChild(renderer.domElement);

  setLoadingProgress(0.05, 'Generating 4000×4000 m terrain in Web Worker...');
  // Yield one paint frame so the loading bar renders immediately.
  await new Promise((r) => requestAnimationFrame(r));

  const seedParam = params.get('seed');
  const parsedSeed = seedParam !== null ? Number.parseInt(seedParam, 10) : NaN;
  const initialSeed = Number.isFinite(parsedSeed) && parsedSeed >= 0 ? parsedSeed : CONFIG.terrain.seed;

  const tLoadStart = performance.now();
  let terrain = await generateTerrainAsync(initialSeed);
  const tGenDone = performance.now();
  setLoadingProgress(0.22, 'Building 64 3-LOD terrain chunks in Web Workers...');
  const initialChunks = await buildTerrainChunksAsync(terrain, (frac, msg) => {
    setLoadingProgress(0.22 + frac * 0.78, msg);
  });
  const tTotalLoadMs = performance.now() - tLoadStart;
  console.info(
    `[TerrainV2 Load] workerGen=${(tGenDone - tLoadStart).toFixed(0)}ms (inner=${(terrain.genMs ?? 0).toFixed(0)}ms) | totalLoad=${tTotalLoadMs.toFixed(0)}ms`,
  );

  const world = createWorld(terrain);
  // Testing mode: unlimited budget enabled by default in the browser (toggleable with [U]).
  world.unlimitedBudget = true;
  const builtScene = buildScene(terrain, initialChunks);
  const { scene } = builtScene;
  const missileView = new MissileView();
  const unitView = new UnitView();
  const unitIconView = new UnitIconView();
  const interceptorView = new InterceptorView();
  const roadView = new RoadView(terrain);
  const facilitiesView = new FacilitiesView();
  const stress9Sim = new Stress9Scenario(terrain);
  const stress9View = new Stress9View();
  const cityView = new CityView();
  const portView = new PortView();
  const navalView = new NavalView();
  const airForceView = new AirForceView();
  const cameraDirector = new CameraDirector();
  const cityEffects = new CityEffectsView();
  const blobShadows = new BlobShadowView();
  const versusView = new VersusView();
  scene.add(
    missileView.group,
    unitView.group,
    unitIconView.mesh,
    interceptorView.group,
    roadView.group,
    facilitiesView.group,
    stress9View.group,
    cityView.group,
    portView.group,
    navalView.group,
    airForceView.group,
    cityEffects.group,
    blobShadows.mesh,
    versusView.group,
  );

  let gameMode: 'defence' | 'versus' = 'defence';
  let versusWorld: VersusWorld | null = null;
  let versusNorthAi: VersusAiController | null = null;
  let versusAiDifficulty: VersusAiDifficulty | 'off' = 'normal';
  let versusNet: VersusNetSession | null = null;
  let versusNetStatus: NetStatus = 'offline';
  let versusNetInfo = 'LOCAL AI';
  let versusGuestMirror: GuestMirror | null = null;
  let lastMinimapMs = 0;
  let versusBuildTool: VersusUnitKind | null = null;
  const versusSelectedIds = new Set<number>();
  let versusAccumulator = 0;
  let shiftHeld = false;

  let setupTool: SetupTool = { kind: 'radar', variantId: 'search' };
  let waveRoadMode = false;
  let roadAnchor: { x: number; y: number; z: number } | null = null;
  let roadEval: RoadEvaluation | null = null;
  let hoveredPopup: PopupTarget = null;
  let radarFacingRad = 0; // 0 = North (-Z), rotated in 45° steps with X key
  let selectedUnitId: number | null = null;
  let selectedAirUnitId: number | null = null;
  let selectedShipId: number | null = null;
  let hoveredMissileId: number | null = null;
  let hoveredAircraftId: number | null = null;
  let hoverPoint: { x: number; y: number; z: number } | null = null;
  let lastAlpha = 1;
  let seenExplosionId = 0;
  let isRebuildingMap = false;

  const isRoadModeActive = (): boolean =>
    (world.phase === 'setup' && setupTool.kind === 'road') ||
    (world.phase === 'wave' && waveRoadMode);

  // Interactive minimap with click-to-jump (uses the baked terrain color/AO bytes)
  const colorRgba = builtScene.terrainChunks.colorTexture.image.data as Uint8Array;
  let minimap: MinimapView | null = null;

  // Async Web Worker for radar coverage texture baking (supports multiple radars)
  let coverageWorker: Worker | null = null;
  let coverageReqId = 0;
  try {
    coverageWorker = new Worker(new URL('./sim/coverageWorker.ts', import.meta.url), {
      type: 'module',
    });
    coverageWorker.onmessage = (e: MessageEvent<CoverageWorkerResponse>) => {
      if (e.data.requestId !== coverageReqId) return;
      builtScene.terrainChunks.updateCoverage(e.data.mask);
      minimap?.updateCoverage(e.data.mask);
      const hasRadar = world.units.some((u) => u.type === 'radar');
      builtScene.terrainChunks.setCoverageEnabled(hasRadar);
      builtScene.ocean.setCoverageEnabled(hasRadar);
    };
  } catch {
    coverageWorker = null;
  }

  function rebakeRadarCoverage(): void {
    const radars: CoverageRadarInput[] = world.units
      .filter((u) => u.type === 'radar' && !u.destroyed)
      .map((u) => ({
        eyePos: u.eyePos,
        range: u.range,
        facingRad: u.facingRad,
        fovDeg: u.fovDeg,
      }));

    coverageReqId++;
    if (radars.length === 0) {
      builtScene.terrainChunks.setCoverageEnabled(false);
      builtScene.ocean.setCoverageEnabled(false);
      minimap?.updateCoverage(null);
      return;
    }

    if (coverageWorker) {
      coverageWorker.postMessage({
        requestId: coverageReqId,
        width: terrain.width,
        depth: terrain.depth,
        cellSize: terrain.cellSize,
        gridWidth: terrain.gridWidth,
        gridDepth: terrain.gridDepth,
        heights: terrain.heights,
        losHeights: terrain.losHeights,
        biomes: terrain.biomes,
        radars,
        flightAltitude: CONFIG.missiles.flightAltitude,
      });
    } else {
      const mask = computeCoverageMask(terrain, radars, CONFIG.missiles.flightAltitude);
      builtScene.terrainChunks.updateCoverage(mask);
      minimap?.updateCoverage(mask);
      builtScene.terrainChunks.setCoverageEnabled(true);
      builtScene.ocean.setCoverageEnabled(true);
    }
  }

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const projVec = new THREE.Vector3();
  const seaPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -CONFIG.terrain.seaLevel);
  const seaHitVec = new THREE.Vector3();

  function pickTerrain(clientX: number, clientY: number): { x: number; y: number; z: number } | null {
    const rect = renderer.domElement.getBoundingClientRect();
    ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(ndc, rig.camera);
    const hit = pickTerrainRay(terrain, raycaster.ray.origin, raycaster.ray.direction);
    if (hit) return hit;
    // 10A: Support clicking the extended offshore sea plane (x in [terrain.width, seaMaxX]).
    if (raycaster.ray.intersectPlane(seaPlane, seaHitVec)) {
      if (
        seaHitVec.x >= 0 &&
        seaHitVec.x <= CONFIG.naval.seaMaxX &&
        seaHitVec.z >= 0 &&
        seaHitVec.z <= terrain.depth
      ) {
        return { x: seaHitVec.x, y: CONFIG.terrain.seaLevel, z: seaHitVec.z };
      }
    }
    return null;
  }

  function pickUnit(clientX: number, clientY: number, maxPx = 30): PlacedUnit | null {
    const rect = renderer.domElement.getBoundingClientRect();
    let best: PlacedUnit | null = null;
    let bestDistSq = maxPx * maxPx;
    const yOffset = rig.getDistance() >= CONFIG.lod.unitIconDist ? 18 : 6;

    for (const u of world.units) {
      if (u.destroyed) continue;
      projVec.set(u.pos.x, u.pos.y + yOffset, u.pos.z).project(rig.camera);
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
    bounds: { width: CONFIG.naval.seaMaxX, depth: terrain.depth },
    onHover: (clientX, clientY) => {
      if (isRoadModeActive()) {
        hoveredMissileId = null;
        const raw = pickTerrain(clientX, clientY);
        hoverPoint = raw ? snapRoadPoint(world.roadGraph, terrain, raw.x, raw.z) : null;
        renderer.domElement.style.cursor = 'crosshair';
        return;
      }

      if (world.phase === 'setup') {
        hoveredMissileId = null;
        hoveredAircraftId = null;
        hoverPoint = setupTool.kind === 'select' ? null : pickTerrain(clientX, clientY);
        renderer.domElement.style.cursor =
          setupTool.kind === 'select' && pickUnit(clientX, clientY) ? 'pointer' : '';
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
          hoveredAircraftId = null;
          renderer.domElement.style.cursor = 'crosshair';
        } else {
          const ac = facilitiesView.pickTrackedAircraft(
            clientX,
            clientY,
            rig.camera,
            renderer.domElement,
            world,
            lastAlpha,
          );
          hoveredAircraftId = ac ? ac.id : null;
          if (ac) {
            renderer.domElement.style.cursor = 'not-allowed';
          } else if (pickUnit(clientX, clientY)) {
            renderer.domElement.style.cursor = 'pointer';
          } else {
            renderer.domElement.style.cursor = '';
          }
        }
      } else {
        hoveredMissileId = null;
        hoveredAircraftId = null;
        hoverPoint = null;
        renderer.domElement.style.cursor = '';
      }
    },
    onClick: (clientX, clientY) => {
      if (gameMode === 'versus' && (versusWorld || versusGuestMirror)) {
        const isGuest = versusNet?.role === 'guest' && versusGuestMirror !== null;
        const mySide = isGuest ? 'north' : 'south';
        const enemySide = isGuest ? 'south' : 'north';
        const dispatchCmd = (cmd: VersusCommand): boolean => {
          if (isGuest && versusNet) {
            versusNet.sendCommand(cmd);
            return true;
          }
          if (versusWorld) {
            const r = applyVersusCommand(versusWorld, cmd);
            if (!r.ok && r.reason) showToast(r.reason);
            return r.ok;
          }
          return false;
        };

        if (versusBuildTool) {
          const pt = pickTerrain(clientX, clientY);
          if (!pt) return;
          if (dispatchCmd({ type: 'BUILD_UNIT', side: mySide, kind: versusBuildTool, x: pt.x, z: pt.z })) {
            showToast(
              isGuest
                ? `Requested ${CONFIG.versus.unitSpecs[versusBuildTool].name}`
                : `Built ${CONFIG.versus.unitSpecs[versusBuildTool].name}`,
              true,
            );
          }
          updateUI();
          return;
        }
        const picked =
          isGuest && versusGuestMirror
            ? versusView.pickMirrorUnit(clientX, clientY, rig.camera, renderer.domElement, versusGuestMirror)
            : versusWorld
              ? versusView.pickVisibleUnit(clientX, clientY, rig.camera, renderer.domElement, versusWorld, mySide, 1)
              : null;
        if (picked && picked.owner === mySide) {
          if (!shiftHeld) versusSelectedIds.clear();
          versusSelectedIds.add(picked.id);
          showToast(`Selected ${versusSelectedIds.size} unit(s) — click enemy/map to order`, true);
          updateUI();
          return;
        }
        if (picked && picked.owner === enemySide && versusSelectedIds.size > 0) {
          if (
            dispatchCmd({
              type: 'ATTACK_UNIT',
              side: mySide,
              unitIds: Array.from(versusSelectedIds),
              targetUnitId: picked.id,
            })
          ) {
            showToast(`Attacking enemy ${picked.kind}!`, true);
          }
          updateUI();
          return;
        }
        if (versusSelectedIds.size > 0) {
          const pt = pickTerrain(clientX, clientY);
          if (pt) {
            const ids = Array.from(versusSelectedIds);
            const hasStrike = ids.some((id) =>
              isGuest
                ? versusGuestMirror?.units.get(id)?.rec.kind === 'strike-launcher'
                : versusWorld?.units.getById(id)?.kind === 'strike-launcher',
            );
            const cmdType = hasStrike ? 'ATTACK_POS' : 'MOVE_GROUP';
            if (dispatchCmd({ type: cmdType, side: mySide, unitIds: ids, x: pt.x, z: pt.z })) {
              showToast(hasStrike ? 'Strike salvo launched!' : 'Group moving to waypoint', true);
            }
            updateUI();
            return;
          }
        }
        versusSelectedIds.clear();
        updateUI();
        return;
      }

      // Road & bridge click-to-place works in BOTH setup and mid-wave!
      if (isRoadModeActive()) {
        const raw = pickTerrain(clientX, clientY);
        if (!raw) return;
        const snapped = snapRoadPoint(world.roadGraph, terrain, raw.x, raw.z);
        if (!roadAnchor) {
          roadAnchor = snapped;
          updateUI();
          return;
        }
        const res = placeRoadSegment(world, roadAnchor.x, roadAnchor.z, snapped.x, snapped.z);
        if (res.ok) {
          roadAnchor = snapped;
          if (res.bridgeCount > 0) {
            showToast(`Built road + bridge ($${res.cost})`, true);
          }
        } else if (res.reason) {
          showToast(res.reason);
        }
        updateUI();
        return;
      }

      if (world.phase === 'setup') {
        if (setupTool.kind === 'select') {
          const pickedShip = navalView.pickShip(
            clientX,
            clientY,
            rig.camera,
            renderer.domElement,
            world,
            lastAlpha,
          );
          if (pickedShip && pickedShip.side === 'friendly') {
            selectedShipId = pickedShip.id;
            selectedAirUnitId = null;
            selectedUnitId = null;
            showToast(`Selected ${pickedShip.callsign} — click sea to set move waypoint`, true);
            updateUI();
            return;
          }
          const pickedAir = airForceView.pickAirUnit(
            clientX,
            clientY,
            rig.camera,
            renderer.domElement,
            world,
            lastAlpha,
          );
          if (pickedAir) {
            selectedAirUnitId = pickedAir.id;
            selectedUnitId = null;
            showToast(`Selected ${pickedAir.callsign} — click map to set patrol/orbit`, true);
            updateUI();
            return;
          }
          if (selectedAirUnitId !== null) {
            const pt = pickTerrain(clientX, clientY);
            if (pt) {
              const res = commandAirUnitPatrol(world, selectedAirUnitId, pt.x, pt.z);
              if (res.ok) {
                showToast('Patrol / orbit zone assigned (launches on wave start)', true);
              } else if (res.reason) {
                showToast(res.reason);
              }
              updateUI();
              return;
            }
          }
          if (selectedShipId !== null) {
            const pt = pickTerrain(clientX, clientY);
            if (pt) {
              const res = commandShipMove(world, selectedShipId, pt.x, pt.z);
              if (res.ok) showToast('Ship route plotted over water', true);
              else if (res.reason) showToast(res.reason);
              updateUI();
              return;
            }
          }
          const u = pickUnit(clientX, clientY);
          selectedUnitId = u ? u.id : null;
          updateUI();
          return;
        }
        if (setupTool.kind === 'road') return;
        const pt = pickTerrain(clientX, clientY);
        if (!pt) return;
        const type: UnitType = setupTool.kind;
        const variantId = setupTool.variantId;
        const placed = placeUnit(
          world,
          type,
          pt.x,
          pt.z,
          variantId,
          type === 'radar' ? radarFacingRad : 0,
        );
        if (placed) {
          selectedUnitId = null;
          if (placed.type === 'radar') rebakeRadarCoverage();
        } else {
          const check = canPlaceUnit(world, type, pt.x, pt.z, variantId);
          if (check.reason) showToast(check.reason);
        }
        updateUI();
        return;
      }

      if (world.phase !== 'wave') return;

      // 10A/10D: Click friendly warship to select, or click detected enemy warship to set manual target!
      const pickedShip = navalView.pickShip(
        clientX,
        clientY,
        rig.camera,
        renderer.domElement,
        world,
        lastAlpha,
      );
      if (pickedShip) {
        if (pickedShip.side === 'friendly') {
          selectedShipId = pickedShip.id;
          selectedAirUnitId = null;
          selectedUnitId = null;
          showToast(
            `Selected ${pickedShip.callsign} — click sea to move or enemy ship to target`,
            true,
          );
          updateUI();
          return;
        }
        if (pickedShip.side === 'enemy' && selectedShipId !== null) {
          const res = commandShipTarget(world, selectedShipId, pickedShip.id);
          if (res.ok) {
            const selShip = world.navalShips.find((s) => s.id === selectedShipId);
            showToast(`${selShip?.callsign ?? 'Ship'} targeting ${pickedShip.callsign}!`, true);
          } else if (res.reason) {
            showToast(res.reason);
          }
          updateUI();
          return;
        }
      }

      // 9E: Clicking a player Rafale or AWACS selects it for patrol/target/POV orders.
      const pickedAir = airForceView.pickAirUnit(
        clientX,
        clientY,
        rig.camera,
        renderer.domElement,
        world,
        lastAlpha,
      );
      if (pickedAir) {
        selectedAirUnitId = pickedAir.id;
        selectedUnitId = null;
        showToast(
          `Selected ${pickedAir.callsign} — click map to patrol/orbit, missile to engage, or [V] Jet POV`,
          true,
        );
        updateUI();
        return;
      }

      const missile = missileView.pickTrackedMissile(
        clientX,
        clientY,
        rig.camera,
        renderer.domElement,
        world,
        lastAlpha,
      );
      if (missile) {
        if (selectedAirUnitId !== null) {
          const selAir = world.airUnits.find((a) => a.id === selectedAirUnitId && a.phase !== 'destroyed');
          if (selAir && selAir.kind === 'rafale') {
            const cmd = commandAirUnitTarget(world, selAir.id, missile.id);
            if (cmd.ok) {
              showToast(`${selAir.callsign} vectoring to intercept!`, true);
            } else if (cmd.reason) {
              showToast(cmd.reason);
            }
            updateUI();
            return;
          }
        }
        let res = fireInterceptor(world, missile.id, world.selectedInterceptor);
        if (!res.ok && ammoRemainingByVariant(world, world.selectedInterceptor) === 0) {
          const fallback = fireInterceptor(world, missile.id);
          if (fallback.ok) res = fallback;
        }
        if (!res.ok && res.reason) {
          showToast(res.reason);
        }
        updateUI();
        return;
      }

      const pickedEnemyJet = navalView.pickEnemyCarrierAir(
        clientX,
        clientY,
        rig.camera,
        renderer.domElement,
        world,
        lastAlpha,
      );
      if (pickedEnemyJet) {
        let res = fireInterceptorAtCarrierAir(world, pickedEnemyJet.id, world.selectedInterceptor);
        if (!res.ok && ammoRemainingByVariant(world, world.selectedInterceptor) === 0) {
          const fallback = fireInterceptorAtCarrierAir(world, pickedEnemyJet.id);
          if (fallback.ok) res = fallback;
        }
        if (res.ok) {
          showToast(`SAM launched at ${pickedEnemyJet.callsign}!`, true);
        } else if (res.reason) {
          showToast(res.reason);
        }
        updateUI();
        return;
      }

      // If a friendly warship is selected, clicking water orders it along a water-only A* path!
      if (selectedShipId !== null) {
        const pt = pickTerrain(clientX, clientY);
        if (pt) {
          const res = commandShipMove(world, selectedShipId, pt.x, pt.z);
          if (res.ok) {
            const sh = world.navalShips.find((s) => s.id === selectedShipId);
            showToast(`${sh?.callsign ?? 'Ship'} plotting course over water`, true);
          } else if (res.reason) {
            showToast(res.reason);
          }
          updateUI();
          return;
        }
      }

      // If a Rafale or AWACS is selected, clicking terrain orders it to patrol/orbit there!
      if (selectedAirUnitId !== null) {
        const pt = pickTerrain(clientX, clientY);
        if (pt) {
          const res = commandAirUnitPatrol(world, selectedAirUnitId, pt.x, pt.z);
          if (res.ok) {
            const selAir = world.airUnits.find((a) => a.id === selectedAirUnitId);
            showToast(
              `${selAir?.callsign ?? 'Aircraft'} assigned to ${selAir?.kind === 'awacs' ? 'orbit' : 'patrol'} zone`,
              true,
            );
          } else if (res.reason) {
            showToast(res.reason);
          }
          updateUI();
          return;
        }
      }

      // Friendly civilian & Rafale aircraft can NEVER be targeted!
      const friendlyAc = facilitiesView.pickTrackedAircraft(
        clientX,
        clientY,
        rig.camera,
        renderer.domElement,
        world,
        lastAlpha,
      );
      if (friendlyAc) {
        showToast(`${friendlyAc.callsign} — FRIENDLY (weapons hold)`);
        return;
      }

      const u = pickUnit(clientX, clientY);
      selectedUnitId = u ? u.id : null;
      updateUI();
    },
  });

  minimap = new MinimapView(terrain, colorRgba, (wx, wz) => {
    rig.jumpTo(wx, wz, false);
  });

  // Red vignette flash on city impact
  const damageFlashEl = document.createElement('div');
  damageFlashEl.className = 'damage-flash';
  document.body.appendChild(damageFlashEl);
  let damageFlashTimer = 0;
  function triggerDamageFlash(): void {
    damageFlashEl.classList.remove('visible');
    void damageFlashEl.offsetWidth;
    damageFlashEl.classList.add('visible');
    window.clearTimeout(damageFlashTimer);
    damageFlashTimer = window.setTimeout(() => damageFlashEl.classList.remove('visible'), 780);
  }

  // ============================================================================
  // LEFT SIDEBAR HUD
  // ============================================================================
  const radarBtnsHtml = RADAR_CATALOG.map(
    (r) =>
      `<button class="side-tool-btn" data-tool="radar" data-variant="${r.id}" type="button"><span>${r.shortName}</span><span class="price-tag">$${r.cost}</span></button>`,
  ).join('');
  const launcherBtnsHtml = INTERCEPTOR_CATALOG.map(
    (ic) =>
      `<button class="side-tool-btn" data-tool="launcher" data-variant="${ic.id}" type="button"><span>[${ic.hotkey}] ${ic.shortName}</span><span class="price-tag">$${ic.cost}</span></button>`,
  ).join('');
  const waveIcBtnsHtml = INTERCEPTOR_CATALOG.map(
    (ic) =>
      `<button class="side-tool-btn wave-ic-btn" data-ic="${ic.id}" type="button"><span>[${ic.hotkey}] ${ic.shortName}</span><span class="ic-ammo price-tag">0</span></button>`,
  ).join('');

  const sidebarEl = document.createElement('aside');
  sidebarEl.className = 'side-hud';
  sidebarEl.innerHTML = `
    <div class="side-header">
      <span class="side-brand">SKYFALL</span>
      <span class="time-pill" id="hud-time">SETUP</span>
    </div>

    <div class="seed-bar">
      <span class="seed-label">Seed <strong id="hud-seed">${terrain.seed}</strong></span>
      <button class="mini-btn" id="btn-new-map" type="button" title="Generate a new seeded map with fresh mountains, passes & river">New Map</button>
    </div>

    <div class="side-section" id="versus-panel" style="display:none">
      <div class="budget-row">
        <span class="hud-label">South Budget</span>
        <strong class="budget-val" id="vs-budget-pill">$1800</strong>
      </div>
      <div class="biome-legend" id="vs-status-line">South Cap 24/24 · North Cap 24/24</div>
      <div class="biome-legend" id="vs-income-line">Income +$11/s · Port 28s</div>
      <div class="group-heading"><span>1v1 Online (PeerJS)</span></div>
      <div class="action-row" style="gap:4px">
        <button class="mini-btn" id="vs-btn-host" type="button">Host 1v1 (Copy Invite)</button>
      </div>
      <div class="biome-legend" id="vs-net-status">LOCAL AI</div>
      <div class="group-heading"><span>North AI Opponent</span></div>
      <div class="action-row" id="vs-ai-btns" style="gap:4px">
        <button class="mini-btn vs-ai-btn" data-vs-ai="easy" type="button">Easy</button>
        <button class="mini-btn vs-ai-btn active" data-vs-ai="normal" type="button">Normal</button>
        <button class="mini-btn vs-ai-btn" data-vs-ai="hard" type="button">Hard</button>
        <button class="mini-btn vs-ai-btn" data-vs-ai="off" type="button">Off</button>
      </div>
      <button class="side-tool-btn" id="vs-btn-select" type="button"><span>[0] Order / Select (Shift multi)</span></button>
      <div class="group-heading"><span>Build Units (South Side)</span></div>
      <div class="btn-stack" id="vs-build-btns">
        ${(['radar-search', 'sam-short', 'sam-long', 'sam-high', 'strike-launcher', 'rafale', 'awacs', 'dd-small', 'dd-medium', 'dd-large', 'carrier'] as const)
          .map(
            (k) =>
              `<button class="side-tool-btn vs-build-btn" data-vs-kind="${k}" type="button"><span>${CONFIG.versus.unitSpecs[k].name}</span><span class="price-tag">$${CONFIG.versus.unitSpecs[k].cost}</span></button>`,
          )
          .join('')}
      </div>
      <div class="biome-legend" id="vs-selected-info">Select unit → click enemy or map</div>
    </div>

    <div class="side-section stats-section" id="defence-stats-section">
      <div class="stat-line">
        <span class="hud-label">City Health</span>
        <div class="health-pips" id="hud-health-pips"></div>
      </div>
      <div class="biome-legend" id="hud-districts" style="margin-top:2px;margin-bottom:4px;font-size:10.5px;letter-spacing:0.02em;">DT 2/2 · RES 1/1 · IND 1/1</div>
      <div class="stat-grid">
        <div class="mini-stat">
          <span class="hud-label">Interceptors</span>
          <strong id="hud-ammo">0</strong>
        </div>
        <div class="mini-stat">
          <span class="hud-label">Threats</span>
          <strong id="hud-missiles">0 / 0</strong>
        </div>
        <div class="mini-stat">
          <span class="hud-label">Score</span>
          <strong id="hud-score">0</strong>
        </div>
        <div class="mini-stat">
          <span class="hud-label">Power / Air</span>
          <strong id="hud-facilities">OK · OK</strong>
        </div>
      </div>
    </div>

    <div class="side-section" id="setup-panel">
      <div class="budget-row">
        <span class="hud-label">Budget</span>
        <strong class="budget-val" id="budget-pill">$${CONFIG.economy.startingBudget}</strong>
      </div>
      <div class="biome-legend">${CONFIG.terrain.width}×${CONFIG.terrain.depth} m · ${CONFIG.terrain.cellSize} m blocks · 64 LOD chunks</div>
      <button class="side-tool-btn" id="btn-select" type="button"><span>[0] Select / Inspect</span></button>
      <button class="side-tool-btn road-tool-btn" id="btn-road-setup" type="button"><span>[C] Road / Bridge</span><span class="price-tag">$${CONFIG.roads.roadCostPerMeter}/m</span></button>

      <div class="group-heading"><span>Wave Settings (Random)</span></div>
      <div class="wave-opt-grid">
        <div class="wave-opt-row">
          <span class="wave-opt-label">Missiles</span>
          <div class="wave-opt-ctrl">
            <button class="mini-btn" id="btn-wave-count-dec" type="button">−</button>
            <strong id="wave-count-val">${CONFIG.missiles.count}</strong>
            <button class="mini-btn" id="btn-wave-count-inc" type="button">+</button>
          </div>
        </div>
        <div class="wave-opt-row">
          <span class="wave-opt-label">Frequency</span>
          <div class="wave-opt-ctrl">
            <button class="mini-btn" id="btn-wave-rate-dec" type="button">−</button>
            <strong id="wave-rate-val">1.0×</strong>
            <button class="mini-btn" id="btn-wave-rate-inc" type="button">+</button>
          </div>
        </div>
      </div>

      <div class="group-heading">
        <span>Radars</span>
        <button class="mini-btn" id="btn-rotate-radar" type="button" title="Rotate narrow sector 45°">[X] Aim</button>
      </div>
      <div class="btn-stack">${radarBtnsHtml}</div>

      <div class="group-heading"><span>Launchers (Loadout)</span></div>
      <div class="btn-stack">${launcherBtnsHtml}</div>

      <div class="group-heading"><span>Airbase Fleet (Airport)</span></div>
      <div class="btn-stack">
        <button class="side-tool-btn" id="btn-buy-rafale-setup" type="button"><span>+ Rafale Jet</span><span class="price-tag">$${CONFIG.airforce.rafale.cost}</span></button>
        <button class="side-tool-btn" id="btn-buy-awacs-setup" type="button"><span>+ E-3 AWACS</span><span class="price-tag">$${CONFIG.airforce.awacs.cost}</span></button>
      </div>
      <div class="launcher-status-list" id="air-roster-setup"></div>

      <div class="group-heading"><span>Naval Fleet (Buy Friendly)</span></div>
      <div class="btn-stack">
        <button class="side-tool-btn" data-buy-ship="small" type="button"><span>+ Small DD</span><span class="price-tag">$${CONFIG.naval.ships.small.cost}</span></button>
        <button class="side-tool-btn" data-buy-ship="medium" type="button"><span>+ Med DD</span><span class="price-tag">$${CONFIG.naval.ships.medium.cost}</span></button>
        <button class="side-tool-btn" data-buy-ship="large" type="button"><span>+ Large DD</span><span class="price-tag">$${CONFIG.naval.ships.large.cost}</span></button>
        <button class="side-tool-btn" data-buy-ship="carrier" type="button"><span>+ Carrier</span><span class="price-tag">$${CONFIG.naval.ships.carrier.cost}</span></button>
      </div>
      <div class="launcher-status-list" id="naval-roster-setup"></div>

      <div class="group-heading"><span>Enemy Fleet (Wave)</span></div>
      <div class="wave-opt-grid" id="enemy-fleet-grid">
        ${SHIP_CLASS_LIST.map(
          (cls) => `<div class="wave-opt-row">
            <span class="wave-opt-label">${CONFIG.naval.ships[cls].shortName}</span>
            <div class="wave-opt-ctrl">
              <button class="mini-btn" data-enemy-ship-dec="${cls}" type="button">−</button>
              <strong id="enemy-ship-val-${cls}">${CONFIG.naval.defaultEnemyCounts[cls]}</strong>
              <button class="mini-btn" data-enemy-ship-inc="${cls}" type="button">+</button>
            </div>
          </div>`,
        ).join('')}
      </div>

      <div class="action-row">
        <button class="tool-btn secondary" id="btn-undo" type="button">[Z] Undo</button>
        <button class="start-btn" id="btn-start" type="button">Start Wave</button>
      </div>
    </div>

    <div class="side-section" id="wave-panel" style="display:none">
      <div class="budget-row">
        <span class="hud-label">Budget</span>
        <strong class="budget-val" id="wave-budget-pill">$${CONFIG.economy.startingBudget}</strong>
      </div>
      <button class="side-tool-btn road-tool-btn" id="btn-road-wave" type="button"><span>[C] Build Road / Bridge</span><span class="price-tag" id="wave-road-tag">OFF</span></button>

      <div class="group-heading"><span>Fire Interceptor (1–3)</span></div>
      <div class="btn-stack">${waveIcBtnsHtml}</div>

      <div class="group-heading"><span>Launchers &amp; Resupply</span></div>
      <div class="launcher-status-list" id="launcher-status-list"></div>

      <div class="group-heading"><span>Airbase Fleet ([V] POV · [R] RTB)</span></div>
      <div class="btn-stack">
        <button class="side-tool-btn" id="btn-buy-rafale-wave" type="button"><span>+ Rafale Jet</span><span class="price-tag">$${CONFIG.airforce.rafale.cost}</span></button>
        <button class="side-tool-btn" id="btn-buy-awacs-wave" type="button"><span>+ E-3 AWACS</span><span class="price-tag">$${CONFIG.airforce.awacs.cost}</span></button>
      </div>
      <div class="launcher-status-list" id="air-roster-wave"></div>

      <div class="group-heading"><span>Naval Fleet (Click Sea to Move)</span></div>
      <div class="launcher-status-list" id="naval-roster-wave"></div>

      <div class="group-heading"><span>Wave Actions</span></div>
      <div class="btn-stack">
        <button class="side-tool-btn action-accent" id="btn-redo-wave" type="button"><span>Redo Wave (Same Setup)</span></button>
        <button class="side-tool-btn" id="btn-edit-setup" type="button"><span>Edit Current Setup</span></button>
        <button class="side-tool-btn danger-btn" id="btn-full-reset" type="button"><span>Clear & New Setup</span></button>
      </div>
    </div>
  `;
  document.body.appendChild(sidebarEl);

  const unitPopupEl = document.createElement('div');
  unitPopupEl.className = 'unit-popup';
  document.body.appendChild(unitPopupEl);

  const topRightEl = document.createElement('div');
  topRightEl.className = 'top-right-bar';
  topRightEl.innerHTML = `
    <button class="hud-btn" id="btn-mode" type="button">[M] Mode: Defence</button>
    <button class="hud-btn" id="btn-perf" type="button">[P] Perf</button>
    <button class="hud-btn" id="btn-graphics" type="button">[G] Graphics: High</button>
    <button class="hud-btn" id="btn-autofire" type="button">[T] Auto-Fire: OFF</button>
    <button class="hud-btn" id="btn-killcam" type="button">[K] Kill-Cam: OFF</button>
    <button class="hud-btn" id="btn-jetpov" type="button">[V] Cam: Tactical</button>
    <button class="hud-btn active-toggle" id="btn-unlimited" type="button">[U] Unlimited $: ON</button>
  `;
  document.body.appendChild(topRightEl);

  const hudHealthPips = sidebarEl.querySelector<HTMLDivElement>('#hud-health-pips')!;
  const hudDistricts = sidebarEl.querySelector<HTMLDivElement>('#hud-districts')!;
  const hudAmmo = sidebarEl.querySelector<HTMLElement>('#hud-ammo')!;
  const hudMissiles = sidebarEl.querySelector<HTMLElement>('#hud-missiles')!;
  const hudScore = sidebarEl.querySelector<HTMLElement>('#hud-score')!;
  const hudFacilities = sidebarEl.querySelector<HTMLElement>('#hud-facilities')!;
  const hudTime = sidebarEl.querySelector<HTMLSpanElement>('#hud-time')!;
  const hudSeed = sidebarEl.querySelector<HTMLElement>('#hud-seed')!;
  const btnNewMap = sidebarEl.querySelector<HTMLButtonElement>('#btn-new-map')!;
  const setupPanel = sidebarEl.querySelector<HTMLDivElement>('#setup-panel')!;
  const wavePanel = sidebarEl.querySelector<HTMLDivElement>('#wave-panel')!;
  const budgetPill = sidebarEl.querySelector<HTMLElement>('#budget-pill')!;
  const waveBudgetPill = sidebarEl.querySelector<HTMLElement>('#wave-budget-pill')!;
  const btnSelect = sidebarEl.querySelector<HTMLButtonElement>('#btn-select')!;
  const btnRoadSetup = sidebarEl.querySelector<HTMLButtonElement>('#btn-road-setup')!;
  const btnRoadWave = sidebarEl.querySelector<HTMLButtonElement>('#btn-road-wave')!;
  const waveRoadTag = sidebarEl.querySelector<HTMLSpanElement>('#wave-road-tag')!;
  const launcherStatusList = sidebarEl.querySelector<HTMLDivElement>('#launcher-status-list')!;
  const btnBuyRafaleSetup = sidebarEl.querySelector<HTMLButtonElement>('#btn-buy-rafale-setup')!;
  const btnBuyAwacsSetup = sidebarEl.querySelector<HTMLButtonElement>('#btn-buy-awacs-setup')!;
  const btnBuyRafaleWave = sidebarEl.querySelector<HTMLButtonElement>('#btn-buy-rafale-wave')!;
  const btnBuyAwacsWave = sidebarEl.querySelector<HTMLButtonElement>('#btn-buy-awacs-wave')!;
  const airRosterSetup = sidebarEl.querySelector<HTMLDivElement>('#air-roster-setup')!;
  const airRosterWave = sidebarEl.querySelector<HTMLDivElement>('#air-roster-wave')!;
  const navalRosterSetup = sidebarEl.querySelector<HTMLDivElement>('#naval-roster-setup')!;
  const navalRosterWave = sidebarEl.querySelector<HTMLDivElement>('#naval-roster-wave')!;
  const buyShipBtns = Array.from(sidebarEl.querySelectorAll<HTMLButtonElement>('[data-buy-ship]'));
  const btnRotateRadar = sidebarEl.querySelector<HTMLButtonElement>('#btn-rotate-radar')!;
  const btnWaveCountDec = sidebarEl.querySelector<HTMLButtonElement>('#btn-wave-count-dec')!;
  const btnWaveCountInc = sidebarEl.querySelector<HTMLButtonElement>('#btn-wave-count-inc')!;
  const waveCountValEl = sidebarEl.querySelector<HTMLElement>('#wave-count-val')!;
  const btnWaveRateDec = sidebarEl.querySelector<HTMLButtonElement>('#btn-wave-rate-dec')!;
  const btnWaveRateInc = sidebarEl.querySelector<HTMLButtonElement>('#btn-wave-rate-inc')!;
  const waveRateValEl = sidebarEl.querySelector<HTMLElement>('#wave-rate-val')!;
  const btnUndo = sidebarEl.querySelector<HTMLButtonElement>('#btn-undo')!;
  const btnStart = sidebarEl.querySelector<HTMLButtonElement>('#btn-start')!;
  const btnRedoWave = sidebarEl.querySelector<HTMLButtonElement>('#btn-redo-wave')!;
  const btnEditSetup = sidebarEl.querySelector<HTMLButtonElement>('#btn-edit-setup')!;
  const btnFullReset = sidebarEl.querySelector<HTMLButtonElement>('#btn-full-reset')!;
  const radarBtns = Array.from(sidebarEl.querySelectorAll<HTMLButtonElement>('[data-tool="radar"]'));
  const launcherBtns = Array.from(
    sidebarEl.querySelectorAll<HTMLButtonElement>('[data-tool="launcher"]'),
  );
  const waveIcBtns = Array.from(sidebarEl.querySelectorAll<HTMLButtonElement>('.wave-ic-btn'));

  const btnMode = topRightEl.querySelector<HTMLButtonElement>('#btn-mode')!;
  const btnPerf = topRightEl.querySelector<HTMLButtonElement>('#btn-perf')!;
  const defenceStatsSection = sidebarEl.querySelector<HTMLDivElement>('#defence-stats-section')!;
  const versusPanel = sidebarEl.querySelector<HTMLDivElement>('#versus-panel')!;
  const vsBudgetPill = sidebarEl.querySelector<HTMLElement>('#vs-budget-pill')!;
  const vsStatusLine = sidebarEl.querySelector<HTMLElement>('#vs-status-line')!;
  const vsIncomeLine = sidebarEl.querySelector<HTMLElement>('#vs-income-line')!;
  const vsSelectedInfo = sidebarEl.querySelector<HTMLElement>('#vs-selected-info')!;
  const vsNetStatusEl = sidebarEl.querySelector<HTMLElement>('#vs-net-status')!;
  const vsBtnHost = sidebarEl.querySelector<HTMLButtonElement>('#vs-btn-host')!;
  const vsBtnSelect = sidebarEl.querySelector<HTMLButtonElement>('#vs-btn-select')!;
  const vsBuildBtns = Array.from(sidebarEl.querySelectorAll<HTMLButtonElement>('.vs-build-btn'));
  const vsAiBtns = Array.from(sidebarEl.querySelectorAll<HTMLButtonElement>('.vs-ai-btn'));

  vsBtnHost.addEventListener('click', () => {
    if (!versusWorld) return;
    versusNet?.dispose();
    versusAiDifficulty = 'off';
    vsAiBtns.forEach((x) => x.classList.toggle('active', x.dataset.vsAi === 'off'));
    versusNet = hostVersusRoom({
      getWorld: () => versusWorld,
      onStatus: (status, info) => {
        versusNetStatus = status;
        versusNetInfo = info ?? status.toUpperCase();
        if (status === 'hosting' && info) {
          void navigator.clipboard?.writeText(info).catch(() => {});
          showToast('1v1 Room ready! Invite link copied to clipboard', true);
        } else if (status === 'connected') {
          showToast(versusNetInfo, true);
        } else if (status === 'reconnecting') {
          showToast(versusNetInfo);
        }
        updateUI();
      },
      onGuestCommand: (cmd) => {
        if (versusWorld) applyVersusCommand(versusWorld, cmd);
      },
    });
    updateUI();
  });

  for (const b of vsAiBtns) {
    const mode = b.dataset.vsAi as VersusAiDifficulty | 'off';
    b.addEventListener('click', () => {
      versusAiDifficulty = mode;
      vsAiBtns.forEach((x) => x.classList.toggle('active', x === b));
      if (versusNorthAi && mode !== 'off') {
        versusNorthAi.difficulty = mode;
      }
      showToast(`North AI set to ${mode.toUpperCase()}`, true);
    });
  }

  vsBtnSelect.addEventListener('click', () => {
    versusBuildTool = null;
    vsBuildBtns.forEach((b) => b.classList.remove('active'));
    vsBtnSelect.classList.add('active');
  });
  for (const b of vsBuildBtns) {
    const k = b.dataset.vsKind as VersusUnitKind;
    b.addEventListener('click', () => {
      versusBuildTool = k;
      vsBuildBtns.forEach((x) => x.classList.toggle('active', x === b));
      vsBtnSelect.classList.remove('active');
    });
  }

  function setDefenceViewsVisible(vis: boolean): void {
    missileView.group.visible = vis;
    unitView.group.visible = vis;
    unitIconView.mesh.visible = vis;
    interceptorView.group.visible = vis;
    roadView.group.visible = vis;
    facilitiesView.group.visible = vis;
    cityView.group.visible = vis;
    portView.group.visible = vis;
    navalView.group.visible = vis;
    airForceView.group.visible = vis;
    cityEffects.group.visible = vis;
    blobShadows.mesh.visible = vis;
    versusView.group.visible = !vis;
  }

  async function toggleGameMode(): Promise<void> {
    if (isRebuildingMap || benchRunner.active) return;
    isRebuildingMap = true;
    const nextMode = gameMode === 'defence' ? 'versus' : 'defence';
    setLoadingProgress(0.08, nextMode === 'versus' ? 'Generating mirrored Versus map...' : 'Returning to Defence mode...');
    loadingEl.classList.remove('hidden');
    await new Promise((r) => requestAnimationFrame(r));
    try {
      if (nextMode === 'versus') {
        const map = generateVersusTerrain(terrain.seed);
        const newChunks = await buildTerrainChunksAsync(map.terrain, (frac, msg) => {
          setLoadingProgress(0.22 + frac * 0.78, msg);
        });
        terrain = map.terrain;
        builtScene.replaceTerrain(map.terrain, newChunks);
        builtScene.ocean.setCoverageEnabled(false);
        versusWorld = createVersusWorld(map.terrain, map.terrain.seed);
        initializeVersusBases(versusWorld, map);
        versusNorthAi = createVersusAi(
          'north',
          versusAiDifficulty === 'off' ? 'normal' : versusAiDifficulty,
          map.terrain.seed + 77,
          map.northBase,
        );
        versusSelectedIds.clear();
        versusBuildTool = null;
        versusView.clearRigs();
        gameMode = 'versus';
        setDefenceViewsVisible(false);
        const colRgba = builtScene.terrainChunks.colorTexture.image.data as Uint8Array;
        minimap?.setTerrain(map.terrain, colRgba);
        // Clear any lingering Defence hover popup / inspector immediately
        hoveredPopup = null;
        unitPopupEl.classList.remove('visible');
        inspectorEl.classList.remove('visible', 'interactive');
        showToast('Versus Mode active — build on South half, destroy North Capital!', true);
      } else {
        versusNet?.dispose();
        versusNet = null;
        versusGuestMirror = null;
        versusNetStatus = 'offline';
        versusNetInfo = 'LOCAL AI';
        await regenerateMap(CONFIG.terrain.seed);
        versusWorld = null;
        versusNorthAi = null;
        versusSelectedIds.clear();
        versusBuildTool = null;
        versusView.clearRigs();
        gameMode = 'defence';
        setDefenceViewsVisible(true);
      }
      btnMode.textContent = gameMode === 'versus' ? '[M] Mode: Versus' : '[M] Mode: Defence';
      btnMode.classList.toggle('active-toggle', gameMode === 'versus');
      updateUI();
    } finally {
      loadingEl.classList.add('hidden');
      isRebuildingMap = false;
    }
  }
  btnMode.addEventListener('click', () => void toggleGameMode());
  const btnGraphics = topRightEl.querySelector<HTMLButtonElement>('#btn-graphics')!;
  const btnAutoFire = topRightEl.querySelector<HTMLButtonElement>('#btn-autofire')!;
  const btnKillCam = topRightEl.querySelector<HTMLButtonElement>('#btn-killcam')!;
  const btnJetPov = topRightEl.querySelector<HTMLButtonElement>('#btn-jetpov')!;
  const btnUnlimited = topRightEl.querySelector<HTMLButtonElement>('#btn-unlimited')!;

  function applyGraphicsQuality(q: GraphicsQuality): void {
    graphicsQuality = q;
    try {
      localStorage.setItem('skyfall-graphics', q);
    } catch {
      // ignore storage errors
    }
    const preset = CONFIG.render.presets[q];
    renderer.setPixelRatio(
      Math.min(window.devicePixelRatio, CONFIG.render.maxPixelRatio) * preset.resolutionScale,
    );
    resize();
    updateUI();
  }

  const toastEl = document.createElement('div');
  toastEl.className = 'toast';
  document.body.appendChild(toastEl);
  let toastTimer = 0;
  function showToast(msg: string, positive = false): void {
    toastEl.textContent = msg;
    toastEl.classList.toggle('positive', positive);
    toastEl.classList.add('visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl.classList.remove('visible'), 2000);
  }

  const inspectorEl = document.createElement('div');
  inspectorEl.className = 'inspector';
  document.body.appendChild(inspectorEl);

  // 8B: Floating pre-fire hit-odds badge anchored right beside the hovered tracked target.
  const oddsBadgeEl = document.createElement('div');
  oddsBadgeEl.className = 'odds-badge';
  document.body.appendChild(oddsBadgeEl);
  const oddsProj = new THREE.Vector3();
  let seenMissCount = 0;

  // 8C: Hypersonic glider plasma-edge warning flash, banner & synthesized Web Audio chirp.
  const hypersonicFlashEl = document.createElement('div');
  hypersonicFlashEl.className = 'hypersonic-flash';
  document.body.appendChild(hypersonicFlashEl);

  const hypersonicBannerEl = document.createElement('div');
  hypersonicBannerEl.className = 'hypersonic-banner';
  hypersonicBannerEl.textContent = '⚠ HYPERSONIC GLIDER DETECTED — HIGH SPEED INBOUND';
  document.body.appendChild(hypersonicBannerEl);

  // Non-blocking top-center City Impact alert banner + deep impact thump sound.
  const cityHitBannerEl = document.createElement('div');
  cityHitBannerEl.className = 'city-hit-banner';
  document.body.appendChild(cityHitBannerEl);
  let cityHitBannerTimer = 0;
  let seenCityHits = 0;
  let seenUnitsDestroyed = 0;
  let seenPortPaymentId = 0;
  let seenRadarCoverageVersion = world.radarCoverageVersion;

  let hypersonicAlertTimer = 0;
  const alertedHypersonicIds = new Set<number>();
  let alertAudioCtx: AudioContext | null = null;

  function playCityHitImpactAudio(): void {
    try {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      if (!alertAudioCtx) alertAudioCtx = new AudioCtor();
      if (alertAudioCtx.state === 'suspended') void alertAudioCtx.resume();
      const now = alertAudioCtx.currentTime;
      // Deep impact boom
      const boom = alertAudioCtx.createOscillator();
      const boomGain = alertAudioCtx.createGain();
      boom.type = 'triangle';
      boom.frequency.setValueAtTime(115, now);
      boom.frequency.exponentialRampToValueAtTime(34, now + 0.45);
      boomGain.gain.setValueAtTime(0.16, now);
      boomGain.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
      boom.connect(boomGain);
      boomGain.connect(alertAudioCtx.destination);
      boom.start(now);
      boom.stop(now + 0.5);
      // Urgent alert klaxon pulse
      const alarm = alertAudioCtx.createOscillator();
      const alarmGain = alertAudioCtx.createGain();
      alarm.type = 'sawtooth';
      alarm.frequency.setValueAtTime(420, now + 0.06);
      alarm.frequency.setValueAtTime(310, now + 0.22);
      alarmGain.gain.setValueAtTime(0.06, now + 0.06);
      alarmGain.gain.exponentialRampToValueAtTime(0.001, now + 0.44);
      alarm.connect(alarmGain);
      alarmGain.connect(alertAudioCtx.destination);
      alarm.start(now + 0.06);
      alarm.stop(now + 0.46);
    } catch {
      // Optional audio
    }
  }

  function triggerCityHitAlert(hpLeft: number): void {
    const maxHp = CONFIG.city.maxHealth;
    cityHitBannerEl.textContent =
      hpLeft > 0
        ? `⚠ CITY IMPACT! INTEGRITY ${hpLeft} / ${maxHp}`
        : `⚠ CITY DESTROYED — 0 / ${maxHp}`;
    cityHitBannerEl.classList.add('visible');
    playCityHitImpactAudio();
    window.clearTimeout(cityHitBannerTimer);
    cityHitBannerTimer = window.setTimeout(() => {
      cityHitBannerEl.classList.remove('visible');
    }, 2400);
  }

  function playHypersonicWarningChirp(): void {
    try {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      if (!alertAudioCtx) alertAudioCtx = new AudioCtor();
      if (alertAudioCtx.state === 'suspended') void alertAudioCtx.resume();
      const now = alertAudioCtx.currentTime;
      for (let i = 0; i < 2; i++) {
        const osc = alertAudioCtx.createOscillator();
        const gain = alertAudioCtx.createGain();
        osc.type = 'sawtooth';
        const t0 = now + i * 0.16;
        osc.frequency.setValueAtTime(880, t0);
        osc.frequency.exponentialRampToValueAtTime(1320, t0 + 0.11);
        gain.gain.setValueAtTime(0.06, t0);
        gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.13);
        osc.connect(gain);
        gain.connect(alertAudioCtx.destination);
        osc.start(t0);
        osc.stop(t0 + 0.14);
      }
    } catch {
      // Audio playback is optional and may be blocked before user gesture.
    }
  }

  function triggerHypersonicAlert(): void {
    hypersonicFlashEl.classList.add('visible');
    hypersonicBannerEl.classList.add('visible');
    playHypersonicWarningChirp();
    window.clearTimeout(hypersonicAlertTimer);
    hypersonicAlertTimer = window.setTimeout(() => {
      hypersonicFlashEl.classList.remove('visible');
      hypersonicBannerEl.classList.remove('visible');
    }, 2600);
  }

  const outcomeEl = document.createElement('div');
  outcomeEl.className = 'outcome-overlay';
  outcomeEl.innerHTML = `
    <div class="outcome-card">
      <div class="outcome-badge" id="outcome-badge">VICTORY</div>
      <h1 class="outcome-title" id="outcome-title">City Defended</h1>
      <p class="outcome-sub" id="outcome-sub"></p>
      <div class="outcome-stats" id="outcome-stats"></div>
      <div class="outcome-actions">
        <button class="start-btn" id="btn-replay-layout" type="button">Redo Wave (Keep Setup)</button>
        <button class="tool-btn" id="btn-edit-from-outcome" type="button">Edit Setup</button>
        <button class="tool-btn secondary" id="btn-new-setup" type="button">Clear Setup</button>
      </div>
    </div>
  `;
  document.body.appendChild(outcomeEl);

  const outcomeBadge = outcomeEl.querySelector<HTMLDivElement>('#outcome-badge')!;
  const outcomeTitle = outcomeEl.querySelector<HTMLHeadingElement>('#outcome-title')!;
  const outcomeSub = outcomeEl.querySelector<HTMLParagraphElement>('#outcome-sub')!;
  const outcomeStats = outcomeEl.querySelector<HTMLDivElement>('#outcome-stats')!;
  const btnReplayLayout = outcomeEl.querySelector<HTMLButtonElement>('#btn-replay-layout')!;
  const btnEditFromOutcome = outcomeEl.querySelector<HTMLButtonElement>('#btn-edit-from-outcome')!;
  const btnNewSetup = outcomeEl.querySelector<HTMLButtonElement>('#btn-new-setup')!;

  function toggleAutoFire(): void {
    world.autoFire = !world.autoFire;
    updateUI();
  }

  function toggleUnlimitedBudget(): void {
    world.unlimitedBudget = !world.unlimitedBudget;
    updateUI();
  }

  function handleBuyAir(kind: 'rafale' | 'awacs'): void {
    const res = buyAirUnit(world, kind);
    if (res.ok && res.unit) {
      selectedAirUnitId = res.unit.id;
      selectedUnitId = null;
      if (world.phase === 'setup') setSetupTool({ kind: 'select' });
      showToast(
        `Bought ${res.unit.callsign} — click map to assign ${kind === 'awacs' ? 'orbit' : 'patrol'} zone`,
        true,
      );
      updateUI();
    } else if (res.reason) {
      showToast(res.reason);
    }
  }

  function toggleKillCam(): void {
    cameraDirector.autoKillCam = !cameraDirector.autoKillCam;
    if (!cameraDirector.autoKillCam && cameraDirector.mode === 'killcam') {
      cameraDirector.resetToTactical();
    }
    updateUI();
  }

  function cycleSelectedJetPov(): void {
    const sel =
      selectedAirUnitId !== null
        ? (world.airUnits.find((a) => a.id === selectedAirUnitId && a.phase !== 'destroyed') ?? null)
        : (world.airUnits.find((a) => a.kind === 'rafale' && a.phase !== 'destroyed') ??
          world.airUnits.find((a) => a.phase !== 'destroyed') ??
          null);
    if (!sel) {
      cameraDirector.resetToTactical();
      showToast('Buy a Rafale or AWACS first to use Jet POV');
      updateUI();
      return;
    }
    selectedAirUnitId = sel.id;
    const mode = cameraDirector.cycleJetPov(sel);
    showToast(
      mode === 'tactical'
        ? 'Camera: Tactical'
        : `${sel.callsign} — ${mode === 'cockpit' ? 'Cockpit POV' : 'Wingman Chase'} ([Esc] to exit)`,
      true,
    );
    updateUI();
  }

  function beginWave(deterministic = false): void {
    if (startWave(world, deterministic ? { seed: CONFIG.missiles.spawnSeed } : { randomizeSeed: true })) {
      waveRoadMode = false;
      roadAnchor = null;
      roadEval = null;
      hoverPoint = null;
      hoveredMissileId = null;
      hoveredPopup = null;
      seenExplosionId = 0;
      seenCityHits = 0;
      seenUnitsDestroyed = 0;
      seenPortPaymentId = 0;
      seenRadarCoverageVersion = world.radarCoverageVersion;
      accumulator = 0;
      rebakeRadarCoverage();
      updateUI();
    }
  }

  function editCurrentSetup(): void {
    returnToSetupKeepLayout(world);
    waveRoadMode = false;
    roadAnchor = null;
    roadEval = null;
    hoveredMissileId = null;
    seenExplosionId = 0;
    accumulator = 0;
    rebakeRadarCoverage();
    updateUI();
  }

  function fullRestart(): void {
    resetToSetup(world);
    waveRoadMode = false;
    roadAnchor = null;
    roadEval = null;
    selectedUnitId = null;
    hoveredMissileId = null;
    seenExplosionId = 0;
    accumulator = 0;
    rebakeRadarCoverage();
    updateUI();
  }

  async function regenerateMap(nextSeed?: number): Promise<void> {
    if (isRebuildingMap || benchRunner.active) return;
    isRebuildingMap = true;
    btnNewMap.disabled = true;
    const seed =
      nextSeed !== undefined ? nextSeed : Math.floor(Math.random() * 899999) + 100000;

    setLoadingProgress(0.05, `Generating map seed #${seed}...`);
    loadingEl.classList.remove('hidden');
    await new Promise((r) => requestAnimationFrame(r));

    try {
      const newTerrain = await generateTerrainAsync(seed);
      const newChunks = await buildTerrainChunksAsync(newTerrain, (frac, msg) => {
        setLoadingProgress(0.22 + frac * 0.78, `Seed #${seed} · ${msg}`);
      });

      terrain = newTerrain;
      builtScene.replaceTerrain(newTerrain, newChunks);
      replaceWorldTerrain(world, newTerrain);
      roadView.positionDepot(newTerrain);

      const newColorRgba = builtScene.terrainChunks.colorTexture.image.data as Uint8Array;
      minimap?.setTerrain(newTerrain, newColorRgba);

      waveRoadMode = false;
      roadAnchor = null;
      roadEval = null;
      selectedUnitId = null;
      hoveredMissileId = null;
      hoverPoint = null;
      seenExplosionId = 0;
      accumulator = 0;
      hudSeed.textContent = String(newTerrain.seed);
      rebakeRadarCoverage();
      updateUI();
    } finally {
      loadingEl.classList.add('hidden');
      btnNewMap.disabled = false;
      isRebuildingMap = false;
    }
  }

  function setSetupTool(tool: SetupTool): void {
    setupTool = tool;
    if (tool.kind !== 'road') {
      roadAnchor = null;
      roadEval = null;
    }
    if (tool.kind !== 'select') {
      selectedUnitId = null;
    } else {
      hoverPoint = null;
    }
    btnSelect.classList.toggle('active', tool.kind === 'select');
    btnRoadSetup.classList.toggle('active', tool.kind === 'road');
    for (const b of radarBtns) {
      b.classList.toggle('active', tool.kind === 'radar' && b.dataset.variant === tool.variantId);
    }
    for (const b of launcherBtns) {
      b.classList.toggle('active', tool.kind === 'launcher' && b.dataset.variant === tool.variantId);
    }
    const isNarrowRadar = tool.kind === 'radar' && getRadarDef(tool.variantId).fovDeg < 360;
    btnRotateRadar.style.display = isNarrowRadar ? 'inline-block' : 'none';
    updateUI();
  }

  function toggleRoadMode(): void {
    if (world.phase === 'setup') {
      if (setupTool.kind === 'road') {
        setSetupTool({ kind: 'select' });
      } else {
        setSetupTool({ kind: 'road' });
      }
    } else if (world.phase === 'wave') {
      waveRoadMode = !waveRoadMode;
      if (!waveRoadMode) {
        roadAnchor = null;
        roadEval = null;
        hoverPoint = null;
      }
      updateUI();
    }
  }

  function selectWaveInterceptor(variantId: InterceptorVariantId): void {
    world.selectedInterceptor = variantId;
    waveRoadMode = false;
    roadAnchor = null;
    roadEval = null;
    updateUI();
  }

  btnSelect.addEventListener('click', () => setSetupTool({ kind: 'select' }));
  btnRoadSetup.addEventListener('click', toggleRoadMode);
  btnRoadWave.addEventListener('click', toggleRoadMode);
  for (const b of radarBtns) {
    const vid = b.dataset.variant as RadarVariantId;
    b.addEventListener('click', () => setSetupTool({ kind: 'radar', variantId: vid }));
    b.addEventListener('mouseenter', () => {
      hoveredPopup = { kind: 'radar', variantId: vid };
      updateUnitPopup();
    });
    b.addEventListener('mouseleave', () => {
      hoveredPopup = null;
      updateUnitPopup();
    });
  }
  for (const b of launcherBtns) {
    const vid = b.dataset.variant as InterceptorVariantId;
    b.addEventListener('click', () => setSetupTool({ kind: 'launcher', variantId: vid }));
    b.addEventListener('mouseenter', () => {
      hoveredPopup = { kind: 'launcher', variantId: vid };
      updateUnitPopup();
    });
    b.addEventListener('mouseleave', () => {
      hoveredPopup = null;
      updateUnitPopup();
    });
  }
  for (const b of waveIcBtns) {
    const vid = b.dataset.ic as InterceptorVariantId;
    b.addEventListener('click', () => selectWaveInterceptor(vid));
    b.addEventListener('mouseenter', () => {
      hoveredPopup = { kind: 'launcher', variantId: vid };
      updateUnitPopup();
    });
    b.addEventListener('mouseleave', () => {
      hoveredPopup = null;
      updateUnitPopup();
    });
  }

  btnRotateRadar.addEventListener('click', () => {
    radarFacingRad = (radarFacingRad + Math.PI / 4) % (Math.PI * 2);
  });
  function handleSetupUndo(): void {
    if (setupTool.kind === 'road' && world.roadUndoStack.length > 0) {
      undoLastRoad(world);
      roadAnchor = null;
      roadEval = null;
      updateUI();
      return;
    }
    const removed = undoLastUnit(world);
    if (removed) {
      if (removed.id === selectedUnitId) selectedUnitId = null;
      if (removed.type === 'radar') rebakeRadarCoverage();
      updateUI();
      return;
    }
    if (undoLastRoad(world)) {
      roadAnchor = null;
      roadEval = null;
      updateUI();
    }
  }

  btnUndo.addEventListener('click', handleSetupUndo);
  let waveCountIdx = 0;
  let waveRateIdx = 0;
  const syncWaveControls = () => {
    world.waveMissileCount = CONFIG.missiles.waveCountOptions[waveCountIdx];
    world.waveSpawnRateMult = CONFIG.missiles.spawnRateOptions[waveRateIdx];
    waveCountValEl.textContent = String(world.waveMissileCount);
    waveRateValEl.textContent = `${world.waveSpawnRateMult.toFixed(1)}×`;
    updateUI();
  };
  btnWaveCountDec.addEventListener('click', () => {
    waveCountIdx = Math.max(0, waveCountIdx - 1);
    syncWaveControls();
  });
  btnWaveCountInc.addEventListener('click', () => {
    waveCountIdx = Math.min(CONFIG.missiles.waveCountOptions.length - 1, waveCountIdx + 1);
    syncWaveControls();
  });
  btnWaveRateDec.addEventListener('click', () => {
    waveRateIdx = Math.max(0, waveRateIdx - 1);
    syncWaveControls();
  });
  btnWaveRateInc.addEventListener('click', () => {
    waveRateIdx = Math.min(CONFIG.missiles.spawnRateOptions.length - 1, waveRateIdx + 1);
    syncWaveControls();
  });
  btnNewMap.addEventListener('click', () => void regenerateMap());
  btnStart.addEventListener('click', () => beginWave(false));
  btnRedoWave.addEventListener('click', () => beginWave(false));
  btnEditSetup.addEventListener('click', editCurrentSetup);
  btnFullReset.addEventListener('click', fullRestart);
  btnReplayLayout.addEventListener('click', () => beginWave(false));
  btnEditFromOutcome.addEventListener('click', editCurrentSetup);
  btnNewSetup.addEventListener('click', fullRestart);

  btnGraphics.addEventListener('click', () =>
    applyGraphicsQuality(graphicsQuality === 'high' ? 'low' : 'high'),
  );
  btnAutoFire.addEventListener('click', toggleAutoFire);
  btnKillCam.addEventListener('click', toggleKillCam);
  btnJetPov.addEventListener('click', cycleSelectedJetPov);
  btnUnlimited.addEventListener('click', toggleUnlimitedBudget);
  btnBuyRafaleSetup.addEventListener('click', () => handleBuyAir('rafale'));
  btnBuyAwacsSetup.addEventListener('click', () => handleBuyAir('awacs'));
  btnBuyRafaleWave.addEventListener('click', () => handleBuyAir('rafale'));
  btnBuyAwacsWave.addEventListener('click', () => handleBuyAir('awacs'));
  for (const b of buyShipBtns) {
    const cls = b.dataset.buyShip as ShipClassId;
    b.addEventListener('click', () => {
      const res = buyFriendlyShip(world, cls);
      if (res.ok && res.ship) {
        selectedShipId = res.ship.id;
        selectedAirUnitId = null;
        selectedUnitId = null;
        if (world.phase === 'setup') setSetupTool({ kind: 'select' });
        rig.jumpTo(res.ship.pos.x, res.ship.pos.z, false);
        showToast(`Bought ${res.ship.callsign} — click sea to move`, true);
        updateUI();
      } else if (res.reason) {
        showToast(res.reason);
      }
    });
  }
  for (const cls of SHIP_CLASS_LIST) {
    const dec = sidebarEl.querySelector<HTMLButtonElement>(`[data-enemy-ship-dec="${cls}"]`);
    const inc = sidebarEl.querySelector<HTMLButtonElement>(`[data-enemy-ship-inc="${cls}"]`);
    const valEl = sidebarEl.querySelector<HTMLElement>(`#enemy-ship-val-${cls}`);
    dec?.addEventListener('click', () => {
      const next = setEnemyShipCount(world, cls, world.enemyFleetConfig[cls] - 1);
      if (valEl) valEl.textContent = String(next);
      updateUI();
    });
    inc?.addEventListener('click', () => {
      const next = setEnemyShipCount(world, cls, world.enemyFleetConfig[cls] + 1);
      if (valEl) valEl.textContent = String(next);
      updateUI();
    });
  }

  const perfOverlay = new PerfOverlay(params.has('perf') || params.has('bench'));
  btnPerf.addEventListener('click', () => perfOverlay.toggle());

  const hint = document.createElement('div');
  hint.className = 'hint';
  hint.textContent =
    'Drag: pan · Scroll/pinch: zoom · Q/E: rotate · C: road/bridge · 1-3: interceptor · X: aim radar · T: auto-fire · Space: pause · Shift: slow-mo';
  document.body.appendChild(hint);

  const benchRunner = new BenchmarkRunner({
    world,
    rig,
    renderer,
    overlay: perfOverlay,
    beginWave: () => beginWave(true),
    fullRestart,
    setStress9Active: (active) => {
      stress9Sim.active = active;
      stress9View.sync(stress9Sim);
    },
    syncViews: () => {
      const camDist = rig.getDistance();
      builtScene.terrainChunks.updateLod(rig.camera.position);
      builtScene.envProps.updateLod(camDist);
      unitView.sync(world, 0, camDist);
      unitIconView.sync(world, rig.camera, camDist, selectedUnitId);
      roadView.sync(world, 1);
      facilitiesView.sync(world, 1, 0, rig.camera, camDist);
      missileView.sync(world, 1, rig.camera, camDist, hoveredMissileId);
      interceptorView.sync(world, 1);
      blobShadows.sync(world, 1, camDist);
      cityView.sync(world.cityDistricts, camDist);
      portView.sync(world.port, 1);
      navalView.sync(world, 1, 0, camDist, selectedShipId, rig.camera);
      airForceView.sync(world, 1, camDist, selectedAirUnitId, null);
      cityEffects.update(world.cityDistricts, 0, true);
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
    } else if (e.code === 'KeyM' && !e.repeat) {
      void toggleGameMode();
    } else if (e.code === 'KeyT' && !e.repeat) {
      toggleAutoFire();
    } else if (e.code === 'KeyK' && !e.repeat) {
      toggleKillCam();
    } else if (e.code === 'KeyV' && !e.repeat) {
      cycleSelectedJetPov();
    } else if (e.code === 'KeyF' && !e.repeat) {
      const sel =
        selectedAirUnitId !== null
          ? (world.airUnits.find((a) => a.id === selectedAirUnitId && a.phase !== 'destroyed') ?? null)
          : (world.airUnits.find((a) => a.phase !== 'destroyed') ?? null);
      if (sel) {
        selectedAirUnitId = sel.id;
        cameraDirector.followUnit(sel);
        updateUI();
      }
    } else if (e.code === 'KeyR' && !e.repeat && selectedAirUnitId !== null && world.phase === 'wave') {
      if (commandAirUnitRtb(world, selectedAirUnitId)) {
        showToast('Aircraft returning to base to rearm/refuel', true);
        updateUI();
      }
    } else if (e.code === 'KeyU' && !e.repeat) {
      toggleUnlimitedBudget();
    } else if (e.code === 'KeyC' && !e.repeat && (world.phase === 'setup' || world.phase === 'wave')) {
      toggleRoadMode();
    } else if (e.code === 'KeyX' && !e.repeat && world.phase === 'setup') {
      radarFacingRad = (radarFacingRad + Math.PI / 4) % (Math.PI * 2);
    } else if (
      (e.code === 'Delete' || e.code === 'Backspace') &&
      world.phase === 'setup' &&
      selectedUnitId !== null
    ) {
      const removed = removeUnitById(world, selectedUnitId);
      if (removed) {
        selectedUnitId = null;
        if (removed.type === 'radar') rebakeRadarCoverage();
        updateUI();
      }
    } else if (e.code === 'Digit0' || e.code === 'Escape') {
      if (cameraDirector.mode !== 'tactical') {
        cameraDirector.resetToTactical();
        updateUI();
      } else if (isRoadModeActive() && roadAnchor) {
        roadAnchor = null;
        roadEval = null;
        updateUI();
      } else if (world.phase === 'setup') {
        selectedAirUnitId = null;
        setSetupTool({ kind: 'select' });
      } else {
        waveRoadMode = false;
        selectedUnitId = null;
        selectedAirUnitId = null;
        updateUI();
      }
    } else if (e.code === 'Digit1' || e.code === 'Digit2' || e.code === 'Digit3') {
      const idx = e.code === 'Digit1' ? 0 : e.code === 'Digit2' ? 1 : 2;
      const ic = INTERCEPTOR_CATALOG[idx];
      if (ic) {
        if (world.phase === 'setup') {
          setSetupTool({ kind: 'launcher', variantId: ic.id });
        } else if (world.phase === 'wave') {
          selectWaveInterceptor(ic.id);
        }
      }
    } else if (e.code === 'KeyZ' && !e.repeat && world.phase === 'setup') {
      handleSetupUndo();
    } else if (e.code === 'Space' && !e.repeat && world.phase === 'wave') {
      e.preventDefault();
      world.paused = !world.paused;
    } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      world.slowMo = true;
      shiftHeld = true;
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
      shiftHeld = false;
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
  let prevPopupKey = '';
  let prevInspectorKey = '';

  function updateUnitPopup(): void {
    // Live road/bridge builder readout when road tool is active (setup OR mid-wave).
    if (isRoadModeActive() && !hoveredPopup) {
      const hasAnchor = roadAnchor !== null;
      const ev = roadEval;
      const key = `road:${hasAnchor}:${ev ? `${ev.ok}:${ev.totalCost}:${ev.bridgeCount}:${ev.reason ?? ''}:${Math.round(ev.maxSlope * 100)}` : 'none'}:${world.budget}`;
      if (key === prevPopupKey) return;
      prevPopupKey = key;

      if (!hasAnchor) {
        unitPopupEl.innerHTML = `
          <div class="inspector-title road-title">Road &amp; Bridge Builder</div>
          <div class="popup-desc">Click near the amber Supply Depot (north of the city) or any road node to start. Click points to lay roads; crossing the river builds a bridge.</div>
          <div class="inspector-row"><span>Road Cost</span><span>$${CONFIG.roads.roadCostPerMeter}/m</span></div>
          <div class="inspector-row"><span>Bridge Cost</span><span>$${CONFIG.roads.bridgeBaseCost} + $${CONFIG.roads.bridgeCostPerMeter}/m</span></div>
          <div class="inspector-row"><span>Max Slope</span><span>${Math.round(CONFIG.roads.maxSlope * 100)}% grade</span></div>
          <div class="inspector-row"><span>Truck Speed</span><span>${CONFIG.resupply.truckSpeed} m/s (20–40s trips)</span></div>
        `;
      } else if (ev && ev.ok) {
        const canAfford = ev.totalCost <= world.budget;
        unitPopupEl.innerHTML = `
          <div class="inspector-title road-title">${ev.bridgeCount > 0 ? 'Road + River Bridge' : 'Road Segment'}</div>
          <div class="inspector-row"><span>Road Length</span><span>${Math.round(ev.roadLength)} m</span></div>
          ${ev.bridgeCount > 0 ? `<div class="inspector-row"><span>Bridge Span</span><span>${Math.round(ev.bridgeLength)} m (${ev.bridgeCount})</span></div>` : ''}
          <div class="inspector-row"><span>Peak Slope</span><span>${Math.round(ev.maxSlope * 100)}% / ${Math.round(CONFIG.roads.maxSlope * 100)}%</span></div>
          <div class="inspector-row"><span>Segment Cost</span><span style="color:${canAfford ? '#4ade80' : '#f87171'}">$${ev.totalCost}</span></div>
          <div class="inspector-foot">${canAfford ? 'Click to place · Esc to end chain' : 'Insufficient budget'}</div>
        `;
      } else {
        unitPopupEl.innerHTML = `
          <div class="inspector-title missile-title">Invalid Road Segment</div>
          <div class="popup-desc">${ev?.reason ?? 'Move cursor to choose endpoint (Esc to cancel anchor).'}</div>
        `;
      }
      unitPopupEl.classList.add('visible');
      return;
    }

    const target: PopupTarget =
      hoveredPopup ??
      (world.phase === 'setup' && setupTool.kind !== 'select' && setupTool.kind !== 'road'
        ? setupTool
        : null);

    if (!target) {
      if (prevPopupKey !== '') {
        prevPopupKey = '';
        unitPopupEl.classList.remove('visible');
      }
      return;
    }

    const key = `${target.kind}:${target.variantId}`;
    if (key === prevPopupKey) return;
    prevPopupKey = key;

    if (target.kind === 'radar') {
      const r = getRadarDef(target.variantId);
      unitPopupEl.innerHTML = `
        <div class="inspector-title radar-title">${r.name}</div>
        <div class="popup-desc">${r.description}</div>
        <div class="inspector-row"><span>Cost</span><span>$${r.cost}</span></div>
        <div class="inspector-row"><span>Detection Range</span><span>${r.range} m</span></div>
        <div class="inspector-row"><span>Sector FOV</span><span>${r.fovDeg}°</span></div>
        <div class="inspector-row"><span>Scan Refresh</span><span>${r.scanIntervalSec}s</span></div>
        <div class="inspector-row"><span>Intel / Decoy ID</span><span>${r.decoyRevealMult}×</span></div>
        <div class="inspector-row"><span>Dish Height</span><span>+${r.dishHeight} m</span></div>
      `;
    } else {
      const ic = getInterceptorDef(target.variantId);
      unitPopupEl.innerHTML = `
        <div class="inspector-title launcher-title">${ic.name}</div>
        <div class="popup-desc">${ic.description}</div>
        <div class="inspector-row"><span>Cost</span><span>$${ic.cost} (${ic.ammoPerLauncher} ammo)</span></div>
        <div class="inspector-row"><span>Engagement Range</span><span>${ic.range} m</span></div>
        <div class="inspector-row"><span>Max Altitude</span><span>${ic.maxAltitude} m</span></div>
        <div class="inspector-row"><span>Speed</span><span>${ic.speed} m/s</span></div>
        <div class="inspector-row"><span>Turn Rate</span><span>${ic.turnRateRad} rad/s</span></div>
        <div class="inspector-row"><span>Fuel Endurance</span><span>${ic.fuelSec}s</span></div>
        <div class="inspector-row"><span>Reaction Lock</span><span>${ic.reactionTimeSec.toFixed(1)}s</span></div>
        <div class="inspector-row"><span>Hit Odds</span><span>${Math.round(CONFIG.hitProbability.minChance * 100)}–${Math.round(Math.min(CONFIG.hitProbability.maxChance, ic.baseHitChance) * 100)}%</span></div>
      `;
    }
    unitPopupEl.classList.add('visible');
  }

  function updateInspector(): void {
    const hoveredMissile =
      world.phase === 'wave' && hoveredMissileId !== null
        ? world.missiles.find((m) => m.id === hoveredMissileId && m.status === 'flying' && m.tracked)
        : undefined;

    if (hoveredMissile) {
      const distCity = Math.hypot(
        hoveredMissile.reportedPos.x - CONFIG.city.x,
        hoveredMissile.reportedPos.z - CONFIG.city.z,
      );
      const titleLabel = hoveredMissile.revealedDecoy
        ? `Track #${hoveredMissile.id} · DECOY (Harmless)`
        : hoveredMissile.def.isDecoy
          ? `Track #${hoveredMissile.id} · Analyzing...`
          : `Track #${hoveredMissile.id} · ${hoveredMissile.def.name}`;
      const titleCls = hoveredMissile.revealedDecoy ? 'decoy-title' : 'missile-title';
      const icDef = getInterceptorDef(world.selectedInterceptor);
      const icName = icDef.shortName;
      const rx = getReactionProgress(hoveredMissile, world.selectedInterceptor);
      const odds = estimateHitChanceForMissile(world, hoveredMissile, world.selectedInterceptor);
      const oddsPct = Math.round(odds.chance * 100);
      const oddsCol = oddsPct >= 70 ? '#4ade80' : oddsPct >= 50 ? '#fbbf24' : '#f87171';
      const oddsLabel = odds.blockedByAlt
        ? `Too high (max ${icDef.maxAltitude}m)`
        : !odds.inRange
          ? `${oddsPct}% (out of range)`
          : `${oddsPct}%`;
      const lockText = rx.ready
        ? `LOCKED (${rx.required.toFixed(0)}s)`
        : `Acquiring ${rx.remaining.toFixed(1)}s / ${rx.required.toFixed(0)}s`;
      const dodgeRow =
        hoveredMissile.def.maxDodges > 0
          ? `<div class="inspector-row"><span>Dodges Left</span><span>${
              hoveredMissile.dodgesRevealed
                ? `${hoveredMissile.dodgesRemaining} / ${hoveredMissile.def.maxDodges}`
                : 'Scanning...'
            }</span></div>`
          : '';
      const hunterTargetRow =
        hoveredMissile.targetKind === 'unit' && hoveredMissile.targetUnitLabel
          ? `<div class="inspector-row"><span>Aiming At</span><span style="color:#f87171;font-weight:700">${hoveredMissile.targetUnitLabel}</span></div>`
          : '';
      const foot = hoveredMissile.revealedDecoy
        ? 'Confirmed decoy · Save your interceptors'
        : !rx.ready
          ? `Waiting for [${icName}] lock (${rx.remaining.toFixed(1)}s) · Est. ${oddsPct}% hit`
          : hoveredMissile.targetKind === 'unit' && hoveredMissile.targetUnitLabel
            ? `Targeting ${hoveredMissile.targetUnitLabel}! Est. ${oddsPct}% hit`
            : hoveredMissile.dodgesRevealed && hoveredMissile.dodgesRemaining > 0
              ? `Evasive! Est. ${oddsPct}% hit · Fire two staggered shots`
              : `Click to fire [${icName}] · Est. ${oddsPct}% hit`;

      const key = `m:${hoveredMissile.id}:${hoveredMissile.revealedDecoy}:${hoveredMissile.dodgesRevealed}:${hoveredMissile.dodgesRemaining}:${hoveredMissile.speed.toFixed(1)}:${hoveredMissile.reportedPos.y.toFixed(0)}:${distCity.toFixed(0)}:${icName}:${rx.ready}:${rx.remaining.toFixed(1)}:${oddsLabel}:${hoveredMissile.targetUnitLabel ?? ''}`;
      if (key === prevInspectorKey) return;
      prevInspectorKey = key;
      inspectorEl.classList.remove('interactive');
      inspectorEl.innerHTML = `
        <div class="inspector-title ${titleCls}">${titleLabel}</div>
        <div class="inspector-row"><span>Speed</span><span>${hoveredMissile.speed.toFixed(1)} m/s</span></div>
        <div class="inspector-row"><span>Altitude</span><span>${hoveredMissile.reportedPos.y.toFixed(1)} m</span></div>
        <div class="inspector-row"><span>To City</span><span>${distCity.toFixed(0)} m</span></div>
        ${hunterTargetRow}
        <div class="inspector-row"><span>[${icName}] Lock</span><span style="color:${rx.ready ? '#4ade80' : '#fbbf24'}">${lockText}</span></div>
        <div class="inspector-row"><span>Est. Hit Odds</span><span style="color:${oddsCol};font-weight:700">${oddsLabel}</span></div>
        ${dodgeRow}
        <div class="inspector-foot">${foot}</div>
      `;
      inspectorEl.classList.add('visible');
      return;
    }

    const hoveredAc =
      world.phase === 'wave' && hoveredAircraftId !== null
        ? world.aircraft.find(
            (a) => a.id === hoveredAircraftId && a.phase !== 'destroyed' && a.tracked,
          )
        : undefined;
    if (hoveredAc) {
      const key = `ac:${hoveredAc.id}:${hoveredAc.phase}:${hoveredAc.pos.y.toFixed(0)}:${hoveredAc.speed.toFixed(0)}`;
      if (key === prevInspectorKey) return;
      prevInspectorKey = key;
      inspectorEl.classList.remove('interactive');
      inspectorEl.innerHTML = `
        <div class="inspector-title friendly-title">FRIENDLY · ${hoveredAc.callsign}</div>
        <div class="inspector-row"><span>Status</span><span>${hoveredAc.phase.toUpperCase()}</span></div>
        <div class="inspector-row"><span>Speed</span><span>${hoveredAc.speed.toFixed(0)} m/s</span></div>
        <div class="inspector-row"><span>Altitude</span><span>${hoveredAc.pos.y.toFixed(1)} m</span></div>
        <div class="inspector-foot friendly-foot">IFF FRIENDLY · Cannot be targeted</div>
      `;
      inspectorEl.classList.add('visible');
      return;
    }

    const unit =
      selectedUnitId !== null ? world.units.find((u) => u.id === selectedUnitId) : undefined;
    if (!unit && selectedShipId !== null && world.phase !== 'won' && world.phase !== 'lost') {
      const ship = world.navalShips.find(
        (s) => s.id === selectedShipId && s.status !== 'sunk',
      );
      if (ship) {
        const spec = CONFIG.naval.ships[ship.shipClass];
        const tgtShip =
          ship.currentTargetShipId !== null
            ? world.navalShips.find((o) => o.id === ship.currentTargetShipId)
            : undefined;
        const tgtLabel = tgtShip
          ? `${ship.manualTargetShipId === tgtShip.id ? 'MANUAL ' : ''}${tgtShip.callsign}`
          : 'None';
        let wingHtml = '';
        let wingKey = '';
        if (ship.shipClass === 'carrier') {
          const wing = world.carrierAircraft.filter((a) => a.carrierId === ship.id);
          wingKey = wing
            .map((a) => `${a.phase}:${a.ammo}:${Math.round(a.fuelSec)}`)
            .join(',');
          const opsOff = ship.hp <= spec.damagedOpsThreshold;
          wingHtml = `<div class="inspector-row"><span>Flight Deck</span><span style="color:${opsOff ? '#f87171' : '#4ade80'}">${opsOff ? 'DAMAGED (NO OPS)' : 'OPERATIONAL'}</span></div>`;
          for (const a of wing) {
            const pTag =
              a.phase === 'hangered'
                ? 'RDY'
                : a.phase === 'launching'
                  ? 'LNCH'
                  : a.phase === 'sortie'
                    ? 'FLY'
                    : a.phase === 'rtb'
                      ? 'RTB'
                      : a.phase === 'landing'
                        ? 'LAND'
                        : a.phase === 'rearming'
                          ? `ARM ${Math.ceil(a.rearmTimer)}s`
                          : a.phase === 'diverted'
                            ? 'DIVERTED'
                            : 'LOST';
            wingHtml += `<div class="inspector-row"><span>${a.callsign}</span><span>${pTag} · ${a.ammo}/${a.maxAmmo}M</span></div>`;
          }
        }
        const shipKey = `sh:${ship.id}:${ship.hp}:${ship.cruiseMissiles}:${Math.round(ship.rearmTimer)}:${tgtLabel}:${wingKey}`;
        if (shipKey === prevInspectorKey) return;
        prevInspectorKey = shipKey;
        inspectorEl.classList.remove('interactive');
        inspectorEl.innerHTML = `
          <div class="inspector-title radar-title">${ship.callsign} · ${spec.name}</div>
          <div class="inspector-row"><span>Hull Integrity</span><span>${ship.hp} / ${ship.maxHp}</span></div>
          <div class="inspector-row"><span>Radar / Visual</span><span>${spec.radarRange} m / ${spec.visualRange} m</span></div>
          ${spec.gunRange > 0 ? `<div class="inspector-row"><span>Naval Guns</span><span>${spec.gunRange} m</span></div>` : ''}
          ${
            ship.maxCruiseMissiles > 0
              ? `<div class="inspector-row"><span>Cruise Missiles</span><span>${ship.cruiseMissiles}/${ship.maxCruiseMissiles}${ship.rearmTimer > 0.1 ? ' (Rearming)' : ''}</span></div>
                 <div class="inspector-row"><span>AA SAM Defence</span><span>${CONFIG.naval.largeAaRange} m (Anti-Jet)</span></div>`
              : ''
          }
          <div class="inspector-row"><span>Target</span><span>${tgtLabel}</span></div>
          ${wingHtml}
          <div class="inspector-foot">Click sea to move · Click enemy ship to target</div>
        `;
        inspectorEl.classList.add('visible');
        return;
      }
    }
    if (!unit || world.phase === 'won' || world.phase === 'lost') {
      if (prevInspectorKey !== '') {
        prevInspectorKey = '';
        inspectorEl.classList.remove('visible', 'interactive');
      }
      return;
    }

    const canRemove = world.phase === 'setup';
    const radarRefMult = powerPlantRadarRefreshMult(world.powerPlant);
    const reloadMult = powerPlantReloadSpeedMult(world.powerPlant);
    if (unit.type === 'radar' && unit.radarDef) {
      const trackingCount =
        world.phase === 'wave'
          ? world.missiles.filter(
              (m) =>
                m.status === 'flying' &&
                hasRadarDetection(
                  world.terrain,
                  unit.eyePos,
                  m.pos,
                  unit.range,
                  unit.facingRad,
                  unit.fovDeg,
                ),
            ).length
          : 0;
      const effRefresh = (unit.radarDef.scanIntervalSec * radarRefMult).toFixed(2);
      const key = `r:${unit.id}:${world.phase}:${trackingCount}:${effRefresh}`;
      if (key === prevInspectorKey) return;
      prevInspectorKey = key;
      inspectorEl.classList.toggle('interactive', canRemove);
      inspectorEl.innerHTML = `
        <div class="inspector-title radar-title">${unit.radarDef.name} #${unit.id}</div>
        <div class="inspector-row"><span>Range</span><span>${unit.range} m</span></div>
        <div class="inspector-row"><span>Sector FOV</span><span>${unit.fovDeg}°</span></div>
        <div class="inspector-row"><span>Update Rate</span><span>${effRefresh}s${radarRefMult > 1 ? ' (low pwr)' : ''}</span></div>
        <div class="inspector-row"><span>Dish Elevation</span><span>${unit.eyePos.y.toFixed(1)} m</span></div>
        <div class="inspector-row"><span>Tracking</span><span>${world.phase === 'wave' ? `${trackingCount} active` : 'Standby'}</span></div>
        ${canRemove ? `<button class="remove-unit-btn" id="btn-remove-unit" type="button">Remove (Refund $${unit.cost})</button>` : ''}
      `;
    } else if (unit.interceptorDef) {
      const def = unit.interceptorDef;
      const truck = getLauncherTruck(world, unit);
      let resupplyText = unit.hasRoadRoute
        ? `Road linked (~${Math.round(unit.estimatedTripSec)}s)`
        : 'No road from depot';
      if (world.phase === 'wave') {
        if (unit.resupplyState === 'reloading') {
          resupplyText = `Reloading (${(unit.reloadTimer / Math.max(0.1, reloadMult)).toFixed(1)}s${reloadMult < 1 ? ' low pwr' : ''})`;
        } else if (unit.resupplyState === 'en-route' && truck) {
          const eta = Math.max(1, Math.ceil(truck.remainingDist / CONFIG.resupply.truckSpeed));
          resupplyText = `Truck en route (ETA ${eta}s)`;
        } else if (unit.resupplyState === 'no-route') {
          resupplyText = 'NO ROUTE — build road!';
        } else if (unit.ammo > 0) {
          resupplyText = unit.hasRoadRoute ? 'Ready (road linked)' : 'Ready (no road)';
        }
      }
      const key = `l:${unit.id}:${unit.ammo}:${world.phase}:${resupplyText}`;
      if (key === prevInspectorKey) return;
      prevInspectorKey = key;
      inspectorEl.classList.toggle('interactive', canRemove);
      inspectorEl.innerHTML = `
        <div class="inspector-title launcher-title">${def.name} #${unit.id}</div>
        <div class="inspector-row"><span>Interceptors</span><span>${unit.ammo} / ${unit.maxAmmo}</span></div>
        <div class="inspector-row"><span>Resupply</span><span>${resupplyText}</span></div>
        <div class="inspector-row"><span>Range</span><span>${unit.range} m</span></div>
        <div class="inspector-row"><span>Max Altitude</span><span>${def.maxAltitude} m</span></div>
        <div class="inspector-row"><span>Speed / Fuel</span><span>${def.speed} m/s · ${def.fuelSec}s</span></div>
        <div class="inspector-row"><span>Reaction Lock</span><span>${def.reactionTimeSec.toFixed(1)}s</span></div>
        ${canRemove ? `<button class="remove-unit-btn" id="btn-remove-unit" type="button">Remove (Refund $${unit.cost})</button>` : ''}
      `;
    }

    const remBtn = inspectorEl.querySelector<HTMLButtonElement>('#btn-remove-unit');
    if (remBtn) {
      remBtn.addEventListener('click', () => {
        const removed = removeUnitById(world, unit.id);
        if (removed) {
          selectedUnitId = null;
          if (removed.type === 'radar') rebakeRadarCoverage();
          updateUI();
        }
      });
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

  const hudCache = {
    phase: '',
    hp: -1,
    ammoText: '',
    missilesText: '',
    scoreText: '',
    facilitiesText: '',
    timeKey: '',
    districtsKey: '',
    graphics: '',
    autoFire: '',
    budgetKey: '',
    waveBarKey: '',
    launcherListKey: '',
    airRosterKey: '',
    navalRosterKey: '',
    outcomeVisible: false,
    lastOutcomePhase: 'setup',
  };

  const vsHudCache = {
    mode: '',
    phase: '',
    budget: '',
    status: '',
    income: '',
    sel: '',
    net: '',
  };

  function updateUI(): void {
    if (gameMode === 'versus' && (versusWorld || versusGuestMirror)) {
      if (vsHudCache.mode !== 'versus') {
        vsHudCache.mode = 'versus';
        defenceStatsSection.style.display = 'none';
        setupPanel.style.display = 'none';
        wavePanel.style.display = 'none';
        versusPanel.style.display = 'flex';
        unitPopupEl.classList.remove('visible');
        inspectorEl.classList.remove('visible', 'interactive');
      }
      const isGuest = versusNet?.role === 'guest' && versusGuestMirror !== null;
      const vPhase = isGuest ? versusGuestMirror!.phase : versusWorld!.phase;
      if (vsHudCache.phase !== vPhase) {
        vsHudCache.phase = vPhase;
        hudTime.className = `time-pill ${vPhase === 'playing' ? 'live' : 'won'}`;
        hudTime.textContent =
          vPhase === 'playing'
            ? isGuest
              ? '1v1 NORTH'
              : 'VERSUS'
            : vPhase === 'south-won'
              ? 'SOUTH WIN'
              : 'NORTH WIN';
      }
      const budgetVal = isGuest
        ? Math.floor(versusGuestMirror!.budget)
        : Math.floor(versusWorld!.south.budget);
      const budgetText = `$${budgetVal}`;
      if (vsHudCache.budget !== budgetText) {
        vsHudCache.budget = budgetText;
        vsBudgetPill.textContent = budgetText;
      }
      const sHp = isGuest
        ? versusGuestMirror!.southCapHp
        : (versusWorld!.units.getById(versusWorld!.south.capitalUnitId)?.hp ?? 0);
      const nHp = isGuest
        ? versusGuestMirror!.northCapHp
        : (versusWorld!.units.getById(versusWorld!.north.capitalUnitId)?.hp ?? 0);
      const statusText = `South Cap ${sHp}/${CONFIG.versus.capitalMaxHp} · North Cap ${nHp}/${CONFIG.versus.capitalMaxHp}`;
      if (vsHudCache.status !== statusText) {
        vsHudCache.status = statusText;
        vsStatusLine.textContent = statusText;
      }
      const inc = isGuest ? versusGuestMirror!.incomePerSec : versusWorld!.south.incomePerSec;
      const pTimer = isGuest ? versusGuestMirror!.portTimer : versusWorld!.south.portTimer;
      const portEta = Math.max(0, Math.ceil(CONFIG.versus.economy.portCycleSec - pTimer));
      const incText = `Income +$${inc.toFixed(0)}/s · Port +$${CONFIG.versus.economy.portPayoutAmount} in ${portEta}s`;
      if (vsHudCache.income !== incText) {
        vsHudCache.income = incText;
        vsIncomeLine.textContent = incText;
      }
      const selText = versusBuildTool
        ? `Placing: ${CONFIG.versus.unitSpecs[versusBuildTool].name}`
        : versusSelectedIds.size > 0
          ? `${versusSelectedIds.size} selected — click enemy or map`
          : 'Select unit → click enemy or map';
      if (vsHudCache.sel !== selText) {
        vsHudCache.sel = selText;
        vsSelectedInfo.textContent = selText;
      }
      const netText = `${versusNetStatus.toUpperCase()}: ${versusNetInfo}`;
      if (vsHudCache.net !== netText) {
        vsHudCache.net = netText;
        vsNetStatusEl.textContent = netText;
      }
      return;
    }
    if (vsHudCache.mode !== 'defence') {
      vsHudCache.mode = 'defence';
      defenceStatsSection.style.display = 'block';
      versusPanel.style.display = 'none';
    }

    const isSetup = world.phase === 'setup';
    const isWave = world.phase === 'wave';
    const isEnded = world.phase === 'won' || world.phase === 'lost';

    if (hudCache.phase !== world.phase) {
      hudCache.phase = world.phase;
      setupPanel.style.display = isSetup ? 'flex' : 'none';
      wavePanel.style.display = isWave ? 'flex' : 'none';
    }

    const hp = cityHealth(world);
    if (hudCache.hp !== hp) {
      hudCache.hp = hp;
      renderHealthPips(hp, CONFIG.city.maxHealth);
    }

    const districtsText = world.cityDistricts
      .map((d) => `${d.shortName} ${d.hp}/${d.maxHp}`)
      .join(' · ');
    if (hudCache.districtsKey !== districtsText) {
      hudCache.districtsKey = districtsText;
      hudDistricts.textContent = districtsText;
      hudDistricts.style.color =
        hp < CONFIG.city.maxHealth ? (hp <= 1 ? '#f87171' : '#fbbf24') : '#94a3b8';
    }

    const ammo = totalAmmoRemaining(world);
    const inAir = world.interceptors.filter((ic) => ic.status === 'flying').length;
    const ammoText = inAir > 0 ? `${ammo} (${inAir}↗)` : `${ammo}`;
    if (hudCache.ammoText !== ammoText) {
      hudCache.ammoText = ammoText;
      hudAmmo.textContent = ammoText;
    }

    const remaining = world.missiles.filter(
      (m) => (m.status === 'pending' || m.status === 'flying') && !m.revealedDecoy,
    ).length;
    const tracked = world.missiles.filter(
      (m) => m.status === 'flying' && m.tracked && !m.revealedDecoy,
    ).length;
    const missilesText =
      isWave && tracked > 0 ? `${remaining} (${tracked}👁)` : `${remaining} / ${world.waveMissileCount}`;
    if (hudCache.missilesText !== missilesText) {
      hudCache.missilesText = missilesText;
      hudMissiles.textContent = missilesText;
    }

    const scoreText = `${world.score}`;
    if (hudCache.scoreText !== scoreText) {
      hudCache.scoreText = scoreText;
      hudScore.textContent = scoreText;
      hudScore.style.color = world.score < 0 ? '#f87171' : world.score > 0 ? '#4ade80' : '#e2e8f0';
    }

    const ppLabel =
      world.powerPlant.hp >= world.powerPlant.maxHp
        ? 'PWR OK'
        : world.powerPlant.hp > 0
          ? 'PWR SLOW'
          : 'PWR OFF';
    const rwLabel = world.airport.runwayDamaged ? 'RWY HIT' : 'AIR OK';
    const cranesOk = workingCraneCount(world.port);
    const portLabel = cranesOk > 0 ? `PRT ${cranesOk}/${world.port.cranes.length}` : 'PRT OFF';
    const facilitiesText = `${ppLabel} · ${rwLabel} · ${portLabel}`;
    if (hudCache.facilitiesText !== facilitiesText) {
      hudCache.facilitiesText = facilitiesText;
      hudFacilities.textContent = facilitiesText;
      hudFacilities.style.color =
        world.powerPlant.hp < world.powerPlant.maxHp || world.airport.runwayDamaged || cranesOk === 0
          ? '#fbbf24'
          : '#86efac';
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

    const unlText = `[U] Unlimited $: ${world.unlimitedBudget ? 'ON' : 'OFF'}`;
    if (btnUnlimited.textContent !== unlText) {
      btnUnlimited.textContent = unlText;
      btnUnlimited.classList.toggle('active-toggle', world.unlimitedBudget);
    }

    const kcText = `[K] Kill-Cam: ${cameraDirector.autoKillCam ? 'ON' : 'OFF'}`;
    if (btnKillCam.textContent !== kcText) {
      btnKillCam.textContent = kcText;
      btnKillCam.classList.toggle('active-toggle', cameraDirector.autoKillCam);
    }
    const povText =
      cameraDirector.mode === 'cockpit'
        ? '[V] Cam: Cockpit'
        : cameraDirector.mode === 'chase'
          ? '[V] Cam: Chase'
          : cameraDirector.mode === 'killcam'
            ? '[V] Cam: Kill-Cam'
            : '[V] Cam: Tactical';
    if (btnJetPov.textContent !== povText) {
      btnJetPov.textContent = povText;
      btnJetPov.classList.toggle('active-toggle', cameraDirector.mode !== 'tactical');
    }

    // 9E Air Force Roster (updates only when air unit status/ammo/fuel changes).
    const airRows = world.airUnits
      .filter((a) => a.phase !== 'destroyed')
      .map((a) => {
        const fuelPct = Math.round((a.fuelSec / Math.max(1, a.maxFuelSec)) * 100);
        const badge =
          a.phase === 'grounded'
            ? 'GRND'
            : a.phase === 'rearming'
              ? `ARM ${Math.ceil(a.rearmTimer)}s`
              : a.phase === 'engaging'
                ? 'ENG'
                : a.phase === 'patrol'
                  ? a.kind === 'awacs'
                    ? 'ORBIT'
                    : 'CAP'
                  : a.phase === 'rtb' || a.phase === 'landing'
                    ? 'RTB'
                    : a.phase === 'takeoff' || a.phase === 'transit'
                      ? 'FLY'
                      : 'RDY';
        const ammoStr = a.kind === 'rafale' ? `${a.ammo}/${a.maxAmmo}` : `${fuelPct}%`;
        const cls =
          a.phase === 'grounded'
            ? 'crit'
            : a.phase === 'rearming'
              ? 'reload'
              : a.phase === 'engaging'
                ? 'truck'
                : 'good';
        return { id: a.id, label: a.callsign, ammo: ammoStr, badge, cls, selected: a.id === selectedAirUnitId };
      });
    const airKey = `${world.phase}:${selectedAirUnitId}:${airRows.map((r) => `${r.id}:${r.ammo}:${r.badge}`).join('|')}`;
    if (hudCache.airRosterKey !== airKey) {
      hudCache.airRosterKey = airKey;
      const html =
        airRows.length === 0
          ? '<div class="launcher-row-empty">No aircraft bought</div>'
          : airRows
              .map(
                (r) =>
                  `<button class="launcher-status-row${r.selected ? ' active' : ''}" data-airid="${r.id}" type="button"><span>${r.label}</span><span class="l-ammo">${r.ammo}</span><span class="l-badge ${r.cls}">${r.badge}</span></button>`,
              )
              .join('');
      const targetEl = isSetup ? airRosterSetup : airRosterWave;
      targetEl.innerHTML = html;
      targetEl.querySelectorAll<HTMLButtonElement>('[data-airid]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const aid = Number(btn.dataset.airid);
          selectedAirUnitId = aid;
          selectedShipId = null;
          selectedUnitId = null;
          if (world.phase === 'setup') setSetupTool({ kind: 'select' });
          const au = world.airUnits.find((a) => a.id === aid);
          if (au) rig.jumpTo(au.pos.x, au.pos.z, false);
          updateUI();
        });
      });
    }

    // 10A/10B/10C Friendly Naval Fleet Roster (HP + Large DD missiles + Carrier aircraft status)
    const shipRows = world.navalShips
      .filter((s) => s.side === 'friendly' && s.status !== 'sunk')
      .map((s) => {
        let extraTag = '';
        if (s.maxCruiseMissiles > 0) {
          extraTag = ` · ${s.cruiseMissiles}/${s.maxCruiseMissiles}M`;
        } else if (s.shipClass === 'carrier') {
          const wing = world.carrierAircraft.filter((a) => a.carrierId === s.id);
          const alive = wing.filter((a) => a.phase !== 'destroyed').length;
          const airborne = wing.filter(
            (a) => a.phase === 'launching' || a.phase === 'sortie' || a.phase === 'rtb' || a.phase === 'landing',
          ).length;
          extraTag = wing.length > 0 ? ` · ${airborne}/${alive}A` : ' · 4A';
        }
        const carrierOpsOff =
          s.shipClass === 'carrier' && s.hp <= CONFIG.naval.ships.carrier.damagedOpsThreshold;
        const badge =
          s.status === 'sinking'
            ? 'SINK'
            : carrierOpsOff
              ? 'NO OPS'
              : s.rearmTimer > 0.1
                ? 'RARM'
                : s.currentTargetShipId !== null
                  ? 'TGT'
                  : s.wpIndex < s.waypoints.length
                    ? 'MOVE'
                    : 'HOLD';
        return {
          id: s.id,
          label: s.callsign,
          hp: `${s.hp}/${s.maxHp}${extraTag}`,
          badge,
          cls:
            s.status === 'sinking' || carrierOpsOff
              ? 'crit'
              : s.rearmTimer > 0.1 || s.hp < s.maxHp
                ? 'reload'
                : 'good',
          selected: s.id === selectedShipId,
        };
      });
    const navalKey = `${world.phase}:${selectedShipId}:${shipRows.map((r) => `${r.id}:${r.hp}:${r.badge}`).join('|')}`;
    if (hudCache.navalRosterKey !== navalKey) {
      hudCache.navalRosterKey = navalKey;
      const html =
        shipRows.length === 0
          ? '<div class="launcher-row-empty">No friendly ships bought</div>'
          : shipRows
              .map(
                (r) =>
                  `<button class="launcher-status-row${r.selected ? ' active' : ''}" data-shipid="${r.id}" type="button"><span>${r.label}</span><span class="l-ammo">${r.hp}</span><span class="l-badge ${r.cls}">${r.badge}</span></button>`,
              )
              .join('');
      const targetEl = isSetup ? navalRosterSetup : navalRosterWave;
      targetEl.innerHTML = html;
      targetEl.querySelectorAll<HTMLButtonElement>('[data-shipid]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sid = Number(btn.dataset.shipid);
          selectedShipId = sid;
          selectedAirUnitId = null;
          selectedUnitId = null;
          if (world.phase === 'setup') setSetupTool({ kind: 'select' });
          const sh = world.navalShips.find((s) => s.id === sid);
          if (sh) rig.jumpTo(sh.pos.x, sh.pos.z, false);
          updateUI();
        });
      });
    }

    if (isSetup) {
      const radarCount = world.units.filter((u) => u.type === 'radar').length;
      const roadCount = world.roadUndoStack.length;
      const budgetKey = `${world.budget}:${world.unlimitedBudget}:${world.units.length}:${radarCount}:${roadCount}`;
      if (hudCache.budgetKey !== budgetKey) {
        hudCache.budgetKey = budgetKey;
        budgetPill.textContent = world.unlimitedBudget ? '∞ UNLIMITED' : `$${world.budget}`;
        for (const b of radarBtns) {
          const def = getRadarDef(b.dataset.variant as RadarVariantId);
          b.disabled = !world.unlimitedBudget && world.budget < def.cost;
        }
        for (const b of launcherBtns) {
          const def = getInterceptorDef(b.dataset.variant as InterceptorVariantId);
          b.disabled = !world.unlimitedBudget && world.budget < def.cost;
        }
        btnUndo.disabled = world.units.length === 0 && roadCount === 0;
        btnStart.disabled = radarCount === 0;
        btnStart.title = radarCount === 0 ? 'Place at least one radar to detect incoming threats' : '';
      }
    }

    if (isWave) {
      const counts = INTERCEPTOR_CATALOG.map((ic) => ammoRemainingByVariant(world, ic.id));
      const waveBarKey = `${world.selectedInterceptor}:${counts.join(',')}:${world.budget}:${world.unlimitedBudget}:${waveRoadMode}`;
      if (hudCache.waveBarKey !== waveBarKey) {
        hudCache.waveBarKey = waveBarKey;
        waveBudgetPill.textContent = world.unlimitedBudget ? '∞ UNLIMITED' : `$${world.budget}`;
        btnRoadWave.classList.toggle('active', waveRoadMode);
        waveRoadTag.textContent = waveRoadMode ? 'ON' : 'OFF';
        waveIcBtns.forEach((b, idx) => {
          const ic = INTERCEPTOR_CATALOG[idx];
          const count = counts[idx];
          b.classList.toggle('active', !waveRoadMode && world.selectedInterceptor === ic.id);
          b.disabled = count === 0;
          const span = b.querySelector('.ic-ammo');
          if (span) span.textContent = `${count}`;
        });
      }

      // Live launcher ammo & resupply truck status list (updates only when status text changes).
      const launchers = world.units.filter((u) => u.type === 'launcher');
      const rows = launchers.map((u) => {
        const truck = getLauncherTruck(world, u);
        let badge = u.hasRoadRoute ? 'RDY' : 'NO RD';
        let cls = u.hasRoadRoute ? 'good' : 'muted';
        if (u.resupplyState === 'reloading') {
          const pct = Math.round(
            (1 - u.reloadTimer / Math.max(0.1, CONFIG.resupply.reloadTimeSec)) * 100,
          );
          badge = `RLD ${pct}%`;
          cls = 'reload';
        } else if (u.resupplyState === 'en-route' && truck) {
          const eta = Math.max(1, Math.ceil(truck.remainingDist / CONFIG.resupply.truckSpeed));
          badge = `TRK ${eta}s`;
          cls = 'truck';
        } else if (u.ammo === 0 && u.resupplyState === 'no-route') {
          badge = 'NO RTE';
          cls = 'crit';
        }
        const shortName = u.interceptorDef?.shortName ?? 'SAM';
        return { id: u.id, label: `#${u.id} ${shortName}`, ammo: `${u.ammo}/${u.maxAmmo}`, badge, cls };
      });
      const listKey = rows.map((r) => `${r.id}:${r.ammo}:${r.badge}`).join('|');
      if (hudCache.launcherListKey !== listKey) {
        hudCache.launcherListKey = listKey;
        launcherStatusList.innerHTML =
          rows.length === 0
            ? '<div class="launcher-row-empty">No launchers placed</div>'
            : rows
                .map(
                  (r) =>
                    `<button class="launcher-status-row" data-uid="${r.id}" type="button"><span>${r.label}</span><span class="l-ammo">${r.ammo}</span><span class="l-badge ${r.cls}">${r.badge}</span></button>`,
                )
                .join('');
        launcherStatusList.querySelectorAll<HTMLButtonElement>('[data-uid]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const uid = Number(btn.dataset.uid);
            const target = world.units.find((u) => u.id === uid);
            if (target) {
              selectedUnitId = target.id;
              rig.jumpTo(target.pos.x, target.pos.z, false);
              updateUI();
            }
          });
        });
      }
    }

    if (hudCache.outcomeVisible !== isEnded) {
      hudCache.outcomeVisible = isEnded;
      outcomeEl.classList.toggle('visible', isEnded);
    }
    if (isEnded && hudCache.lastOutcomePhase !== world.phase) {
      const won = world.phase === 'won';
      const realThreats = world.missiles.filter((m) => !m.def.isDecoy);
      const destroyedReal = realThreats.filter((m) => m.status === 'destroyed').length;
      const decoysIgnored = world.missiles.filter(
        (m) => m.def.isDecoy && m.status !== 'destroyed',
      ).length;
      const spent = CONFIG.economy.startingBudget - world.budget;
      outcomeBadge.textContent = won ? 'VICTORY' : 'DEFEAT';
      outcomeBadge.className = `outcome-badge ${won ? 'won' : 'lost'}`;
      outcomeTitle.textContent = won ? 'City Defended' : 'City Destroyed';
      outcomeSub.textContent = won
        ? 'You cleared the wave with the city still standing.'
        : 'Four warheads struck the city. Redo the wave or tweak your radar & launcher positions.';
      outcomeStats.innerHTML = `
        <div class="stat-box"><span>Final Score</span><strong>${world.score}</strong></div>
        <div class="stat-box"><span>Warheads Stopped</span><strong>${destroyedReal} / ${realThreats.length}</strong></div>
        <div class="stat-box"><span>City Health</span><strong>${hp} / ${CONFIG.city.maxHealth}</strong></div>
        <div class="stat-box"><span>Power / Runway</span><strong>${world.powerPlant.hp}/${world.powerPlant.maxHp} · ${world.airport.runwayDamaged ? 'Damaged' : 'Open'}</strong></div>
        <div class="stat-box"><span>Planes / Airport</span><strong>${world.planesLost} lost · ${world.airportBuildingsLost} bldgs</strong></div>
        <div class="stat-box"><span>Fired / Misses</span><strong>${world.interceptorsFired} fired · ${world.interceptorsMissed} missed ($${spent}, ${decoysIgnored} decoys)</strong></div>
      `;
    }
    hudCache.lastOutcomePhase = world.phase;

    updateUnitPopup();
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
    if (world.interceptorsMissed > seenMissCount) {
      seenMissCount = world.interceptorsMissed;
      if (!benchRunner.active) {
        showToast('Interceptor missed — target survived!');
      }
    } else if (world.interceptorsMissed < seenMissCount) {
      seenMissCount = world.interceptorsMissed;
    }

    if (world.cityHits > seenCityHits) {
      seenCityHits = world.cityHits;
      if (!benchRunner.active) {
        triggerCityHitAlert(cityHealth(world));
      }
    } else if (world.cityHits < seenCityHits) {
      seenCityHits = world.cityHits;
    }

    // 8D: Recompute radar coverage immediately whenever a radar is destroyed mid-wave!
    if (world.radarCoverageVersion !== seenRadarCoverageVersion) {
      seenRadarCoverageVersion = world.radarCoverageVersion;
      rebakeRadarCoverage();
    }
    if (world.unitsDestroyed > seenUnitsDestroyed) {
      seenUnitsDestroyed = world.unitsDestroyed;
      if (!benchRunner.active) {
        showToast('⚠ Defence unit destroyed by Launcher Hunter!');
      }
    } else if (world.unitsDestroyed < seenUnitsDestroyed) {
      seenUnitsDestroyed = world.unitsDestroyed;
    }

    // 9C: Show port cargo unloading payment notification whenever a ship completes unloading.
    for (const pay of world.port.recentPayments) {
      if (pay.id <= seenPortPaymentId) continue;
      seenPortPaymentId = pay.id;
      if (!benchRunner.active) {
        showToast(`+$${pay.amount} Cargo Ship #${pay.shipId} unloaded at Port!`, true);
      }
    }

    // 8C: Trigger warning flash + chirp the first time each hypersonic glider is detected on radar.
    if (world.phase === 'wave') {
      for (const m of world.missiles) {
        if (m.def.isHypersonic && m.status === 'flying' && m.tracked && !alertedHypersonicIds.has(m.id)) {
          alertedHypersonicIds.add(m.id);
          if (!benchRunner.active) {
            triggerHypersonicAlert();
          }
        }
      }
    } else if (alertedHypersonicIds.size > 0) {
      alertedHypersonicIds.clear();
    }
  }

  function updateOddsBadge(alpha: number): void {
    const hm =
      world.phase === 'wave' && hoveredMissileId !== null
        ? world.missiles.find((m) => m.id === hoveredMissileId && m.status === 'flying' && m.tracked)
        : undefined;
    if (!hm || hm.revealedDecoy) {
      if (oddsBadgeEl.style.display !== 'none') oddsBadgeEl.style.display = 'none';
      return;
    }
    const mx = hm.prevPos.x + (hm.pos.x - hm.prevPos.x) * alpha;
    const my = hm.prevPos.y + (hm.pos.y - hm.prevPos.y) * alpha;
    const mz = hm.prevPos.z + (hm.pos.z - hm.prevPos.z) * alpha;
    oddsProj.set(mx, my, mz).project(rig.camera);
    if (oddsProj.z > 1) {
      oddsBadgeEl.style.display = 'none';
      return;
    }
    const sx = (oddsProj.x * 0.5 + 0.5) * window.innerWidth;
    const sy = (-oddsProj.y * 0.5 + 0.5) * window.innerHeight;
    const icDef = getInterceptorDef(world.selectedInterceptor);
    const rx = getReactionProgress(hm, world.selectedInterceptor);
    const odds = estimateHitChanceForMissile(world, hm, world.selectedInterceptor);
    const pct = Math.round(odds.chance * 100);
    const tone = pct >= 70 ? 'good' : pct >= 50 ? 'warn' : 'low';
    const text = odds.blockedByAlt
      ? `TOO HIGH`
      : !rx.ready
        ? `LOCK ${rx.remaining.toFixed(1)}s · ${pct}%`
        : `${icDef.shortName} ${pct}%`;
    if (oddsBadgeEl.textContent !== text) oddsBadgeEl.textContent = text;
    oddsBadgeEl.dataset.tone = odds.blockedByAlt ? 'low' : tone;
    oddsBadgeEl.style.display = 'block';
    oddsBadgeEl.style.transform = `translate3d(${Math.round(sx + 20)}px, ${Math.round(sy - 14)}px, 0)`;
  }

  setSetupTool(setupTool);

  // Hide loading overlay once initial terrain chunks are ready (reused by "New Map").
  loadingEl.classList.add('hidden');

  if (params.has('bench')) {
    benchRunner.start(params.get('bench') || 'auto');
  } else if (params.has('versus')) {
    // Auto-join hosted 1v1 Versus room as Guest ('north')
    const roomId = params.get('versus')!;
    void toggleGameMode().then(() => {
      versusAiDifficulty = 'off';
      versusGuestMirror = createGuestMirror('north');
      versusNet = joinVersusRoom(roomId, {
        onStatus: (status, info) => {
          versusNetStatus = status;
          versusNetInfo = info ?? status.toUpperCase();
          showToast(versusNetInfo, status === 'connected');
          updateUI();
        },
        onSyncPacket: (packet) => {
          if (versusGuestMirror) applySyncPacket(versusGuestMirror, packet);
        },
      });
      updateUI();
    });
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
    if (gameMode === 'versus') {
      if (versusNet?.role === 'guest' && versusGuestMirror) {
        stepGuestSmoothing(versusGuestMirror, dtReal);
      } else if (versusWorld && versusWorld.phase === 'playing') {
        versusAccumulator += dtReal;
        while (versusAccumulator >= fixedDt) {
          if (versusNorthAi && versusAiDifficulty !== 'off' && versusNet?.role !== 'host') {
            stepVersusAi(versusNorthAi, versusWorld, fixedDt);
          }
          stepVersusWorld(versusWorld, fixedDt);
          versusNet?.stepHostSync(fixedDt);
          versusAccumulator -= fixedDt;
          if (versusWorld.phase !== 'playing') break;
        }
      }
    } else if (world.phase === 'wave' && !world.paused) {
      const baseScale = world.slowMo ? CONFIG.sim.slowMoScale : 1;
      const scale = Math.min(baseScale, cameraDirector.getTimeScale());
      accumulator += dtReal * scale;
      while (accumulator >= fixedDt) {
        stepWorld(world, fixedDt);
        if (stress9Sim.active) stress9Sim.step(world, fixedDt);
        accumulator -= fixedDt;
        if (world.phase !== 'wave') break;
      }
    } else if (world.phase === 'setup') {
      stepAmbientAirport(world, dtReal);
    }
    const simMs = performance.now() - simStart;

    const camDist = rig.getDistance();
    builtScene.terrainChunks.updateLod(rig.camera.position);
    builtScene.envProps.updateLod(camDist);
    builtScene.riverWater.update(dtReal, world.paused, world.slowMo);
    builtScene.ocean.update(dtReal, world.paused, world.slowMo);

    if (gameMode === 'versus' && (versusWorld || versusGuestMirror)) {
      if (versusNet?.role === 'guest' && versusGuestMirror) {
        versusView.syncFromMirror(versusGuestMirror, versusSelectedIds, rig.camera);
      } else if (versusWorld) {
        lastAlpha = versusWorld.phase !== 'playing' ? 1 : versusAccumulator / fixedDt;
        versusView.sync(versusWorld, 'south', lastAlpha, versusSelectedIds, rig.camera);
      }
      if (now - lastMinimapMs >= 66) {
        lastMinimapMs = now;
        minimap?.update(world, rig, now);
      }
      updateUI();
      renderer.render(scene, rig.camera);
      perfOverlay.record(now, rawFrameMs, simMs, renderer);
      requestAnimationFrame(frame);
      return;
    }

    handleNewExplosions();

    if (isRoadModeActive()) {
      unitView.setPreview(false, 'radar', 'search');
      if (roadAnchor && hoverPoint) {
        roadEval = evaluateRoadSegment(
          terrain,
          roadAnchor.x,
          roadAnchor.z,
          hoverPoint.x,
          hoverPoint.z,
        );
      } else {
        roadEval = null;
      }
      roadView.setPreview(
        true,
        terrain,
        roadAnchor,
        hoverPoint,
        roadEval,
        roadEval ? world.unlimitedBudget || roadEval.totalCost <= world.budget : true,
      );
    } else {
      roadEval = null;
      roadView.setPreview(false, terrain);
      if (world.phase === 'setup' && setupTool.kind !== 'select' && setupTool.kind !== 'road' && hoverPoint) {
        const type: UnitType = setupTool.kind;
        const variantId = setupTool.variantId;
        const check = canPlaceUnit(world, type, hoverPoint.x, hoverPoint.z, variantId);
        unitView.setPreview(
          true,
          type,
          variantId,
          hoverPoint,
          type === 'radar' ? radarFacingRad : 0,
          check.ok,
        );
      } else {
        unitView.setPreview(false, 'radar', 'search');
      }
    }

    const selectedUnit =
      selectedUnitId !== null && (world.phase === 'setup' || world.phase === 'wave')
        ? (world.units.find((u) => u.id === selectedUnitId) ?? null)
        : null;
    unitView.setSelectedUnit(selectedUnit);

    lastAlpha = world.paused || world.phase !== 'wave' ? 1 : accumulator / fixedDt;
    unitView.sync(world, dtReal, camDist);
    unitIconView.sync(world, rig.camera, camDist, selectedUnitId);
    roadView.sync(world, lastAlpha);
    facilitiesView.sync(world, lastAlpha, dtReal, rig.camera, camDist);
    stress9View.sync(stress9Sim);
    missileView.sync(world, lastAlpha, rig.camera, camDist, hoveredMissileId);
    interceptorView.sync(world, lastAlpha);
    blobShadows.sync(world, lastAlpha, camDist);
    cityView.sync(world.cityDistricts, camDist);
    portView.sync(world.port, lastAlpha);
    navalView.sync(world, lastAlpha, dtReal, camDist, selectedShipId, rig.camera);
    const directorActive = !benchRunner.active && cameraDirector.update(rig.camera, world, lastAlpha, dtReal);
    airForceView.sync(
      world,
      lastAlpha,
      directorActive ? 200 : camDist,
      selectedAirUnitId,
      directorActive ? cameraDirector.getHiddenAirUnitId() : null,
    );
    cityEffects.update(world.cityDistricts, dtReal, world.paused);
    if (now - lastMinimapMs >= 66) {
      lastMinimapMs = now;
      minimap?.update(world, rig, now);
    }
    updateOddsBadge(lastAlpha);
    updateUI();

    renderer.render(scene, rig.camera);
    const workMs = performance.now() - frameStart;
    perfOverlay.record(now, rawFrameMs, simMs, renderer);
    benchRunner.tick(dtReal, rawFrameMs, workMs, simMs);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

void bootstrap();
