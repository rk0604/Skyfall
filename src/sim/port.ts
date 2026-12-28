import { CONFIG } from '../config';
import { mulberry32 } from './rng';
import { cloneVec3, vec3, type Vec3 } from './vec3';

export type ShipPhase = 'approaching' | 'docked' | 'departing' | 'departed' | 'destroyed';

export interface PortCraneState {
  readonly id: number;
  readonly berthIndex: number;
  readonly pos: Vec3;
  readonly hitRadius: number;
  hp: number;
  readonly maxHp: number;
  destroyed: boolean;
  /** Oscillating trolley/hook animation phase (radians). */
  trolleyPhase: number;
  activeShipId: number | null;
}

export interface CargoShipState {
  readonly id: number;
  readonly berthIndex: number;
  phase: ShipPhase;
  pos: Vec3;
  prevPos: Vec3;
  dir: Vec3;
  readonly dockPos: Vec3;
  readonly hitRadius: number;
  hp: number;
  readonly maxHp: number;
  /** 0..1 unloading progress; payment triggers ONLY when reaching 1.0 with a working crane. */
  unloadProgress: number;
  paid: boolean;
  /** Visual container stack count (drops as unloading progresses). */
  readonly initialContainers: number;
  /** True if currently docked at a berth whose crane was destroyed mid-unload. */
  stalledNoCrane: boolean;
}

export interface PortPaymentEvent {
  readonly id: number;
  readonly shipId: number;
  readonly amount: number;
  readonly pos: Vec3;
  readonly time: number;
}

export interface PortState {
  readonly quayX: number;
  readonly z: number;
  readonly groundY: number;
  readonly cranes: PortCraneState[];
  readonly ships: CargoShipState[];
  readonly recentPayments: PortPaymentEvent[];
  nextShipId: number;
  nextPaymentId: number;
  spawnTimer: number;
  totalEarned: number;
  shipsCompleted: number;
  shipsLost: number;
  cranesLost: number;
  readonly rng: () => number;
}

export function createPortState(seed: number = CONFIG.terrain.seed): PortState {
  const P = CONFIG.port;
  const cranes: PortCraneState[] = P.berthsZ.map((bz, idx) => ({
    id: idx + 1,
    berthIndex: idx,
    pos: vec3(P.quayX + 10, P.groundY, bz),
    hitRadius: P.craneHitRadius,
    hp: P.craneMaxHp,
    maxHp: P.craneMaxHp,
    destroyed: false,
    trolleyPhase: idx * 1.4,
    activeShipId: null,
  }));

  return {
    quayX: P.quayX,
    z: P.z,
    groundY: P.groundY,
    cranes,
    ships: [],
    recentPayments: [],
    nextShipId: 1,
    nextPaymentId: 1,
    spawnTimer: P.initialSpawnDelaySec,
    totalEarned: 0,
    shipsCompleted: 0,
    shipsLost: 0,
    cranesLost: 0,
    rng: mulberry32((seed ^ 0x4c9e1a37) >>> 0),
  };
}

export function workingCraneCount(port: PortState): number {
  let n = 0;
  for (let i = 0; i < port.cranes.length; i++) {
    if (!port.cranes[i].destroyed) n++;
  }
  return n;
}

export function activeShipCount(port: PortState): number {
  let n = 0;
  for (let i = 0; i < port.ships.length; i++) {
    const p = port.ships[i].phase;
    if (p === 'approaching' || p === 'docked' || p === 'departing') n++;
  }
  return n;
}

/** Pick an unoccupied berth whose crane is still working. */
function pickFreeWorkingBerth(port: PortState): number {
  const occupied = new Set<number>();
  for (const s of port.ships) {
    if (s.phase === 'approaching' || s.phase === 'docked') {
      occupied.add(s.berthIndex);
    }
  }
  const candidates: number[] = [];
  for (const c of port.cranes) {
    if (!c.destroyed && !occupied.has(c.berthIndex)) {
      candidates.push(c.berthIndex);
    }
  }
  if (candidates.length === 0) return -1;
  const pick = Math.floor(port.rng() * candidates.length);
  return candidates[pick];
}

export function spawnCargoShip(port: PortState): CargoShipState | null {
  const P = CONFIG.port;
  if (activeShipCount(port) >= P.maxActiveShips) return null;
  const berthIdx = pickFreeWorkingBerth(port);
  if (berthIdx < 0) return null;

  const berthZ = P.berthsZ[berthIdx];
  const seaY = CONFIG.terrain.seaLevel;
  const startX = P.shipApproachX + port.rng() * 60;
  const startZ = berthZ + (port.rng() - 0.5) * 40;
  const dockPos = vec3(P.quayX + P.shipDockOffsetX, seaY, berthZ);
  const startPos = vec3(startX, seaY, startZ);

  const ship: CargoShipState = {
    id: port.nextShipId++,
    berthIndex: berthIdx,
    phase: 'approaching',
    pos: cloneVec3(startPos),
    prevPos: cloneVec3(startPos),
    dir: vec3(-1, 0, 0),
    dockPos,
    hitRadius: P.shipHitRadius,
    hp: P.shipMaxHp,
    maxHp: P.shipMaxHp,
    unloadProgress: 0,
    paid: false,
    initialContainers: 6,
    stalledNoCrane: false,
  };
  port.ships.push(ship);
  return ship;
}

