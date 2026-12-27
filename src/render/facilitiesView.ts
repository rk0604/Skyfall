import * as THREE from 'three';
import { CONFIG } from '../config';
import { buildRafaleLowModel, buildRafaleModel, type RafaleModelRig } from '../models/rafale';
import type { FriendlyAircraft } from '../sim/facilities';
import type { SimWorld } from '../sim/world';
import { VoxelBuilder } from './voxelModels';

const MAX_FACILITY_BOXES = 320;
const MAX_SMOKE_PUFFS = 28;
const MAX_CIVILIAN_SLOTS = 4;
const MAX_RAFALE_SLOTS = 2;

interface CivilianSlot {
  readonly root: THREE.Group;
  readonly body: THREE.Mesh;
  readonly reticle: THREE.LineLoop;
}

interface RafaleSlot {
  readonly root: THREE.Group;
  readonly highPivot: THREE.Group;
  readonly lowPivot: THREE.Group;
  readonly highRig: RafaleModelRig;
  readonly lowRig: ReturnType<typeof buildRafaleLowModel>;
  readonly reticle: THREE.LineLoop;
}

function buildCivilianAirlinerGeometry(): THREE.BufferGeometry {
  const b = new VoxelBuilder();
  // Oriented with nose facing +Z for lookAt compatibility (~18 m long scaled at 2.6).
  const white = 0xf8fafc;
  const belly = 0xcbd5e1;
  const stripe = 0x0ea5e9;
  const cockpit = 0x1e293b;
  const wing = 0xe2e8f0;
  const engine = 0x475569;

  // Fuselage & nose
  b.box(0, 0.25, 0, 1.05, 1.05, 5.4, white);
  b.box(0, -0.15, 0, 0.95, 0.35, 5.0, belly);
  b.box(0, 0.2, 3.0, 0.82, 0.78, 0.85, white);
  b.box(0, 0.45, 2.75, 0.84, 0.28, 0.55, cockpit);
  b.box(0, 0.25, 0.1, 1.09, 0.22, 4.6, stripe);
  // Swept main wings + underwing turbofans
  b.box(-2.1, 0.05, 0.1, 3.4, 0.2, 1.25, wing);
  b.box(2.1, 0.05, 0.1, 3.4, 0.2, 1.25, wing);
  b.box(-3.6, 0.05, -0.35, 1.4, 0.18, 0.85, wing);
  b.box(3.6, 0.05, -0.35, 1.4, 0.18, 0.85, wing);
  b.box(-1.6, -0.25, 0.4, 0.48, 0.48, 0.95, engine);
  b.box(1.6, -0.25, 0.4, 0.48, 0.48, 0.95, engine);
  // Tailplane & tall blue vertical fin
  b.box(0, 0.3, -2.55, 2.6, 0.16, 0.65, wing);
  b.box(0, 1.25, -2.4, 0.22, 1.55, 1.05, stripe);
  return b.build();
}

function createFriendlyReticleGeometry(): THREE.BufferGeometry {
  const r = 10.5;
  const segs = 20;
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0));
  }
  return new THREE.BufferGeometry().setFromPoints(pts);
}

/**
 * Renders the 7D Airport (runway, terminal, control tower, hangars), Power Plant
 * (cooling towers, turbine hall, substation), pooled civilian airliners, the
 * user's Dassault Rafale C (full detail close / low LOD far), friendly radar
 * contacts, and facility steam/damage smoke in minimal draw calls!
 */
export class FacilitiesView {
  readonly group = new THREE.Group();
  private readonly buildingMesh: THREE.InstancedMesh;
  private readonly smokeMesh: THREE.InstancedMesh;
  private readonly civilianSlots: CivilianSlot[] = [];
  private readonly rafaleSlots: RafaleSlot[] = [];

  private readonly dummy = new THREE.Object3D();
  private readonly tmpCol = new THREE.Color();
  private readonly lookTarget = new THREE.Vector3();
  private readonly proj = new THREE.Vector3();
  private readonly sharedUnitMat: THREE.MeshLambertMaterial;
  private readonly reticleGeom: THREE.BufferGeometry;
  private readonly reticleMat: THREE.LineBasicMaterial;
  private readonly airlinerGeom: THREE.BufferGeometry;

  private lastStateKey = '';
  private smokeElapsed = 0;

