import * as THREE from 'three';
import { CONFIG } from '../config';
import type { PlacedUnit, SimWorld, UnitType } from '../sim/world';
import { buildLauncherModel, buildRadarModel } from './voxelModels';

interface UnitVisual {
  readonly id: number;
  readonly type: UnitType;
  readonly root: THREE.Group;
  readonly ring: THREE.LineLoop;
  readonly dish?: THREE.Object3D;
}

interface HoloDome {
  readonly group: THREE.Group;
  readonly shellMat: THREE.MeshBasicMaterial;
  readonly gridMat: THREE.LineBasicMaterial;
  readonly ringMat: THREE.LineBasicMaterial;
}

const COLOR_RADAR = 0x38bdf8;
const COLOR_LAUNCHER = 0x4ade80;
const COLOR_INVALID = 0xf87171;

// Shared unit circle geometry so placed units never allocate/leak new ring geometries.
let sharedUnitRingGeom: THREE.BufferGeometry | null = null;
function getUnitRingGeometry(): THREE.BufferGeometry {
  if (!sharedUnitRingGeom) {
    const segs = 64;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
    }
    sharedUnitRingGeom = new THREE.BufferGeometry().setFromPoints(pts);
  }
  return sharedUnitRingGeom;
}

/**
 * Clean holographic range dome: soft translucent hemisphere + crisp latitude
 * rings and meridian arcs (no messy diagonal triangle wireframe edges).
 */
