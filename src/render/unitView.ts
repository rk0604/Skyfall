import * as THREE from 'three';
import { CONFIG } from '../config';
import {
  getInterceptorDef,
  getRadarDef,
  type InterceptorVariantId,
  type RadarVariantId,
} from '../sim/catalog';
import type { PlacedUnit, SimWorld, UnitType } from '../sim/world';
import { buildUnitModelById, type BuiltUnitRig } from './modelRegistry';

interface UnitVisual {
  readonly id: number;
  readonly type: UnitType;
  readonly variantId: string;
  readonly root: THREE.Group;
  readonly modelRoot: THREE.Group;
  readonly ring: THREE.Line;
  readonly spinner?: THREE.Object3D;
  readonly spinSpeed: number;
}

interface HoloDome {
  readonly group: THREE.Group;
  readonly shell: THREE.Mesh;
  readonly shellMat: THREE.MeshBasicMaterial;
  readonly grid: THREE.LineSegments;
  readonly gridMat: THREE.LineBasicMaterial;
  readonly ring: THREE.Line;
  readonly ringMat: THREE.LineBasicMaterial;
  fovDeg: number;
}

const COLOR_INVALID = 0xf87171;

const ringGeomCache = new Map<number, THREE.BufferGeometry>();

/** Cached ground ring or sector wedge outline (for narrow-FOV Fire Control radar). */
function getSectorRingGeometry(fovDeg: number): THREE.BufferGeometry {
  const key = Math.round(fovDeg);
  let g = ringGeomCache.get(key);
  if (g) return g;

  const pts: THREE.Vector3[] = [];
  const segs = 64;
  if (key >= 360) {
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.sin(a), 0, -Math.cos(a)));
    }
  } else {
    const half = ((key * Math.PI) / 180) * 0.5;
    pts.push(new THREE.Vector3(0, 0, 0));
    const arcSegs = Math.max(12, Math.round((segs * key) / 360));
    for (let i = 0; i <= arcSegs; i++) {
      const a = -half + (i / arcSegs) * half * 2;
      pts.push(new THREE.Vector3(Math.sin(a), 0, -Math.cos(a)));
    }
    pts.push(new THREE.Vector3(0, 0, 0));
  }
  g = new THREE.BufferGeometry().setFromPoints(pts);
  ringGeomCache.set(key, g);
  return g;
}

const domeShellCache = new Map<number, THREE.BufferGeometry>();
const domeGridCache = new Map<number, THREE.BufferGeometry>();

function getDomeGeometries(fovDeg: number): { shellGeom: THREE.BufferGeometry; gridGeom: THREE.BufferGeometry } {
  const key = Math.round(fovDeg);
  let shellGeom = domeShellCache.get(key);
  let gridGeom = domeGridCache.get(key);
  if (shellGeom && gridGeom) return { shellGeom, gridGeom };

  const fovRad = (Math.min(360, key) * Math.PI) / 180;
  // Three.js SphereGeometry phi=0 starts along +X; align sector centre along -Z (north).
  const phiStart = -Math.PI * 0.5 - fovRad * 0.5;
  shellGeom = new THREE.SphereGeometry(1, 32, 14, phiStart, fovRad, 0, Math.PI * 0.5);

  const segVerts: number[] = [];
  const latAngles = [0.22, 0.48, 0.76, 1.08];
  const half = fovRad * 0.5;
  const arcSegs = Math.max(12, Math.round((64 * Math.min(360, key)) / 360));

  for (const elev of latAngles) {
    const r = Math.cos(elev);
    const y = Math.sin(elev);
    for (let i = 0; i < arcSegs; i++) {
      const a0 = -half + (i / arcSegs) * fovRad;
      const a1 = -half + ((i + 1) / arcSegs) * fovRad;
      segVerts.push(Math.sin(a0) * r, y, -Math.cos(a0) * r);
      segVerts.push(Math.sin(a1) * r, y, -Math.cos(a1) * r);
    }
  }

  const meridianCount = key >= 360 ? 8 : 5;
  const vertSegs = 14;
  for (let m = 0; m < meridianCount; m++) {
    const az =
      key >= 360
        ? (m / meridianCount) * Math.PI * 2
        : -half + (m / Math.max(1, meridianCount - 1)) * fovRad;
    const sx = Math.sin(az);
    const cz = -Math.cos(az);
    for (let i = 0; i < vertSegs; i++) {
      const e0 = (i / vertSegs) * Math.PI * 0.5;
      const e1 = ((i + 1) / vertSegs) * Math.PI * 0.5;
      segVerts.push(sx * Math.cos(e0), Math.sin(e0), cz * Math.cos(e0));
      segVerts.push(sx * Math.cos(e1), Math.sin(e1), cz * Math.cos(e1));
    }
  }

  // Sector boundary walls for narrow-FOV radars
  if (key < 360) {
    for (const side of [-half, half]) {
      const sx = Math.sin(side);
      const cz = -Math.cos(side);
      segVerts.push(0, 0, 0, sx, 0, cz);
      segVerts.push(0, 0, 0, 0, 1, 0);
    }
  }

  gridGeom = new THREE.BufferGeometry();
  gridGeom.setAttribute('position', new THREE.Float32BufferAttribute(segVerts, 3));
  domeShellCache.set(key, shellGeom);
  domeGridCache.set(key, gridGeom);
  return { shellGeom, gridGeom };
}

