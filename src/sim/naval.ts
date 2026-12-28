import { CONFIG } from '../config';
import { hasLineOfSight } from './los';
import { BIOME, biomeAt, type Terrain } from './terrain';
import { cloneVec3, vec3, type Vec3 } from './vec3';

export type ShipClassId = keyof typeof CONFIG.naval.ships;
export type ShipSide = 'friendly' | 'enemy';
export type ShipStatus = 'active' | 'sinking' | 'sunk';

export const SHIP_CLASS_LIST: readonly ShipClassId[] = ['small', 'medium', 'large', 'carrier'];

export interface NavalShip {
  readonly id: number;
  readonly side: ShipSide;
  readonly shipClass: ShipClassId;
  readonly callsign: string;
  readonly cost: number;
  status: ShipStatus;
  pos: Vec3;
  prevPos: Vec3;
  /** Spawn anchor so friendly ships reset cleanly on redo wave / edit setup. */
  readonly spawnPos: Vec3;
  readonly spawnHeadingRad: number;
  /** Yaw heading in radians (0 = +Z South, Math.PI = -Z North; matches Three.js lookAt/bow). */
  headingRad: number;
  speed: number;
  hp: number;
  readonly maxHp: number;
  readonly radius: number;
  waypoints: { x: number; z: number }[];
  wpIndex: number;
  /** Sinking progress 0 (floating) -> 1 (fully sunk). */
  sinkProgress: number;
  /** Visual roll listing angle when damaged/sinking (radians). */
  listAngleRad: number;
  radarAngleDeg: number;
  turretYawDeg: number;
  vlsOpenTimer: number;
  cruiseMissiles: number;
  readonly maxCruiseMissiles: number;
  cruiseCooldown: number;
  rearmTimer: number;
  gunCooldown: number;
  aaCooldown: number;
  detectedByFriendly: boolean;
  manualTargetShipId: number | null;
  currentTargetShipId: number | null;
  currentTargetAirId: number | null;
  attackedByShipId: number | null;
  attackedTimer: number;
  aiAccum: number;
}

/** Pooled visible ballistic naval gun shell (10B). */
export interface NavalShell {
  readonly id: number;
  readonly side: ShipSide;
  readonly sourceShipId: number;
  readonly targetShipId: number;
  readonly damage: number;
  active: boolean;
  pos: Vec3;
  prevPos: Vec3;
  vel: Vec3;
  age: number;
  maxAge: number;
}

export type CarrierAirPhase =
  | 'hangered'
  | 'launching'
  | 'sortie'
  | 'rtb'
  | 'landing'
  | 'rearming'
  | 'diverted'
  | 'destroyed';

/** 10C Aircraft embarked on a Friendly (Rafale) or Enemy (Su-57) Aircraft Carrier. */
export interface CarrierAircraft {
  readonly id: number;
  readonly carrierId: number;
  readonly side: ShipSide;
  readonly kind: 'rafale' | 'su57';
  readonly callsign: string;
  phase: CarrierAirPhase;
  pos: Vec3;
  prevPos: Vec3;
  dir: Vec3;
  speed: number;
  bankRad: number;
  hp: number;
  readonly maxHp: number;
  ammo: number;
  readonly maxAmmo: number;
  fuelSec: number;
  readonly maxFuelSec: number;
  launchProgress: number;
  rearmTimer: number;
  fireCooldown: number;
  divertedToAirport: boolean;
  orbitAngle: number;
  aiAccum: number;
  /** True when detected by friendly ground radar, AWACS, or friendly warship sensors. */
  tracked: boolean;
  /** Uninterrupted continuous track time (seconds) for SAM reaction-time lock. */
  continuousTrackSec: number;
}

export function canCarrierOperate(carrier: NavalShip | undefined): boolean {
  if (!carrier || carrier.shipClass !== 'carrier' || carrier.status !== 'active') return false;
  return carrier.hp > CONFIG.naval.ships.carrier.damagedOpsThreshold;
}

