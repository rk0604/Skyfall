import { CONFIG } from '../config';
import { hasLineOfSight } from './los';
import { losHeightAt, type Terrain } from './terrain';
import {
  addVec3,
  cloneVec3,
  distVec3,
  normalizeVec3,
  scaleVec3,
  subVec3,
  vec3,
  type Vec3,
} from './vec3';

export type FriendlyAirUnitKind = 'rafale' | 'awacs';

export type AirUnitPhase =
  | 'parked'
  | 'takeoff'
  | 'transit'
  | 'patrol'
  | 'engaging'
  | 'rtb'
  | 'landing'
  | 'rearming'
  | 'grounded'
  | 'destroyed';

export interface FriendlyAirUnit {
  readonly id: number;
  readonly kind: FriendlyAirUnitKind;
  readonly callsign: string;
  readonly cost: number;
  phase: AirUnitPhase;
  pos: Vec3;
  prevPos: Vec3;
  dir: Vec3;
  speed: number;
  bankRad: number;
  gear: number;
  throttle: number;
  hp: number;
  readonly maxHp: number;
  ammo: number;
  readonly maxAmmo: number;
  fuelSec: number;
  readonly maxFuelSec: number;
  rearmTimer: number;
  fireCooldown: number;
  readonly parkPos: Vec3;
  patrolCenter: Vec3 | null;
  assignedTargetMissileId: number | null;
  orbitAngle: number;
  rotodomeAngle: number;
  aiAccum: number;
}

export interface AwacsTrackEval {
  readonly tracked: boolean;
  readonly scanIntervalSec: number;
  readonly decoyRevealMult: number;
}

/**
 * 9E: Airborne AWACS detection using the EXACT same `hasLineOfSight()` function
 * as ground radars and coverage shading. Because AWACS flies at 340 m altitude,
 * it looks down over mountain ridges and jungle canopy — and its coverage is
 * immediately lost if the AWACS is destroyed or grounded.
 */
export function evaluateAwacsTracking(
  airUnits: readonly FriendlyAirUnit[],
  terrain: Terrain,
  targetPos: Vec3,
): AwacsTrackEval {
  const cfg = CONFIG.airforce.awacs;
  const rangeSq = cfg.radarRange * cfg.radarRange;
  let tracked = false;

  for (let i = 0; i < airUnits.length; i++) {
    const u = airUnits[i];
    if (u.kind !== 'awacs') continue;
    if (
      u.phase !== 'transit' &&
      u.phase !== 'patrol' &&
      u.phase !== 'rtb'
    ) {
      continue;
    }
    const dx = u.pos.x - targetPos.x;
    const dz = u.pos.z - targetPos.z;
    if (dx * dx + dz * dz > rangeSq) continue;
    if (hasLineOfSight(terrain, u.pos, targetPos)) {
      tracked = true;
      break;
    }
  }

  return {
    tracked,
    scanIntervalSec: tracked ? cfg.scanIntervalSec : Infinity,
    decoyRevealMult: tracked ? cfg.decoyRevealMult : 1.0,
  };
}

export function createAirUnit(
  id: number,
  kind: FriendlyAirUnitKind,
  slotIndex: number,
  runwayDamaged: boolean,
): FriendlyAirUnit {
  const A = CONFIG.airport;
  const gy = A.groundY;
  const isRafale = kind === 'rafale';
  const rCfg = CONFIG.airforce.rafale;
  const aCfg = CONFIG.airforce.awacs;

  // Arrange parked Rafales along the west/north apron, AWACS along the east apron.
  const parkX = isRafale
    ? A.runwayStartX + 36 + (slotIndex % 4) * 44
    : A.runwayEndX - 50 - (slotIndex % 2) * 68;
  const parkZ = isRafale
    ? A.runwayZ - 58 - Math.floor(slotIndex / 4) * 34
    : A.runwayZ - 76;
  const parkPos = vec3(parkX, gy + 3.2, parkZ);

  return {
    id,
    kind,
    callsign: isRafale ? `RAFALE-${id}` : `AWACS-${id}`,
    cost: isRafale ? rCfg.cost : aCfg.cost,
    phase: runwayDamaged ? 'grounded' : 'parked',
    pos: cloneVec3(parkPos),
    prevPos: cloneVec3(parkPos),
    dir: vec3(1, 0, 0),
    speed: 0,
    bankRad: 0,
    gear: 1,
    throttle: 0.15,
    hp: isRafale ? rCfg.maxHp : aCfg.maxHp,
    maxHp: isRafale ? rCfg.maxHp : aCfg.maxHp,
    ammo: isRafale ? rCfg.ammo : 0,
    maxAmmo: isRafale ? rCfg.ammo : 0,
    fuelSec: isRafale ? rCfg.maxFuelSec : aCfg.maxFuelSec,
    maxFuelSec: isRafale ? rCfg.maxFuelSec : aCfg.maxFuelSec,
    rearmTimer: 0,
    fireCooldown: 0,
    parkPos,
    patrolCenter: null,
    assignedTargetMissileId: null,
    orbitAngle: slotIndex * 1.1,
    rotodomeAngle: 0,
    aiAccum: 0,
  };
}

