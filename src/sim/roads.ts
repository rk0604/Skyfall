import { CONFIG } from '../config';
import { BIOME, biomeAt, heightAt, type Terrain } from './terrain';
import { vec3, type Vec3 } from './vec3';

export interface RoadNode {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly isDepot?: boolean;
}

export interface RoadEdge {
  readonly id: number;
  readonly a: number;
  readonly b: number;
  readonly length: number;
  readonly isBridge: boolean;
  readonly cost: number;
  readonly deckY: number;
  destroyed: boolean;
}

export interface RoadSpanPreview {
  readonly ax: number;
  readonly ay: number;
  readonly az: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  readonly isBridge: boolean;
  readonly length: number;
  readonly cost: number;
}

export interface RoadEvaluation {
  readonly ok: boolean;
  readonly reason?: string;
  readonly totalCost: number;
  readonly roadLength: number;
  readonly bridgeLength: number;
  readonly bridgeCount: number;
  readonly maxSlope: number;
  readonly spans: readonly RoadSpanPreview[];
}

export interface RoadGraph {
  readonly depotNodeId: number;
  nodes: RoadNode[];
  edges: RoadEdge[];
  nextNodeId: number;
  nextEdgeId: number;
  /** Monotonically increases whenever roads/bridges are added, removed, or destroyed. */
  version: number;
}

export interface CachedRoadTree {
  readonly graphVersion: number;
  readonly dist: Float64Array;
  readonly prevNode: Int32Array;
  readonly prevEdge: Int32Array;
}

export interface ResupplyRoute {
  readonly nodeIds: readonly number[];
  readonly edgeIds: readonly number[];
  readonly waypoints: readonly Vec3[];
  readonly waypointEdgeIds: readonly number[];
  readonly totalLength: number;
  readonly estimatedSec: number;
}

/** Create a fresh road graph anchored at the city supply depot (node 0) + free starter roads. */
export function createRoadGraph(terrain: Terrain): RoadGraph {
  const dx = CONFIG.depot.x;
  const dz = CONFIG.depot.z;
  const dy = heightAt(terrain, dx, dz);
  const graph: RoadGraph = {
    depotNodeId: 0,
    nodes: [{ id: 0, x: dx, y: dy, z: dz, isDepot: true }],
    edges: [],
    nextNodeId: 1,
    nextEdgeId: 1,
    version: 1,
  };

  // Stage 7: Populate free ($0) starter roads linking Depot, City, Airport, Power Plant & Port!
  if (terrain.starterRoads && terrain.starterRoads.length > 0) {
    const getOrAddNode = (x: number, z: number): number => {
      const existing = findNearestRoadNode(graph, x, z, 28);
      if (existing) return existing.id;
      const id = graph.nextNodeId++;
      graph.nodes.push({ id, x, y: heightAt(terrain, x, z), z });
      return id;
    };

    for (const seg of terrain.starterRoads) {
      const aId = getOrAddNode(seg.ax, seg.az);
      const bId = getOrAddNode(seg.bx, seg.bz);
      if (aId === bId) continue;
      const na = graph.nodes.find((n) => n.id === aId)!;
      const nb = graph.nodes.find((n) => n.id === bId)!;
      const len = Math.hypot(nb.x - na.x, nb.z - na.z);
      if (len < 2) continue;
      graph.edges.push({
        id: graph.nextEdgeId++,
        a: aId,
        b: bId,
        length: len,
        isBridge: seg.isBridge,
        cost: 0,
        deckY: seg.isBridge
          ? Math.max(na.y, nb.y, CONFIG.terrain.riverWaterY + 3.2)
          : (na.y + nb.y) * 0.5,
        destroyed: false,
      });
    }
    graph.version += 1;
  }

  return graph;
}

/** Find an existing road node near (wx, wz), preferring the depot within its snap radius. */
export function findNearestRoadNode(
  graph: RoadGraph,
  wx: number,
  wz: number,
  maxRadius: number = CONFIG.roads.nodeSnapRadius,
): RoadNode | null {
  let best: RoadNode | null = null;
  let bestDistSq = maxRadius * maxRadius;

  for (const n of graph.nodes) {
    const rad = n.isDepot ? Math.max(maxRadius, CONFIG.depot.snapRadius) : maxRadius;
    const dSq = (n.x - wx) ** 2 + (n.z - wz) ** 2;
    if (dSq <= rad * rad && dSq < bestDistSq) {
      bestDistSq = dSq;
      best = n;
    }
  }
  return best;
}

