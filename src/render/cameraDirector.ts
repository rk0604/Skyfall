import * as THREE from 'three';
import { CONFIG } from '../config';
import { isAirUnitAirborne, type FriendlyAirUnit } from '../sim/airforce';
import type { SimWorld } from '../sim/world';

export type CameraMode = 'tactical' | 'chase' | 'cockpit' | 'killcam';

/**
 * 9E Single-Pass Cinematic Camera Director:
 * Layers smoothly over the main PerspectiveCamera (ZERO extra render passes,
 * ZERO per-frame allocations, ZERO FPS drag).
 * - Tactical: normal CameraRig orbit/pan.
 * - Chase (`[F]` or `[V]`): smooth 3rd-person wingman chase behind a selected Rafale/AWACS.
 * - Cockpit (`[V]`): first-person cockpit POV looking forward over a Rafale's nose.
 * - Auto Kill-Cam (`[K]`): briefly frames dramatic missile intercepts with subtle slow-mo,
 *   then returns cleanly to tactical view.
 */
export class CameraDirector {
  mode: CameraMode = 'tactical';
  autoKillCam = false;
  followAirUnitId: number | null = null;

  private killCamTimer = 0;
  private killCamCooldown = 0;
  private killCamPos = new THREE.Vector3();
  private killCamLook = new THREE.Vector3();

  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredLook = new THREE.Vector3();
  private readonly currentPos = new THREE.Vector3();
  private readonly currentLook = new THREE.Vector3();
  private initialized = false;

  resetToTactical(): void {
    this.mode = 'tactical';
    this.killCamTimer = 0;
    this.initialized = false;
  }

  /** Cycle POV on the selected air unit: tactical -> chase -> cockpit (Rafale) -> tactical. */
  cycleJetPov(unit: FriendlyAirUnit | null): CameraMode {
    if (!unit || unit.phase === 'destroyed') {
      this.resetToTactical();
      return this.mode;
    }
    this.followAirUnitId = unit.id;
    if (this.mode === 'tactical' || this.mode === 'killcam') {
      this.mode = 'chase';
      this.initialized = false;
    } else if (this.mode === 'chase' && unit.kind === 'rafale') {
      this.mode = 'cockpit';
      this.initialized = false;
    } else {
      this.resetToTactical();
    }
    return this.mode;
  }

  followUnit(unit: FriendlyAirUnit | null): CameraMode {
    if (!unit || unit.phase === 'destroyed') {
      this.resetToTactical();
      return this.mode;
    }
    if (this.mode === 'chase' && this.followAirUnitId === unit.id) {
      this.resetToTactical();
    } else {
      this.followAirUnitId = unit.id;
      this.mode = 'chase';
      this.initialized = false;
    }
    return this.mode;
  }

  /** Returns slow-mo multiplier requested by active kill-cam (1.0 when inactive). */
  getTimeScale(): number {
    return this.mode === 'killcam' ? CONFIG.cameraDirector.killCamSlowMoScale : 1.0;
  }

  /** Returns air unit ID to hide during first-person cockpit POV so canopy doesn't clip lens. */
  getHiddenAirUnitId(): number | null {
    return this.mode === 'cockpit' ? this.followAirUnitId : null;
  }

