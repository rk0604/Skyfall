import * as THREE from 'three';
import { CONFIG } from '../config';
import {
  buildLargeDestroyerLowModel,
  buildLargeDestroyerModel,
  buildMediumDestroyerLowModel,
  buildMediumDestroyerModel,
  buildSmallDestroyerLowModel,
  buildSmallDestroyerModel,
  type DestroyerModelRig,
} from '../models/destroyers';
import {
  buildAircraftCarrierLowModel,
  buildAircraftCarrierModel,
  type CarrierModelRig,
} from '../models/naval';
import { buildRafaleLowModel, buildRafaleModel } from '../models/rafale';
import { buildSu57LowModel, buildSu57Model } from '../models/su57';
import type { CarrierAircraft, NavalShip, ShipClassId, ShipSide } from '../sim/naval';
import type { SimWorld } from '../sim/world';

interface ShipVisualInstance {
  readonly shipId: number;
  readonly side: ShipSide;
  readonly shipClass: ShipClassId;
  readonly root: THREE.Group;
  readonly highPivot: THREE.Group;
  readonly lowPivot: THREE.Group;
  readonly destroyerRig?: DestroyerModelRig;
  readonly carrierRig?: CarrierModelRig;
}

interface CarrierAirSlot {
  readonly root: THREE.Group;
  readonly highPivot: THREE.Group;
  readonly lowPivot: THREE.Group;
}

const MAX_SMOKE_PUFFS = 60;
const MAX_WAKE_PUFFS = 120;
const MAX_HP_BAR_BOXES = 44; // 2 boxes (bg + fill) x up to 22 ships
const MAX_PROJECTILES = 96; // pooled visible gun shells + cruise missiles + Large DD AA SAMs
const MAX_LINE_VERTS = 256;
const MAX_TARGET_LINE_VERTS = 64;

/**
 * 10A Naval Fleet Renderer:
 * - Reuses existing full-detail & <500-tri low-LOD Destroyer and Carrier models
 *   with automatic distance LOD switching.
 * - Distinct friendly (blue-grey + cyan beacon) vs enemy (dark-stealth + red hull/crimson beacon)
 *   colour schemes.
 * - Single InstancedMesh for damage smoke plumes, single InstancedMesh for HP/ID bars,
 *   and single LineSegments for selected ship A* water paths (zero per-frame allocations).
 */
export class NavalView {
  readonly group = new THREE.Group();
  private readonly instances = new Map<number, ShipVisualInstance>();
  private readonly carrierRafaleSlots: CarrierAirSlot[] = [];
  private readonly carrierSu57Slots: CarrierAirSlot[] = [];
  private readonly lookVec = new THREE.Vector3();
  private readonly unitBox: THREE.BoxGeometry;
  private readonly barMat: THREE.MeshBasicMaterial;
  private readonly barMesh: THREE.InstancedMesh;
  private readonly projMesh: THREE.InstancedMesh;
  private readonly smokeMat: THREE.MeshBasicMaterial;
  private readonly smokeMesh: THREE.InstancedMesh;
  private readonly wakeGeom: THREE.PlaneGeometry;
  private readonly wakeMat: THREE.MeshBasicMaterial;
  private readonly wakeMesh: THREE.InstancedMesh;
  private readonly pathLines: THREE.LineSegments;
  private readonly pathPosAttr: THREE.BufferAttribute;
  private readonly targetLines: THREE.LineSegments;
  private readonly targetPosAttr: THREE.BufferAttribute;
  private readonly targetColAttr: THREE.BufferAttribute;
  private readonly selectRing: THREE.LineLoop;

  private readonly dummy = new THREE.Object3D();
  private readonly col = new THREE.Color();
  private readonly proj = new THREE.Vector3();
  private readonly camRight = new THREE.Vector3();
  private readonly camFwd = new THREE.Vector3();
  private smokeElapsed = 0;

