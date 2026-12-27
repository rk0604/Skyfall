import * as THREE from 'three';
import { CONFIG } from '../config';

const C = CONFIG.camera;
const DEG = Math.PI / 180;

/**
 * Angled top-down orbit camera.
 * - Right or middle mouse drag: rotate (yaw) and tilt (pitch)
 * - Mouse wheel: zoom
 * - Q / E: rotate
 * Left mouse is left free for gameplay clicks.
 */
export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  private yaw = C.initialYawDeg * DEG;
  private pitch = C.initialPitchDeg * DEG;
  private distance: number = C.initialDistance;
  private targetYaw = this.yaw;
  private targetPitch = this.pitch;
  private targetDistance = this.distance;
  private readonly target = new THREE.Vector3(C.target.x, C.target.y, C.target.z);
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private readonly keys = new Set<string>();

  constructor(dom: HTMLElement) {
    this.camera = new THREE.PerspectiveCamera(C.fovDeg, 1, 0.5, 500);
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    dom.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    dom.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('keydown', (e) => this.keys.add(e.code));
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    this.apply();
  }

  resize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  /** Real-time update (not tied to simulation time, so it works while paused). */
  update(dtReal: number): void {
    const keyRot = C.keyRotateSpeedDeg * DEG * dtReal;
    if (this.keys.has('KeyQ')) this.targetYaw -= keyRot;
    if (this.keys.has('KeyE')) this.targetYaw += keyRot;

    const k = 1 - Math.exp(-C.damping * dtReal);
    this.yaw += (this.targetYaw - this.yaw) * k;
    this.pitch += (this.targetPitch - this.pitch) * k;
    this.distance += (this.targetDistance - this.distance) * k;
    this.apply();
  }

  private apply(): void {
    const horiz = this.distance * Math.cos(this.pitch);
    this.camera.position.set(
      this.target.x + horiz * Math.sin(this.yaw),
      this.target.y + this.distance * Math.sin(this.pitch),
      this.target.z + horiz * Math.cos(this.yaw),
    );
    this.camera.lookAt(this.target);
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 1 && e.button !== 2) return;
    this.dragging = true;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.dragging) return;
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.targetYaw -= dx * C.dragRotateSpeed;
    this.targetPitch = clamp(this.targetPitch + dy * C.dragRotateSpeed, C.minPitchDeg * DEG, C.maxPitchDeg * DEG);
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (e.button === 1 || e.button === 2) this.dragging = false;
  };

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const factor = e.deltaY > 0 ? C.zoomStep : 1 / C.zoomStep;
    this.targetDistance = clamp(this.targetDistance * factor, C.minDistance, C.maxDistance);
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