export function createCarrierAirWing(carrier: NavalShip, startId: number): CarrierAircraft[] {
  const cap = CONFIG.naval.ships.carrier.aircraftCapacity;
  const cfg = CONFIG.naval.carrierAir;
  const isFriendly = carrier.side === 'friendly';
  const kind: 'rafale' | 'su57' = isFriendly ? 'rafale' : 'su57';
  const out: CarrierAircraft[] = [];
  for (let i = 0; i < cap; i++) {
    const id = startId + i;
    out.push({
      id,
      carrierId: carrier.id,
      side: carrier.side,
      kind,
      callsign: isFriendly ? `CV-RAF-${i + 1}` : `SU57-${id}`,
      phase: 'hangered',
      pos: cloneVec3(carrier.pos),
      prevPos: cloneVec3(carrier.pos),
      dir: vec3(Math.sin(carrier.headingRad), 0, Math.cos(carrier.headingRad)),
      speed: 0,
      bankRad: 0,
      hp: isFriendly ? cfg.rafaleMaxHp : cfg.su57MaxHp,
      maxHp: isFriendly ? cfg.rafaleMaxHp : cfg.su57MaxHp,
      ammo: cfg.maxAmmo,
      maxAmmo: cfg.maxAmmo,
      fuelSec: cfg.maxFuelSec,
      maxFuelSec: cfg.maxFuelSec,
      launchProgress: 0,
      rearmTimer: 0,
      fireCooldown: 0,
      divertedToAirport: false,
      orbitAngle: i * (Math.PI * 0.5),
      aiAccum: 0,
      tracked: isFriendly,
      continuousTrackSec: 0,
    });
  }
  return out;
}
/** Friendly Large Destroyer anti-ship cruise missile (10B). */
export interface FriendlyNavalMissile {
  readonly id: number;
  readonly sourceShipId: number;
  readonly targetShipId: number;
  readonly damage: number;
  active: boolean;
  pos: Vec3;
  prevPos: Vec3;
  dir: Vec3;
  speed: number;
  age: number;
  maxAge: number;
}

/** 10D Large Destroyer surface-to-air missile targeting hostile carrier aircraft (Rafales / Su-57s). */
export interface NavalAaMissile {
  readonly id: number;
  readonly side: ShipSide;
  readonly sourceShipId: number;
  readonly targetAirId: number;
  active: boolean;
  pos: Vec3;
  prevPos: Vec3;
  dir: Vec3;
  speed: number;
  age: number;
  maxAge: number;
}

/**
 * 10D: Auto-detect an opposing target via ship radar OR visual range using the shared
 * `hasLineOfSight()` function (coastal sea cliffs & headlands block naval sensors).
 */
export function canShipDetectTarget(
  terrain: Terrain,
  observer: NavalShip,
  targetPos: Vec3,
): boolean {
  if (observer.status !== 'active') return false;
  const spec = CONFIG.naval.ships[observer.shipClass];
  const maxDetectRange = Math.max(spec.radarRange, spec.visualRange);
  const eyeY = CONFIG.terrain.seaLevel + CONFIG.naval.shipEyeHeight;
  const from = vec3(observer.pos.x, eyeY, observer.pos.z);
  const to = vec3(targetPos.x, Math.max(eyeY, targetPos.y), targetPos.z);
  return hasLineOfSight(terrain, from, to, maxDetectRange);
}

/**
 * 10D: Strict 4-tier naval target priority (with strict friendly-fire protection):
 * 1. Manual player target (`manualTargetShipId`)
 * 2. Enemy ship attacking a nearby friendly carrier (within `carrierProtectRadius`)
 * 3. Enemy ship attacking this ship (`attackedByShipId` or targeting this ship)
 * 4. Nearest detected opposing ship
 *
 * Friendly ships can NEVER select friendly or civilian vessels.
 */
