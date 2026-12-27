import * as THREE from 'three';
import { CONFIG } from '../config';
import { getNodeById, type RoadEvaluation } from '../sim/roads';
import { heightAt, type Terrain } from '../sim/terrain';
import type { SimWorld } from '../sim/world';
import { VoxelBuilder } from './voxelModels';

const MAX_ROAD_PIECES = 2600;
const MAX_PREVIEW_PIECES = 120;
const MAX_TRUCKS = 24;

const COL_ASPHALT = new THREE.Color(0x334155);
const COL_STRIPE = new THREE.Color(0xfacc15);
const COL_HUB = new THREE.Color(0x475569);
const COL_BRIDGE_DECK = new THREE.Color(0x64748b);
const COL_BRIDGE_RAIL = new THREE.Color(0xf59e0b);
const COL_BRIDGE_PIER = new THREE.Color(0x475569);
const COL_RUBBLE = new THREE.Color(0x1f2937);
const COL_RUBBLE_WARN = new THREE.Color(0xef4444);

const COL_PREVIEW_ROAD = new THREE.Color(0x4ade80);
const COL_PREVIEW_BRIDGE = new THREE.Color(0xfbbf24);
const COL_PREVIEW_BAD = new THREE.Color(0xf87171);

function buildDepotGeometry(): THREE.BufferGeometry {
  const b = new VoxelBuilder();
  // Concrete logistics apron
  b.box(0, 0.25, 0, 7.6, 0.5, 6.2, 0x64748b);
  // Main armored supply warehouse
  b.box(-1.1, 1.5, -0.4, 4.4, 2.0, 3.6, 0x4b5d47);
  b.box(-1.1, 2.65, -0.4, 4.7, 0.35, 3.9, 0x334155);
  // Loading bay door & yellow hazard trim
  b.box(-1.1, 1.25, 1.45, 2.4, 1.4, 0.14, 0x1e293b);
  b.box(-1.1, 2.1, 1.48, 2.8, 0.22, 0.16, 0xfacc15);
  // Stacked missile supply canisters / crates on east yard
  b.box(2.1, 0.9, -0.9, 1.4, 0.8, 1.6, 0x6b705c);
  b.box(2.1, 1.6, -0.9, 1.1, 0.65, 1.3, 0xd97706);
  b.box(2.1, 0.9, 1.1, 1.4, 0.8, 1.4, 0x556b2f);
  // Roof dispatch beacon
  b.box(-2.4, 3.2, -1.2, 0.45, 0.9, 0.45, 0x94a3b8);
  b.box(-2.4, 3.85, -1.2, 0.6, 0.45, 0.6, 0xf59e0b);
  return b.build();
}

function buildSupplyTruckGeometry(): THREE.BufferGeometry {
  const b = new VoxelBuilder();
  // Oriented with front facing +Z for lookAt compatibility.
  // Chassis & 6 wheels
  b.box(0, 0.6, 0, 1.55, 0.36, 3.5, 0x3b4d38);
  for (const wz of [-1.15, 0.15, 1.15]) {
    b.box(-0.82, 0.36, wz, 0.26, 0.72, 0.72, 0x1f2429);
    b.box(0.82, 0.36, wz, 0.26, 0.72, 0.72, 0x1f2429);
  }
  // Forward armored cab (+Z)
  b.box(0, 1.15, 1.22, 1.52, 0.85, 0.96, 0x4b5d47);
  b.box(0, 1.28, 1.72, 1.24, 0.34, 0.08, 0x93c5fd);
  // Canvas ammo cargo bed (-Z) with bright amber logistics stripe on roof
  b.box(0, 1.32, -0.48, 1.62, 1.12, 2.25, 0x6b705c);
  b.box(0, 1.92, -0.48, 1.32, 0.16, 1.9, 0xf59e0b);
  return b.build();
}

/**
 * Renders the City Supply Depot, all instanced roads & bridges (intact and
 * destroyed rubble), pooled instanced resupply trucks, and live road placement
 * previews in only 4 draw calls total!
 */
export class RoadView {
  readonly group = new THREE.Group();
  private readonly depotMesh: THREE.Mesh;
  private readonly roadMesh: THREE.InstancedMesh;
  private readonly previewMesh: THREE.InstancedMesh;
  private readonly anchorRing: THREE.Line;
  private readonly truckMesh: THREE.InstancedMesh;

  private readonly dummy = new THREE.Object3D();
  private readonly lookVec = new THREE.Vector3();
  private readonly upVec = new THREE.Vector3(0, 1, 0);
  private readonly lookMat = new THREE.Matrix4();
  private lastBuiltVersion = -1;
  private lastTerrainSeed = -1;