export function isAirUnitAirborne(u: FriendlyAirUnit): boolean {
  return (
    u.phase === 'takeoff' ||
    u.phase === 'transit' ||
    u.phase === 'patrol' ||
    u.phase === 'engaging' ||
    u.phase === 'rtb' ||
    u.phase === 'landing'
  );
}

function safeAlt(terrain: Terrain, x: number, z: number, preferred: number): number {
  const cx = Math.min(terrain.width - 4, Math.max(4, x));
  const cz = Math.min(terrain.depth - 4, Math.max(4, z));
  const ground = losHeightAt(terrain, cx, cz);
  return Math.min(CONFIG.airspace.maxAltitude - 10, Math.max(preferred, ground + 26));
}

function steerUnitToward(
  u: FriendlyAirUnit,
  goal: Vec3,
  targetSpeed: number,
  maxTurnRate: number,
  dt: number,
): number {
  const toGoal = subVec3(goal, u.pos);
  const dist = distVec3(u.pos, goal);
  if (dist < 1e-3) return 0;

  const desired = normalizeVec3(toGoal);
  const curYaw = Math.atan2(u.dir.x, u.dir.z);
  const desYaw = Math.atan2(desired.x, desired.z);
  let dYaw = desYaw - curYaw;
  while (dYaw > Math.PI) dYaw -= Math.PI * 2;
  while (dYaw < -Math.PI) dYaw += Math.PI * 2;

  const maxStep = maxTurnRate * dt;
  const clampedYaw = Math.max(-maxStep, Math.min(maxStep, dYaw));
  const nextYaw = curYaw + clampedYaw;

  const blendY = Math.min(1, dt * 3.0);
  const nextY = u.dir.y + (desired.y - u.dir.y) * blendY;
  const horiz = Math.sqrt(Math.max(0.01, 1 - nextY * nextY));
  u.dir = normalizeVec3(vec3(Math.sin(nextYaw) * horiz, nextY, Math.cos(nextYaw) * horiz));

  // Smooth banking angle proportional to turn rate
  const targetBank = Math.max(-0.78, Math.min(0.78, -dYaw * 1.4));
  u.bankRad += (targetBank - u.bankRad) * Math.min(1, dt * 6);

  u.speed += (targetSpeed - u.speed) * Math.min(1, dt * 3.5);
  u.pos = addVec3(u.pos, scaleVec3(u.dir, u.speed * dt));
  return dist;
}

export interface AirThreatTarget {
  readonly id: number;
  readonly pos: Vec3;
  readonly tracked: boolean;
  readonly isDecoy: boolean;
}

export interface StepAirForceContext {
  readonly airUnits: FriendlyAirUnit[];
  readonly terrain: Terrain;
  readonly runwayDamaged: boolean;
  readonly threats: readonly AirThreatTarget[];
  readonly onFireRafaleAam: (rafale: FriendlyAirUnit, targetMissileId: number) => boolean;
}

/**
 * Step all player-owned Rafales and AWACS on the 60 Hz fixed timestep,
 * with AI target-acquisition & RTB decisions throttled to 10 Hz.
 */