export function selectNavalTarget(
  ship: NavalShip,
  allShips: readonly NavalShip[],
  terrain: Terrain,
  friendlyDetectedIds?: ReadonlySet<number>,
): NavalShip | null {
  if (ship.status !== 'active') return null;
  const spec = CONFIG.naval.ships[ship.shipClass];
  const maxWeaponRange = Math.max(
    spec.gunRange,
    ship.cruiseMissiles > 0 ? CONFIG.naval.cruiseMissileRange : 0,
  );
  if (maxWeaponRange <= 0) return null;
  const maxRangeSq = maxWeaponRange * maxWeaponRange;

  const isValidEnemy = (cand: NavalShip | undefined): cand is NavalShip => {
    if (!cand || cand.status !== 'active') return false;
    // Strict friendly-fire guard: never target same side!
    if (cand.side === ship.side) return false;
    const dx = cand.pos.x - ship.pos.x;
    const dz = cand.pos.z - ship.pos.z;
    if (dx * dx + dz * dz > maxRangeSq) return false;
    if (ship.side === 'friendly') {
      if (friendlyDetectedIds) return friendlyDetectedIds.has(cand.id);
      return cand.detectedByFriendly || canShipDetectTarget(terrain, ship, cand.pos);
    }
    return canShipDetectTarget(terrain, ship, cand.pos);
  };

  // Tier 1: Manual player target
  if (ship.manualTargetShipId !== null) {
    const manual = allShips.find((o) => o.id === ship.manualTargetShipId);
    if (isValidEnemy(manual)) return manual;
  }

  // Collect all valid detected enemies in weapon range
  const candidates: NavalShip[] = [];
  for (let i = 0; i < allShips.length; i++) {
    const o = allShips[i];
    if (isValidEnemy(o)) candidates.push(o);
  }
  if (candidates.length === 0) return null;

  const distSqTo = (o: NavalShip): number =>
    (o.pos.x - ship.pos.x) ** 2 + (o.pos.z - ship.pos.z) ** 2;

  // Tier 2: Enemy attacking a nearby friendly carrier (for friendly warships)
  if (ship.side === 'friendly') {
    const protectSq = CONFIG.naval.carrierProtectRadius ** 2;
    const nearbyCarriers: NavalShip[] = [];
    for (let i = 0; i < allShips.length; i++) {
      const c = allShips[i];
      if (c.status === 'active' && c.side === 'friendly' && c.shipClass === 'carrier') {
        if (distSqTo(c) <= protectSq) nearbyCarriers.push(c);
      }
    }
    if (nearbyCarriers.length > 0) {
      let bestCarrierThreat: NavalShip | null = null;
      let bestD = Infinity;
      for (const cand of candidates) {
        const attackingCarrier = nearbyCarriers.some(
          (cv) => cv.attackedByShipId === cand.id || cand.currentTargetShipId === cv.id,
        );
        if (attackingCarrier) {
          const d = distSqTo(cand);
          if (d < bestD) {
            bestD = d;
            bestCarrierThreat = cand;
          }
        }
      }
      if (bestCarrierThreat) return bestCarrierThreat;
    }
  }

  // Tier 3: Enemy currently attacking this ship
  let bestSelfThreat: NavalShip | null = null;
  let bestSelfD = Infinity;
  for (const cand of candidates) {
    if (ship.attackedByShipId === cand.id || cand.currentTargetShipId === ship.id) {
      const d = distSqTo(cand);
      if (d < bestSelfD) {
        bestSelfD = d;
        bestSelfThreat = cand;
      }
    }
  }
  if (bestSelfThreat) return bestSelfThreat;

  // Tier 4: Nearest detected enemy
  let nearest = candidates[0];
  let bestD = distSqTo(nearest);
  for (let i = 1; i < candidates.length; i++) {
    const d = distSqTo(candidates[i]);
    if (d < bestD) {
      bestD = d;
      nearest = candidates[i];
    }
  }
  return nearest;
}

/** Coarse water-only navigation grid covering [0, seaMaxX] x [0, terrain.depth]. */
export interface WaterNavGrid {
  readonly cellSize: number;
  readonly cols: number;
  readonly rows: number;
  readonly maxX: number;
  readonly maxZ: number;
  /** 1 = navigable open water (with coastal clearance), 0 = land / too shallow. */
  readonly walkable: Uint8Array;
  /** Reusable A* scratch buffers (zero per-query allocations). */
  readonly gScore: Float32Array;
  readonly fScore: Float32Array;
  readonly parent: Int32Array;
  readonly stamp: Uint32Array;
  searchId: number;
}

