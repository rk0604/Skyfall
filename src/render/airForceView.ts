import * as THREE from 'three';
import { CONFIG } from '../config';
import { buildAwacsLowModel, buildAwacsModel } from '../models/awacs';
import { buildRafaleLowModel, buildRafaleModel } from '../models/rafale';
import { isAirUnitAirborne, type FriendlyAirUnit } from '../sim/airforce';
import type { SimWorld } from '../sim/world';

interface RafaleSlot {
  readonly root: THREE.Group;
  readonly highPivot: THREE.Group;
  readonly lowPivot: THREE.Group;
  readonly highRig: ReturnType<typeof buildRafaleModel>;
  readonly lowRig: ReturnType<typeof buildRafaleLowModel>;
}

interface AwacsSlot {
  readonly root: THREE.Group;
  readonly highPivot: THREE.Group;
  readonly lowPivot: THREE.Group;
  readonly highRig: ReturnType<typeof buildAwacsModel>;
  readonly lowRig: ReturnType<typeof buildAwacsLowModel>;
  readonly rangeRing: THREE.LineLoop;
}

function createCircleLoop(radius: number, segs: number, colorHex: number, opacity = 0.72): THREE.LineLoop {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius));
  }
  const geom = new THREE.BufferGeometry().setFromPoints(pts);
  const mat = new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity });
  const loop = new THREE.LineLoop(geom, mat);
  loop.frustumCulled = false;
  return loop;
}

/**
 * 9E Friendly Air Force Renderer:
 * Pools up to 8 buyable Rafales and 2 buyable E-3 AWACS using the user's 9D voxel
 * models (automatic distance LOD switching), rotating AWACS rotodome, and lightweight
 * 3D AWACS radar range rings (zero per-frame allocations).
 */
export class AirForceView {
  readonly group = new THREE.Group();
  private readonly rafaleSlots: RafaleSlot[] = [];
  private readonly awacsSlots: AwacsSlot[] = [];
  private readonly patrolRing: THREE.LineLoop;
  private readonly selectRing: THREE.LineLoop;
  private readonly lookTarget = new THREE.Vector3();
  private readonly proj = new THREE.Vector3();

  constructor() {
    this.group.name = 'friendly-air-force';

    // Pool Rafale slots
    for (let i = 0; i < CONFIG.airforce.rafale.maxCount; i++) {
      const root = new THREE.Group();
      root.visible = false;

      const highRig = buildRafaleModel(false);
      const lowRig = buildRafaleLowModel(false);
      const highPivot = new THREE.Group();
      highPivot.rotation.y = Math.PI;
      highPivot.scale.setScalar(2.6);
      highPivot.add(highRig.root);

      const lowPivot = new THREE.Group();
      lowPivot.rotation.y = Math.PI;
      lowPivot.scale.setScalar(2.6);
      lowPivot.add(lowRig.root);
      lowPivot.visible = false;

      root.add(highPivot, lowPivot);
      this.group.add(root);
      this.rafaleSlots.push({ root, highPivot, lowPivot, highRig, lowRig });
    }

    // Pool AWACS slots + dedicated 3D radar range ring per AWACS
    for (let i = 0; i < CONFIG.airforce.awacs.maxCount; i++) {
      const root = new THREE.Group();
      root.visible = false;

      const highRig = buildAwacsModel(false);
      const lowRig = buildAwacsLowModel(false);
      const highPivot = new THREE.Group();
      highPivot.rotation.y = Math.PI;
      highPivot.scale.setScalar(1.65);
      highPivot.add(highRig.root);

      const lowPivot = new THREE.Group();
      lowPivot.rotation.y = Math.PI;
      lowPivot.scale.setScalar(1.65);
      lowPivot.add(lowRig.root);
      lowPivot.visible = false;

      root.add(highPivot, lowPivot);
      const rangeRing = createCircleLoop(CONFIG.airforce.awacs.radarRange, 64, 0x38bdf8, 0.55);
      rangeRing.visible = false;
      this.group.add(root, rangeRing);
      this.awacsSlots.push({ root, highPivot, lowPivot, highRig, lowRig, rangeRing });
    }

    this.patrolRing = createCircleLoop(CONFIG.airforce.rafale.patrolOrbitRadius, 48, 0x4ade80, 0.7);
    this.patrolRing.visible = false;
    this.selectRing = createCircleLoop(34, 24, 0xfacc15, 0.9);
    this.selectRing.visible = false;
    this.group.add(this.patrolRing, this.selectRing);
  }