/** Snap a world point to the nearest road node / depot if within snap radius. */
export function snapRoadPoint(
  graph: RoadGraph,
  terrain: Terrain,
  wx: number,
  wz: number,
): { x: number; y: number; z: number; nodeId?: number } {
  const existing = findNearestRoadNode(graph, wx, wz);
  if (existing) {
    return { x: existing.x, y: existing.y, z: existing.z, nodeId: existing.id };
  }
  return { x: wx, y: heightAt(terrain, wx, wz), z: wz };
}

/**
 * Evaluate a candidate straight road segment from (ax, az) to (bx, bz):
 * - Rejects open sea, starting/ending inside a river, or terrain slopes steeper than `maxSlope`.
 * - Automatically splits river crossings into higher-cost bridge spans.
 */
export function evaluateRoadSegment(
  terrain: Terrain,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): RoadEvaluation {
  const R = CONFIG.roads;
  const pad = Math.max(4, terrain.cellSize * 2);
  const fail = (reason: string, maxSlope = 0): RoadEvaluation => ({
    ok: false,
    reason,
    totalCost: 0,
    roadLength: 0,
    bridgeLength: 0,
    bridgeCount: 0,
    maxSlope,
    spans: [],
  });

  if (
    ax < pad ||
    az < pad ||
    ax > terrain.width - pad ||
    az > terrain.depth - pad ||
    bx < pad ||
    bz < pad ||
    bx > terrain.width - pad ||
    bz > terrain.depth - pad
  ) {
    return fail('Road out of map bounds');
  }

  const totalLen = Math.hypot(bx - ax, bz - az);
  if (totalLen < R.minSegmentLength) {
    return fail(`Road segment too short (min ${R.minSegmentLength} m)`);
  }

  const startBiome = biomeAt(terrain, ax, az);
  const endBiome = biomeAt(terrain, bx, bz);
  if (startBiome === BIOME.SEA || endBiome === BIOME.SEA) {
    return fail('Cannot build road in open sea');
  }
  if (startBiome === BIOME.RIVER || endBiome === BIOME.RIVER) {
    return fail('Road endpoints must be on solid riverbanks');
  }

  const step = Math.max(2.0, terrain.cellSize);
  const steps = Math.max(2, Math.ceil(totalLen / step));
  const ux = (bx - ax) / totalLen;
  const uz = (bz - az) / totalLen;

  // Sample river vs land flags along the segment.
  const isRiverSample = new Uint8Array(steps + 1);
  for (let i = 0; i <= steps; i++) {
    const d = (i / steps) * totalLen;
    const x = ax + ux * d;
    const z = az + uz * d;
    const b = biomeAt(terrain, x, z);
    if (b === BIOME.SEA) {
      return fail('Cannot build road across open sea');
    }
    isRiverSample[i] = b === BIOME.RIVER ? 1 : 0;
  }

  // Group into contiguous land / bridge intervals (with 4 m bank abutment padding on bridges).
  const rawSpans: { d0: number; d1: number; isBridge: boolean }[] = [];
  let curStart = 0;
  let curRiver = isRiverSample[0] === 1;
  for (let i = 1; i <= steps; i++) {
    const r = isRiverSample[i] === 1;
    if (r !== curRiver) {
      const dist = (i / steps) * totalLen;
      rawSpans.push({ d0: curStart, d1: dist, isBridge: curRiver });
      curStart = dist;
      curRiver = r;
    }
  }
  rawSpans.push({ d0: curStart, d1: totalLen, isBridge: curRiver });

  // Expand each bridge span onto solid banks on both ends so bridge piers clear the riverbank lip.
  const abutment = terrain.cellSize >= 4 ? 28 : 10;
  for (let i = 0; i < rawSpans.length; i++) {
    if (!rawSpans[i].isBridge) continue;
    const prev = i > 0 ? rawSpans[i - 1] : null;
    const next = i < rawSpans.length - 1 ? rawSpans[i + 1] : null;
    if (prev && !prev.isBridge) {
      const shift = Math.min(abutment, Math.max(0, prev.d1 - prev.d0 - 2));
      prev.d1 -= shift;
      rawSpans[i].d0 -= shift;
    }
    if (next && !next.isBridge) {
      const shift = Math.min(abutment, Math.max(0, next.d1 - next.d0 - 2));
      next.d0 += shift;
      rawSpans[i].d1 += shift;
    }
  }

  const spans: RoadSpanPreview[] = [];
  let maxSlope = 0;
  let roadLength = 0;
  let bridgeLength = 0;
  let bridgeCount = 0;
  let totalCost = 0;

  for (let sIdx = 0; sIdx < rawSpans.length; sIdx++) {
    const sp = rawSpans[sIdx];
    const len = sp.d1 - sp.d0;
    if (len < 1.0) continue;

    const sx = ax + ux * sp.d0;
    const sz = az + uz * sp.d0;
    const ex = ax + ux * sp.d1;
    const ez = az + uz * sp.d1;
    const sy = heightAt(terrain, sx, sz);
    const ey = heightAt(terrain, ex, ez);

    if (!sp.isBridge) {
      const touchesBridgeStart = sIdx > 0 && rawSpans[sIdx - 1].isBridge;
      const touchesBridgeEnd = sIdx < rawSpans.length - 1 && rawSpans[sIdx + 1].isBridge;
      // Measure terrain grade across a multi-cell baseline so single voxel steps and gentle
      // riverbanks are buildable while real mountain slopes/cliffs are cleanly rejected.
      const baseWin = terrain.cellSize >= 4 ? 32 : 12;
      const windowDist = Math.min(baseWin, len);
      const slopeSteps = Math.max(1, Math.ceil(len / (terrain.cellSize >= 4 ? 6 : 3)));
      const bridgeGuard = terrain.cellSize >= 4 ? 20 : 8;
      for (let i = 0; i <= slopeSteps; i++) {
        const dMid = sp.d0 + (i / slopeSteps) * len;
        if (touchesBridgeStart && dMid - sp.d0 < bridgeGuard) continue;
        if (touchesBridgeEnd && sp.d1 - dMid < bridgeGuard) continue;
        const dA = Math.max(sp.d0, dMid - windowDist * 0.5);
        const dB = Math.min(sp.d1, dMid + windowDist * 0.5);
        const run = dB - dA;
        if (run < 3.0) continue;
        const hA = heightAt(terrain, ax + ux * dA, az + uz * dA);
        const hB = heightAt(terrain, ax + ux * dB, az + uz * dB);
        const grade = Math.abs(hB - hA) / run;
        if (grade > maxSlope) maxSlope = grade;
        if (grade > R.maxSlope) {
          const pct = Math.round(grade * 100);
          const maxPct = Math.round(R.maxSlope * 100);
          return fail(`Slope too steep (${pct}% grade, max ${maxPct}%)`, grade);
        }
      }

      const cost = Math.max(6, Math.round(len * R.roadCostPerMeter));
      roadLength += len;
      totalCost += cost;
      spans.push({ ax: sx, ay: sy, az: sz, bx: ex, by: ey, bz: ez, isBridge: false, length: len, cost });
    } else {
      const maxBridgeLen = terrain.width >= 3000 ? 480 : 160;
      if (len > maxBridgeLen) {
        return fail(`Bridge span too long (max ${maxBridgeLen} m)`);
      }
      // Reject wildly uneven canyon walls for bridges too.
      const bankSlope = Math.abs(ey - sy) / Math.max(12, len);
      if (bankSlope > R.maxSlope * 1.25) {
        return fail('Riverbanks too steep for a bridge', bankSlope);
      }

      const deckY = Math.max(sy, ey, CONFIG.terrain.riverWaterY + 2.4);
      const cost = Math.round(R.bridgeBaseCost + len * R.bridgeCostPerMeter);
      bridgeLength += len;
      bridgeCount++;
      totalCost += cost;
      spans.push({
        ax: sx,
        ay: deckY,
        az: sz,
        bx: ex,
        by: deckY,
        bz: ez,
        isBridge: true,
        length: len,
        cost,
      });
    }
  }

  if (spans.length === 0) {
    return fail('Invalid road segment');
  }

  return {
    ok: true,
    totalCost,
    roadLength,
    bridgeLength,
    bridgeCount,
    maxSlope,
    spans,
  };
}