export function buildWaterNavGrid(terrain: Terrain): WaterNavGrid {
  const cellSize = CONFIG.naval.navCellSize;
  const maxX = Math.max(terrain.width, CONFIG.naval.seaMaxX);
  const maxZ = terrain.depth;
  const cols = Math.ceil(maxX / cellSize);
  const rows = Math.ceil(maxZ / cellSize);
  const total = cols * rows;
  const rawSea = new Uint8Array(total);
  const walkable = new Uint8Array(total);

  for (let r = 0; r < rows; r++) {
    const wz = (r + 0.5) * cellSize;
    for (let c = 0; c < cols; c++) {
      const wx = (c + 0.5) * cellSize;
      // Everything east of terrain.width is open offshore ocean; inside terrain check BIOME.SEA.
      if (wx >= terrain.width) {
        rawSea[r * cols + c] = 1;
      } else {
        rawSea[r * cols + c] = biomeAt(terrain, wx, wz) === BIOME.SEA ? 1 : 0;
      }
    }
  }

  // Erode by coastal clearance so large hulls stay safely off beaches, sea cliffs & port quay.
  const padCells = Math.max(1, Math.ceil(CONFIG.naval.coastClearanceM / cellSize));
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!rawSea[r * cols + c]) continue;
      let ok = true;
      for (let dr = -padCells; dr <= padCells && ok; dr++) {
        const nr = r + dr;
        if (nr < 0 || nr >= rows) continue;
        for (let dc = -padCells; dc <= padCells; dc++) {
          const nc = c + dc;
          if (nc < 0 || nc >= cols) continue;
          if (!rawSea[nr * cols + nc]) {
            ok = false;
            break;
          }
        }
      }
      if (ok) walkable[r * cols + c] = 1;
    }
  }

  return {
    cellSize,
    cols,
    rows,
    maxX,
    maxZ,
    walkable,
    gScore: new Float32Array(total),
    fScore: new Float32Array(total),
    parent: new Int32Array(total),
    stamp: new Uint32Array(total),
    searchId: 0,
  };
}

export function isNavigableWater(nav: WaterNavGrid, wx: number, wz: number): boolean {
  if (wx < 0 || wz < 0 || wx >= nav.maxX || wz >= nav.maxZ) return false;
  const c = Math.floor(wx / nav.cellSize);
  const r = Math.floor(wz / nav.cellSize);
  return nav.walkable[r * nav.cols + c] === 1;
}

/** Find nearest walkable water cell within `maxRadiusCells`, or -1 if deep inland. */
function findNearestWalkableCell(
  nav: WaterNavGrid,
  c0: number,
  r0: number,
  maxRadiusCells: number,
): number {
  const cc = Math.max(0, Math.min(nav.cols - 1, c0));
  const rr = Math.max(0, Math.min(nav.rows - 1, r0));
  if (nav.walkable[rr * nav.cols + cc]) return rr * nav.cols + cc;

  let bestIdx = -1;
  let bestDistSq = Infinity;
  for (let dr = -maxRadiusCells; dr <= maxRadiusCells; dr++) {
    const r = rr + dr;
    if (r < 0 || r >= nav.rows) continue;
    for (let dc = -maxRadiusCells; dc <= maxRadiusCells; dc++) {
      const c = cc + dc;
      if (c < 0 || c >= nav.cols) continue;
      if (!nav.walkable[r * nav.cols + c]) continue;
      const dSq = dr * dr + dc * dc;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = r * nav.cols + c;
      }
    }
  }
  return bestIdx;
}

const DIRS_8: readonly [number, number, number][] = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

/**
 * Water-only 8-connected A* pathfinder on `WaterNavGrid`.
 * Returns a simplified list of world (x, z) water waypoints, or `null` if the
 * destination is on land (more than 3 cells from open water) or unreachable.
 */
