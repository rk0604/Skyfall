import * as THREE from 'three';
import { CONFIG } from '../config';
import { buildAwacsLowModel, buildAwacsModel } from '../models/awacs';
import {
  buildLargeDestroyerLowModel,
  buildLargeDestroyerModel,
  buildMediumDestroyerLowModel,
  buildMediumDestroyerModel,
  buildSmallDestroyerLowModel,
  buildSmallDestroyerModel,
} from '../models/destroyers';
import { buildAircraftCarrierLowModel, buildAircraftCarrierModel } from '../models/naval';
import { buildPortCraneLowModel, buildPortCraneModel } from '../models/port';
import { buildRafaleLowModel, buildRafaleModel } from '../models/rafale';
import { buildS400LauncherModel } from '../models/s400';
import { buildSu57LowModel, buildSu57Model } from '../models/su57';
import type { VersusOrderKind, VersusSide, VersusUnitKind } from '../sim/versus/types';
import type { GuestMirror } from '../sim/versus/versusSync';
import {
  getVisibleProjectilesForSide,
  getVisibleUnitIdsForSide,
  type VersusWorld,
} from '../sim/versus/versusWorld';
import { buildCityModel, buildLauncherModel, buildRadarModel } from './voxelModels';

const MAX_PROJS = CONFIG.versus.pools.maxProjectiles;
const MAX_HP_BOXES = CONFIG.versus.pools.maxUnits * 2;
const MAX_ORDER_VERTS = 256;
const LOD_SWITCH_DIST = 1700;

interface VersusUnitRig {
  readonly id: number;
  readonly owner: VersusSide;
  readonly kind: VersusUnitKind;
  readonly root: THREE.Group;
  readonly highPivot: THREE.Group;
  readonly lowPivot?: THREE.Group;
  readonly topHeight: number;
  readonly radius: number;
  readonly spinner?: THREE.Object3D;
  readonly idRing: THREE.LineLoop;
}

interface RenderUnitEntry {
  id: number;
  owner: VersusSide;
  kind: VersusUnitKind;
  x: number;
  y: number;
  z: number;
  heading: number;
  hp: number;
  maxHp: number;
  orderKind: VersusOrderKind;
  ox: number;
  oz: number;
}

function makeDetailedAirport(accentHex: number, box: THREE.BoxGeometry): THREE.Group {
  const g = new THREE.Group();
  const asphalt = new THREE.MeshLambertMaterial({ color: 0x1e293b });
  const apron = new THREE.MeshLambertMaterial({ color: 0x475569 });
  const stripe = new THREE.MeshBasicMaterial({ color: 0xe2e8f0 });
  const wall = new THREE.MeshLambertMaterial({ color: 0xd6d3d1 });
  const glass = new THREE.MeshLambertMaterial({ color: 0x38bdf8 });
  const roof = new THREE.MeshLambertMaterial({ color: 0x334155 });
  const accent = new THREE.MeshLambertMaterial({ color: accentHex });

  const add = (mat: THREE.Material, sx: number, sy: number, sz: number, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(box, mat);
    m.scale.set(sx, sy, sz);
    m.position.set(x, y, z);
    g.add(m);
  };

  // Taxi apron & runway slab
  add(apron, 400, 1.5, 160, 0, 0.75, -16);
  add(asphalt, 380, 2.2, 54, 0, 1.4, 24);
  // Threshold piano keys & dashed centerline
  for (let i = -3; i <= 3; i++) {
    add(stripe, 32, 0.6, 2.5, i * 48, 2.7, 24);
  }
  for (let i = -2; i <= 2; i++) {
    add(stripe, 16, 0.6, 2.2, -176, 2.7, 24 + i * 9);
    add(stripe, 16, 0.6, 2.2, 176, 2.7, 24 + i * 9);
  }
  // Terminal building with glass concourse
  add(wall, 96, 18, 34, -24, 10, -48);
  add(glass, 88, 7, 35, -24, 11, -48);
  add(roof, 100, 3, 38, -24, 20.5, -48);
  // Two aircraft hangars
  add(wall, 52, 20, 42, -118, 11, -46);
  add(roof, 56, 4, 46, -118, 22, -46);
  add(wall, 52, 20, 42, 112, 11, -46);
  add(roof, 56, 4, 46, 112, 22, -46);
  // Control tower + observation cab + faction beacon
  add(wall, 16, 46, 16, 52, 24, -46);
  add(glass, 24, 9, 24, 52, 50, -46);
  add(accent, 26, 3, 26, 52, 56, -46);
  return g;
}