/** Add a validated road/bridge segment to `graph`, snapping endpoints to existing nodes. */
export function commitRoadSegment(
  graph: RoadGraph,
  terrain: Terrain,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  availableBudget: number,
): {
  ok: boolean;
  reason?: string;
  cost: number;
  addedEdgeIds: number[];
  endNodeId?: number;
  evaluation: RoadEvaluation;
} {
  const startSnap = snapRoadPoint(graph, terrain, ax, az);
  const endSnap = snapRoadPoint(graph, terrain, bx, bz);

  const evaluation = evaluateRoadSegment(terrain, startSnap.x, startSnap.z, endSnap.x, endSnap.z);
  if (!evaluation.ok) {
    return { ok: false, reason: evaluation.reason, cost: 0, addedEdgeIds: [], evaluation };
  }
  if (evaluation.totalCost > availableBudget) {
    return {
      ok: false,
      reason: `Not enough budget ($${evaluation.totalCost} needed)`,
      cost: 0,
      addedEdgeIds: [],
      evaluation,
    };
  }

  const getOrAddNode = (x: number, z: number, preferredId?: number): number => {
    if (preferredId !== undefined) return preferredId;
    const near = findNearestRoadNode(graph, x, z, 10);
    if (near) return near.id;
    const id = graph.nextNodeId++;
    graph.nodes.push({ id, x, y: heightAt(terrain, x, z), z });
    return id;
  };

  let curNodeId = getOrAddNode(startSnap.x, startSnap.z, startSnap.nodeId);
  const addedEdgeIds: number[] = [];

  for (let i = 0; i < evaluation.spans.length; i++) {
    const sp = evaluation.spans[i];
    const isLast = i === evaluation.spans.length - 1;
    const nextNodeId = getOrAddNode(sp.bx, sp.bz, isLast ? endSnap.nodeId : undefined);
    if (nextNodeId === curNodeId) continue;

    // Avoid exact duplicate intact edge between the same pair of nodes; repair if destroyed!
    const existing = graph.edges.find(
      (e) =>
        (e.a === curNodeId && e.b === nextNodeId) || (e.a === nextNodeId && e.b === curNodeId),
    );
    if (existing) {
      if (existing.destroyed) {
        existing.destroyed = false;
        addedEdgeIds.push(existing.id);
      }
      curNodeId = nextNodeId;
      continue;
    }

    const edge: RoadEdge = {
      id: graph.nextEdgeId++,
      a: curNodeId,
      b: nextNodeId,
      length: sp.length,
      isBridge: sp.isBridge,
      cost: sp.cost,
      deckY: sp.isBridge ? sp.ay : Math.max(sp.ay, sp.by),
      destroyed: false,
    };
    graph.edges.push(edge);
    addedEdgeIds.push(edge.id);
    curNodeId = nextNodeId;
  }

  graph.version++;
  return {
    ok: true,
    cost: evaluation.totalCost,
    addedEdgeIds,
    endNodeId: curNodeId,
    evaluation,
  };
}