export function findWaterPath(
  nav: WaterNavGrid,
  startX: number,
  startZ: number,
  goalX: number,
  goalZ: number,
): { x: number; z: number }[] | null {
  if (goalX < 0 || goalZ < 0 || goalX > nav.maxX || goalZ > nav.maxZ) return null;

  const sc = Math.floor(startX / nav.cellSize);
  const sr = Math.floor(startZ / nav.cellSize);
  const gc = Math.floor(goalX / nav.cellSize);
  const gr = Math.floor(goalZ / nav.cellSize);

  const startIdx = findNearestWalkableCell(nav, sc, sr, 4);
  const goalIdx = findNearestWalkableCell(nav, gc, gr, 2);
  if (startIdx < 0 || goalIdx < 0) return null;

  if (startIdx === goalIdx) {
    const gx = (goalIdx % nav.cols + 0.5) * nav.cellSize;
    const gz = (Math.floor(goalIdx / nav.cols) + 0.5) * nav.cellSize;
    return [{ x: gx, z: gz }];
  }

  nav.searchId = (nav.searchId + 1) >>> 0;
  if (nav.searchId === 0) {
    nav.stamp.fill(0);
    nav.searchId = 1;
  }
  const sid = nav.searchId;
  const cols = nav.cols;
  const rows = nav.rows;
  const walkable = nav.walkable;
  const gScore = nav.gScore;
  const fScore = nav.fScore;
  const parent = nav.parent;
  const stamp = nav.stamp;

  const goalC = goalIdx % cols;
  const goalR = Math.floor(goalIdx / cols);

  // Compact binary min-heap of open cell indices
  const open: number[] = [startIdx];
  const closed = new Uint8Array(cols * rows);
  stamp[startIdx] = sid;
  gScore[startIdx] = 0;
  fScore[startIdx] = Math.hypot(goalC - (startIdx % cols), goalR - Math.floor(startIdx / cols));
  parent[startIdx] = -1;

  const heapPush = (idx: number) => {
    open.push(idx);
    let i = open.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (fScore[open[p]] <= fScore[open[i]]) break;
      const tmp = open[p];
      open[p] = open[i];
      open[i] = tmp;
      i = p;
    }
  };
  const heapPop = (): number => {
    const top = open[0];
    const last = open.pop()!;
    if (open.length > 0) {
      open[0] = last;
      let i = 0;
      const n = open.length;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let sm = i;
        if (l < n && fScore[open[l]] < fScore[open[sm]]) sm = l;
        if (r < n && fScore[open[r]] < fScore[open[sm]]) sm = r;
        if (sm === i) break;
        const tmp = open[i];
        open[i] = open[sm];
        open[sm] = tmp;
        i = sm;
      }
    }
    return top;
  };

  let found = false;
  let expansions = 0;
  while (open.length > 0 && expansions < 16000) {
    expansions++;
    const cur = heapPop();
    if (cur === goalIdx) {
      found = true;
      break;
    }
    if (closed[cur]) continue;
    closed[cur] = 1;

    const cc = cur % cols;
    const cr = Math.floor(cur / cols);
    const curG = gScore[cur];

    for (let d = 0; d < 8; d++) {
      const [dc, dr, cost] = DIRS_8[d];
      const nc = cc + dc;
      const nr = cr + dr;
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
      const nIdx = nr * cols + nc;
      if (!walkable[nIdx] || closed[nIdx]) continue;
      // Prevent corner-cutting across land corners on diagonal moves
      if (dc !== 0 && dr !== 0) {
        if (!walkable[cr * cols + nc] || !walkable[nr * cols + cc]) continue;
      }
      const nextG = curG + cost;
      if (stamp[nIdx] !== sid || nextG < gScore[nIdx]) {
        stamp[nIdx] = sid;
        gScore[nIdx] = nextG;
        fScore[nIdx] = nextG + Math.hypot(goalC - nc, goalR - nr);
        parent[nIdx] = cur;
        heapPush(nIdx);
      }
    }
  }

  if (!found) return null;

  // Reconstruct raw cell path
  const raw: { x: number; z: number }[] = [];
  let cur = goalIdx;
  while (cur !== -1) {
    raw.push({
      x: (cur % cols + 0.5) * nav.cellSize,
      z: (Math.floor(cur / cols) + 0.5) * nav.cellSize,
    });
    cur = parent[cur];
  }
  raw.reverse();
  if (raw.length > 1) raw.shift(); // skip start cell

  // Simplify collinear / close waypoints for smooth ship turns
  const simplified: { x: number; z: number }[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (i === 0 || i === raw.length - 1 || i % 3 === 0) {
      simplified.push(raw[i]);
    }
  }
  return simplified;
}