  constructor() {
    this.group.name = 'facilities-airport-power';

    const unitBox = new THREE.BoxGeometry(1, 1, 1);
    const lambert = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.buildingMesh = new THREE.InstancedMesh(unitBox, lambert, MAX_FACILITY_BOXES);
    this.buildingMesh.frustumCulled = false;
    this.buildingMesh.castShadow = false;
    this.buildingMesh.receiveShadow = false;
    this.buildingMesh.count = 0;

    const smokeMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });
    this.smokeMesh = new THREE.InstancedMesh(unitBox, smokeMat, MAX_SMOKE_PUFFS);
    this.smokeMesh.frustumCulled = false;
    this.smokeMesh.count = 0;

    this.group.add(this.buildingMesh, this.smokeMesh);

    this.sharedUnitMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.airlinerGeom = buildCivilianAirlinerGeometry();
    this.reticleGeom = createFriendlyReticleGeometry();
    this.reticleMat = new THREE.LineBasicMaterial({
      color: 0x2dd4bf,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
    });

    const acScale = CONFIG.terrain.width >= 3000 ? 6.2 : 2.6;
    const rafScale = CONFIG.terrain.width >= 3000 ? 3.0 : 1.25;
    for (let i = 0; i < MAX_CIVILIAN_SLOTS; i++) {
      const root = new THREE.Group();
      const body = new THREE.Mesh(this.airlinerGeom, this.sharedUnitMat);
      body.scale.setScalar(acScale);
      body.frustumCulled = false;
      root.add(body);
      root.visible = false;

      const reticle = new THREE.LineLoop(this.reticleGeom, this.reticleMat);
      reticle.renderOrder = 20;
      reticle.visible = false;

      this.group.add(root, reticle);
      this.civilianSlots.push({ root, body, reticle });
    }

    for (let i = 0; i < MAX_RAFALE_SLOTS; i++) {
      const root = new THREE.Group();
      // Rafale models face -Z forward; rotate child PI around Y so `root.lookAt(pos + dir)` points nose along +dir!
      const highRig = buildRafaleModel(false);
      const highPivot = new THREE.Group();
      highPivot.rotation.y = Math.PI;
      highPivot.scale.setScalar(rafScale);
      highPivot.add(highRig.root);

      const lowRig = buildRafaleLowModel(false);
      const lowPivot = new THREE.Group();
      lowPivot.rotation.y = Math.PI;
      lowPivot.scale.setScalar(rafScale);
      lowPivot.add(lowRig.root);
      lowPivot.visible = false;

      root.add(highPivot, lowPivot);
      root.visible = false;

      const reticle = new THREE.LineLoop(this.reticleGeom, this.reticleMat);
      reticle.renderOrder = 20;
      reticle.visible = false;

      this.group.add(root, reticle);
      this.rafaleSlots.push({ root, highPivot, lowPivot, highRig, lowRig, reticle });
    }
  }

  /** Pick a radar-tracked friendly aircraft under cursor for inspection (never fires!). */
  pickTrackedAircraft(
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    dom: HTMLElement,
    world: SimWorld,
    alpha: number,
    maxPx = 38,
  ): FriendlyAircraft | null {
    const rect = dom.getBoundingClientRect();
    let best: FriendlyAircraft | null = null;
    let bestDistSq = maxPx * maxPx;

    for (const ac of world.aircraft) {
      if (ac.phase === 'destroyed' || !ac.tracked) continue;
      const x = ac.prevPos.x + (ac.pos.x - ac.prevPos.x) * alpha;
      const y = ac.prevPos.y + (ac.pos.y - ac.prevPos.y) * alpha;
      const z = ac.prevPos.z + (ac.pos.z - ac.prevPos.z) * alpha;
      this.proj.set(x, y, z).project(camera);
      if (this.proj.z > 1) continue;
      const sx = rect.left + (this.proj.x * 0.5 + 0.5) * rect.width;
      const sy = rect.top + (-this.proj.y * 0.5 + 0.5) * rect.height;
      const dSq = (sx - clientX) ** 2 + (sy - clientY) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = ac;
      }
    }
    return best;
  }

  sync(
    world: SimWorld,
    alpha: number,
    dtReal: number,
    camera: THREE.Camera,
    cameraDistance: number,
  ): void {
    const ap = world.airport;
    const pp = world.powerPlant;
    const bldKey = ap.buildings.map((b) => (b.destroyed ? '0' : '1')).join('');
    const stateKey = `${ap.runwayDamaged ? 'D' : 'O'}:${bldKey}:${pp.hp}`;
    if (stateKey !== this.lastStateKey) {
      this.rebuildStaticFacilities(world);
      this.lastStateKey = stateKey;
    }

    this.syncAircraft(world, alpha, camera, cameraDistance);
    this.syncSmoke(world, dtReal);
  }

  private rebuildStaticFacilities(world: SimWorld): void {
    const A = CONFIG.airport;
    const P = CONFIG.powerPlant;
    const ap = world.airport;
    const pp = world.powerPlant;
    const gy = A.groundY;
    let idx = 0;

    const push = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) => {
      if (idx >= MAX_FACILITY_BOXES) return;
      this.dummy.position.set(x, y, z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(sx, sy, sz);
      this.dummy.updateMatrix();
      this.buildingMesh.setMatrixAt(idx, this.dummy.matrix);
      this.tmpCol.setHex(hex);
      this.buildingMesh.setColorAt(idx, this.tmpCol);
      idx++;
    };

    // =========================================================================
    // 1. AIRPORT APRON, TAXIWAY & RUNWAY
    // =========================================================================
    const fs = CONFIG.terrain.width >= 3000 ? 2.5 : 1.0;
    const rwMidX = (A.runwayStartX + A.runwayEndX) * 0.5;
    const rwLen = A.runwayEndX - A.runwayStartX;
    const taxiZ = A.runwayZ - 12 * fs;
    const apronZ = A.runwayZ - 26 * fs;
    // Concrete apron pad under buildings & taxiway
    push(A.x, gy + 0.3, apronZ, rwLen + 20 * fs, 0.6, 36 * fs, 0x64748b);
    // Taxiway yellow guide line & runway connectors
    push(A.x, gy + 0.72, taxiZ, rwLen - 6 * fs, 0.16, 1.4 * fs, 0xfacc15);
    push(A.runwayStartX + 7 * fs, gy + 0.45, (taxiZ + A.runwayZ) * 0.5, 12 * fs, 0.65, 14 * fs, 0x475569);
    push(A.runwayEndX - 10 * fs, gy + 0.45, (taxiZ + A.runwayZ) * 0.5, 12 * fs, 0.65, 14 * fs, 0x475569);

    // Main runway asphalt strip
    push(rwMidX, gy + 0.45, A.runwayZ, rwLen + 14 * fs, 0.85, A.runwayWidth, 0x1e293b);
    // White threshold piano keys on west & east ends
    for (let dz = -6; dz <= 6; dz += 3) {
      push(A.runwayStartX + 4 * fs, gy + 0.96, A.runwayZ + dz * fs, 7 * fs, 0.14, 1.3 * fs, 0xf8fafc);
      push(A.runwayEndX - 4 * fs, gy + 0.96, A.runwayZ + dz * fs, 7 * fs, 0.14, 1.3 * fs, 0xf8fafc);
    }
    // White dashed centerline
    for (let x = A.runwayStartX + 18 * fs; x <= A.runwayEndX - 18 * fs; x += 14 * fs) {
      push(x, gy + 0.96, A.runwayZ, 7 * fs, 0.14, 0.9 * fs, 0xe2e8f0);
    }
    // Runway blast craters + red closed X markers when damaged
    if (ap.runwayDamaged) {
      push(rwMidX - 12 * fs, gy + 1.1, A.runwayZ, 16 * fs, 0.9, 13 * fs, 0x18181b);
      push(rwMidX + 16 * fs, gy + 1.0, A.runwayZ + 2 * fs, 12 * fs, 0.8, 10 * fs, 0x27272a);
      push(rwMidX - 12 * fs, gy + 1.6, A.runwayZ, 14 * fs, 0.4, 2.2 * fs, 0xef4444);
      push(rwMidX - 12 * fs, gy + 1.6, A.runwayZ, 2.2 * fs, 0.4, 14 * fs, 0xef4444);
    }

    // =========================================================================
    // 2. AIRPORT BUILDINGS: Terminal, Control Tower, Hangars
    // =========================================================================
    const terminal = ap.buildings.find((b) => b.id === 'terminal');
    if (terminal) {
      const { x, z } = terminal.pos;
      if (!terminal.destroyed) {
        push(x, gy + 4.0 * fs, z, 36 * fs, 7.5 * fs, 14 * fs, 0xe2e8f0);
        push(x, gy + 8.3 * fs, z, 38 * fs, 1.3 * fs, 15.5 * fs, 0x3b82f6);
        push(x, gy + 4.2 * fs, z + 7.2 * fs, 30 * fs, 3.8 * fs, 0.6 * fs, 0x7dd3fc);
        push(x - 10 * fs, gy + 2.6 * fs, z + 10 * fs, 3.2 * fs, 2.6 * fs, 6 * fs, 0x94a3b8);
        push(x + 10 * fs, gy + 2.6 * fs, z + 10 * fs, 3.2 * fs, 2.6 * fs, 6 * fs, 0x94a3b8);
      } else {
        push(x, gy + 1.4 * fs, z, 34 * fs, 2.6 * fs, 13 * fs, 0x27272a);
        push(x - 6 * fs, gy + 2.6 * fs, z + 2 * fs, 12 * fs, 1.8 * fs, 6 * fs, 0x3f3f46);
      }
    }

    const tower = ap.buildings.find((b) => b.id === 'tower');
    if (tower) {
      const { x, z } = tower.pos;
      if (!tower.destroyed) {
        push(x, gy + 2.5 * fs, z, 11 * fs, 5 * fs, 11 * fs, 0xcbd5e1);
        push(x, gy + 10.5 * fs, z, 6.2 * fs, 11.5 * fs, 6.2 * fs, 0x94a3b8);
        push(x, gy + 17.5 * fs, z, 10.5 * fs, 3.2 * fs, 10.5 * fs, 0x38bdf8);
        push(x, gy + 19.6 * fs, z, 11.4 * fs, 1.2 * fs, 11.4 * fs, 0x334155);
        push(x, gy + 21.8 * fs, z, 1.2 * fs, 3.4 * fs, 1.2 * fs, 0xf8fafc);
        push(x, gy + 23.8 * fs, z, 1.8 * fs, 1.2 * fs, 1.8 * fs, 0xef4444);
      } else {
        push(x, gy + 2.0 * fs, z, 11 * fs, 3.8 * fs, 11 * fs, 0x27272a);
        push(x + 2 * fs, gy + 4.2 * fs, z - 1 * fs, 5 * fs, 2.2 * fs, 5 * fs, 0x3f3f46);
      }
    }

    const hangars = ap.buildings.find((b) => b.id === 'hangars');
    if (hangars) {
      const { x, z } = hangars.pos;
      if (!hangars.destroyed) {
        for (const ox of [-11 * fs, 11 * fs]) {
          push(x + ox, gy + 4.2 * fs, z, 18 * fs, 8.2 * fs, 16 * fs, 0x64748b);
          push(x + ox, gy + 9.0 * fs, z, 15 * fs, 2.0 * fs, 16.4 * fs, 0x475569);
          push(x + ox, gy + 3.2 * fs, z + 8.1 * fs, 13 * fs, 6.2 * fs, 0.6 * fs, 0x1e293b);
          push(x + ox, gy + 6.8 * fs, z + 8.2 * fs, 14 * fs, 0.9 * fs, 0.6 * fs, 0xf59e0b);
        }
      } else {
        push(x - 10 * fs, gy + 1.5 * fs, z, 17 * fs, 2.8 * fs, 15 * fs, 0x27272a);
        push(x + 10 * fs, gy + 1.3 * fs, z, 16 * fs, 2.4 * fs, 14 * fs, 0x3f3f46);
      }
    }

    // =========================================================================
    // 3. POWER PLANT (Cooling Towers, Turbine Hall & Transformer Substation)
    // =========================================================================
    const px = P.x;
    const pz = P.z;
    const ppDamaged = pp.hp < pp.maxHp;
    const ppOffline = pp.hp <= 0;
    const wallCol = ppOffline ? 0x3f3f46 : ppDamaged ? 0x78716c : 0xd6d3d1;
    const trimCol = ppOffline ? 0xef4444 : ppDamaged ? 0xf59e0b : 0x38bdf8;

    // Industrial concrete foundation
    push(px, gy + 0.35, pz, 76 * fs, 0.7, 64 * fs, 0x52525b);
    // Main turbine hall
    push(px - 10 * fs, gy + 5.5 * fs, pz + 10 * fs, 34 * fs, 10.5 * fs, 20 * fs, 0x64748b);
    push(px - 10 * fs, gy + 11.4 * fs, pz + 10 * fs, 35 * fs, 1.4 * fs, 21 * fs, 0x334155);
    push(px - 10 * fs, gy + 8.0 * fs, pz + 20.3 * fs, 28 * fs, 1.5 * fs, 0.7 * fs, trimCol);

    // Two stepped voxel cooling towers (north-east side)
    for (const [tx, tz] of [
      [px - 14 * fs, pz - 14 * fs],
      [px + 14 * fs, pz - 14 * fs],
    ]) {
      const intactH = ppOffline ? 0.45 : ppDamaged ? 0.78 : 1.0;
      push(tx, gy + 4 * fs * intactH, tz, 19 * fs, 8 * fs * intactH, 19 * fs, wallCol);
      push(tx, gy + 11 * fs * intactH, tz, 15.5 * fs, 7 * fs * intactH, 15.5 * fs, wallCol);
      push(tx, gy + 17.5 * fs * intactH, tz, 13.5 * fs, 6 * fs * intactH, 13.5 * fs, wallCol);
      push(tx, gy + 21 * fs * intactH, tz, 14.5 * fs, 1.4 * fs, 14.5 * fs, ppDamaged ? 0x27272a : 0xe7e5e4);
    }

    // Transformer substation & switchyard pylons
    for (let i = 0; i < 3; i++) {
      push(px + 20 * fs, gy + 3.2 * fs, pz + (4 + i * 8) * fs, 9 * fs, 5.8 * fs, 5.5 * fs, 0x475569);
      push(px + 20 * fs, gy + 6.6 * fs, pz + (4 + i * 8) * fs, 6 * fs, 1.2 * fs, 2.5 * fs, ppOffline ? 0xef4444 : 0xd97706);
    }

    this.buildingMesh.count = idx;
    this.buildingMesh.visible = idx > 0;
    this.buildingMesh.instanceMatrix.needsUpdate = true;
    if (this.buildingMesh.instanceColor) this.buildingMesh.instanceColor.needsUpdate = true;
  }

  private syncAircraft(
    world: SimWorld,
    alpha: number,
    camera: THREE.Camera,
    cameraDistance: number,
  ): void {
    const useLowLod = cameraDistance >= CONFIG.lod.unitIconDist;
    const zoomScale = Math.max(0.85, cameraDistance / 420);

    let civIdx = 0;
    let rafIdx = 0;

    for (const ac of world.aircraft) {
      if (ac.phase === 'destroyed') continue;

      const x = ac.prevPos.x + (ac.pos.x - ac.prevPos.x) * alpha;
      const y = ac.prevPos.y + (ac.pos.y - ac.prevPos.y) * alpha;
      const z = ac.prevPos.z + (ac.pos.z - ac.prevPos.z) * alpha;

      if (ac.kind === 'civilian' && civIdx < this.civilianSlots.length) {
        const slot = this.civilianSlots[civIdx++];
        slot.root.visible = true;
        slot.root.position.set(x, y, z);
        this.lookTarget.set(x + ac.dir.x, y + ac.dir.y, z + ac.dir.z);
        slot.root.lookAt(this.lookTarget);
        slot.body.rotation.z = ac.bankRad;

        slot.reticle.visible = ac.tracked;
        if (ac.tracked) {
          slot.reticle.position.set(x, y, z);
          slot.reticle.quaternion.copy(camera.quaternion);
          slot.reticle.scale.setScalar(zoomScale);
        }
      } else if (ac.kind === 'rafale' && rafIdx < this.rafaleSlots.length) {
        const slot = this.rafaleSlots[rafIdx++];
        slot.root.visible = true;
        slot.root.position.set(x, y, z);
        this.lookTarget.set(x + ac.dir.x, y + ac.dir.y, z + ac.dir.z);
        slot.root.lookAt(this.lookTarget);

        slot.highPivot.visible = !useLowLod;
        slot.lowPivot.visible = useLowLod;
        slot.highPivot.rotation.z = ac.bankRad;
        slot.lowPivot.rotation.z = ac.bankRad;

        if (!useLowLod) {
          slot.highRig.setFlightState({
            gear: ac.gear,
            throttle: ac.throttle,
            roll: THREE.MathUtils.clamp(ac.bankRad * 1.4, -1, 1),
            pitch: THREE.MathUtils.clamp(ac.dir.y * 1.8, -1, 1),
            yaw: 0,
          });
        } else {
          const thrCtrl = slot.lowRig.controls[0];
          thrCtrl?.apply(ac.throttle);
        }

        slot.reticle.visible = ac.tracked;
        if (ac.tracked) {
          slot.reticle.position.set(x, y, z);
          slot.reticle.quaternion.copy(camera.quaternion);
          slot.reticle.scale.setScalar(zoomScale * 0.95);
        }
      }
    }

    for (let i = civIdx; i < this.civilianSlots.length; i++) {
      this.civilianSlots[i].root.visible = false;
      this.civilianSlots[i].reticle.visible = false;
    }
    for (let i = rafIdx; i < this.rafaleSlots.length; i++) {
      this.rafaleSlots[i].root.visible = false;
      this.rafaleSlots[i].reticle.visible = false;
    }
  }

  private syncSmoke(world: SimWorld, dtReal: number): void {
    if (!world.paused) {
      const scale = world.slowMo ? CONFIG.sim.slowMoScale : 1;
      this.smokeElapsed += dtReal * scale * 0.45;
    }

    const P = CONFIG.powerPlant;
    const gy = P.groundY;
    const fs = CONFIG.terrain.width >= 3000 ? 2.5 : 1.0;
    const ppDamaged = world.powerPlant.hp < world.powerPlant.maxHp;
    const sources: { x: number; y: number; z: number; dark: boolean }[] = [
      { x: P.x - 14 * fs, y: gy + (ppDamaged ? 17 : 22) * fs, z: P.z - 14 * fs, dark: ppDamaged },
      { x: P.x + 14 * fs, y: gy + (ppDamaged ? 17 : 22) * fs, z: P.z - 14 * fs, dark: ppDamaged },
    ];

    if (world.airport.runwayDamaged) {
      sources.push({ x: world.airport.runwayPos.x - 10, y: gy + 2, z: world.airport.runwayPos.z, dark: true });
    }
    for (const b of world.airport.buildings) {
      if (b.destroyed) sources.push({ x: b.pos.x, y: gy + 3, z: b.pos.z, dark: true });
    }

    let idx = 0;
    const perSource = 4;
    for (let s = 0; s < sources.length; s++) {
      const src = sources[s];
      for (let k = 0; k < perSource && idx < MAX_SMOKE_PUFFS; k++) {
        const t = (this.smokeElapsed + k / perSource + s * 0.17) % 1;
        this.dummy.position.set(
          src.x + Math.sin(t * 6.28 + s) * 3.5 * fs + t * 5.0 * fs,
          src.y + t * 28 * fs,
          src.z + Math.cos(t * 6.28 + s) * 2.5 * fs,
        );
        const sc = (2.4 + t * 4.8) * fs * (1 - t * 0.35);
        this.dummy.rotation.set(t * 2, t * 3, 0);
        this.dummy.scale.setScalar(sc);
        this.dummy.updateMatrix();
        this.smokeMesh.setMatrixAt(idx, this.dummy.matrix);
        this.tmpCol.setHex(
          src.dark ? (k === 0 ? 0xff6b2b : 0x27272a) : 0xe2e8f0,
        );
        this.smokeMesh.setColorAt(idx, this.tmpCol);
        idx++;
      }
    }

    this.smokeMesh.count = idx;
    this.smokeMesh.visible = idx > 0;
    if (idx > 0) {
      this.smokeMesh.instanceMatrix.needsUpdate = true;
      if (this.smokeMesh.instanceColor) this.smokeMesh.instanceColor.needsUpdate = true;
    }
  }

  dispose(): void {
    this.buildingMesh.geometry.dispose();
    (this.buildingMesh.material as THREE.Material).dispose();
    (this.smokeMesh.material as THREE.Material).dispose();
    this.sharedUnitMat.dispose();
    this.airlinerGeom.dispose();
    this.reticleGeom.dispose();
    this.reticleMat.dispose();
  }
}