  constructor(terrain: Terrain) {
    this.group.name = 'roads-and-resupply';

    // 1. Supply Depot near the city (1 draw call)
    const depotGeom = buildDepotGeometry();
    const voxelMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.depotMesh = new THREE.Mesh(depotGeom, voxelMat);
    this.depotMesh.scale.setScalar(CONFIG.depot.modelScale);
    this.depotMesh.castShadow = false;
    this.depotMesh.receiveShadow = false;
    this.positionDepot(terrain);

    // 2. Instanced roads, stripes, junctions, bridges, piers & blown-bridge rubble (1 draw call)
    const unitBox = new THREE.BoxGeometry(1, 1, 1);
    const roadMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.roadMesh = new THREE.InstancedMesh(unitBox, roadMat, MAX_ROAD_PIECES);
    this.roadMesh.frustumCulled = false;
    this.roadMesh.castShadow = false;
    this.roadMesh.receiveShadow = false;
    this.roadMesh.count = 0;

    // 3. Live placement preview bar (1 draw call, hidden unless placing roads)
    const previewMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.previewMesh = new THREE.InstancedMesh(unitBox, previewMat, MAX_PREVIEW_PIECES);
    this.previewMesh.frustumCulled = false;
    this.previewMesh.renderOrder = 10;
    this.previewMesh.count = 0;
    this.previewMesh.visible = false;

    // Anchor node ring showing current road chain start point
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 32; i++) {
      const a = (i / 32) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(a) * 10, 0.9, Math.sin(a) * 10));
    }
    this.anchorRing = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color: 0xfacc15 }),
    );
    this.anchorRing.visible = false;

    // 4. Instanced resupply trucks (1 draw call total for all active trucks)
    const truckGeom = buildSupplyTruckGeometry();
    this.truckMesh = new THREE.InstancedMesh(truckGeom, voxelMat, MAX_TRUCKS);
    this.truckMesh.frustumCulled = false;
    this.truckMesh.castShadow = false;
    this.truckMesh.receiveShadow = false;
    this.truckMesh.count = 0;
    this.truckMesh.visible = false;

    this.group.add(
      this.depotMesh,
      this.roadMesh,
      this.previewMesh,
      this.anchorRing,
      this.truckMesh,
    );
  }

  positionDepot(terrain: Terrain): void {
    const dx = CONFIG.depot.x;
    const dz = CONFIG.depot.z;
    this.depotMesh.position.set(dx, heightAt(terrain, dx, dz), dz);
    this.lastTerrainSeed = terrain.seed;
    this.lastBuiltVersion = -1;
  }

  /** Show or hide the live road/bridge placement preview between anchor and hovered point. */
  setPreview(
    visible: boolean,
    terrain: Terrain,
    anchor?: { x: number; y: number; z: number } | null,
    target?: { x: number; y: number; z: number } | null,
    evaluation?: RoadEvaluation | null,
    canAfford = true,
  ): void {
    if (!visible) {
      this.anchorRing.visible = false;
      this.previewMesh.visible = false;
      this.previewMesh.count = 0;
      return;
    }

    if (anchor) {
      this.anchorRing.position.set(anchor.x, anchor.y, anchor.z);
      this.anchorRing.visible = true;
    } else if (target) {
      this.anchorRing.position.set(target.x, target.y, target.z);
      this.anchorRing.visible = true;
    } else {
      this.anchorRing.visible = false;
    }

    if (!anchor || !target) {
      this.previewMesh.visible = false;
      this.previewMesh.count = 0;
      return;
    }

    let idx = 0;
    const pushTile = (
      x: number,
      y: number,
      z: number,
      w: number,
      h: number,
      len: number,
      yaw: number,
      col: THREE.Color,
    ) => {
      if (idx >= MAX_PREVIEW_PIECES) return;
      this.dummy.position.set(x, y, z);
      this.dummy.rotation.set(0, yaw, 0);
      this.dummy.scale.set(w, h, len);
      this.dummy.updateMatrix();
      this.previewMesh.setMatrixAt(idx, this.dummy.matrix);
      this.previewMesh.setColorAt(idx, col);
      idx++;
    };

    if (evaluation && evaluation.ok && evaluation.spans.length > 0) {
      const roadCol = canAfford ? COL_PREVIEW_ROAD : COL_PREVIEW_BAD;
      const bridgeCol = canAfford ? COL_PREVIEW_BRIDGE : COL_PREVIEW_BAD;
      for (const sp of evaluation.spans) {
        const dx = sp.bx - sp.ax;
        const dz = sp.bz - sp.az;
        const yaw = Math.atan2(dx, dz);
        if (sp.isBridge) {
          pushTile(
            (sp.ax + sp.bx) * 0.5,
            sp.ay + 0.8,
            (sp.az + sp.bz) * 0.5,
            CONFIG.roads.bridgeWidth,
            0.9,
            sp.length,
            yaw,
            bridgeCol,
          );
        } else {
          const steps = Math.max(1, Math.min(28, Math.ceil(sp.length / 12)));
          const segL = sp.length / steps;
          for (let i = 0; i < steps; i++) {
            const t = (i + 0.5) / steps;
            const px = sp.ax + dx * t;
            const pz = sp.az + dz * t;
            const py = heightAt(terrain, px, pz) + 0.65;
            pushTile(px, py, pz, CONFIG.roads.roadWidth, 0.55, segL + 0.6, yaw, roadCol);
          }
        }
      }
    } else {
      // Rejected segment preview in red so the player sees immediately why it was blocked.
      const dx = target.x - anchor.x;
      const dz = target.z - anchor.z;
      const dist = Math.hypot(dx, dz);
      if (dist >= 4) {
        const yaw = Math.atan2(dx, dz);
        const steps = Math.max(1, Math.min(28, Math.ceil(dist / 14)));
        const segL = dist / steps;
        for (let i = 0; i < steps; i++) {
          const t = (i + 0.5) / steps;
          const px = anchor.x + dx * t;
          const pz = anchor.z + dz * t;
          const py = Math.max(heightAt(terrain, px, pz), CONFIG.terrain.riverWaterY) + 0.9;
          pushTile(px, py, pz, CONFIG.roads.roadWidth, 0.6, segL + 0.5, yaw, COL_PREVIEW_BAD);
        }
      }
    }

    this.previewMesh.count = idx;
    this.previewMesh.visible = idx > 0;
    if (idx > 0) {
      this.previewMesh.instanceMatrix.needsUpdate = true;
      if (this.previewMesh.instanceColor) this.previewMesh.instanceColor.needsUpdate = true;
    }
  }

  /** Sync road network geometry (only when graph version changes) and active truck transforms. */
  sync(world: SimWorld, alpha: number): void {
    if (world.terrain.seed !== this.lastTerrainSeed) {
      this.positionDepot(world.terrain);
    }

    if (world.roadGraph.version !== this.lastBuiltVersion) {
      this.rebuildRoadInstances(world);
      this.lastBuiltVersion = world.roadGraph.version;
    }

    // Update active resupply trucks in 1 instanced draw call.
    let truckIdx = 0;
    for (const tr of world.trucks) {
      if (tr.status !== 'en-route' && tr.status !== 'reloading' && tr.status !== 'returning') {
        continue;
      }
      if (truckIdx >= MAX_TRUCKS) break;

      const x = tr.prevPos.x + (tr.pos.x - tr.prevPos.x) * alpha;
      const y = tr.prevPos.y + (tr.pos.y - tr.prevPos.y) * alpha;
      const z = tr.prevPos.z + (tr.pos.z - tr.prevPos.z) * alpha;

      this.dummy.position.set(x, y, z);
      const horizLen = Math.hypot(tr.dir.x, tr.dir.z);
      if (horizLen > 1e-4) {
        this.lookVec.set(x + tr.dir.x, y, z + tr.dir.z);
        this.lookMat.lookAt(this.lookVec, this.dummy.position, this.upVec);
        this.dummy.quaternion.setFromRotationMatrix(this.lookMat);
      } else {
        this.dummy.rotation.set(0, 0, 0);
      }
      this.dummy.scale.setScalar(3.4);
      this.dummy.updateMatrix();
      this.truckMesh.setMatrixAt(truckIdx++, this.dummy.matrix);
    }

    this.truckMesh.count = truckIdx;
    this.truckMesh.visible = truckIdx > 0;
    if (truckIdx > 0) {
      this.truckMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private rebuildRoadInstances(world: SimWorld): void {
    const graph = world.roadGraph;
    const terrain = world.terrain;
    let idx = 0;

    const pushBox = (
      x: number,
      y: number,
      z: number,
      sx: number,
      sy: number,
      sz: number,
      yaw: number,
      col: THREE.Color,
      pitch = 0,
    ) => {
      if (idx >= MAX_ROAD_PIECES) return;
      this.dummy.position.set(x, y, z);
      this.dummy.rotation.set(pitch, yaw, 0, 'YXZ');
      this.dummy.scale.set(sx, sy, sz);
      this.dummy.updateMatrix();
      this.roadMesh.setMatrixAt(idx, this.dummy.matrix);
      this.roadMesh.setColorAt(idx, col);
      idx++;
    };

    // Node junction hubs
    for (const node of graph.nodes) {
      if (node.isDepot) continue;
      pushBox(node.x, node.y + 0.35, node.z, 9.2, 0.7, 9.2, 0, COL_HUB);
    }

    // Road and bridge edges
    for (const edge of graph.edges) {
      const na = getNodeById(graph, edge.a);
      const nb = getNodeById(graph, edge.b);
      if (!na || !nb) continue;
      const dx = nb.x - na.x;
      const dz = nb.z - na.z;
      const len = Math.hypot(dx, dz);
      if (len < 1) continue;
      const yaw = Math.atan2(dx, dz);
      const ux = dx / len;
      const uz = dz / len;
      const rx = -uz;
      const rz = ux;

      if (!edge.isBridge) {
        // Stepped terrain-following asphalt road tiles + dashed yellow center markings.
        const segLen = 8;
        const count = Math.max(1, Math.ceil(len / segLen));
        const step = len / count;
        for (let i = 0; i < count; i++) {
          const d0 = i * step;
          const d1 = (i + 1) * step;
          const dm = (d0 + d1) * 0.5;
          const h0 = heightAt(terrain, na.x + ux * d0, na.z + uz * d0);
          const h1 = heightAt(terrain, na.x + ux * d1, na.z + uz * d1);
          const hm = Math.max((h0 + h1) * 0.5, heightAt(terrain, na.x + ux * dm, na.z + uz * dm));
          const pitch = -Math.atan2(h1 - h0, step);
          const slopeLen = Math.hypot(step, h1 - h0) + 0.8;
          const px = na.x + ux * dm;
          const pz = na.z + uz * dm;

          pushBox(px, hm + 0.3, pz, CONFIG.roads.roadWidth, 0.7, slopeLen, yaw, COL_ASPHALT, pitch);
          if (i % 2 === 0) {
            pushBox(px, hm + 0.72, pz, 0.75, 0.14, step * 0.52, yaw, COL_STRIPE, pitch);
          }
        }
      } else if (!edge.destroyed) {
        // Intact steel girder bridge across the river!
        const mx = (na.x + nb.x) * 0.5;
        const mz = (na.z + nb.z) * 0.5;
        const deckY = edge.deckY;
        const bw = CONFIG.roads.bridgeWidth;

        // Main deck slab
        pushBox(mx, deckY, mz, bw, 1.3, len + 2.0, yaw, COL_BRIDGE_DECK);
        // Center yellow guide line
        pushBox(mx, deckY + 0.72, mz, 0.8, 0.15, len - 2.0, yaw, COL_STRIPE);
        // Side amber steel truss guardrails
        pushBox(
          mx + rx * (bw * 0.5 - 0.5),
          deckY + 1.15,
          mz + rz * (bw * 0.5 - 0.5),
          0.95,
          1.35,
          len + 1.0,
          yaw,
          COL_BRIDGE_RAIL,
        );
        pushBox(
          mx - rx * (bw * 0.5 - 0.5),
          deckY + 1.15,
          mz - rz * (bw * 0.5 - 0.5),
          0.95,
          1.35,
          len + 1.0,
          yaw,
          COL_BRIDGE_RAIL,
        );
        // Concrete support piers down into riverbed every ~18 m
        const pierCount = Math.max(2, Math.floor(len / 18));
        for (let p = 1; p < pierCount; p++) {
          const t = p / pierCount;
          const px = na.x + dx * t;
          const pz = na.z + dz * t;
          const bedY = CONFIG.terrain.riverBedHeight;
          const pierH = Math.max(2, deckY - bedY);
          pushBox(px, bedY + pierH * 0.5, pz, bw * 0.75, pierH, 2.4, yaw, COL_BRIDGE_PIER);
        }
      } else {
        // Destroyed bridge: charred broken stubs on both banks with open gap over water!
        const stubLen = Math.min(8, len * 0.22);
        const deckY = edge.deckY;
        const bw = CONFIG.roads.bridgeWidth;
        for (const end of [0, 1]) {
          const d = end === 0 ? stubLen * 0.5 : len - stubLen * 0.5;
          const sx = na.x + ux * d;
          const sz = na.z + uz * d;
          pushBox(sx, deckY - 0.2, sz, bw, 1.1, stubLen, yaw, COL_RUBBLE, end === 0 ? 0.18 : -0.18);
          pushBox(sx, deckY + 0.6, sz, bw * 0.85, 0.55, 1.4, yaw, COL_RUBBLE_WARN);
        }
      }
    }

    this.roadMesh.count = idx;
    this.roadMesh.visible = idx > 0;
    if (idx > 0) {
      this.roadMesh.instanceMatrix.needsUpdate = true;
      if (this.roadMesh.instanceColor) this.roadMesh.instanceColor.needsUpdate = true;
    }
  }

  dispose(): void {
    this.depotMesh.geometry.dispose();
    (this.depotMesh.material as THREE.Material).dispose();
    this.roadMesh.geometry.dispose();
    (this.roadMesh.material as THREE.Material).dispose();
    (this.previewMesh.material as THREE.Material).dispose();
    this.anchorRing.geometry.dispose();
    (this.anchorRing.material as THREE.Material).dispose();
    this.truckMesh.geometry.dispose();
  }
}