export function createNavalShip(
  id: number,
  side: ShipSide,
  shipClass: ShipClassId,
  spawnX: number,
  spawnZ: number,
  headingRad: number,
): NavalShip {
  const spec = CONFIG.naval.ships[shipClass];
  const seaY = CONFIG.terrain.seaLevel;
  const pos = vec3(spawnX, seaY, spawnZ);
  const prefix = side === 'friendly' ? 'TF' : 'OPFOR';
  return {
    id,
    side,
    shipClass,
    callsign: `${prefix}-${spec.shortName}-${id}`,
    cost: spec.cost,
    status: 'active',
    pos: cloneVec3(pos),
    prevPos: cloneVec3(pos),
    spawnPos: cloneVec3(pos),
    spawnHeadingRad: headingRad,
    headingRad,
    speed: 0,
    hp: spec.maxHp,
    maxHp: spec.maxHp,
    radius: spec.radius,
    waypoints: [],
    wpIndex: 0,
    sinkProgress: 0,
    listAngleRad: 0,
    radarAngleDeg: (id * 47) % 360,
    turretYawDeg: 0,
    vlsOpenTimer: 0,
    cruiseMissiles: spec.cruiseMissiles,
    maxCruiseMissiles: spec.cruiseMissiles,
    cruiseCooldown: 1.5,
    rearmTimer: 0,
    gunCooldown: 0,
    aaCooldown: 0,
    detectedByFriendly: side === 'friendly',
    manualTargetShipId: null,
    currentTargetShipId: null,
    currentTargetAirId: null,
    attackedByShipId: null,
    attackedTimer: 0,
    aiAccum: 0,
  };
}

/** Pick a clean offshore deployment position for a newly bought friendly warship. */
export function pickFriendlyShipSpawn(
  nav: WaterNavGrid,
  existing: readonly NavalShip[],
  shipClass: ShipClassId,
): { x: number; z: number } {
  const baseZ = shipClass === 'carrier' ? 3350 : 2800;
  const baseX = shipClass === 'carrier' ? 4350 : 3950;
  for (let attempt = 0; attempt < 24; attempt++) {
    const col = attempt % 4;
    const row = Math.floor(attempt / 4);
    const x = Math.min(nav.maxX - 240, baseX + col * 260);
    const z = Math.max(400, Math.min(nav.maxZ - 260, baseZ - row * 280 + (col % 2) * 90));
    if (!isNavigableWater(nav, x, z)) continue;
    let clear = true;
    for (const s of existing) {
      if (s.status === 'sunk') continue;
      if (Math.hypot(s.pos.x - x, s.pos.z - z) < s.radius + CONFIG.naval.ships[shipClass].radius + 60) {
        clear = false;
        break;
      }
    }
    if (clear) return { x, z };
  }
  return { x: 4400, z: 3100 };
}

/** Spawn the configured enemy fleet in formation in the northern offshore theatre. */
export function spawnEnemyFleet(
  nav: WaterNavGrid,
  counts: Record<ShipClassId, number>,
  startId: number,
): NavalShip[] {
  const out: NavalShip[] = [];
  let nextId = startId;
  const order: ShipClassId[] = ['carrier', 'large', 'medium', 'small'];
  let slot = 0;

  for (const cls of order) {
    const n = Math.max(0, Math.min(CONFIG.naval.ships[cls].maxPerSide, counts[cls] | 0));
    for (let i = 0; i < n; i++) {
      const col = slot % 4;
      const row = Math.floor(slot / 4);
      let x = Math.min(nav.maxX - 260, 4250 + col * 320);
      let z = Math.max(260, 420 + row * 340 + (col % 2) * 80);
      if (!isNavigableWater(nav, x, z)) {
        const cell = findNearestWalkableCell(
          nav,
          Math.floor(x / nav.cellSize),
          Math.floor(z / nav.cellSize),
          8,
        );
        if (cell >= 0) {
          x = (cell % nav.cols + 0.5) * nav.cellSize;
          z = (Math.floor(cell / nav.cols) + 0.5) * nav.cellSize;
        }
      }
      // Face South (+Z, heading = 0) into the theatre
      const ship = createNavalShip(nextId++, 'enemy', cls, x, z, 0);
      // Initial patrol waypoint southward into the mid-sea battle zone
      const goalZ = Math.min(nav.maxZ - 650, z + 1500 + row * 120);
      const path = findWaterPath(nav, x, z, x, goalZ);
      if (path) {
        ship.waypoints = path;
        ship.wpIndex = 0;
      }
      out.push(ship);
      slot++;
    }
  }
  return out;
}