function makeDetailedPowerPlant(accentHex: number, box: THREE.BoxGeometry): THREE.Group {
  const g = new THREE.Group();
  const pad = new THREE.MeshLambertMaterial({ color: 0x334155 });
  const tower = new THREE.MeshLambertMaterial({ color: 0xd6d3d1 });
  const dark = new THREE.MeshLambertMaterial({ color: 0x1e293b });
  const hall = new THREE.MeshLambertMaterial({ color: 0x94a3b8 });
  const accent = new THREE.MeshLambertMaterial({ color: accentHex });

  const add = (mat: THREE.Material, sx: number, sy: number, sz: number, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(box, mat);
    m.scale.set(sx, sy, sz);
    m.position.set(x, y, z);
    g.add(m);
  };

  add(pad, 152, 3, 126, 0, 1.5, 0);
  // Twin stepped hyperbolic-style cooling towers with dark vent mouths
  for (const tx of [-38, 38]) {
    add(tower, 46, 20, 46, tx, 13, -24);
    add(tower, 38, 22, 38, tx, 34, -24);
    add(tower, 32, 18, 32, tx, 54, -24);
    add(dark, 24, 2, 24, tx, 63.5, -24);
  }
  // Turbine hall & transformer yard
  add(hall, 102, 26, 34, 0, 16, 28);
  add(accent, 106, 3, 36, 0, 30.5, 28);
  for (let i = -2; i <= 2; i++) {
    add(dark, 8, 12, 10, i * 16, 9, 52);
  }
  return g;
}

function makeDetailedDepot(accentHex: number, box: THREE.BoxGeometry): THREE.Group {
  const g = new THREE.Group();
  const pad = new THREE.MeshLambertMaterial({ color: 0x475569 });
  const wall = new THREE.MeshLambertMaterial({ color: 0xcbd5e1 });
  const tank = new THREE.MeshLambertMaterial({ color: 0xf59e0b });
  const roof = new THREE.MeshLambertMaterial({ color: accentHex });

  const add = (mat: THREE.Material, sx: number, sy: number, sz: number, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(box, mat);
    m.scale.set(sx, sy, sz);
    m.position.set(x, y, z);
    g.add(m);
  };

  add(pad, 92, 2, 76, 0, 1, 0);
  add(wall, 56, 18, 34, -10, 11, 8);
  add(roof, 60, 3, 38, -10, 21, 8);
  add(tank, 18, 22, 18, 30, 13, -12);
  add(tank, 18, 22, 18, 30, 13, 14);
  return g;
}