  /**
   * Update director and, when in chase/cockpit/killcam mode, smoothly override `camera`.
   * Returns true if the director drove the camera this frame.
   */
  update(camera: THREE.PerspectiveCamera, world: SimWorld, alpha: number, dtReal: number): boolean {
    const C = CONFIG.cameraDirector;
    if (this.killCamCooldown > 0) this.killCamCooldown = Math.max(0, this.killCamCooldown - dtReal);

    // 1. Check Auto Kill-Cam trigger when in tactical mode during a wave.
    if (
      this.autoKillCam &&
      this.mode === 'tactical' &&
      world.phase === 'wave' &&
      !world.paused &&
      this.killCamCooldown <= 0
    ) {
      const trigSq = C.killCamTriggerDist * C.killCamTriggerDist;
      for (let i = 0; i < world.interceptors.length; i++) {
        const ic = world.interceptors[i];
        if (ic.status !== 'flying' || ic.missedTarget) continue;
        const tgt = world.missiles.find(
          (m) => m.id === ic.targetMissileId && m.status === 'flying' && m.tracked,
        );
        if (!tgt) continue;
        const dx = ic.pos.x - tgt.pos.x;
        const dy = ic.pos.y - tgt.pos.y;
        const dz = ic.pos.z - tgt.pos.z;
        if (dx * dx + dy * dy + dz * dz <= trigSq) {
          this.mode = 'killcam';
          this.killCamTimer = C.killCamDurationSec;
          this.killCamCooldown = C.killCamCooldownSec;
          const mx = (ic.pos.x + tgt.pos.x) * 0.5;
          const my = (ic.pos.y + tgt.pos.y) * 0.5;
          const mz = (ic.pos.z + tgt.pos.z) * 0.5;
          this.killCamLook.set(mx, my, mz);
          this.killCamPos.set(mx + 135, my + 58, mz + 135);
          this.currentPos.copy(camera.position);
          this.currentLook.copy(this.killCamLook);
          this.initialized = true;
          break;
        }
      }
    }

    if (this.mode === 'tactical') return false;

    if (this.mode === 'killcam') {
      this.killCamTimer -= dtReal;
      if (this.killCamTimer <= 0 || world.phase !== 'wave') {
        this.resetToTactical();
        return false;
      }
      const k = 1 - Math.exp(-C.smoothLambda * dtReal);
      this.currentPos.lerp(this.killCamPos, k);
      this.currentLook.lerp(this.killCamLook, k);
      camera.position.copy(this.currentPos);
      camera.lookAt(this.currentLook);
      return true;
    }

    // 2. Chase or Cockpit POV on selected FriendlyAirUnit
    const unit = world.airUnits.find(
      (u) => u.id === this.followAirUnitId && u.phase !== 'destroyed',
    );
    if (!unit) {
      this.resetToTactical();
      return false;
    }

    const ux = unit.prevPos.x + (unit.pos.x - unit.prevPos.x) * alpha;
    const uy = unit.prevPos.y + (unit.pos.y - unit.prevPos.y) * alpha;
    const uz = unit.prevPos.z + (unit.pos.z - unit.prevPos.z) * alpha;

    if (this.mode === 'cockpit' && unit.kind === 'rafale' && isAirUnitAirborne(unit)) {
      this.desiredPos.set(
        ux + unit.dir.x * C.cockpitForwardOffset,
        uy + unit.dir.y * C.cockpitForwardOffset + C.cockpitUpOffset,
        uz + unit.dir.z * C.cockpitForwardOffset,
      );
      this.desiredLook.set(
        ux + unit.dir.x * 260,
        uy + unit.dir.y * 260,
        uz + unit.dir.z * 260,
      );
    } else {
      // Smooth wingman chase view (works whether airborne or rolling on the runway!)
      const back = unit.kind === 'awacs' ? C.chaseBackDist * 1.45 : C.chaseBackDist;
      const up = unit.kind === 'awacs' ? C.chaseUpDist * 1.35 : C.chaseUpDist;
      this.desiredPos.set(
        ux - unit.dir.x * back,
        uy + up,
        uz - unit.dir.z * back,
      );
      this.desiredLook.set(
        ux + unit.dir.x * 42,
        uy + unit.dir.y * 12,
        uz + unit.dir.z * 42,
      );
    }

    if (!this.initialized) {
      this.currentPos.copy(this.desiredPos);
      this.currentLook.copy(this.desiredLook);
      this.initialized = true;
    } else {
      const k = 1 - Math.exp(-C.smoothLambda * dtReal);
      this.currentPos.lerp(this.desiredPos, k);
      this.currentLook.lerp(this.desiredLook, k);
    }

    camera.position.copy(this.currentPos);
    camera.lookAt(this.currentLook);
    return true;
  }
}
