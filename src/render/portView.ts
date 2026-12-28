import * as THREE from 'three';
import { CONFIG } from '../config';
import type { PortState } from '../sim/port';

/**
 * 9C Coastal Port Renderer:
 * Renders concrete quay, 3 piers, container yard, 3 animated gantry cranes,
 * and active cargo ships with unloading container stacks in only 2 instanced
 * draw calls (1 static dock/yard mesh + 1 dynamic cranes/ships mesh), zero
 * per-frame allocations!
 */
export class PortView {
  readonly group = new THREE.Group();
  private readonly unitBox: THREE.BoxGeometry;
  private readonly mat: THREE.MeshLambertMaterial;
  private readonly staticMesh: THREE.InstancedMesh;
  private readonly dynamicMesh: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private readonly col = new THREE.Color();

  constructor() {
    this.group.name = 'coastal-port';
    this.unitBox = new THREE.BoxGeometry(1, 1, 1);
    this.mat = new THREE.MeshLambertMaterial({ color: 0xffffff });

    this.staticMesh = new THREE.InstancedMesh(this.unitBox, this.mat, 140);
    this.dynamicMesh = new THREE.InstancedMesh(this.unitBox, this.mat, 180);

    for (const m of [this.staticMesh, this.dynamicMesh]) {
      m.frustumCulled = false;
      m.castShadow = false;
      m.receiveShadow = false;
      this.group.add(m);
    }

    this.buildStaticDocks();
  }

  private pushBox(
    mesh: THREE.InstancedMesh,
    idx: number,
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    hex: number,
    rotY = 0,
  ): number {
    this.dummy.position.set(x, y, z);
    this.dummy.rotation.set(0, rotY, 0);
    this.dummy.scale.set(sx, sy, sz);
    this.dummy.updateMatrix();
    mesh.setMatrixAt(idx, this.dummy.matrix);
    this.col.setHex(hex);
    mesh.setColorAt(idx, this.col);
    return idx + 1;
  }