function makeDetailedPort(
  accentHex: number,
  box: THREE.BoxGeometry,
): { high: THREE.Group; low: THREE.Group } {
  const high = new THREE.Group();
  const low = new THREE.Group();
  const quayMat = new THREE.MeshLambertMaterial({ color: 0x64748b });
  const trimMat = new THREE.MeshLambertMaterial({ color: accentHex });
  const redC = new THREE.MeshLambertMaterial({ color: 0xe11d48 });
  const blueC = new THREE.MeshLambertMaterial({ color: 0x0ea5e9 });
  const yelC = new THREE.MeshLambertMaterial({ color: 0xfacc15 });

  const addBox = (target: THREE.Group, mat: THREE.Material, sx: number, sy: number, sz: number, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(box, mat);
    m.scale.set(sx, sy, sz);
    m.position.set(x, y, z);
    target.add(m);
  };

  addBox(high, quayMat, 96, 10, 240, 0, 5, 0);
  addBox(high, trimMat, 8, 11, 240, 44, 5.5, 0);
  addBox(low, quayMat, 96, 10, 240, 0, 5, 0);
  addBox(low, trimMat, 8, 11, 240, 44, 5.5, 0);

  // Stacked shipping containers
  addBox(high, redC, 18, 10, 44, -22, 15, -55);
  addBox(high, blueC, 18, 10, 44, -22, 15, -4);
  addBox(high, yelC, 18, 10, 36, -22, 25, -50);
  addBox(high, blueC, 18, 10, 44, -22, 15, 58);

  // Two real Port Gantry Crane voxel models (full + low LOD)
  for (const cz of [-64, 48]) {
    const cHigh = buildPortCraneModel(false);
    cHigh.root.scale.setScalar(2.4);
    cHigh.root.position.set(22, 10, cz);
    cHigh.root.rotation.y = Math.PI * 0.5;
    high.add(cHigh.root);

    const cLow = buildPortCraneLowModel(false);
    cLow.root.scale.setScalar(2.4);
    cLow.root.position.set(22, 10, cz);
    cLow.root.rotation.y = Math.PI * 0.5;
    low.add(cLow.root);
  }

  return { high, low };
}

/**
 * High-detail Versus Mode renderer reusing Skyfall's existing custom voxel models
 * (City skyline, S-400 8x8 TEL, Radar, Launcher, Rafale, Su-57, E-3 AWACS,
 * Port Cranes, Destroyers & Aircraft Carrier) with automatic distance LOD switching.
 */
export class VersusView {
  readonly group = new THREE.Group();
  private readonly rigs = new Map<number, VersusUnitRig>();
  private readonly unitBox: THREE.BoxGeometry;
  private readonly projMat: THREE.MeshBasicMaterial;
  private readonly projMesh: THREE.InstancedMesh;
  private readonly hpBarMesh: THREE.InstancedMesh;
  private readonly orderLines: THREE.LineSegments;
  private readonly orderPosAttr: THREE.BufferAttribute;
  private readonly orderColAttr: THREE.BufferAttribute;
  private readonly ringGeom: THREE.BufferGeometry;

  private readonly visUnitIds: number[] = [];
  private readonly visProjIdxs: number[] = [];
  private readonly scratchEntries: RenderUnitEntry[] = [];
  private readonly dummy = new THREE.Object3D();
  private readonly col = new THREE.Color();
  private readonly camRight = new THREE.Vector3();
  private readonly camFwd = new THREE.Vector3();
  private readonly projVec = new THREE.Vector3();
  private readonly seenIds = new Set<number>();
  private spinAngle = 0;