/** Destroy an intact bridge edge and bump graph version so routes recalculate once. */
export function destroyBridgeEdge(graph: RoadGraph, edgeId: number): RoadEdge | null {
  const edge = graph.edges.find((e) => e.id === edgeId && e.isBridge && !e.destroyed);
  if (!edge) return null;
  edge.destroyed = true;
  graph.version++;
  return edge;
}

/** Repair all destroyed bridges (used when redoing a wave with the same setup). */
export function repairAllBridges(graph: RoadGraph): void {
  let changed = false;
  for (const e of graph.edges) {
    if (e.isBridge && e.destroyed) {
      e.destroyed = false;
      changed = true;
    }
  }
  if (changed) graph.version++;
}

export function getIntactBridges(graph: RoadGraph): RoadEdge[] {
  return graph.edges.filter((e) => e.isBridge && !e.destroyed);
}

export function getNodeById(graph: RoadGraph, nodeId: number): RoadNode | undefined {
  return graph.nodes[nodeId]?.id === nodeId
    ? graph.nodes[nodeId]
    : graph.nodes.find((n) => n.id === nodeId);
}

export function bridgeMidpoint(graph: RoadGraph, edge: RoadEdge): Vec3 {
  const na = getNodeById(graph, edge.a)!;
  const nb = getNodeById(graph, edge.b)!;
  return vec3((na.x + nb.x) * 0.5, edge.deckY, (na.z + nb.z) * 0.5);
}

/**
 * Single-source Dijkstra from the city depot (node 0) across all non-destroyed
 * road & bridge edges. Only called when `graph.version` changes.
 */