function buildHoloDome(): HoloDome {
  const group = new THREE.Group();

  const hemiGeom = new THREE.SphereGeometry(1, 36, 16, 0, Math.PI * 2, 0, Math.PI * 0.5);
  const shellMat = new THREE.MeshBasicMaterial({
    color: COLOR_RADAR,
    transparent: true,
    opacity: 0.11,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const shell = new THREE.Mesh(hemiGeom, shellMat);

  const segVerts: number[] = [];
  const latAngles = [0.22, 0.48, 0.76, 1.08];
  const circleSegs = 64;
  for (const elev of latAngles) {
    const r = Math.cos(elev);
    const y = Math.sin(elev);
    for (let i = 0; i < circleSegs; i++) {
      const a0 = (i / circleSegs) * Math.PI * 2;
      const a1 = ((i + 1) / circleSegs) * Math.PI * 2;
      segVerts.push(Math.cos(a0) * r, y, Math.sin(a0) * r);
      segVerts.push(Math.cos(a1) * r, y, Math.sin(a1) * r);
    }
  }
  const meridians = 8;
  const arcSegs = 20;
  for (let m = 0; m < meridians; m++) {
    const az = (m / meridians) * Math.PI;
    const cx = Math.cos(az);
    const sz = Math.sin(az);
    for (let i = 0; i < arcSegs; i++) {
      const e0 = (i / arcSegs) * Math.PI;
      const e1 = ((i + 1) / arcSegs) * Math.PI;
      const r0 = Math.cos(e0);
      const y0 = Math.sin(e0);
      const r1 = Math.cos(e1);
      const y1 = Math.sin(e1);
      segVerts.push(cx * r0, y0, sz * r0);
      segVerts.push(cx * r1, y1, sz * r1);
    }
  }

  const gridGeom = new THREE.BufferGeometry();
  gridGeom.setAttribute('position', new THREE.Float32BufferAttribute(segVerts, 3));
  const gridMat = new THREE.LineBasicMaterial({
    color: COLOR_RADAR,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
  });
  const grid = new THREE.LineSegments(gridGeom, gridMat);

  const ringMat = new THREE.LineBasicMaterial({
    color: COLOR_RADAR,
    transparent: true,
    opacity: 0.78,
  });
  const ring = new THREE.LineLoop(getUnitRingGeometry(), ringMat);
  ring.position.y = 0.08;

  group.add(shell, grid, ring);
  return { group, shellMat, gridMat, ringMat };
}

function setDomeColor(dome: HoloDome, hex: number): void {
  dome.shellMat.color.setHex(hex);
  dome.gridMat.color.setHex(hex);
  dome.ringMat.color.setHex(hex);
}

/**
 * Renders placed radars & launchers, the placement preview dome, and the
 * holographic dome for any selected unit. Shares all geometries and materials
 * across resets for flat WebGL memory.
 */
export class UnitView {
  readonly group = new THREE.Group();
  private readonly visuals = new Map<number, UnitVisual>();

  private readonly previewGroup = new THREE.Group();
  private readonly radarGhost: THREE.Group;
  private readonly launcherGhost: THREE.Group;
  private readonly previewDome: HoloDome;
  private readonly selectedDome: HoloDome;

  private readonly radarRingMat: THREE.LineBasicMaterial;
  private readonly launcherRingMat: THREE.LineBasicMaterial;

  constructor() {
    this.group.name = 'units';

    this.radarRingMat = new THREE.LineBasicMaterial({
      color: COLOR_RADAR,
      transparent: true,
      opacity: 0.35,
    });
    this.launcherRingMat = new THREE.LineBasicMaterial({
      color: COLOR_LAUNCHER,
      transparent: true,
      opacity: 0.35,
    });

    this.radarGhost = buildRadarModel(false);
    this.radarGhost.scale.setScalar(CONFIG.radar.modelScale);
    this.launcherGhost = buildLauncherModel(false);
    this.launcherGhost.scale.setScalar(CONFIG.launcher.modelScale);
    this.previewDome = buildHoloDome();

    this.previewGroup.add(this.radarGhost, this.launcherGhost, this.previewDome.group);
    this.previewGroup.visible = false;

    this.selectedDome = buildHoloDome();
    this.selectedDome.group.visible = false;

    this.group.add(this.previewGroup, this.selectedDome.group);
  }

  /** Update the placement preview under the cursor during setup. */
  setPreview(
    visible: boolean,
    type: UnitType,
    pos?: { x: number; y: number; z: number },
    range = 0,
    valid = false,
  ): void {
    this.previewGroup.visible = visible && pos !== undefined;
    if (!this.previewGroup.visible || !pos) return;

    this.previewGroup.position.set(pos.x, pos.y, pos.z);
    this.radarGhost.visible = type === 'radar';
    this.launcherGhost.visible = type === 'launcher';

    this.previewDome.group.scale.setScalar(range);
    const color = !valid ? COLOR_INVALID : type === 'radar' ? COLOR_RADAR : COLOR_LAUNCHER;
    setDomeColor(this.previewDome, color);
  }

  /** Show or hide the holographic range dome around a selected placed unit. */
  setSelectedUnit(unit: PlacedUnit | null): void {
    if (!unit) {
      this.selectedDome.group.visible = false;
      return;
    }
    this.selectedDome.group.visible = true;
    this.selectedDome.group.position.set(unit.pos.x, unit.pos.y, unit.pos.z);
    this.selectedDome.group.scale.setScalar(unit.range);
    setDomeColor(this.selectedDome, unit.type === 'radar' ? COLOR_RADAR : COLOR_LAUNCHER);
  }

  /** Sync placed unit meshes and animate radar dishes. */
  sync(world: SimWorld, dtReal: number): void {
    const activeIds = new Set<number>();

    const ringOpacity = world.phase === 'setup' ? 0.35 : 0.14;
    this.radarRingMat.opacity = ringOpacity;
    this.launcherRingMat.opacity = ringOpacity;

    for (const u of world.units) {
      activeIds.add(u.id);
      let vis = this.visuals.get(u.id);
      if (!vis) {
        vis = this.createVisual(u);
        this.visuals.set(u.id, vis);
      }

      if (vis.dish && !world.paused) {
        const speed = world.slowMo ? CONFIG.radar.spinSpeed * CONFIG.sim.slowMoScale : CONFIG.radar.spinSpeed;
        vis.dish.rotation.y += speed * dtReal;
      }
    }

    for (const [id, vis] of this.visuals) {
      if (!activeIds.has(id)) {
        this.group.remove(vis.root);
        this.visuals.delete(id);
      }
    }
  }

  private createVisual(u: PlacedUnit): UnitVisual {
    const root = new THREE.Group();
    root.position.set(u.pos.x, u.pos.y, u.pos.z);

    const model = u.type === 'radar' ? buildRadarModel(true) : buildLauncherModel(true);
    model.scale.setScalar(u.type === 'radar' ? CONFIG.radar.modelScale : CONFIG.launcher.modelScale);
    const ring = new THREE.LineLoop(
      getUnitRingGeometry(),
      u.type === 'radar' ? this.radarRingMat : this.launcherRingMat,
    );
    ring.scale.setScalar(u.range);
    ring.position.y = 0.35;

    root.add(model, ring);
    this.group.add(root);

    return {
      id: u.id,
      type: u.type,
      root,
      ring,
      dish: model.userData.dish as THREE.Object3D | undefined,
    };
  }
}