  constructor() {
    this.group.name = 'versus-view';
    this.group.visible = false;

    this.unitBox = new THREE.BoxGeometry(1, 1, 1);
    this.projMat = new THREE.MeshBasicMaterial({ color: 0xffffff });

    this.projMesh = new THREE.InstancedMesh(this.unitBox, this.projMat, MAX_PROJS);
    this.projMesh.frustumCulled = false;
    this.projMesh.count = 0;

    this.hpBarMesh = new THREE.InstancedMesh(this.unitBox, this.projMat, MAX_HP_BOXES);
    this.hpBarMesh.frustumCulled = false;
    this.hpBarMesh.count = 0;

    const posBuf = new Float32Array(MAX_ORDER_VERTS * 3);
    const colBuf = new Float32Array(MAX_ORDER_VERTS * 3);
    this.orderPosAttr = new THREE.BufferAttribute(posBuf, 3);
    this.orderColAttr = new THREE.BufferAttribute(colBuf, 3);
    const lineGeom = new THREE.BufferGeometry();
    lineGeom.setAttribute('position', this.orderPosAttr);
    lineGeom.setAttribute('color', this.orderColAttr);
    lineGeom.setDrawRange(0, 0);
    this.orderLines = new THREE.LineSegments(
      lineGeom,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85 }),
    );
    this.orderLines.frustumCulled = false;

    const ringPts: THREE.Vector3[] = [];
    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * Math.PI * 2;
      ringPts.push(new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
    }
    this.ringGeom = new THREE.BufferGeometry().setFromPoints(ringPts);

    this.group.add(this.projMesh, this.hpBarMesh, this.orderLines);
  }

  private getOrCreateRig(u: RenderUnitEntry): VersusUnitRig {
    const existing = this.rigs.get(u.id);
    if (existing && existing.kind === u.kind && existing.owner === u.owner) {
      return existing;
    }
    if (existing) {
      this.group.remove(existing.root);
      this.rigs.delete(u.id);
    }

    const isSouth = u.owner === 'south';
    const accentHex = isSouth ? 0x38bdf8 : 0xef4444;
    const scheme = isSouth ? 'blue-grey' : 'dark-stealth';
    const lowerHull = isSouth ? 'black' : 'red';

    const root = new THREE.Group();
    const highPivot = new THREE.Group();
    let lowPivot: THREE.Group | undefined;
    let spinner: THREE.Object3D | undefined;
    let topHeight = 42;
    let radius = 34;

    switch (u.kind) {
      case 'capital': {
        const city = buildCityModel();
        // buildCityModel() is 11x11 wide and ~9.3 tall; scale 24x -> ~264x264 m skyline with ~168 m towers
        city.scale.setScalar(24);
        highPivot.add(city);
        topHeight = 228;
        radius = 185;
        break;
      }
      case 'airport':
        highPivot.add(makeDetailedAirport(accentHex, this.unitBox));
        topHeight = 58;
        radius = 175;
        break;
      case 'power-plant':
        highPivot.add(makeDetailedPowerPlant(accentHex, this.unitBox));
        topHeight = 68;
        radius = 95;
        break;
      case 'depot':
        highPivot.add(makeDetailedDepot(accentHex, this.unitBox));
        topHeight = 32;
        radius = 52;
        break;
      case 'port': {
        const port = makeDetailedPort(accentHex, this.unitBox);
        highPivot.add(port.high);
        lowPivot = port.low;
        topHeight = 66;
        radius = 115;
        break;
      }
      case 'radar-search':
      case 'radar-fc':
      case 'radar-mobile': {
        const rModel = buildRadarModel(false);
        const sc = u.kind === 'radar-mobile' ? 6.5 : 8.5;
        rModel.scale.setScalar(sc);
        highPivot.add(rModel);
        spinner = rModel.getObjectByName('dish') ?? rModel.children[rModel.children.length - 1];
        topHeight = u.kind === 'radar-mobile' ? 40 : 52;
        radius = 30;
        break;
      }
      case 'sam-short':
      case 'sam-long': {
        const lModel = buildLauncherModel(false);
        lModel.scale.setScalar(u.kind === 'sam-long' ? 9.0 : 8.2);
        highPivot.add(lModel);
        topHeight = 36;
        radius = 28;
        break;
      }
      case 'sam-high':
      case 'strike-launcher': {
        const s400 = buildS400LauncherModel(false);
        const sc = u.kind === 'strike-launcher' ? 4.2 : 3.6;
        s400.root.scale.setScalar(sc);
        highPivot.add(s400.root);
        topHeight = u.kind === 'strike-launcher' ? 46 : 40;
        radius = 34;
        break;
      }
      case 'rafale': {
        if (isSouth) {
          const rH = buildRafaleModel(false);
          rH.root.scale.setScalar(2.6);
          rH.root.rotation.y = Math.PI;
          highPivot.add(rH.root);
          lowPivot = new THREE.Group();
          const rL = buildRafaleLowModel(false);
          rL.root.scale.setScalar(2.6);
          rL.root.rotation.y = Math.PI;
          lowPivot.add(rL.root);
        } else {
          const sH = buildSu57Model(false);
          sH.root.scale.setScalar(2.6);
          sH.root.rotation.y = Math.PI;
          highPivot.add(sH.root);
          lowPivot = new THREE.Group();
          const sL = buildSu57LowModel(false);
          sL.root.scale.setScalar(2.6);
          sL.root.rotation.y = Math.PI;
          lowPivot.add(sL.root);
        }
        topHeight = 22;
        radius = 30;
        break;
      }
      case 'awacs': {
        const aH = buildAwacsModel(false);
        aH.root.scale.setScalar(2.2);
        aH.root.rotation.y = Math.PI;
        highPivot.add(aH.root);
        spinner = aH.rotodome;
        lowPivot = new THREE.Group();
        const aL = buildAwacsLowModel(false);
        aL.root.scale.setScalar(2.2);
        aL.root.rotation.y = Math.PI;
        lowPivot.add(aL.root);
        topHeight = 32;
        radius = 44;
        break;
      }
      case 'carrier': {
        const cvH = buildAircraftCarrierModel(false);
        cvH.setCarrierState({ showDeckRafale: 0 });
        highPivot.rotation.y = Math.PI;
        highPivot.add(cvH.root);
        const stripe = new THREE.Mesh(
          this.unitBox,
          new THREE.MeshBasicMaterial({ color: accentHex }),
        );
        stripe.scale.set(44, 2.5, 18);
        stripe.position.set(0, 20, -110);
        highPivot.add(stripe);

        lowPivot = new THREE.Group();
        lowPivot.rotation.y = Math.PI;
        lowPivot.add(buildAircraftCarrierLowModel(false).root);
        lowPivot.add(stripe.clone());
        topHeight = 62;
        radius = 156;
        break;
      }
      default: {
        highPivot.rotation.y = Math.PI;
        lowPivot = new THREE.Group();
        lowPivot.rotation.y = Math.PI;
        if (u.kind === 'dd-large') {
          highPivot.add(buildLargeDestroyerModel(scheme, lowerHull, false).root);
          lowPivot.add(buildLargeDestroyerLowModel(scheme, lowerHull).root);
          radius = 98;
        } else if (u.kind === 'dd-medium') {
          highPivot.add(buildMediumDestroyerModel(scheme, lowerHull, false).root);
          lowPivot.add(buildMediumDestroyerLowModel(scheme, lowerHull).root);
          radius = 82;
        } else {
          highPivot.add(buildSmallDestroyerModel(scheme, lowerHull, false).root);
          lowPivot.add(buildSmallDestroyerLowModel(scheme, lowerHull).root);
          radius = 68;
        }
        topHeight = 40;
        break;
      }
    }

    const idRing = new THREE.LineLoop(
      this.ringGeom,
      new THREE.LineBasicMaterial({ color: accentHex, transparent: true, opacity: 0.72 }),
    );
    idRing.position.y = 2.6;
    idRing.scale.setScalar(radius);

    root.add(highPivot, idRing);
    if (lowPivot) {
      lowPivot.visible = false;
      root.add(lowPivot);
    }
    this.group.add(root);

    const rig: VersusUnitRig = {
      id: u.id,
      owner: u.owner,
      kind: u.kind,
      root,
      highPivot,
      lowPivot,
      topHeight,
      radius,
      spinner,
      idRing,
    };
    this.rigs.set(u.id, rig);
    return rig;
  }

  private finalizeFrame(
    renderUnits: RenderUnitEntry[],
    selectedIds: ReadonlySet<number>,
    camera: THREE.Camera,
  ): void {
    this.seenIds.clear();
    const camPos = camera.position;
    let barIdx = 0;
    let lineVerts = 0;
    const posArr = this.orderPosAttr.array as Float32Array;
    const colArr = this.orderColAttr.array as Float32Array;

    this.spinAngle += 0.025;

    for (let i = 0; i < renderUnits.length; i++) {
      const u = renderUnits[i];
      this.seenIds.add(u.id);
      const rig = this.getOrCreateRig(u);

      rig.root.visible = true;
      rig.root.position.set(u.x, u.y, u.z);
      rig.root.rotation.set(0, u.heading, 0);

      const dist = Math.hypot(camPos.x - u.x, camPos.y - u.y, camPos.z - u.z);
      const useLow = rig.lowPivot !== undefined && dist >= LOD_SWITCH_DIST;
      rig.highPivot.visible = !useLow;
      if (rig.lowPivot) rig.lowPivot.visible = useLow;
      if (rig.spinner && !useLow) {
        rig.spinner.rotation.y = this.spinAngle;
      }

      const sel = selectedIds.has(u.id);
      (rig.idRing.material as THREE.LineBasicMaterial).color.setHex(
        sel ? 0xfef08a : u.owner === 'south' ? 0x38bdf8 : 0xef4444,
      );
      (rig.idRing.material as THREE.LineBasicMaterial).opacity = sel ? 1.0 : 0.42;

      const showBar =
        u.hp < u.maxHp ||
        u.kind === 'capital' ||
        u.kind === 'carrier' ||
        sel;
      if (showBar && barIdx + 2 <= MAX_HP_BOXES) {
        const barW = u.kind === 'capital' ? 120 : u.kind === 'carrier' ? 88 : 42;
        const barY = u.y + rig.topHeight + 14;
        const frac = Math.max(0.05, u.hp / Math.max(1, u.maxHp));
        const fillW = barW * frac;

        this.dummy.position.set(u.x, barY, u.z);
        this.dummy.quaternion.copy(camera.quaternion);
        this.dummy.scale.set(barW + 3, 4.5, 0.5);
        this.dummy.updateMatrix();
        this.hpBarMesh.setMatrixAt(barIdx, this.dummy.matrix);
        this.col.setHex(0x0f172a);
        this.hpBarMesh.setColorAt(barIdx, this.col);
        barIdx++;

        const shift = -(barW - fillW) * 0.5;
        this.dummy.position.set(
          u.x + this.camRight.x * shift - this.camFwd.x * 0.9,
          barY + this.camRight.y * shift - this.camFwd.y * 0.9,
          u.z + this.camRight.z * shift - this.camFwd.z * 0.9,
        );
        this.dummy.quaternion.copy(camera.quaternion);
        this.dummy.scale.set(fillW, 3.2, 0.5);
        this.dummy.updateMatrix();
        this.hpBarMesh.setMatrixAt(barIdx, this.dummy.matrix);
        this.col.setHex(u.owner === 'south' ? 0x38bdf8 : 0xef4444);
        this.hpBarMesh.setColorAt(barIdx, this.col);
        barIdx++;
      }

      if (sel && u.orderKind !== 'idle' && lineVerts + 2 <= MAX_ORDER_VERTS) {
        posArr[lineVerts * 3] = u.x;
        posArr[lineVerts * 3 + 1] = Math.max(18, u.y + 18);
        posArr[lineVerts * 3 + 2] = u.z;
        posArr[(lineVerts + 1) * 3] = u.ox;
        posArr[(lineVerts + 1) * 3 + 1] = 24;
        posArr[(lineVerts + 1) * 3 + 2] = u.oz;
        const isAtk = u.orderKind === 'attack-unit' || u.orderKind === 'attack-pos';
        this.col.setHex(isAtk ? 0xf97316 : 0x38bdf8);
        for (let v = 0; v < 2; v++) {
          colArr[(lineVerts + v) * 3] = this.col.r;
          colArr[(lineVerts + v) * 3 + 1] = this.col.g;
          colArr[(lineVerts + v) * 3 + 2] = this.col.b;
        }
        lineVerts += 2;
      }
    }

    for (const [id, rig] of this.rigs) {
      if (!this.seenIds.has(id)) {
        rig.root.visible = false;
      }
    }

    this.hpBarMesh.count = barIdx;
    this.hpBarMesh.visible = barIdx > 0;
    this.hpBarMesh.instanceMatrix.needsUpdate = true;
    if (this.hpBarMesh.instanceColor) this.hpBarMesh.instanceColor.needsUpdate = true;

    this.orderPosAttr.needsUpdate = true;
    this.orderColAttr.needsUpdate = true;
    this.orderLines.geometry.setDrawRange(0, lineVerts);
    this.orderLines.visible = lineVerts > 0;
  }

  sync(
    world: VersusWorld,
    viewerSide: VersusSide,
    alpha: number,
    selectedIds: ReadonlySet<number>,
    camera: THREE.Camera,
  ): void {
    this.camRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    this.camFwd.set(0, 0, -1).applyQuaternion(camera.quaternion);

    getVisibleUnitIdsForSide(world, viewerSide, this.visUnitIds);
    getVisibleProjectilesForSide(world, viewerSide, this.visProjIdxs);

    this.scratchEntries.length = 0;
    for (let i = 0; i < this.visUnitIds.length; i++) {
      const u = world.units.getById(this.visUnitIds[i]);
      if (!u) continue;
      this.scratchEntries.push({
        id: u.id,
        owner: u.owner,
        kind: u.kind,
        x: u.prevPos.x + (u.pos.x - u.prevPos.x) * alpha,
        y: u.prevPos.y + (u.pos.y - u.prevPos.y) * alpha,
        z: u.prevPos.z + (u.pos.z - u.prevPos.z) * alpha,
        heading: u.headingRad,
        hp: u.hp,
        maxHp: u.maxHp,
        orderKind: u.orderKind,
        ox: u.orderPos.x,
        oz: u.orderPos.z,
      });
    }
    this.finalizeFrame(this.scratchEntries, selectedIds, camera);

    let projIdx = 0;
    for (let i = 0; i < this.visProjIdxs.length && projIdx < MAX_PROJS; i++) {
      const p = world.projectiles.items[this.visProjIdxs[i]];
      if (!p || !p.active) continue;
      const px = p.prevPos.x + (p.pos.x - p.prevPos.x) * alpha;
      const py = p.prevPos.y + (p.pos.y - p.prevPos.y) * alpha;
      const pz = p.prevPos.z + (p.pos.z - p.prevPos.z) * alpha;
      const yaw = Math.atan2(p.vel.x, p.vel.z);
      const isStrike = p.kind === 'strike';
      this.dummy.position.set(px, py, pz);
      this.dummy.rotation.set(0, yaw, 0);
      this.dummy.scale.set(isStrike ? 7 : 4, isStrike ? 7 : 4, isStrike ? 30 : 16);
      this.dummy.updateMatrix();
      this.projMesh.setMatrixAt(projIdx, this.dummy.matrix);
      this.col.setHex(
        isStrike ? (p.owner === 'south' ? 0xfacc15 : 0xf43f5e) : p.owner === 'south' ? 0x67e8f9 : 0xfb923c,
      );
      this.projMesh.setColorAt(projIdx, this.col);
      projIdx++;
    }
    this.projMesh.count = projIdx;
    this.projMesh.visible = projIdx > 0;
    this.projMesh.instanceMatrix.needsUpdate = true;
    if (this.projMesh.instanceColor) this.projMesh.instanceColor.needsUpdate = true;
  }

  /** Render smoothed GuestMirror state received from Host over 1v1 PeerJS. */
  syncFromMirror(
    mirror: GuestMirror,
    selectedIds: ReadonlySet<number>,
    camera: THREE.Camera,
  ): void {
    this.camRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    this.camFwd.set(0, 0, -1).applyQuaternion(camera.quaternion);

    this.scratchEntries.length = 0;
    for (const su of mirror.units.values()) {
      this.scratchEntries.push({
        id: su.rec.id,
        owner: su.rec.owner,
        kind: su.rec.kind,
        x: su.rx,
        y: su.ry,
        z: su.rz,
        heading: su.rHeading,
        hp: su.rec.hp,
        maxHp: su.rec.maxHp,
        orderKind: su.rec.orderKind,
        ox: su.rec.ox,
        oz: su.rec.oz,
      });
    }
    this.finalizeFrame(this.scratchEntries, selectedIds, camera);

    let projIdx = 0;
    for (const sp of mirror.projs.values()) {
      if (projIdx >= MAX_PROJS) break;
      const yaw = Math.atan2(sp.rec.vx, sp.rec.vz);
      const isStrike = sp.rec.kind === 'strike';
      this.dummy.position.set(sp.rx, sp.ry, sp.rz);
      this.dummy.rotation.set(0, yaw, 0);
      this.dummy.scale.set(isStrike ? 7 : 4, isStrike ? 7 : 4, isStrike ? 30 : 16);
      this.dummy.updateMatrix();
      this.projMesh.setMatrixAt(projIdx, this.dummy.matrix);
      this.col.setHex(
        isStrike ? (sp.rec.owner === 'south' ? 0xfacc15 : 0xf43f5e) : sp.rec.owner === 'south' ? 0x67e8f9 : 0xfb923c,
      );
      this.projMesh.setColorAt(projIdx, this.col);
      projIdx++;
    }
    this.projMesh.count = projIdx;
    this.projMesh.visible = projIdx > 0;
    this.projMesh.instanceMatrix.needsUpdate = true;
    if (this.projMesh.instanceColor) this.projMesh.instanceColor.needsUpdate = true;
  }

  pickVisibleUnit(
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    dom: HTMLElement,
    world: VersusWorld,
    viewerSide: VersusSide,
    alpha: number,
    maxPx = 42,
  ): { id: number; owner: VersusSide; kind: VersusUnitKind } | null {
    const rect = dom.getBoundingClientRect();
    getVisibleUnitIdsForSide(world, viewerSide, this.visUnitIds);
    let best: { id: number; owner: VersusSide; kind: VersusUnitKind } | null = null;
    let bestDistSq = maxPx * maxPx;

    for (let i = 0; i < this.visUnitIds.length; i++) {
      const u = world.units.getById(this.visUnitIds[i]);
      if (!u) continue;
      const x = u.prevPos.x + (u.pos.x - u.prevPos.x) * alpha;
      const y = u.prevPos.y + (u.pos.y - u.prevPos.y) * alpha + 18;
      const z = u.prevPos.z + (u.pos.z - u.prevPos.z) * alpha;
      this.projVec.set(x, y, z).project(camera);
      if (this.projVec.z > 1) continue;
      const sx = rect.left + (this.projVec.x * 0.5 + 0.5) * rect.width;
      const sy = rect.top + (-this.projVec.y * 0.5 + 0.5) * rect.height;
      const dSq = (sx - clientX) ** 2 + (sy - clientY) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = { id: u.id, owner: u.owner, kind: u.kind };
      }
    }
    return best;
  }

  pickMirrorUnit(
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    dom: HTMLElement,
    mirror: GuestMirror,
    maxPx = 42,
  ): { id: number; owner: VersusSide; kind: VersusUnitKind } | null {
    const rect = dom.getBoundingClientRect();
    let best: { id: number; owner: VersusSide; kind: VersusUnitKind } | null = null;
    let bestDistSq = maxPx * maxPx;

    for (const su of mirror.units.values()) {
      this.projVec.set(su.rx, su.ry + 18, su.rz).project(camera);
      if (this.projVec.z > 1) continue;
      const sx = rect.left + (this.projVec.x * 0.5 + 0.5) * rect.width;
      const sy = rect.top + (-this.projVec.y * 0.5 + 0.5) * rect.height;
      const dSq = (sx - clientX) ** 2 + (sy - clientY) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = { id: su.rec.id, owner: su.rec.owner, kind: su.rec.kind };
      }
    }
    return best;
  }

  clearRigs(): void {
    for (const rig of this.rigs.values()) {
      this.group.remove(rig.root);
      rig.idRing.geometry = this.ringGeom; // shared
      (rig.idRing.material as THREE.Material).dispose();
    }
    this.rigs.clear();
  }

  dispose(): void {
    this.clearRigs();
    this.unitBox.dispose();
    this.projMat.dispose();
    this.ringGeom.dispose();
    this.orderLines.geometry.dispose();
    (this.orderLines.material as THREE.Material).dispose();
  }
}