function wrapAngle(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

/**
 * Step all friendly & enemy warships on the 60 Hz fixed timestep:
 * - Follows water-only A* waypoints with smooth turning & acceleration.
 * - Applies ship-to-ship separation/avoidance so hulls never stack.
 * - Enforces hard water-grid containment (never crosses onto land).
 * - Animates damaged listing and smooth sinking when hp <= 0.
 */
export function stepNavalFleet(ships: NavalShip[], nav: WaterNavGrid, dt: number): void {
  const seaY = CONFIG.terrain.seaLevel;
  const sinkDur = CONFIG.naval.sinkingDurationSec;
  const sinkDepth = CONFIG.naval.sinkDepthM;
  const sepBuf = CONFIG.naval.separationBufferM;

  for (let i = 0; i < ships.length; i++) {
    const s = ships[i];
    if (s.status === 'sunk') continue;

    s.prevPos.x = s.pos.x;
    s.prevPos.y = s.pos.y;
    s.prevPos.z = s.pos.z;

    if (s.status === 'sinking') {
      s.speed *= Math.max(0, 1 - dt * 1.4);
      s.sinkProgress = Math.min(1, s.sinkProgress + dt / sinkDur);
      s.pos.y = seaY - s.sinkProgress * sinkDepth;
      s.listAngleRad = s.sinkProgress * 0.58;
      if (s.sinkProgress >= 1) {
        s.status = 'sunk';
      }
      continue;
    }

    const spec = CONFIG.naval.ships[s.shipClass];
    s.radarAngleDeg = (s.radarAngleDeg + dt * 65) % 360;
    if (s.gunCooldown > 0) s.gunCooldown = Math.max(0, s.gunCooldown - dt);
    if (s.aaCooldown > 0) s.aaCooldown = Math.max(0, s.aaCooldown - dt);
    if (s.cruiseCooldown > 0) s.cruiseCooldown = Math.max(0, s.cruiseCooldown - dt);
    if (s.vlsOpenTimer > 0) s.vlsOpenTimer = Math.max(0, s.vlsOpenTimer - dt);
    if (s.attackedTimer > 0) {
      s.attackedTimer = Math.max(0, s.attackedTimer - dt);
      if (s.attackedTimer <= 0) s.attackedByShipId = null;
    }

    // Subtle visual list when damaged (< 50% HP)
    const dmgFrac = 1 - s.hp / Math.max(1, s.maxHp);
    const targetList = dmgFrac > 0.45 ? (dmgFrac - 0.45) * 0.22 : 0;
    s.listAngleRad += (targetList - s.listAngleRad) * Math.min(1, dt * 3);

    // 10 Hz tactical maneuvering AI for enemy warships (prevents stray/idle destroyers!)
    if (s.side === 'enemy') {
      s.aiAccum += dt;
      if (s.aiAccum + 1e-6 >= 0.1) {
        s.aiAccum -= 0.1;
        const needsOrder = s.wpIndex >= s.waypoints.length;
        if (needsOrder) {
          // Find nearest active friendly warship to engage
          let nearestFriendly: NavalShip | null = null;
          let bestDistSq = Infinity;
          for (let j = 0; j < ships.length; j++) {
            const o = ships[j];
            if (o.status !== 'active' || o.side !== 'friendly') continue;
            const dSq = (o.pos.x - s.pos.x) ** 2 + (o.pos.z - s.pos.z) ** 2;
            if (dSq < bestDistSq) {
              bestDistSq = dSq;
              nearestFriendly = o;
            }
          }

          if (s.shipClass === 'carrier') {
            // Enemy carrier maintains safe offshore standoff patrol in northern/central sea
            const targetZ = Math.max(550, Math.min(2200, s.pos.z < 1300 ? 1850 : 750));
            const targetX = Math.max(4650, Math.min(nav.maxX - 320, s.pos.x));
            const p = findWaterPath(nav, s.pos.x, s.pos.z, targetX, targetZ);
            if (p && p.length > 0) {
              s.waypoints = p;
              s.wpIndex = 0;
            }
          } else if (nearestFriendly) {
            const dist = Math.sqrt(bestDistSq);
            const desiredRange =
              s.shipClass === 'large' && s.cruiseMissiles > 0
                ? 1100
                : Math.max(380, spec.gunRange * 0.72);
            if (dist > desiredRange + 90) {
              // Close to engagement range along a water-only A* path
              const dx = s.pos.x - nearestFriendly.pos.x;
              const dz = s.pos.z - nearestFriendly.pos.z;
              const gx = nearestFriendly.pos.x + (dx / Math.max(1, dist)) * desiredRange;
              const gz = nearestFriendly.pos.z + (dz / Math.max(1, dist)) * desiredRange;
              const p = findWaterPath(nav, s.pos.x, s.pos.z, gx, gz);
              if (p && p.length > 0) {
                s.waypoints = p;
                s.wpIndex = 0;
              }
            }
          } else {
            // No friendly ships -> press toward coastal port / offshore strike line
            const p = findWaterPath(nav, s.pos.x, s.pos.z, 3850, 2650);
            if (p && p.length > 0) {
              s.waypoints = p;
              s.wpIndex = 0;
            }
          }
        }
      }
    }

    // 1. Desired velocity toward current waypoint
    let desiredX = 0;
    let desiredZ = 0;
    let hasGoal = false;

    if (s.wpIndex < s.waypoints.length) {
      const wp = s.waypoints[s.wpIndex];
      const dx = wp.x - s.pos.x;
      const dz = wp.z - s.pos.z;
      const dist = Math.hypot(dx, dz);
      const arriveDist = s.wpIndex === s.waypoints.length - 1 ? 36 : 72;
      if (dist <= arriveDist) {
        s.wpIndex++;
      } else {
        desiredX = dx / dist;
        desiredZ = dz / dist;
        hasGoal = true;
      }
    }

    // 2. Ship-to-ship separation / avoidance (keeps fleets cleanly spaced!)
    let sepX = 0;
    let sepZ = 0;
    for (let j = 0; j < ships.length; j++) {
      if (i === j) continue;
      const o = ships[j];
      if (o.status !== 'active') continue;
      const dx = s.pos.x - o.pos.x;
      const dz = s.pos.z - o.pos.z;
      const dist = Math.hypot(dx, dz);
      const minSep = s.radius + o.radius + sepBuf;
      if (dist < minSep && dist > 1e-3) {
        const push = (minSep - dist) / minSep;
        sepX += (dx / dist) * push * 1.45;
        sepZ += (dz / dist) * push * 1.45;
      }
    }

    const steerX = desiredX + sepX;
    const steerZ = desiredZ + sepZ;
    const steerMag = Math.hypot(steerX, steerZ);

    if (hasGoal || steerMag > 0.12) {
      const targetHeading = Math.atan2(steerX, steerZ);
      const diff = wrapAngle(targetHeading - s.headingRad);
      const maxTurn = spec.turnRateRad * dt;
      s.headingRad = wrapAngle(s.headingRad + Math.max(-maxTurn, Math.min(maxTurn, diff)));

      const alignFactor = Math.max(0.25, Math.cos(Math.min(Math.PI * 0.5, Math.abs(diff))));
      const targetSpeed = (hasGoal ? spec.speed : spec.speed * 0.45) * alignFactor;
      s.speed += (targetSpeed - s.speed) * Math.min(1, dt * 2.2);
    } else {
      s.speed *= Math.max(0, 1 - dt * 1.8);
      if (s.speed < 0.2) s.speed = 0;
    }

    if (s.speed > 0.05) {
      const nx = s.pos.x + Math.sin(s.headingRad) * s.speed * dt;
      const nz = s.pos.z + Math.cos(s.headingRad) * s.speed * dt;
      // Hard water-grid containment: never cross onto land or outside sea bounds!
      if (isNavigableWater(nav, nx, nz)) {
        s.pos.x = nx;
        s.pos.z = nz;
      } else if (isNavigableWater(nav, nx, s.pos.z)) {
        s.pos.x = nx;
      } else if (isNavigableWater(nav, s.pos.x, nz)) {
        s.pos.z = nz;
      } else {
        s.speed = 0;
      }
    }
    s.pos.y = seaY;
  }
}