function buildHoloDome(fovDeg = 360): HoloDome {
  const group = new THREE.Group();
  const { shellGeom, gridGeom } = getDomeGeometries(fovDeg);

  const shellMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.11,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const shell = new THREE.Mesh(shellGeom, shellMat);

  const gridMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
  });
  const grid = new THREE.LineSegments(gridGeom, gridMat);

  const ringMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.78,
  });
  const ring = new THREE.Line(getSectorRingGeometry(fovDeg), ringMat);
  ring.position.y = 0.08;

  group.add(shell, grid, ring);
  return { group, shell, shellMat, grid, gridMat, ring, ringMat, fovDeg };
}

function configureDome(dome: HoloDome, range: number, colorHex: number, fovDeg: number, facingRad: number): void {
  if (Math.round(dome.fovDeg) !== Math.round(fovDeg)) {
    const { shellGeom, gridGeom } = getDomeGeometries(fovDeg);
    dome.shell.geometry = shellGeom;
    dome.grid.geometry = gridGeom;
    dome.ring.geometry = getSectorRingGeometry(fovDeg);
    dome.fovDeg = fovDeg;
  }
  dome.group.scale.setScalar(range);
  // FacingRad: +clockwise from North (-Z), Three.js rotation.y is +counter-clockwise.
  dome.group.rotation.y = -facingRad;
  dome.shellMat.color.setHex(colorHex);
  dome.gridMat.color.setHex(colorHex);
  dome.ringMat.color.setHex(colorHex);
}

/**
 * Renders placed radar & launcher variants, holographic preview domes (including
 * narrow Fire Control sectors), and selected unit domes. Shares all geometries
 * across resets for flat WebGL memory.
 */
export class UnitView {
  readonly group = new THREE.Group();
  private readonly visuals = new Map<number, UnitVisual>();

  private readonly previewGroup = new THREE.Group();
  private readonly ghostCache = new Map<string, BuiltUnitRig>();
  private activeGhostModelId = '';
  private readonly previewDome: HoloDome;
  private readonly selectedDome: HoloDome;

  private readonly ringMats = new Map<number, THREE.LineBasicMaterial>();

  constructor() {
    this.group.name = 'units';
    this.previewDome = buildHoloDome(360);
    this.previewGroup.add(this.previewDome.group);
    this.previewGroup.visible = false;

    this.selectedDome = buildHoloDome(360);
    this.selectedDome.group.visible = false;

    this.group.add(this.previewGroup, this.selectedDome.group);
  }