/** Damage a port crane; returns true if the crane was newly destroyed. */
export function damageCrane(port: PortState, craneId: number, damage = 1): boolean {
  const crane = port.cranes.find((c) => c.id === craneId);
  if (!crane || crane.destroyed) return false;
  crane.hp = Math.max(0, crane.hp - damage);
  if (crane.hp <= 0) {
    crane.destroyed = true;
    crane.activeShipId = null;
    port.cranesLost += 1;
    return true;
  }
  return false;
}

/** Damage a cargo ship; returns true if the ship was newly destroyed. */
export function damageShip(port: PortState, shipId: number, damage = 1): boolean {
  const ship = port.ships.find((s) => s.id === shipId);
  if (!ship || ship.phase === 'destroyed' || ship.phase === 'departed') return false;
  ship.hp = Math.max(0, ship.hp - damage);
  if (ship.hp <= 0) {
    ship.phase = 'destroyed';
    port.shipsLost += 1;
    const crane = port.cranes[ship.berthIndex];
    if (crane && crane.activeShipId === ship.id) {
      crane.activeShipId = null;
    }
    return true;
  }
  return false;
}

/**
 * Advance coastal port cranes and cargo ships by fixed step `dt`.
 * - Ships arrive from the eastern ocean, dock at a berth with a working crane,
 *   unload only while that crane is intact, pay ONLY when unloading finishes,
 *   then depart back to sea.
 * - `allowPayments` is true during active waves (false during ambient setup preview).
 */
export function stepPort(
  port: PortState,
  dt: number,
  worldTime: number,
  allowPayments: boolean,
  onPayment?: (ev: PortPaymentEvent) => void,
): void {
  const P = CONFIG.port;

  // 1. Spawn new cargo ships up to maxActiveShips when at least one working berth is free.
  if (workingCraneCount(port) > 0 && activeShipCount(port) < P.maxActiveShips) {
    port.spawnTimer -= dt;
    if (port.spawnTimer <= 0) {
      const spawned = spawnCargoShip(port);
      port.spawnTimer = spawned ? P.spawnIntervalSec : 3.0;
    }
  }

  // 2. Step each active ship.
  for (let i = 0; i < port.ships.length; i++) {
    const ship = port.ships[i];
    if (ship.phase === 'departed' || ship.phase === 'destroyed') continue;

    ship.prevPos.x = ship.pos.x;
    ship.prevPos.y = ship.pos.y;
    ship.prevPos.z = ship.pos.z;

    const crane = port.cranes[ship.berthIndex];

    if (ship.phase === 'approaching') {
      // If our assigned crane was destroyed while approaching, turn away cleanly.
      if (!crane || crane.destroyed) {
        ship.phase = 'departing';
        continue;
      }
      const dx = ship.dockPos.x - ship.pos.x;
      const dz = ship.dockPos.z - ship.pos.z;
      const dist = Math.hypot(dx, dz);
      const step = P.shipSpeed * dt;
      if (dist <= step + 0.5) {
        ship.pos.x = ship.dockPos.x;
        ship.pos.z = ship.dockPos.z;
        ship.dir.x = 0;
        ship.dir.y = 0;
        ship.dir.z = -1; // aligned parallel to the north-south quay
        ship.phase = 'docked';
        crane.activeShipId = ship.id;
      } else {
        ship.dir.x = dx / dist;
        ship.dir.y = 0;
        ship.dir.z = dz / dist;
        ship.pos.x += ship.dir.x * step;
        ship.pos.z += ship.dir.z * step;
      }
    } else if (ship.phase === 'docked') {
      if (!crane || crane.destroyed) {
        // Unloading requires a working crane — halt immediately!
        ship.stalledNoCrane = true;
        continue;
      }
      ship.stalledNoCrane = false;
      crane.activeShipId = ship.id;

      if (allowPayments) {
        ship.unloadProgress = Math.min(1, ship.unloadProgress + dt / Math.max(0.5, P.unloadDurationSec));
        if (ship.unloadProgress >= 1 && !ship.paid) {
          ship.paid = true;
          port.totalEarned += P.paymentPerShip;
          port.shipsCompleted += 1;
          crane.activeShipId = null;
          ship.phase = 'departing';
          const ev: PortPaymentEvent = {
            id: port.nextPaymentId++,
            shipId: ship.id,
            amount: P.paymentPerShip,
            pos: cloneVec3(ship.pos),
            time: worldTime,
          };
          port.recentPayments.push(ev);
          if (port.recentPayments.length > 12) port.recentPayments.shift();
          onPayment?.(ev);
        }
      }
    } else if (ship.phase === 'departing') {
      const step = P.shipSpeed * 1.15 * dt;
      ship.dir.x = 1;
      ship.dir.y = 0;
      ship.dir.z = 0;
      ship.pos.x += step;
      if (ship.pos.x >= P.shipApproachX + 120) {
        ship.phase = 'departed';
      }
    }
  }

  // 3. Animate working gantry cranes (faster when actively unloading a docked ship).
  for (let i = 0; i < port.cranes.length; i++) {
    const c = port.cranes[i];
    if (c.destroyed) continue;
    const busy = c.activeShipId !== null;
    c.trolleyPhase += dt * (busy ? P.craneTrolleySpeed : P.craneTrolleySpeed * 0.2);
  }
}
