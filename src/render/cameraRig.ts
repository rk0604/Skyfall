import * as THREE from 'three';
import { CONFIG } from '../config';

const C = CONFIG.camera;
const DEG = Math.PI / 180;

export interface CameraRigOptions {
  /** Size of the map, used to keep the camera target in bounds. */
  bounds: { width: number; depth: number };
  /** Called for a left click/tap that didn't turn into a drag. */
  onClick?: (clientX: number, clientY: number) => void;
  /** Called whenever the pointer moves while not dragging the camera. */
  onHover?: (clientX: number, clientY: number) => void;
}

/**
 * Angled top-down orbit camera, designed to work well on trackpads.
 * - Left drag (one-finger trackpad drag): grab and pan the map
 * - Left click without dragging: gameplay click (onClick)
 * - Two-finger scroll up/down or mouse wheel: zoom towards the cursor
 * - Pinch: zoom towards the cursor
 * - Two-finger scroll left/right: rotate
 * - Right / middle drag: rotate and tilt
 * - WASD / arrows: pan, Q/E: rotate, R/F: tilt
 */
export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  private yaw = C.initialYawDeg * DEG;
  private pitch = C.initialPitchDeg * DEG;
  private distance: number = C.initialDistance;
  private goalYaw = this.yaw;
  private goalPitch = this.pitch;
  private goalDistance = this.distance;
  private readonly target = new THREE.Vector3(C.target.x, C.target.y, C.target.z);
  private readonly goalTarget = this.target.clone();
  private shakeMag = 0;
  private shakePhase = 0;

  private mode: 'none' | 'pan' | 'rotate' = 'none';
  private pointerId = -1;
  private downX = 0;
  private downY = 0;
  private lastX = 0;
  private lastY = 0;
  private movedBeyondThreshold = false;
  private readonly keys = new Set<string>();

  private readonly raycaster = new THREE.Raycaster();
  private readonly plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly ndc = new THREE.Vector2();

  constructor(
    private readonly dom: HTMLElement,
    private readonly opts: CameraRigOptions,
  ) {
    this.camera = new THREE.PerspectiveCamera(C.fovDeg, 1, C.near, C.far);
    dom.style.touchAction = 'none';
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    dom.addEventListener('pointerdown', this.onPointerDown);
    dom.addEventListener('pointermove', this.onPointerMove);
    dom.addEventListener('pointerup', this.onPointerUp);
    dom.addEventListener('pointercancel', this.onPointerUp);
    dom.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('keydown', (e) => {
      if (!e.repeat) this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    this.apply();
  }

  resize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  /** Trigger a short decaying camera shake (e.g. on explosion or city impact). */
  addShake(intensity: number): void {
    this.shakeMag = Math.min(14.0, Math.max(this.shakeMag, intensity));
  }

  /** Current camera orbit distance (meters) used for LOD transitions. */
  getDistance(): number {
    return this.distance;
  }

  /** Current camera orbit target on the map. */
  getTarget(): { x: number; z: number } {
    return { x: this.target.x, z: this.target.z };
  }

  /** Instantly pan/jump the camera to focus on world coordinates (wx, wz) (e.g. from minimap click). */
  jumpTo(wx: number, wz: number, smooth = false): void {
    const m = C.panMargin;
    const { width, depth } = this.opts.bounds;
    this.goalTarget.x = clamp(wx, -m, width + m);
    this.goalTarget.z = clamp(wz, -m, depth + m);
    if (!smooth) {
      this.target.x = this.goalTarget.x;
      this.target.z = this.goalTarget.z;
      this.apply();
    }
  }

  private readonly cornerNdc: [number, number][] = [
    [-1, 1],
    [1, 1],
    [1, -1],
    [-1, -1],
  ];
  private readonly tmpCorner = new THREE.Vector3();

  /** Project the 4 screen corners onto the ground plane for drawing the minimap viewport box. */
  getViewportGroundQuad(out: { x: number; z: number }[]): void {
    this.plane.constant = -this.target.y;
    for (let i = 0; i < 4; i++) {
      const [nx, ny] = this.cornerNdc[i];
      this.ndc.set(nx, ny);
      this.raycaster.setFromCamera(this.ndc, this.camera);
      const hit = this.raycaster.ray.intersectPlane(this.plane, this.tmpCorner);
      if (hit) {
        out[i].x = hit.x;
        out[i].z = hit.z;
      } else {
        // Fallback far along ray direction if corner aims above horizon.
        const dir = this.raycaster.ray.direction;
        out[i].x = this.camera.position.x + dir.x * 1600;
        out[i].z = this.camera.position.z + dir.z * 1600;
      }
    }
  }

  /** Set camera pose directly (used by deterministic benchmark camera path). */
  setPose(yawRad: number, pitchRad: number, distance: number, tx: number, tz: number): void {
    this.yaw = this.goalYaw = yawRad;
    this.pitch = this.goalPitch = clamp(pitchRad, C.minPitchDeg * DEG, C.maxPitchDeg * DEG);
    this.distance = this.goalDistance = clamp(distance, C.minDistance, C.maxDistance);
    this.target.set(tx, C.target.y, tz);
    this.goalTarget.copy(this.target);
    this.apply();
  }

  /** Real-time update (independent of simulation time, so it works while paused). */
  update(dtReal: number): void {
    this.handleKeys(dtReal);
    const k = 1 - Math.exp(-C.damping * dtReal);
    this.yaw += (this.goalYaw - this.yaw) * k;
    this.pitch += (this.goalPitch - this.pitch) * k;
    this.distance += (this.goalDistance - this.distance) * k;
    this.target.lerp(this.goalTarget, k);
    if (this.shakeMag > 0.01) {
      this.shakePhase += dtReal * 55;
      this.shakeMag *= Math.exp(-9 * dtReal);
    } else {
      this.shakeMag = 0;
    }
    this.apply();
  }

  private handleKeys(dt: number): void {
    const has = (...codes: string[]) => codes.some((c) => this.keys.has(c));
    if (has('KeyQ')) this.goalYaw -= C.keyRotateSpeedDeg * DEG * dt;
    if (has('KeyE')) this.goalYaw += C.keyRotateSpeedDeg * DEG * dt;
    if (has('KeyR')) this.setPitch(this.goalPitch + C.keyTiltSpeedDeg * DEG * dt);
    if (has('KeyF')) this.setPitch(this.goalPitch - C.keyTiltSpeedDeg * DEG * dt);

    let fwd = 0;
    let right = 0;
    if (has('KeyW', 'ArrowUp')) fwd += 1;
    if (has('KeyS', 'ArrowDown')) fwd -= 1;
    if (has('KeyD', 'ArrowRight')) right += 1;
    if (has('KeyA', 'ArrowLeft')) right -= 1;
    if (fwd !== 0 || right !== 0) {
      const speed = C.keyPanSpeed * this.distance * dt;
      // Camera looks towards -forward; forward on the ground is (-sin yaw, -cos yaw).
      const fx = -Math.sin(this.yaw);
      const fz = -Math.cos(this.yaw);
      this.panBy((fx * fwd - fz * right) * speed, (fz * fwd + fx * right) * speed, true);
    }
  }

  private apply(): void {
    const horiz = this.distance * Math.cos(this.pitch);
    const sx = this.shakeMag > 0 ? Math.sin(this.shakePhase * 1.3) * this.shakeMag : 0;
    const sy = this.shakeMag > 0 ? Math.cos(this.shakePhase * 1.9) * this.shakeMag * 0.6 : 0;
    const sz = this.shakeMag > 0 ? Math.sin(this.shakePhase * 2.3 + 1) * this.shakeMag : 0;
    this.camera.position.set(
      this.target.x + horiz * Math.sin(this.yaw) + sx,
      this.target.y + this.distance * Math.sin(this.pitch) + sy,
      this.target.z + horiz * Math.cos(this.yaw) + sz,
    );
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld();
  }

  private setPitch(p: number): void {
    this.goalPitch = clamp(p, C.minPitchDeg * DEG, C.maxPitchDeg * DEG);
  }

  /** Move the orbit target by (dx, dz), clamped to the map. */
  private panBy(dx: number, dz: number, smooth: boolean): void {
    const m = C.panMargin;
    const { width, depth } = this.opts.bounds;
    this.goalTarget.x = clamp(this.goalTarget.x + dx, -m, width + m);
    this.goalTarget.z = clamp(this.goalTarget.z + dz, -m, depth + m);
    if (!smooth) {
      this.target.x = this.goalTarget.x;
      this.target.z = this.goalTarget.z;
      this.apply();
    }
  }

  /** Point on the horizontal plane through the orbit target under a screen position. */
  private groundPoint(clientX: number, clientY: number, out: THREE.Vector3): boolean {
    const rect = this.dom.getBoundingClientRect();
    this.ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    this.plane.constant = -this.target.y;
    return this.raycaster.ray.intersectPlane(this.plane, out) !== null;
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (this.mode !== 'none') return;
    if (e.button === 0) this.mode = 'pan';
    else if (e.button === 1 || e.button === 2) this.mode = 'rotate';
    else return;
    this.pointerId = e.pointerId;
    this.dom.setPointerCapture(e.pointerId);
    this.downX = this.lastX = e.clientX;
    this.downY = this.lastY = e.clientY;
    this.movedBeyondThreshold = false;
    // Snap smoothing so grab-panning tracks the cursor exactly.
    this.target.copy(this.goalTarget);
    this.apply();
  };

  private readonly prevPt = new THREE.Vector3();
  private readonly curPt = new THREE.Vector3();

  private onPointerMove = (e: PointerEvent): void => {
    if (this.mode === 'none') {
      this.opts.onHover?.(e.clientX, e.clientY);
      return;
    }
    if (e.pointerId !== this.pointerId) return;
    if (!this.movedBeyondThreshold) {
      if (Math.hypot(e.clientX - this.downX, e.clientY - this.downY) < C.clickDragThreshold) return;
      this.movedBeyondThreshold = true;
      this.dom.style.cursor = 'grabbing';
    }
    if (this.mode === 'pan') {
      // Keep the ground point under the cursor fixed ("grab the map").
      if (this.groundPoint(this.lastX, this.lastY, this.prevPt) && this.groundPoint(e.clientX, e.clientY, this.curPt)) {
        this.panBy(this.prevPt.x - this.curPt.x, this.prevPt.z - this.curPt.z, false);
      }
    } else {
      this.goalYaw -= (e.clientX - this.lastX) * C.dragRotateSpeed;
      this.setPitch(this.goalPitch + (e.clientY - this.lastY) * C.dragRotateSpeed);
    }
    this.lastX = e.clientX;
    this.lastY = e.clientY;
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (e.pointerId !== this.pointerId) return;
    const wasClick = this.mode === 'pan' && !this.movedBeyondThreshold && e.type === 'pointerup';
    this.mode = 'none';
    this.pointerId = -1;
    this.dom.style.cursor = '';
    if (this.dom.hasPointerCapture(e.pointerId)) this.dom.releasePointerCapture(e.pointerId);
    if (wasClick) this.opts.onClick?.(e.clientX, e.clientY);
  };

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const dy = e.deltaY * unit;
    const dx = e.deltaX * unit;
    if (e.ctrlKey) {
      // Trackpad pinch arrives as ctrl+wheel.
      this.zoomAt(Math.exp(dy * C.pinchZoomSpeed), e.clientX, e.clientY);
      return;
    }
    if (dy !== 0) this.zoomAt(Math.exp(dy * C.wheelZoomSpeed), e.clientX, e.clientY);
    if (dx !== 0) this.goalYaw += dx * C.wheelRotateSpeed;
  };

  private readonly zoomPt = new THREE.Vector3();

  /** Zoom by `factor` (>1 = out), keeping the point under the cursor roughly fixed. */
  private zoomAt(factor: number, clientX: number, clientY: number): void {
    const next = clamp(this.goalDistance * factor, C.minDistance, C.maxDistance);
    const ratio = next / this.goalDistance;
    if (ratio < 1 && this.groundPoint(clientX, clientY, this.zoomPt)) {
      // Pull the target towards the cursor when zooming in.
      const pull = 1 - ratio;
      this.panBy((this.zoomPt.x - this.goalTarget.x) * pull, (this.zoomPt.z - this.goalTarget.z) * pull, true);
    }
    this.goalDistance = next;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