  constructor() {
    this.group.name = 'naval-fleets';

    this.unitBox = new THREE.BoxGeometry(1, 1, 1);
    this.barMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.barMesh = new THREE.InstancedMesh(this.unitBox, this.barMat, MAX_HP_BAR_BOXES);
    this.barMesh.frustumCulled = false;
    this.barMesh.count = 0;

    this.projMesh = new THREE.InstancedMesh(this.unitBox, this.barMat, MAX_PROJECTILES);
    this.projMesh.frustumCulled = false;
    this.projMesh.count = 0;

    this.smokeMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
    });
    this.smokeMesh = new THREE.InstancedMesh(this.unitBox, this.smokeMat, MAX_SMOKE_PUFFS);
    this.smokeMesh.frustumCulled = false;
    this.smokeMesh.count = 0;

    this.wakeGeom = new THREE.PlaneGeometry(1, 1);
    this.wakeGeom.rotateX(-Math.PI / 2);
    this.wakeMat = new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.wakeMesh = new THREE.InstancedMesh(this.wakeGeom, this.wakeMat, MAX_WAKE_PUFFS);
    this.wakeMesh.frustumCulled = false;
    this.wakeMesh.renderOrder = 2;
    this.wakeMesh.count = 0;

    const lineBuf = new Float32Array(MAX_LINE_VERTS * 3);
    this.pathPosAttr = new THREE.BufferAttribute(lineBuf, 3);
    const lineGeom = new THREE.BufferGeometry();
    lineGeom.setAttribute('position', this.pathPosAttr);
    lineGeom.setDrawRange(0, 0);
    this.pathLines = new THREE.LineSegments(
      lineGeom,
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.85 }),
    );
    this.pathLines.frustumCulled = false;

    const tgtPosBuf = new Float32Array(MAX_TARGET_LINE_VERTS * 3);
    const tgtColBuf = new Float32Array(MAX_TARGET_LINE_VERTS * 3);
    this.targetPosAttr = new THREE.BufferAttribute(tgtPosBuf, 3);
    this.targetColAttr = new THREE.BufferAttribute(tgtColBuf, 3);
    const tgtGeom = new THREE.BufferGeometry();
    tgtGeom.setAttribute('position', this.targetPosAttr);
    tgtGeom.setAttribute('color', this.targetColAttr);
    tgtGeom.setDrawRange(0, 0);
    this.targetLines = new THREE.LineSegments(
      tgtGeom,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.8 }),
    );
    this.targetLines.frustumCulled = false;

    const ringPts: THREE.Vector3[] = [];
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      ringPts.push(new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
    }
    this.selectRing = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(ringPts),
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.9 }),
    );
    this.selectRing.visible = false;
    this.selectRing.frustumCulled = false;

    this.group.add(
      this.barMesh,
      this.projMesh,
      this.smokeMesh,
      this.wakeMesh,
      this.pathLines,
      this.targetLines,
      this.selectRing,
    );

    // 10C: Pool 4 carrier Rafales + 4 enemy carrier Su-57s using existing full + low LOD models
    const cap = CONFIG.naval.ships.carrier.aircraftCapacity;
    for (let i = 0; i < cap; i++) {
      const rRoot = new THREE.Group();
      rRoot.visible = false;
      const rHigh = new THREE.Group();
      rHigh.rotation.y = Math.PI;
      rHigh.scale.setScalar(2.6);
      rHigh.add(buildRafaleModel(false).root);
      const rLow = new THREE.Group();
      rLow.rotation.y = Math.PI;
      rLow.scale.setScalar(2.6);
      rLow.add(buildRafaleLowModel(false).root);
      rLow.visible = false;
      rRoot.add(rHigh, rLow);
      this.group.add(rRoot);
      this.carrierRafaleSlots.push({ root: rRoot, highPivot: rHigh, lowPivot: rLow });

      const sRoot = new THREE.Group();
      sRoot.visible = false;
      const sHigh = new THREE.Group();
      sHigh.rotation.y = Math.PI;
      sHigh.scale.setScalar(2.6);
      sHigh.add(buildSu57Model(false).root);
      const sLow = new THREE.Group();
      sLow.rotation.y = Math.PI;
      sLow.scale.setScalar(2.6);
      sLow.add(buildSu57LowModel(false).root);
      sLow.visible = false;
      sRoot.add(sHigh, sLow);
      this.group.add(sRoot);
      this.carrierSu57Slots.push({ root: sRoot, highPivot: sHigh, lowPivot: sLow });
    }
  }

  private getOrCreateInstance(ship: NavalShip): ShipVisualInstance {
    let inst = this.instances.get(ship.id);
    if (inst) return inst;

    const root = new THREE.Group();
    const highPivot = new THREE.Group();
    const lowPivot = new THREE.Group();
    // Existing carrier & destroyer models have bow facing -Z; rotate Math.PI so bow faces +Z (heading=0 -> +Z)
    highPivot.rotation.y = Math.PI;
    lowPivot.rotation.y = Math.PI;

    const isFriendly = ship.side === 'friendly';
    const scheme = isFriendly ? 'blue-grey' : 'dark-stealth';
    const lowerHull = isFriendly ? 'black' : 'red';

    let destroyerRig: DestroyerModelRig | undefined;
    let carrierRig: CarrierModelRig | undefined;

    if (ship.shipClass === 'carrier') {
      carrierRig = buildAircraftCarrierModel(false);
      carrierRig.setCarrierState({ showDeckRafale: 0 });
      const lowRig = buildAircraftCarrierLowModel(false);
      highPivot.add(carrierRig.root);
      lowPivot.add(lowRig.root);

      // High-contrast identification stripe on bow/island so friendly vs enemy carriers read immediately
      const idBarMat = new THREE.MeshBasicMaterial({ color: isFriendly ? 0x38bdf8 : 0xef4444 });
      const stripe = new THREE.Mesh(this.unitBox, idBarMat);
      stripe.scale.set(44, 2.5, 18);
      stripe.position.set(0, 20, -110);
      highPivot.add(stripe);
      const lowStripe = stripe.clone();
      lowPivot.add(lowStripe);
    } else {
      if (ship.shipClass === 'large') {
        destroyerRig = buildLargeDestroyerModel(scheme, lowerHull, false);
        const lowRig = buildLargeDestroyerLowModel(scheme, lowerHull);
        highPivot.add(destroyerRig.root);
        lowPivot.add(lowRig.root);
      } else if (ship.shipClass === 'medium') {
        destroyerRig = buildMediumDestroyerModel(scheme, lowerHull, false);
        const lowRig = buildMediumDestroyerLowModel(scheme, lowerHull);
        highPivot.add(destroyerRig.root);
        lowPivot.add(lowRig.root);
      } else {
        destroyerRig = buildSmallDestroyerModel(scheme, lowerHull, false);
        const lowRig = buildSmallDestroyerLowModel(scheme, lowerHull);
        highPivot.add(destroyerRig.root);
        lowPivot.add(lowRig.root);
      }
    }

    lowPivot.visible = false;
    root.add(highPivot, lowPivot);
    this.group.add(root);

    inst = {
      shipId: ship.id,
      side: ship.side,
      shipClass: ship.shipClass,
      root,
      highPivot,
      lowPivot,
      destroyerRig,
      carrierRig,
    };
    this.instances.set(ship.id, inst);
    return inst;
  }

  sync(
    world: SimWorld,
    alpha: number,
    dtReal: number,
    cameraDistance: number,
    selectedShipId: number | null,
    camera?: THREE.Camera,
  ): void {
    const useLowLod = cameraDistance >= Math.min(1550, CONFIG.lod.hideSmallPropsDist);
    if (!world.paused) this.smokeElapsed += dtReal * 0.55;

    if (camera) {
      this.camRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
      this.camFwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
    } else {
      this.camRight.set(1, 0, 0);
      this.camFwd.set(0, 0, -1);
    }

    // Track active ship IDs so removed/reset ships are hidden cleanly
    const seen = new Set<number>();
    let barIdx = 0;
    let smokeIdx = 0;
    let wakeIdx = 0;
    let lineVerts = 0;
    let selectedShip: NavalShip | null = null;
    const lineArr = this.pathPosAttr.array as Float32Array;

    for (let i = 0; i < world.navalShips.length; i++) {
      const s = world.navalShips[i];
      if (s.status === 'sunk') continue;
      // 10D: Hide enemy ships until detected via ship radar/visual LOS, land radar, or AWACS
      if (s.side === 'enemy' && !s.detectedByFriendly && world.phase === 'wave') continue;
      seen.add(s.id);
      if (s.id === selectedShipId) selectedShip = s;

      const inst = this.getOrCreateInstance(s);
      const x = s.prevPos.x + (s.pos.x - s.prevPos.x) * alpha;
      const y = s.prevPos.y + (s.pos.y - s.prevPos.y) * alpha;
      const z = s.prevPos.z + (s.pos.z - s.prevPos.z) * alpha;

      inst.root.visible = true;
      inst.root.position.set(x, y, z);
      inst.root.rotation.set(s.sinkProgress * 0.25, s.headingRad, s.listAngleRad);
      inst.highPivot.visible = !useLowLod;
      inst.lowPivot.visible = useLowLod;

      if (!useLowLod) {
        if (inst.destroyerRig) {
          inst.destroyerRig.setDestroyerState({
            radarDeg: s.radarAngleDeg,
            turretYawDeg: s.turretYawDeg,
            vlsOpen: s.vlsOpenTimer > 0 ? 1 : 0,
          });
        } else if (inst.carrierRig) {
          const isLaunching = world.carrierAircraft.some(
            (a) => a.carrierId === s.id && a.phase === 'launching',
          );
          inst.carrierRig.setCarrierState({
            radarDeg: s.radarAngleDeg,
            blastDeflector: isLaunching ? 1 : 0,
          });
        }
      }

      // Crisp camera-facing billboard HP bar (never looks like a floating black pole!)
      if (s.status === 'active' && barIdx + 2 <= MAX_HP_BAR_BOXES) {
        const barW = s.shipClass === 'carrier' ? 76 : 44;
        const barY = y + (s.shipClass === 'carrier' ? 66 : 42);
        const frac = Math.max(0.06, s.hp / Math.max(1, s.maxHp));
        const fillW = barW * frac;

        // Thin dark backing facing camera
        this.dummy.position.set(x, barY, z);
        if (camera) this.dummy.quaternion.copy(camera.quaternion);
        else this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(barW + 3, 4.2, 0.4);
        this.dummy.updateMatrix();
        this.barMesh.setMatrixAt(barIdx, this.dummy.matrix);
        this.col.setHex(0x0f172a);
        this.barMesh.setColorAt(barIdx, this.col);
        barIdx++;

        // Bright faction-colored HP fill offset cleanly toward camera (zero Z-fighting!)
        const leftShift = -(barW - fillW) * 0.5;
        this.dummy.position.set(
          x + this.camRight.x * leftShift - this.camFwd.x * 0.9,
          barY + this.camRight.y * leftShift - this.camFwd.y * 0.9,
          z + this.camRight.z * leftShift - this.camFwd.z * 0.9,
        );
        if (camera) this.dummy.quaternion.copy(camera.quaternion);
        else this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(fillW, 3.0, 0.4);
        this.dummy.updateMatrix();
        this.barMesh.setMatrixAt(barIdx, this.dummy.matrix);
        this.col.setHex(
          s.side === 'friendly'
            ? frac > 0.45
              ? 0x38bdf8
              : 0xfacc15
            : 0xef4444,
        );
        this.barMesh.setColorAt(barIdx, this.col);
        barIdx++;
      }

      // Damage / sinking smoke plumes
      if (s.hp < s.maxHp && smokeIdx + 3 <= MAX_SMOKE_PUFFS) {
        const puffs = s.status === 'sinking' ? 4 : 2;
        for (let k = 0; k < puffs && smokeIdx < MAX_SMOKE_PUFFS; k++) {
          const t = (this.smokeElapsed + k / puffs + s.id * 0.17) % 1;
          const rise = t * 52;
          const sc = (5 + t * 11) * (1 - t * 0.4);
          this.dummy.position.set(
            x + Math.sin(t * 5 + s.id) * 6 + t * 10,
            y + 24 + rise,
            z + Math.cos(t * 4 + s.id) * 5,
          );
          this.dummy.rotation.set(t * 2, t * 3, 0);
          this.dummy.scale.setScalar(Math.max(0.2, sc));
          this.dummy.updateMatrix();
          this.smokeMesh.setMatrixAt(smokeIdx, this.dummy.matrix);
          this.col.setHex(k === 0 ? 0xf97316 : 0x334155);
          this.smokeMesh.setColorAt(smokeIdx, this.col);
          smokeIdx++;
        }
      }

      // Trailing instanced warship wake foam (wider V-wake for carriers, crisp stream for destroyers)
      if (s.status === 'active' && s.speed > 1.5 && wakeIdx + 6 <= MAX_WAKE_PUFFS) {
        const sternX = -Math.sin(s.headingRad);
        const sternZ = -Math.cos(s.headingRad);
        const sideX = -sternZ;
        const sideZ = sternX;
        const speedScale = Math.min(1.25, s.speed / 28);
        const puffs = s.shipClass === 'carrier' ? 6 : 5;
        const wakeY = CONFIG.terrain.seaLevel + 0.55;
        const baseLen = s.radius * 0.34;
        const baseWidth = s.shipClass === 'carrier' ? 30 : 14;
        for (let k = 0; k < puffs && wakeIdx < MAX_WAKE_PUFFS; k++) {
          const t = (this.smokeElapsed * 1.15 + k / puffs + s.id * 0.13) % 1;
          const trailDist = s.radius * 0.72 + t * s.radius * 1.95 * speedScale;
          const latShift = (k % 2 === 0 ? 1 : -1) * t * (s.shipClass === 'carrier' ? 16 : 9);
          const wx = x + sternX * trailDist + sideX * latShift;
          const wz = z + sternZ * trailDist + sideZ * latShift;
          const w = baseWidth * (0.65 + t * 1.35);
          const l = baseLen * (0.85 + t * 0.75) * speedScale;
          this.dummy.position.set(wx, wakeY, wz);
          this.dummy.rotation.set(0, s.headingRad, 0);
          this.dummy.scale.set(w * (1 - t * 0.2), 1, l * (1 - t * 0.15));
          this.dummy.updateMatrix();
          this.wakeMesh.setMatrixAt(wakeIdx, this.dummy.matrix);
          // Fade tint from bright crest foam right behind the stern toward sea cyan astern
          this.col.setRGB(0.88 - t * 0.65, 0.96 - t * 0.4, 1.0 - t * 0.3);
          this.wakeMesh.setColorAt(wakeIdx, this.col);
          wakeIdx++;
        }
      }
    }

    // Hide any cached instances whose ship was sunk or removed on reset
    for (const [id, inst] of this.instances) {
      if (!seen.has(id)) {
        inst.root.visible = false;
      }
    }

    // Selection ring + A* water waypoint path for selected friendly ship
    if (selectedShip && selectedShip.status === 'active') {
      const sx = selectedShip.prevPos.x + (selectedShip.pos.x - selectedShip.prevPos.x) * alpha;
      const sz = selectedShip.prevPos.z + (selectedShip.pos.z - selectedShip.prevPos.z) * alpha;
      this.selectRing.visible = true;
      this.selectRing.position.set(sx, CONFIG.terrain.seaLevel + 2.5, sz);
      this.selectRing.scale.setScalar(selectedShip.radius * 1.15);

      if (selectedShip.wpIndex < selectedShip.waypoints.length) {
        let px = sx;
        let pz = sz;
        const ly = CONFIG.terrain.seaLevel + 4.0;
        for (let w = selectedShip.wpIndex; w < selectedShip.waypoints.length && lineVerts + 2 <= MAX_LINE_VERTS; w++) {
          const wp = selectedShip.waypoints[w];
          lineArr[lineVerts * 3] = px;
          lineArr[lineVerts * 3 + 1] = ly;
          lineArr[lineVerts * 3 + 2] = pz;
          lineArr[(lineVerts + 1) * 3] = wp.x;
          lineArr[(lineVerts + 1) * 3 + 1] = ly;
          lineArr[(lineVerts + 1) * 3 + 2] = wp.z;
          lineVerts += 2;
          px = wp.x;
          pz = wp.z;
        }
      }
    } else {
      this.selectRing.visible = false;
    }

    // Pooled visible ballistic gun shells + friendly anti-ship cruise missiles (1 draw call!)
    let projIdx = 0;
    for (let i = 0; i < world.navalShells.length && projIdx < MAX_PROJECTILES; i++) {
      const sh = world.navalShells[i];
      if (!sh.active) continue;
      const px = sh.prevPos.x + (sh.pos.x - sh.prevPos.x) * alpha;
      const py = sh.prevPos.y + (sh.pos.y - sh.prevPos.y) * alpha;
      const pz = sh.prevPos.z + (sh.pos.z - sh.prevPos.z) * alpha;
      const yaw = Math.atan2(sh.vel.x, sh.vel.z);
      this.dummy.position.set(px, py, pz);
      this.dummy.rotation.set(0, yaw, 0);
      this.dummy.scale.set(2.8, 2.8, 12.0);
      this.dummy.updateMatrix();
      this.projMesh.setMatrixAt(projIdx, this.dummy.matrix);
      this.col.setHex(sh.side === 'friendly' ? 0xfef08a : 0xfb923c);
      this.projMesh.setColorAt(projIdx, this.col);
      projIdx++;
    }
    for (let i = 0; i < world.friendlyNavalMissiles.length && projIdx < MAX_PROJECTILES; i++) {
      const fm = world.friendlyNavalMissiles[i];
      if (!fm.active) continue;
      const px = fm.prevPos.x + (fm.pos.x - fm.prevPos.x) * alpha;
      const py = fm.prevPos.y + (fm.pos.y - fm.prevPos.y) * alpha;
      const pz = fm.prevPos.z + (fm.pos.z - fm.prevPos.z) * alpha;
      const yaw = Math.atan2(fm.dir.x, fm.dir.z);
      this.dummy.position.set(px, py, pz);
      this.dummy.rotation.set(0, yaw, 0);
      this.dummy.scale.set(3.2, 3.2, 16.0);
      this.dummy.updateMatrix();
      this.projMesh.setMatrixAt(projIdx, this.dummy.matrix);
      this.col.setHex(0x38bdf8);
      this.projMesh.setColorAt(projIdx, this.col);
      projIdx++;
    }
    for (let i = 0; i < world.navalAaMissiles.length && projIdx < MAX_PROJECTILES; i++) {
      const aa = world.navalAaMissiles[i];
      if (!aa.active) continue;
      const px = aa.prevPos.x + (aa.pos.x - aa.prevPos.x) * alpha;
      const py = aa.prevPos.y + (aa.pos.y - aa.prevPos.y) * alpha;
      const pz = aa.prevPos.z + (aa.pos.z - aa.prevPos.z) * alpha;
      const yaw = Math.atan2(aa.dir.x, aa.dir.z);
      this.dummy.position.set(px, py, pz);
      this.dummy.rotation.set(0, yaw, 0);
      this.dummy.scale.set(2.8, 2.8, 14.0);
      this.dummy.updateMatrix();
      this.projMesh.setMatrixAt(projIdx, this.dummy.matrix);
      this.col.setHex(aa.side === 'friendly' ? 0x67e8f9 : 0xf43f5e);
      this.projMesh.setColorAt(projIdx, this.col);
      projIdx++;
    }
    this.projMesh.count = projIdx;
    this.projMesh.visible = projIdx > 0;
    this.projMesh.instanceMatrix.needsUpdate = true;
    if (this.projMesh.instanceColor) this.projMesh.instanceColor.needsUpdate = true;

    // 10D: Batched naval target lines (1 draw call: gold=manual, cyan=auto, crimson=enemy targeting friendly carrier)
    let tgtVerts = 0;
    const tgtPosArr = this.targetPosAttr.array as Float32Array;
    const tgtColArr = this.targetColAttr.array as Float32Array;
    const lyTgt = CONFIG.terrain.seaLevel + 18;
    for (let i = 0; i < world.navalShips.length && tgtVerts + 2 <= MAX_TARGET_LINE_VERTS; i++) {
      const s = world.navalShips[i];
      if (s.status !== 'active' || s.currentTargetShipId === null) continue;
      if (s.side === 'enemy' && !s.detectedByFriendly) continue;
      const tgt = world.navalShips.find(
        (o) => o.id === s.currentTargetShipId && o.status === 'active',
      );
      if (!tgt) continue;
      if (tgt.side === 'enemy' && !tgt.detectedByFriendly) continue;
      // Show all friendly target lines, plus crimson warning lines when enemies target a friendly carrier
      const isFriendlyLine = s.side === 'friendly';
      const isCarrierThreat = s.side === 'enemy' && tgt.side === 'friendly' && tgt.shipClass === 'carrier';
      if (!isFriendlyLine && !isCarrierThreat) continue;

      const sx = s.prevPos.x + (s.pos.x - s.prevPos.x) * alpha;
      const sz = s.prevPos.z + (s.pos.z - s.prevPos.z) * alpha;
      const tx = tgt.prevPos.x + (tgt.pos.x - tgt.prevPos.x) * alpha;
      const tz = tgt.prevPos.z + (tgt.pos.z - tgt.prevPos.z) * alpha;

      tgtPosArr[tgtVerts * 3] = sx;
      tgtPosArr[tgtVerts * 3 + 1] = lyTgt;
      tgtPosArr[tgtVerts * 3 + 2] = sz;
      tgtPosArr[(tgtVerts + 1) * 3] = tx;
      tgtPosArr[(tgtVerts + 1) * 3 + 1] = lyTgt;
      tgtPosArr[(tgtVerts + 1) * 3 + 2] = tz;

      if (isCarrierThreat) {
        this.col.setHex(0xef4444);
      } else if (s.manualTargetShipId === tgt.id) {
        this.col.setHex(0xfacc15);
      } else {
        this.col.setHex(0x38bdf8);
      }
      for (let v = 0; v < 2; v++) {
        tgtColArr[(tgtVerts + v) * 3] = this.col.r;
        tgtColArr[(tgtVerts + v) * 3 + 1] = this.col.g;
        tgtColArr[(tgtVerts + v) * 3 + 2] = this.col.b;
      }
      tgtVerts += 2;
    }
    this.targetPosAttr.needsUpdate = true;
    this.targetColAttr.needsUpdate = true;
    this.targetLines.geometry.setDrawRange(0, tgtVerts);
    this.targetLines.visible = tgtVerts > 0;

    // 10C: Sync embarked carrier Rafales & enemy Su-57s with distance LOD
    let rafIdx = 0;
    let suIdx = 0;
    for (let i = 0; i < world.carrierAircraft.length; i++) {
      const ac = world.carrierAircraft[i];
      if (
        ac.phase === 'hangered' ||
        ac.phase === 'rearming' ||
        ac.phase === 'destroyed' ||
        (ac.side === 'enemy' && !ac.tracked && world.phase === 'wave')
      ) {
        continue;
      }
      const x = ac.prevPos.x + (ac.pos.x - ac.prevPos.x) * alpha;
      const y = ac.prevPos.y + (ac.pos.y - ac.prevPos.y) * alpha;
      const z = ac.prevPos.z + (ac.pos.z - ac.prevPos.z) * alpha;
      const slot =
        ac.kind === 'rafale'
          ? this.carrierRafaleSlots[rafIdx++]
          : this.carrierSu57Slots[suIdx++];
      if (!slot) continue;
      slot.root.visible = true;
      slot.root.position.set(x, y, z);
      this.lookVec.set(x + ac.dir.x * 20, y + ac.dir.y * 20, z + ac.dir.z * 20);
      slot.root.lookAt(this.lookVec);
      slot.root.rotateZ(ac.bankRad);
      slot.highPivot.visible = !useLowLod;
      slot.lowPivot.visible = useLowLod;
    }
    for (; rafIdx < this.carrierRafaleSlots.length; rafIdx++) {
      this.carrierRafaleSlots[rafIdx].root.visible = false;
    }
    for (; suIdx < this.carrierSu57Slots.length; suIdx++) {
      this.carrierSu57Slots[suIdx].root.visible = false;
    }

    this.barMesh.count = barIdx;
    this.barMesh.visible = barIdx > 0;
    this.barMesh.instanceMatrix.needsUpdate = true;
    if (this.barMesh.instanceColor) this.barMesh.instanceColor.needsUpdate = true;

    this.smokeMesh.count = smokeIdx;
    this.smokeMesh.visible = smokeIdx > 0;
    this.smokeMesh.instanceMatrix.needsUpdate = true;
    if (this.smokeMesh.instanceColor) this.smokeMesh.instanceColor.needsUpdate = true;

    this.wakeMesh.count = wakeIdx;
    this.wakeMesh.visible = wakeIdx > 0;
    this.wakeMesh.instanceMatrix.needsUpdate = true;
    if (this.wakeMesh.instanceColor) this.wakeMesh.instanceColor.needsUpdate = true;

    this.pathPosAttr.needsUpdate = true;
    this.pathLines.geometry.setDrawRange(0, lineVerts);
    this.pathLines.visible = lineVerts > 0;
  }

  /** Pick a tracked airborne enemy carrier jet (Su-57) near screen coordinates for SAM targeting. */
  pickEnemyCarrierAir(
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    dom: HTMLElement,
    world: SimWorld,
    alpha: number,
    maxPx = 42,
  ): CarrierAircraft | null {
    const rect = dom.getBoundingClientRect();
    let best: CarrierAircraft | null = null;
    let bestDistSq = maxPx * maxPx;

    for (const ac of world.carrierAircraft) {
      if (ac.side !== 'enemy' || !ac.tracked) continue;
      if (
        ac.phase !== 'launching' &&
        ac.phase !== 'sortie' &&
        ac.phase !== 'rtb' &&
        ac.phase !== 'landing'
      ) {
        continue;
      }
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

  /** Pick an active warship near screen coordinates (clientX, clientY). */
  pickShip(
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    dom: HTMLElement,
    world: SimWorld,
    alpha: number,
    maxPx = 38,
  ): NavalShip | null {
    const rect = dom.getBoundingClientRect();
    let best: NavalShip | null = null;
    let bestDistSq = maxPx * maxPx;

    for (const s of world.navalShips) {
      if (s.status !== 'active') continue;
      if (s.side === 'enemy' && !s.detectedByFriendly && world.phase === 'wave') continue;
      const x = s.prevPos.x + (s.pos.x - s.prevPos.x) * alpha;
      const y = s.pos.y + 18;
      const z = s.prevPos.z + (s.pos.z - s.prevPos.z) * alpha;
      this.proj.set(x, y, z).project(camera);
      if (this.proj.z > 1) continue;
      const sx = rect.left + (this.proj.x * 0.5 + 0.5) * rect.width;
      const sy = rect.top + (-this.proj.y * 0.5 + 0.5) * rect.height;
      const dSq = (sx - clientX) ** 2 + (sy - clientY) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = s;
      }
    }
    return best;
  }

  dispose(): void {
    this.unitBox.dispose();
    this.barMat.dispose();
    this.smokeMat.dispose();
    this.wakeGeom.dispose();
    this.wakeMat.dispose();
    this.pathLines.geometry.dispose();
    (this.pathLines.material as THREE.Material).dispose();
    this.targetLines.geometry.dispose();
    (this.targetLines.material as THREE.Material).dispose();
    this.selectRing.geometry.dispose();
    (this.selectRing.material as THREE.Material).dispose();
  }
}
