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

const COLOR_RADAR = 0x38bdf8;
const COLOR_LAUNCHER = 0x4ade80;
const COLOR_INVALID = 0xf87171;

/** Build a translucent holographic range dome (hemisphere + wireframe shell + ground ring). */
function buildHoloDome(): {
  group: THREE.Group;
  shellMat: THREE.MeshBasicMaterial;
  wireMat: THREE.MeshBasicMaterial;
  ringMat: THREE.LineBasicMaterial;
} {
  const group = new THREE.Group();

  // Unit-radius hemisphere (scaled to `range` when previewing).
  const hemiGeom = new THREE.SphereGeometry(1, 32, 16, 0, Math.PI * 2, 0, Math.PI * 0.52);
  const shellMat = new THREE.MeshBasicMaterial({
    color: COLOR_RADAR,
    transparent: true,
    opacity: 0.14,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const shell = new THREE.Mesh(hemiGeom, shellMat);

  const wireGeom = new THREE.SphereGeometry(1.002, 20, 10, 0, Math.PI * 2, 0, Math.PI * 0.52);
  const wireMat = new THREE.MeshBasicMaterial({
    color: COLOR_RADAR,
    wireframe: true,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
  });
  const wire = new THREE.Mesh(wireGeom, wireMat);

  // Crisp base ring.
  const segs = 64;
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a), 0.15, Math.sin(a)));
  }
  const ringGeom = new THREE.BufferGeometry().setFromPoints(pts);
  const ringMat = new THREE.LineBasicMaterial({
    color: COLOR_RADAR,
    transparent: true,
    opacity: 0.75,
  });
  const ring = new THREE.LineLoop(ringGeom, ringMat);

  group.add(shell, wire, ring);
  return { group, shellMat, wireMat, ringMat };
}

function buildRangeRing(radius: number, color: number): THREE.LineLoop {
  const segs = 64;
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a) * radius, 0.35, Math.sin(a) * radius));
  }
  const geom = new THREE.BufferGeometry().setFromPoints(pts);
  const mat = new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity: 0.35,
  });
  return new THREE.LineLoop(geom, mat);
}

/**
 * Renders placed radars & launchers, plus the holographic placement preview
 * dome during setup.
 */
export class UnitView {
  readonly group = new THREE.Group();
  private readonly visuals = new Map<number, UnitVisual>();

  // Placement preview objects
  private readonly previewGroup = new THREE.Group();
  private readonly radarGhost: THREE.Group;
  private readonly launcherGhost: THREE.Group;
  private readonly dome: ReturnType<typeof buildHoloDome>;

  constructor() {
    this.group.name = 'units';

    this.radarGhost = buildRadarModel();
    this.radarGhost.scale.setScalar(CONFIG.radar.modelScale);
    this.launcherGhost = buildLauncherModel();
    this.launcherGhost.scale.setScalar(CONFIG.launcher.modelScale);
    this.dome = buildHoloDome();

    this.previewGroup.add(this.radarGhost, this.launcherGhost, this.dome.group);
    this.previewGroup.visible = false;
    this.group.add(this.previewGroup);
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

    this.dome.group.scale.setScalar(range);
    const color = !valid ? COLOR_INVALID : type === 'radar' ? COLOR_RADAR : COLOR_LAUNCHER;
    this.dome.shellMat.color.setHex(color);
    this.dome.wireMat.color.setHex(color);
    this.dome.ringMat.color.setHex(color);
  }

  /** Sync placed unit meshes and animate radar dishes. */
  sync(world: SimWorld, dtReal: number): void {
    const activeIds = new Set<number>();

    for (const u of world.units) {
      activeIds.add(u.id);
      let vis = this.visuals.get(u.id);
      if (!vis) {
        vis = this.createVisual(u);
        this.visuals.set(u.id, vis);
      }
      // Show stronger range rings in setup, subtle during wave.
      (vis.ring.material as THREE.LineBasicMaterial).opacity =
        world.phase === 'setup' ? 0.42 : 0.16;

      if (vis.dish && !world.paused) {
        const speed = world.slowMo ? CONFIG.radar.spinSpeed * CONFIG.sim.slowMoScale : CONFIG.radar.spinSpeed;
        vis.dish.rotation.y += speed * dtReal;
      }
    }

    for (const [id, vis] of this.visuals) {
      if (!activeIds.has(id)) {
        this.group.remove(vis.root);
        vis.ring.geometry.dispose();
        (vis.ring.material as THREE.Material).dispose();
        this.visuals.delete(id);
      }
    }
  }

  private createVisual(u: PlacedUnit): UnitVisual {
    const root = new THREE.Group();
    root.position.set(u.pos.x, u.pos.y, u.pos.z);

    const model = u.type === 'radar' ? buildRadarModel() : buildLauncherModel();
    model.scale.setScalar(u.type === 'radar' ? CONFIG.radar.modelScale : CONFIG.launcher.modelScale);
    const color = u.type === 'radar' ? COLOR_RADAR : COLOR_LAUNCHER;
    const ring = buildRangeRing(u.range, color);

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