export function stepAirForce(ctx: StepAirForceContext, dt: number): void {
  const { airUnits, terrain, runwayDamaged, threats, onFireRafaleAam } = ctx;
  const A = CONFIG.airport;
  const gy = A.groundY;
  const rCfg = CONFIG.airforce.rafale;
  const aCfg = CONFIG.airforce.awacs;

  for (let i = 0; i < airUnits.length; i++) {
    const u = airUnits[i];
    if (u.phase === 'destroyed') continue;

    u.prevPos.x = u.pos.x;
    u.prevPos.y = u.pos.y;
    u.prevPos.z = u.pos.z;

    if (u.fireCooldown > 0) u.fireCooldown = Math.max(0, u.fireCooldown - dt);
    if (u.kind === 'awacs' && isAirUnitAirborne(u)) {
      u.rotodomeAngle = (u.rotodomeAngle + dt * 1.8) % (Math.PI * 2);
    }

    // Grounded / parked runway check
    if (u.phase === 'parked' || u.phase === 'grounded') {
      u.speed = 0;
      u.gear = 1;
      u.bankRad = 0;
      u.throttle = 0.12;
      u.phase = runwayDamaged ? 'grounded' : 'parked';
      continue;
    }

    if (u.phase === 'rearming') {
      u.speed = 0;
      u.gear = 1;
      u.bankRad = 0;
      u.throttle = 0.15;
      u.rearmTimer -= dt;
      if (u.rearmTimer <= 0) {
        u.ammo = u.maxAmmo;
        u.fuelSec = u.maxFuelSec;
        u.rearmTimer = 0;
        u.assignedTargetMissileId = null;
        if (runwayDamaged) {
          u.phase = 'grounded';
        } else if (u.patrolCenter) {
          // Immediately relaunch to resume standing patrol/AWACS orbit!
          u.phase = 'takeoff';
          u.pos = vec3(A.runwayStartX + 24, gy + 3.2, A.runwayZ);
          u.dir = vec3(1, 0, 0);
        } else {
          u.phase = 'parked';
        }
      }
      continue;
    }

    // Airborne fuel consumption
    const isRafale = u.kind === 'rafale';
    const cruiseSpeed = isRafale ? rCfg.speed : aCfg.speed;
    const cruiseAlt = isRafale ? rCfg.cruiseAlt : aCfg.cruiseAlt;
    const rtbFuel = isRafale ? rCfg.rtbFuelSec : aCfg.rtbFuelSec;
    const turnRate = isRafale ? 1.55 : 0.65;

    if (u.phase !== 'takeoff' && u.phase !== 'landing') {
      u.fuelSec = Math.max(0, u.fuelSec - dt);
    }

    if (u.phase === 'takeoff') {
      if (runwayDamaged && u.pos.y <= gy + 5) {
        // Abort takeoff if runway destroyed while rolling
        u.pos = cloneVec3(u.parkPos);
        u.speed = 0;
        u.phase = 'grounded';
        continue;
      }
      u.throttle = 1.0;
      u.speed = Math.min(cruiseSpeed, u.speed + (isRafale ? 135 : 72) * dt);
      const climbStart = A.runwayStartX + 260;
      const climbing = u.pos.x >= climbStart;
      u.dir = climbing ? normalizeVec3(vec3(1, isRafale ? 0.36 : 0.24, 0)) : vec3(1, 0, 0);
      u.pos = addVec3(u.pos, scaleVec3(u.dir, u.speed * dt));
      u.gear = Math.max(0, 1 - (u.pos.y - (gy + 3.2)) / 24);
      u.bankRad = 0;
      if (u.pos.y >= gy + 65) {
        u.gear = 0;
        u.phase = u.assignedTargetMissileId !== null ? 'engaging' : 'transit';
      }
      continue;
    }

    if (u.phase === 'landing') {
      if (runwayDamaged) {
        // Go around and hold in RTB orbit if runway gets hit on final
        u.phase = 'rtb';
        continue;
      }
      const touchdown = vec3(A.runwayEndX - 40, gy + 3.2, A.runwayZ);
      u.gear = 1;
      u.throttle = 0.25;
      const dist = steerUnitToward(u, touchdown, Math.max(55, cruiseSpeed * 0.42), 1.4, dt);
      if (dist <= 32) {
        u.pos = cloneVec3(u.parkPos);
        u.dir = vec3(1, 0, 0);
        u.speed = 0;
        u.bankRad = 0;
        u.phase = 'rearming';
        u.rearmTimer = isRafale ? rCfg.rearmTimeSec : aCfg.rearmTimeSec;
      }
      continue;
    }

    // 10 Hz AI decision loop for target selection, firing, and RTB transitions
    u.aiAccum += dt;
    if (u.aiAccum + 1e-6 >= 0.1) {
      u.aiAccum -= 0.1;

      const lowFuel = u.fuelSec <= rtbFuel;
      const winchester = isRafale && u.ammo <= 0;
      if ((lowFuel || winchester) && u.phase !== 'rtb') {
        u.phase = 'rtb';
        u.assignedTargetMissileId = null;
      }

      if (isRafale && (u.phase === 'patrol' || u.phase === 'transit' || u.phase === 'engaging')) {
        // Validate assigned target
        let target =
          u.assignedTargetMissileId !== null
            ? threats.find((t) => t.id === u.assignedTargetMissileId && t.tracked && !t.isDecoy)
            : undefined;

        if (!target) {
          u.assignedTargetMissileId = null;
          // Auto-pick nearest tracked real threat within engageRange of jet or patrol center
          let bestDistSq = rCfg.engageRange * rCfg.engageRange;
          for (let ti = 0; ti < threats.length; ti++) {
            const th = threats[ti];
            if (!th.tracked || th.isDecoy) continue;
            const dSq =
              (th.pos.x - u.pos.x) * (th.pos.x - u.pos.x) +
              (th.pos.z - u.pos.z) * (th.pos.z - u.pos.z);
            if (dSq < bestDistSq) {
              bestDistSq = dSq;
              target = th;
            }
          }
          if (target) {
            u.assignedTargetMissileId = target.id;
            u.phase = 'engaging';
          } else if (u.phase === 'engaging') {
            u.phase = u.patrolCenter ? 'patrol' : 'rtb';
          }
        }

        // Fire air-to-air missile if target is within engageRange and weapon is ready
        if (target && u.ammo > 0 && u.fireCooldown <= 0) {
          const d = distVec3(u.pos, target.pos);
          if (d <= rCfg.engageRange) {
            const fired = onFireRafaleAam(u, target.id);
            if (fired) {
              u.ammo -= 1;
              u.fireCooldown = rCfg.fireCooldownSec;
              if (u.ammo <= 0) {
                u.phase = 'rtb';
                u.assignedTargetMissileId = null;
              }
            }
          }
        }
      }
    }

    // 60 Hz continuous flight movement
    u.gear = 0;
    u.throttle = u.phase === 'engaging' ? 1.0 : 0.72;

    if (u.phase === 'engaging' && u.assignedTargetMissileId !== null) {
      const target = threats.find((t) => t.id === u.assignedTargetMissileId && t.tracked);
      if (target) {
        const goal = vec3(
          target.pos.x,
          safeAlt(terrain, target.pos.x, target.pos.z, Math.max(cruiseAlt, target.pos.y)),
          target.pos.z,
        );
        steerUnitToward(u, goal, cruiseSpeed * 1.12, turnRate * 1.2, dt);
      } else {
        u.phase = u.patrolCenter ? 'patrol' : 'rtb';
      }
    } else if (u.phase === 'transit') {
      const pc = u.patrolCenter ?? vec3(CONFIG.city.x, cruiseAlt, CONFIG.city.z - 600);
      const goal = vec3(pc.x, safeAlt(terrain, pc.x, pc.z, cruiseAlt), pc.z);
      const dist = steerUnitToward(u, goal, cruiseSpeed, turnRate, dt);
      const orbitR = isRafale ? rCfg.patrolOrbitRadius : aCfg.orbitRadius;
      if (dist <= orbitR * 1.15) {
        u.phase = 'patrol';
      }
    } else if (u.phase === 'patrol') {
      const pc = u.patrolCenter ?? vec3(CONFIG.city.x, cruiseAlt, CONFIG.city.z - 600);
      const orbitR = isRafale ? rCfg.patrolOrbitRadius : aCfg.orbitRadius;
      u.orbitAngle = (u.orbitAngle + (cruiseSpeed / orbitR) * dt) % (Math.PI * 2);
      const gx = pc.x + Math.cos(u.orbitAngle) * orbitR;
      const gz = pc.z + Math.sin(u.orbitAngle) * orbitR;
      const goal = vec3(gx, safeAlt(terrain, gx, gz, cruiseAlt), gz);
      steerUnitToward(u, goal, cruiseSpeed * 0.92, turnRate, dt);
    } else if (u.phase === 'rtb') {
      const approach = vec3(A.runwayStartX - 180, gy + 58, A.runwayZ);
      const dist = steerUnitToward(u, approach, cruiseSpeed * 0.88, turnRate, dt);
      if (dist <= 95 && !runwayDamaged) {
        u.phase = 'landing';
      }
    }
  }
}