  private buildStaticDocks(): void {
    const P = CONFIG.port;
    const qx = P.quayX;
    const pz = P.z;
    const gy = P.groundY;
    let idx = 0;

    // Main concrete quay wall & cargo apron
    idx = this.pushBox(
      this.staticMesh,
      idx,
      qx - P.apronWidth * 0.45,
      gy + 0.5,
      pz,
      P.apronWidth + 14,
      2.4,
      P.quayHalfD * 2,
      0x64748b,
    );
    // Quay edge yellow safety curb
    idx = this.pushBox(
      this.staticMesh,
      idx,
      qx + 12,
      gy + 1.4,
      pz,
      3.5,
      1.2,
      P.quayHalfD * 2,
      0xeab308,
    );
    // Crane rail tracks along quay
    idx = this.pushBox(this.staticMesh, idx, qx + 2, gy + 1.75, pz, 1.4, 0.5, P.quayHalfD * 1.9, 0x334155);
    idx = this.pushBox(this.staticMesh, idx, qx + 18, gy + 1.75, pz, 1.4, 0.5, P.quayHalfD * 1.9, 0x334155);

    // 3 concrete finger piers & bollards projecting into the harbour
    for (let i = 0; i < P.berthsZ.length; i++) {
      const bz = P.berthsZ[i];
      // Timber/concrete fender apron right at water edge
      idx = this.pushBox(this.staticMesh, idx, qx + 24, gy - 1.2, bz, 18, 4.4, 72, 0x475569);
      // Mooring bollards
      idx = this.pushBox(this.staticMesh, idx, qx + 30, gy + 1.6, bz - 28, 3, 2.2, 3, 0xfacc15);
      idx = this.pushBox(this.staticMesh, idx, qx + 30, gy + 1.6, bz + 28, 3, 2.2, 3, 0xfacc15);
    }

    // Port customs/warehouse sheds on the inland side of the apron
    idx = this.pushBox(this.staticMesh, idx, qx - 66, gy + 8, pz - 84, 34, 14, 56, 0x475569);
    idx = this.pushBox(this.staticMesh, idx, qx - 66, gy + 15.5, pz - 84, 36, 1.6, 58, 0x94a3b8);
    idx = this.pushBox(this.staticMesh, idx, qx - 66, gy + 8, pz + 84, 34, 14, 56, 0x475569);
    idx = this.pushBox(this.staticMesh, idx, qx - 66, gy + 15.5, pz + 84, 36, 1.6, 58, 0x94a3b8);

    // Stacked shipping containers in the central yard
    const containerColors = [0xdc2626, 0x2563eb, 0xd97706, 0x16a34a, 0x0891b2];
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 3; col++) {
        const cx = qx - 42 - col * 14;
        const cz = pz - 32 + row * 21;
        const stack = ((row + col) % 2) + 1;
        for (let s = 0; s < stack; s++) {
          const hex = containerColors[(row * 3 + col + s) % containerColors.length];
          idx = this.pushBox(this.staticMesh, idx, cx, gy + 3.2 + s * 4.4, cz, 11, 4.2, 17, hex);
        }
      }
    }

    this.staticMesh.count = idx;
    this.staticMesh.instanceMatrix.needsUpdate = true;
    if (this.staticMesh.instanceColor) this.staticMesh.instanceColor.needsUpdate = true;
  }

  sync(port: PortState, alpha: number): void {
    const gy = port.groundY;
    let idx = 0;

    // 1. Gantry cranes (3 berths)
    for (let i = 0; i < port.cranes.length; i++) {
      const c = port.cranes[i];
      const cx = c.pos.x;
      const cz = c.pos.z;

      if (c.destroyed) {
        // Collapsed charred crane wreckage
        idx = this.pushBox(this.dynamicMesh, idx, cx + 2, gy + 3.2, cz, 24, 5, 18, 0x27272a, 0.25);
        idx = this.pushBox(this.dynamicMesh, idx, cx + 14, gy + 2.2, cz + 4, 28, 3.5, 6, 0x3f3f46, -0.35);
        continue;
      }

      const craneHex = c.hp < c.maxHp ? 0xf97316 : 0xfacc15; // amber-orange when damaged
      const legHex = 0x334155;
      // 4 vertical portal legs
      idx = this.pushBox(this.dynamicMesh, idx, cx - 7, gy + 15, cz - 10, 3.2, 28, 3.2, legHex);
      idx = this.pushBox(this.dynamicMesh, idx, cx + 7, gy + 15, cz - 10, 3.2, 28, 3.2, legHex);
      idx = this.pushBox(this.dynamicMesh, idx, cx - 7, gy + 15, cz + 10, 3.2, 28, 3.2, legHex);
      idx = this.pushBox(this.dynamicMesh, idx, cx + 7, gy + 15, cz + 10, 3.2, 28, 3.2, legHex);
      // Crossbeam & machinery house
      idx = this.pushBox(this.dynamicMesh, idx, cx, gy + 28, cz, 18, 4.5, 24, craneHex);
      idx = this.pushBox(this.dynamicMesh, idx, cx - 4, gy + 32, cz, 12, 5, 10, 0x1e293b);
      // Long horizontal cantilevered boom extending out over the docked ship
      idx = this.pushBox(this.dynamicMesh, idx, cx + 20, gy + 31, cz, 62, 3.5, 5.5, craneHex);
      // A-frame apex
      idx = this.pushBox(this.dynamicMesh, idx, cx, gy + 39, cz, 5, 12, 16, craneHex);

      // Moving trolley + spreader hook + container being lifted!
      const trolleyX = cx + 16 + Math.sin(c.trolleyPhase) * 20;
      const hookDrop = c.activeShipId !== null ? 7 + (Math.cos(c.trolleyPhase * 2) * 0.5 + 0.5) * 11 : 4;
      idx = this.pushBox(this.dynamicMesh, idx, trolleyX, gy + 28.5, cz, 6, 3.2, 6, 0xef4444);
      idx = this.pushBox(this.dynamicMesh, idx, trolleyX, gy + 28.5 - hookDrop * 0.5, cz, 1.4, hookDrop, 1.4, 0x94a3b8);
      if (c.activeShipId !== null) {
        idx = this.pushBox(this.dynamicMesh, idx, trolleyX, gy + 26.5 - hookDrop, cz, 7, 3.6, 13, 0x2563eb);
      }
    }

    // 2. Active Cargo Ships
    const containerPalette = [0xdc2626, 0x2563eb, 0xf59e0b, 0x10b981, 0x0284c7, 0xe11d48];
    for (let i = 0; i < port.ships.length; i++) {
      const s = port.ships[i];
      if (s.phase === 'departed' || s.phase === 'destroyed') continue;

      const x = s.prevPos.x + (s.pos.x - s.prevPos.x) * alpha;
      const y = s.pos.y;
      const z = s.prevPos.z + (s.pos.z - s.prevPos.z) * alpha;
      const yaw = Math.atan2(s.dir.x, s.dir.z);
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);

      const hullHex = s.hp < s.maxHp ? 0x7f1d1d : 0x991b1b;
      // Lower hull & deck
      idx = this.pushBox(this.dynamicMesh, idx, x, y + 4.5, z, 22, 9, 76, hullHex, yaw);
      idx = this.pushBox(this.dynamicMesh, idx, x, y + 9.8, z, 23, 2, 74, 0x334155, yaw);

      // Aft superstructure & bridge tower
      const aftLocalZ = -26;
      const bx = x + sinY * aftLocalZ;
      const bz = z + cosY * aftLocalZ;
      idx = this.pushBox(this.dynamicMesh, idx, bx, y + 17, bz, 18, 13, 14, 0xf8fafc, yaw);
      idx = this.pushBox(this.dynamicMesh, idx, bx, y + 23.5, bz, 22, 3.2, 8, 0x0f172a, yaw);

      // Cargo container stacks on deck (visibly disappear as ship unloads!)
      const remainingContainers = Math.max(
        0,
        Math.ceil(s.initialContainers * (1 - s.unloadProgress)),
      );
      for (let cIdx = 0; cIdx < remainingContainers; cIdx++) {
        const localZ = -6 + (cIdx % 3) * 16;
        const localX = cIdx < 3 ? -5 : 5;
        const cx = x + cosY * localX + sinY * localZ;
        const cz = z - sinY * localX + cosY * localZ;
        idx = this.pushBox(
          this.dynamicMesh,
          idx,
          cx,
          y + 13.4,
          cz,
          8.5,
          5.2,
          13.5,
          containerPalette[cIdx % containerPalette.length],
          yaw,
        );
      }

      // Unload progress bar floating cleanly above docked ship (or red bar if crane stalled)
      if (s.phase === 'docked') {
        const barW = 36;
        idx = this.pushBox(this.dynamicMesh, idx, x, y + 32, z, barW + 2, 2.6, 2.6, 0x0f172a, 0);
        const fillW = Math.max(1.5, barW * (s.stalledNoCrane ? 1 : s.unloadProgress));
        const fillHex = s.stalledNoCrane ? 0xef4444 : 0x4ade80;
        idx = this.pushBox(
          this.dynamicMesh,
          idx,
          x - (barW - fillW) * 0.5,
          y + 32,
          z + 0.5,
          fillW,
          2.0,
          2.2,
          fillHex,
          0,
        );
      }
    }

    this.dynamicMesh.count = idx;
    this.dynamicMesh.instanceMatrix.needsUpdate = true;
    if (this.dynamicMesh.instanceColor) this.dynamicMesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.unitBox.dispose();
    this.mat.dispose();
  }
}