export function computeShortestPathTree(graph: RoadGraph): CachedRoadTree {
  const n = graph.nextNodeId;
  const dist = new Float64Array(n).fill(Infinity);
  const prevNode = new Int32Array(n).fill(-1);
  const prevEdge = new Int32Array(n).fill(-1);
  const visited = new Uint8Array(n);

  // Build compact adjacency lists for intact edges only.
  const adj: { to: number; edgeId: number; len: number }[][] = Array.from({ length: n }, () => []);
  for (const e of graph.edges) {
    if (e.destroyed) continue;
    adj[e.a].push({ to: e.b, edgeId: e.id, len: e.length });
    adj[e.b].push({ to: e.a, edgeId: e.id, len: e.length });
  }

  dist[graph.depotNodeId] = 0;

  for (let iter = 0; iter < n; iter++) {
    let u = -1;
    let bestD = Infinity;
    for (let i = 0; i < n; i++) {
      if (!visited[i] && dist[i] < bestD) {
        bestD = dist[i];
        u = i;
      }
    }
    if (u === -1) break;
    visited[u] = 1;

    const neighbors = adj[u];
    for (let k = 0; k < neighbors.length; k++) {
      const nb = neighbors[k];
      const nd = bestD + nb.len;
      if (nd < dist[nb.to]) {
        dist[nb.to] = nd;
        prevNode[nb.to] = u;
        prevEdge[nb.to] = nb.edgeId;
      }
    }
  }

  return { graphVersion: graph.version, dist, prevNode, prevEdge };
}

/**
 * Build a concrete driving polyline from the depot to a launcher using the
 * pre-computed shortest-path tree, or return `null` if no road connects them.
 */
export function buildRouteToLauncher(
  graph: RoadGraph,
  tree: CachedRoadTree,
  terrain: Terrain,
  launcherPos: Vec3,
): ResupplyRoute | null {
  const connectR = CONFIG.roads.launcherConnectRadius;
  let bestNode: RoadNode | null = null;
  let bestTotal = Infinity;

  for (const node of graph.nodes) {
    const roadDist = tree.dist[node.id];
    if (!Number.isFinite(roadDist)) continue;
    const dToLauncher = Math.hypot(node.x - launcherPos.x, node.z - launcherPos.z);
    if (dToLauncher <= connectR) {
      const total = roadDist + dToLauncher;
      if (total < bestTotal) {
        bestTotal = total;
        bestNode = node;
      }
    }
  }

  if (!bestNode) return null;

  // Backtrack node and edge sequence from bestNode -> depot.
  const revNodes: number[] = [];
  const revEdges: number[] = [];
  let cur = bestNode.id;
  while (cur !== -1) {
    revNodes.push(cur);
    const eId = tree.prevEdge[cur];
    if (eId !== -1) revEdges.push(eId);
    cur = tree.prevNode[cur];
  }
  revNodes.reverse();
  revEdges.reverse();

  // Sample smooth 3D waypoints along each edge (snapped to terrain on roads, flat deck on bridges).
  const waypoints: Vec3[] = [];
  const waypointEdgeIds: number[] = [];
  let totalLength = 0;

  const firstNode = getNodeById(graph, revNodes[0])!;
  waypoints.push(vec3(firstNode.x, firstNode.y + 0.5, firstNode.z));
  waypointEdgeIds.push(-1);

  for (let i = 0; i < revEdges.length; i++) {
    const edge = graph.edges.find((e) => e.id === revEdges[i])!;
    const na = getNodeById(graph, revNodes[i])!;
    const nb = getNodeById(graph, revNodes[i + 1])!;
    const segLen = Math.hypot(nb.x - na.x, nb.z - na.z);
    const samples = edge.isBridge ? 2 : Math.max(2, Math.ceil(segLen / 12));

    for (let s = 1; s <= samples; s++) {
      const t = s / samples;
      const wx = na.x + (nb.x - na.x) * t;
      const wz = na.z + (nb.z - na.z) * t;
      const wy = edge.isBridge ? edge.deckY + 0.6 : heightAt(terrain, wx, wz) + 0.5;
      const prev = waypoints[waypoints.length - 1];
      totalLength += Math.hypot(wx - prev.x, wz - prev.z);
      waypoints.push(vec3(wx, wy, wz));
      waypointEdgeIds.push(edge.id);
    }
  }

  // Final short pull-up from the nearest road node right onto the launcher pad.
  const lastWp = waypoints[waypoints.length - 1];
  const dPad = Math.hypot(launcherPos.x - lastWp.x, launcherPos.z - lastWp.z);
  if (dPad > 2.5) {
    totalLength += dPad;
    waypoints.push(vec3(launcherPos.x, launcherPos.y + 0.5, launcherPos.z));
    waypointEdgeIds.push(-1);
  }

  return {
    nodeIds: revNodes,
    edgeIds: revEdges,
    waypoints,
    waypointEdgeIds,
    totalLength,
    estimatedSec: totalLength / CONFIG.resupply.truckSpeed,
  };
}