  sync(
    world: SimWorld,
    alpha: number,
    cameraDistance: number,
    selectedAirUnitId: number | null,
    hideAirUnitId: number | null = null,
  ): void {
    const useLowLod = cameraDistance >= CONFIG.lod.hideSmallPropsDist;
    let rIdx = 0;
    let aIdx = 0;
    let selectedUnit: FriendlyAirUnit | null = null;

    for (let i = 0; i < world.airUnits.length; i++) {
      const u = world.airUnits[i];
      if (u.phase === 'destroyed') continue;
      if (u.id === selectedAirUnitId) selectedUnit = u;

      const x = u.prevPos.x + (u.pos.x - u.prevPos.x) * alpha;
      const y = u.prevPos.y + (u.pos.y - u.prevPos.y) * alpha;
      const z = u.prevPos.z + (u.pos.z - u.prevPos.z) * alpha;

      if (u.kind === 'rafale' && rIdx < this.rafaleSlots.length) {
        const slot = this.rafaleSlots[rIdx++];
        slot.root.visible = u.id !== hideAirUnitId;
        slot.root.position.set(x, y, z);
        this.lookTarget.set(x + u.dir.x * 20, y + u.dir.y * 20, z + u.dir.z * 20);
        slot.root.lookAt(this.lookTarget);
        slot.root.rotateZ(u.bankRad);
        slot.highPivot.visible = !useLowLod;
        slot.lowPivot.visible = useLowLod;
      } else if (u.kind === 'awacs' && aIdx < this.awacsSlots.length) {
        const slot = this.awacsSlots[aIdx++];
        slot.root.visible = u.id !== hideAirUnitId;
        slot.root.position.set(x, y, z);
        this.lookTarget.set(x + u.dir.x * 20, y + u.dir.y * 20, z + u.dir.z * 20);
        slot.root.lookAt(this.lookTarget);
        slot.root.rotateZ(u.bankRad);
        slot.highPivot.visible = !useLowLod;
        slot.lowPivot.visible = useLowLod;

        if (slot.highRig.parts.rotodome) {
          slot.highRig.parts.rotodome.rotation.y = u.rotodomeAngle;
        }
        if (slot.lowRig.parts.rotodome) {
          slot.lowRig.parts.rotodome.rotation.y = u.rotodomeAngle;
        }

        // Show AWACS radar range ring cleanly at ground/flight projection when airborne or selected
        const showRing = isAirUnitAirborne(u) || u.id === selectedAirUnitId;
        slot.rangeRing.visible = showRing;
        if (showRing) {
          slot.rangeRing.position.set(x, Math.max(24, y * 0.12), z);
        }
      }
    }

    for (; rIdx < this.rafaleSlots.length; rIdx++) {
      this.rafaleSlots[rIdx].root.visible = false;
    }
    for (; aIdx < this.awacsSlots.length; aIdx++) {
      this.awacsSlots[aIdx].root.visible = false;
      this.awacsSlots[aIdx].rangeRing.visible = false;
    }

    if (selectedUnit && selectedUnit.phase !== 'destroyed') {
      const sx = selectedUnit.prevPos.x + (selectedUnit.pos.x - selectedUnit.prevPos.x) * alpha;
      const sy = selectedUnit.prevPos.y + (selectedUnit.pos.y - selectedUnit.prevPos.y) * alpha;
      const sz = selectedUnit.prevPos.z + (selectedUnit.pos.z - selectedUnit.prevPos.z) * alpha;
      this.selectRing.visible = selectedUnit.id !== hideAirUnitId;
      this.selectRing.position.set(sx, sy, sz);

      if (selectedUnit.patrolCenter) {
        this.patrolRing.visible = true;
        this.patrolRing.position.set(
          selectedUnit.patrolCenter.x,
          CONFIG.terrain.cityGroundHeight + 18,
          selectedUnit.patrolCenter.z,
        );
      } else {
        this.patrolRing.visible = false;
      }
    } else {
      this.selectRing.visible = false;
      this.patrolRing.visible = false;
    }
  }

  /** Pick a player-owned Rafale or AWACS near screen coordinates (clientX, clientY). */
  pickAirUnit(
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    dom: HTMLElement,
    world: SimWorld,
    alpha: number,
    maxPx = 32,
  ): FriendlyAirUnit | null {
    const rect = dom.getBoundingClientRect();
    let best: FriendlyAirUnit | null = null;
    let bestDistSq = maxPx * maxPx;

    for (const u of world.airUnits) {
      if (u.phase === 'destroyed') continue;
      const x = u.prevPos.x + (u.pos.x - u.prevPos.x) * alpha;
      const y = u.prevPos.y + (u.pos.y - u.prevPos.y) * alpha;
      const z = u.prevPos.z + (u.pos.z - u.prevPos.z) * alpha;
      this.proj.set(x, y, z).project(camera);
      if (this.proj.z > 1) continue;
      const sx = rect.left + (this.proj.x * 0.5 + 0.5) * rect.width;
      const sy = rect.top + (-this.proj.y * 0.5 + 0.5) * rect.height;
      const dSq = (sx - clientX) ** 2 + (sy - clientY) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = u;
      }
    }
    return best;
  }

  dispose(): void {
    this.patrolRing.geometry.dispose();
    (this.patrolRing.material as THREE.Material).dispose();
    this.selectRing.geometry.dispose();
    (this.selectRing.material as THREE.Material).dispose();
    for (const s of this.awacsSlots) {
      s.rangeRing.geometry.dispose();
      (s.rangeRing.material as THREE.Material).dispose();
    }
  }
}