  private getRingMaterial(colorHex: number): THREE.LineBasicMaterial {
    let m = this.ringMats.get(colorHex);
    if (!m) {
      m = new THREE.LineBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.35,
      });
      this.ringMats.set(colorHex, m);
    }
    return m;
  }

  private getGhost(modelId: string, scale: number): THREE.Group {
    let rig = this.ghostCache.get(modelId);
    if (!rig) {
      rig = buildUnitModelById(modelId, false);
      rig.root.scale.setScalar(scale);
      rig.root.visible = false;
      this.previewGroup.add(rig.root);
      this.ghostCache.set(modelId, rig);
    }
    return rig.root;
  }

  setPreview(
    visible: boolean,
    type: UnitType,
    variantId: RadarVariantId | InterceptorVariantId,
    pos?: { x: number; y: number; z: number },
    facingRad = 0,
    valid = false,
  ): void {
    this.previewGroup.visible = visible && pos !== undefined;
    if (!this.previewGroup.visible || !pos) return;

    this.previewGroup.position.set(pos.x, pos.y, pos.z);

    let modelId: string;
    let scale: number;
    let range: number;
    let fovDeg: number;
    let colorHex: number;

    if (type === 'radar') {
      const def = getRadarDef(variantId as RadarVariantId);
      modelId = def.modelId;
      scale = def.modelScale;
      range = def.range;
      fovDeg = def.fovDeg;
      colorHex = def.colorHex;
    } else {
      const def = getInterceptorDef(variantId as InterceptorVariantId);
      modelId = def.launcherModelId;
      scale = def.launcherScale;
      range = def.range;
      fovDeg = 360;
      colorHex = def.colorHex;
    }

    if (this.activeGhostModelId && this.activeGhostModelId !== modelId) {
      const prev = this.ghostCache.get(this.activeGhostModelId);
      if (prev) prev.root.visible = false;
    }
    const ghost = this.getGhost(modelId, scale);
    ghost.visible = true;
    ghost.rotation.y = -facingRad;
    this.activeGhostModelId = modelId;

    configureDome(this.previewDome, range, valid ? colorHex : COLOR_INVALID, fovDeg, facingRad);
  }

  setSelectedUnit(unit: PlacedUnit | null): void {
    if (!unit) {
      this.selectedDome.group.visible = false;
      return;
    }
    const colorHex =
      unit.type === 'radar'
        ? (unit.radarDef?.colorHex ?? 0x38bdf8)
        : (unit.interceptorDef?.colorHex ?? 0x4ade80);
    this.selectedDome.group.visible = true;
    this.selectedDome.group.position.set(unit.pos.x, unit.pos.y, unit.pos.z);
    configureDome(this.selectedDome, unit.range, colorHex, unit.fovDeg, unit.facingRad);
  }

  sync(world: SimWorld, dtReal: number, cameraDistance: number): void {
    const activeIds = new Set<number>();
    const ringOpacity = world.phase === 'setup' ? 0.38 : 0.16;
    const showDetailedModels = cameraDistance < CONFIG.lod.unitIconDist;
    for (const m of this.ringMats.values()) m.opacity = ringOpacity;

    for (const u of world.units) {
      if (u.destroyed) continue;
      activeIds.add(u.id);
      let vis = this.visuals.get(u.id);
      if (!vis) {
        vis = this.createVisual(u);
        this.visuals.set(u.id, vis);
      }

      vis.modelRoot.visible = showDetailedModels;
      if (showDetailedModels && vis.spinner && vis.spinSpeed > 0 && !world.paused) {
        const speed = world.slowMo ? vis.spinSpeed * CONFIG.sim.slowMoScale : vis.spinSpeed;
        vis.spinner.rotation.y += speed * dtReal;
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

    let modelId: string;
    let scale: number;
    let colorHex: number;
    let spinSpeed = 0;

    if (u.type === 'radar' && u.radarDef) {
      modelId = u.radarDef.modelId;
      scale = u.radarDef.modelScale;
      colorHex = u.radarDef.colorHex;
      spinSpeed = u.radarDef.spinSpeed;
    } else if (u.interceptorDef) {
      modelId = u.interceptorDef.launcherModelId;
      scale = u.interceptorDef.launcherScale;
      colorHex = u.interceptorDef.colorHex;
    } else {
      modelId = 'launcher-long';
      scale = 1.5;
      colorHex = 0x38bdf8;
    }

    const built = buildUnitModelById(modelId, false);
    built.root.scale.setScalar(scale);
    built.root.rotation.y = -u.facingRad;

    const ring = new THREE.Line(getSectorRingGeometry(u.fovDeg), this.getRingMaterial(colorHex));
    ring.scale.setScalar(u.range);
    ring.position.y = 0.65;
    ring.rotation.y = -u.facingRad;

    root.add(built.root, ring);
    this.group.add(root);

    return {
      id: u.id,
      type: u.type,
      variantId: u.variantId,
      root,
      modelRoot: built.root,
      ring,
      spinner: built.spinner,
      spinSpeed,
    };
  }
}
