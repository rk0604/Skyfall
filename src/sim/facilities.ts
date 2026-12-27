import { CONFIG } from '../config';
import { mulberry32 } from './rng';
import { losHeightAt, type Terrain } from './terrain';
import { cloneVec3, distVec3, normalizeVec3, subVec3, vec3, type Vec3 } from './vec3';

export type AircraftKind = 'civilian' | 'rafale';
export type AircraftPhase =
  | 'parked'
  | 'taxi-out'
  | 'takeoff'
  | 'cruise'
  | 'approach'
  | 'landing'
  | 'taxi-in'
  | 'grounded'
  | 'destroyed';

export interface AirportBuildingState {
  readonly id: string;
  readonly name: string;
  readonly pos: Vec3;
  readonly hitRadius: number;
  destroyed: boolean;
}

export interface AirportState {
  readonly center: Vec3;
  readonly runwayPos: Vec3;
  readonly runwayHitRadius: number;
  runwayDamaged: boolean;
  readonly buildings: AirportBuildingState[];
}

export interface PowerPlantState {
  readonly pos: Vec3;
  readonly hitRadius: number;
  hp: number;
  readonly maxHp: number;
}

/**
 * Friendly aircraft operating from the airport (civilian airliners + Rafale C).
 * Appears on radar as FRIENDLY and can NEVER be targeted by player or auto-fire.
 */
export interface FriendlyAircraft {
  readonly id: number;
  readonly kind: AircraftKind;
  readonly callsign: string;
  phase: AircraftPhase;
  pos: Vec3;
  prevPos: Vec3;
  dir: Vec3;
  speed: number;
  /** Roll angle (radians) for visual banking in turns. */
  bankRad: number;
  /** Landing gear extension 0 (retracted) .. 1 (down). */
  gear: number;
  /** Engine throttle 0..1 (drives Rafale afterburner glow). */
  throttle: number;
  /** True when currently inside radar LOS/FOV (shown as friendly contact). */
  tracked: boolean;
  /** Ground park spot (terminal for civilian, hangar for Rafale). */
  readonly parkPos: Vec3;
  waitTimer: number;
  waypoints: Vec3[];
  wpIndex: number;
  readonly rng: () => number;
  /** Monotonic flight counter so each Rafale sortie gets a fresh random route. */
  sortieCount: number;
}

export function createAirportState(_terrain?: Terrain): AirportState {
  const A = CONFIG.airport;
  const gy = A.groundY;
  const buildings: AirportBuildingState[] = A.buildings.map((b) => ({
    id: b.id,
    name: b.name,
    pos: vec3(b.x, gy, b.z),
    hitRadius: b.hitRadius,
    destroyed: false,
  }));
  return {
    center: vec3(A.x, gy, A.z),
    runwayPos: vec3((A.runwayStartX + A.runwayEndX) * 0.5, gy, A.runwayZ),
    runwayHitRadius: A.runwayHitRadius,
    runwayDamaged: false,
    buildings,
  };
}

export function createPowerPlantState(): PowerPlantState {
  const P = CONFIG.powerPlant;
  return {
    pos: vec3(P.x, P.groundY, P.z),
    hitRadius: P.hitRadius,
    hp: P.maxHealth,
    maxHp: P.maxHealth,
  };
}

export function powerPlantRadarRefreshMult(pp: PowerPlantState): number {
  if (pp.hp >= pp.maxHp) return 1.0;
  if (pp.hp <= 0) return CONFIG.powerPlant.offlineRadarRefreshMult;
  return CONFIG.powerPlant.damagedRadarRefreshMult;
}

export function powerPlantReloadSpeedMult(pp: PowerPlantState): number {
  if (pp.hp >= pp.maxHp) return 1.0;
  if (pp.hp <= 0) return CONFIG.powerPlant.offlineReloadSpeedMult;
  return CONFIG.powerPlant.damagedReloadSpeedMult;
}

/** Build a terrain-clear altitude at world (x, z), capped inside playable airspace. */
function safeFlightAlt(terrain: Terrain, x: number, z: number, preferredAlt: number): number {
  const maxAlt = CONFIG.airspace.maxAltitude - 8;
  const cx = Math.min(terrain.width - 2, Math.max(2, x));
  const cz = Math.min(terrain.depth - 2, Math.max(2, z));
  const ground = losHeightAt(terrain, cx, cz);
  return Math.min(maxAlt, Math.max(preferredAlt, ground + 22));
}

/**
 * Generate a smooth civilian departure/arrival pattern or a seeded-random
 * cross-map Rafale patrol trajectory returning cleanly to final approach.
 */
function buildFlightRoute(
  ac: FriendlyAircraft,
  terrain: Terrain,
): Vec3[] {
  const A = CONFIG.airport;
  const gy = A.groundY;
  const s = terrain.width / 1000;
  const climbX = A.runwayEndX + 115 * s;
  const approachX = A.runwayStartX - 135 * s;
  const pts: Vec3[] = [];

  if (ac.kind === 'civilian') {
    // Climb east past the city/coast, sweep a wide scenic valley/sea arc, return on western final.
    const alt = A.civilianCruiseAlt + (ac.id % 2) * 26;
    const northZ = (340 + ac.rng() * 240) * s;
    const eastX = (760 + ac.rng() * 140) * s;
    const westX = (120 + ac.rng() * 140) * s;
    const raw: [number, number, number][] = [
      [climbX, alt * 0.65, A.runwayZ - 10 * s],
      [eastX, alt, 760 * s],
      [eastX - 40 * s, alt + 12, northZ],
      [westX + 120 * s, alt + 8, northZ + 70 * s],
      [Math.max(70 * s, approachX), alt * 0.55, A.runwayZ],
    ];
    for (const [rx, ry, rz] of raw) {
      pts.push(vec3(rx, safeFlightAlt(terrain, rx, rz, ry), rz));
    }
  } else {
    // Dassault Rafale C: dynamic seeded-random trajectory roving across mountains, jungle, river & sea!
    const baseAlt = A.rafaleCruiseAlt;
    pts.push(vec3(climbX, safeFlightAlt(terrain, climbX, A.runwayZ - 25 * s, 96), A.runwayZ - 25 * s));

    const wpCount = 5;
    for (let i = 0; i < wpCount; i++) {
      const rx = (110 + ac.rng() * 780) * s;
      const rz = (120 + ac.rng() * 620) * s;
      const ry = baseAlt + (ac.rng() - 0.3) * 70;
      pts.push(vec3(rx, safeFlightAlt(terrain, rx, rz, ry), rz));
    }
    pts.push(vec3(Math.max(70 * s, approachX), safeFlightAlt(terrain, Math.max(70 * s, approachX), A.runwayZ, 72), A.runwayZ));
  }

  // Final runway touchdown point (west threshold)
  pts.push(vec3(A.runwayStartX + 36, gy + 4.0, A.runwayZ));
  return pts;
}

/** Create the airport's initial civilian airliners + Dassault Rafale C fleet. */
export function createAirportFleet(terrain: Terrain): FriendlyAircraft[] {
  const A = CONFIG.airport;
  const gy = A.groundY;
  const seedBase = terrain.seed * 31 + 701;
  const apronZ = A.runwayZ - 64;

  const specs: { id: number; kind: AircraftKind; callsign: string; park: Vec3; wait: number; startAirborne: boolean }[] = [
    {
      id: 1,
      kind: 'civilian',
      callsign: 'SKY-101 (Civilian)',
      park: vec3(A.x - 18, gy + 3.2, apronZ),
      wait: 0.4,
      startAirborne: false,
    },
    {
      id: 2,
      kind: 'civilian',
      callsign: 'SKY-204 (Civilian)',
      park: vec3(A.x + 48, gy + 3.2, apronZ),
      wait: 9.5,
      startAirborne: false,
    },
    {
      id: 3,
      kind: 'rafale',
      callsign: 'RAFALE-01 (Friendly)',
      park: vec3(A.x - 124, gy + 3.2, apronZ + 2),
      wait: 1.8,
      startAirborne: false,
    },
  ];

  return specs.map((s) => {
    const ac: FriendlyAircraft = {
      id: s.id,
      kind: s.kind,
      callsign: s.callsign,
      phase: 'parked',
      pos: cloneVec3(s.park),
      prevPos: cloneVec3(s.park),
      dir: vec3(1, 0, 0),
      speed: 0,
      bankRad: 0,
      gear: 1,
      throttle: 0.15,
      tracked: false,
      parkPos: cloneVec3(s.park),
      waitTimer: s.wait,
      waypoints: [],
      wpIndex: 0,
      rng: mulberry32(seedBase + s.id * 997),
      sortieCount: 0,
    };
    return ac;
  });
}

/** Check if any other aircraft is currently occupying the active runway strip. */
function isRunwayBusy(fleet: readonly FriendlyAircraft[], excludeId: number): boolean {
  for (const a of fleet) {
    if (a.id === excludeId) continue;
    if (a.phase === 'takeoff' || a.phase === 'landing') return true;
  }
  return false;
}

/** Advance all airport civilian airliners and Rafale patrols by one fixed step `dt`. */
export function stepAirportFleet(
  fleet: FriendlyAircraft[],
  airport: AirportState,
  terrain: Terrain,
  dt: number,
  isTrackedFn: (pos: Vec3) => boolean,
): void {
  const A = CONFIG.airport;
  const gy = A.groundY;
  const maxAlt = CONFIG.airspace.maxAltitude;

  for (const ac of fleet) {
    if (ac.phase === 'destroyed') {
      ac.tracked = false;
      continue;
    }

    ac.prevPos = cloneVec3(ac.pos);

    // Damaged runway stops all ground departures immediately!
    if (airport.runwayDamaged) {
      if (ac.phase === 'parked' || ac.phase === 'taxi-out' || ac.phase === 'taxi-in') {
        ac.phase = 'grounded';
        ac.speed = 0;
        ac.throttle = 0;
        ac.gear = 1;
        ac.tracked = isTrackedFn(ac.pos);
        continue;
      }
      if (ac.phase === 'grounded') {
        ac.tracked = isTrackedFn(ac.pos);
        continue;
      }
      // If airborne and approaching a damaged runway, climb back to safe holding pattern instead of landing.
      if (ac.phase === 'approach' || ac.phase === 'landing') {
        ac.phase = 'cruise';
        ac.waypoints = buildFlightRoute(ac, terrain).slice(0, -1); // stay aloft in pattern
        ac.wpIndex = 0;
      }
    }

    if (ac.phase === 'parked') {
      ac.speed = 0;
      ac.gear = 1;
      ac.throttle = 0.1;
      ac.bankRad = 0;
      ac.waitTimer -= dt;
      if (ac.waitTimer <= 0 && !airport.runwayDamaged && !isRunwayBusy(fleet, ac.id)) {
        const taxiZ = A.runwayZ - 32;
        ac.phase = 'taxi-out';
        ac.waypoints = [
          vec3(ac.parkPos.x, gy + 3.2, taxiZ),
          vec3(A.runwayStartX + 18, gy + 3.2, taxiZ),
          vec3(A.runwayStartX + 18, gy + 3.2, A.runwayZ),
        ];
        ac.wpIndex = 0;
      }
      ac.tracked = isTrackedFn(ac.pos);
      continue;
    }

    if (ac.phase === 'taxi-out') {
      ac.gear = 1;
      ac.throttle = 0.25;
      ac.bankRad = 0;
      ac.speed = 54;
      if (advanceAlongWaypoints(ac, dt)) {
        if (airport.runwayDamaged) {
          ac.phase = 'grounded';
          ac.speed = 0;
        } else {
          ac.phase = 'takeoff';
          ac.dir = vec3(1, 0, 0);
          ac.sortieCount += 1;
        }
      }
      ac.tracked = isTrackedFn(ac.pos);
      continue;
    }

    if (ac.phase === 'takeoff') {
      const targetSpeed = ac.kind === 'rafale' ? A.rafaleSpeed : A.civilianSpeed;
      ac.speed = Math.min(targetSpeed, ac.speed + (ac.kind === 'rafale' ? 95 : 65) * dt);
      ac.throttle = ac.kind === 'rafale' ? 1.0 : 0.85;
      ac.bankRad = 0;

      // Rotate and lift off past 62% of runway length.
      const liftX = A.runwayStartX + (A.runwayEndX - A.runwayStartX) * 0.62;
      const climbRate = ac.pos.x >= liftX ? (ac.kind === 'rafale' ? 48 : 30) : 0;
      ac.pos = vec3(ac.pos.x + ac.speed * dt, Math.min(maxAlt, ac.pos.y + climbRate * dt), A.runwayZ);
      ac.dir = normalizeVec3(vec3(ac.speed, climbRate, 0));
      if (ac.pos.y > gy + 12) {
        ac.gear = Math.max(0, ac.gear - dt * 0.9);
      }

      if (ac.pos.x >= A.runwayEndX + 64) {
        ac.phase = 'cruise';
        ac.waypoints = buildFlightRoute(ac, terrain);
        ac.wpIndex = 0;
      }
      ac.tracked = isTrackedFn(ac.pos);
      continue;
    }

    if (ac.phase === 'cruise' || ac.phase === 'approach') {
      const cruiseSpeed = ac.kind === 'rafale' ? A.rafaleSpeed : A.civilianSpeed;
      const onFinal = ac.wpIndex >= ac.waypoints.length - 1;
      ac.phase = onFinal && !airport.runwayDamaged ? 'approach' : 'cruise';
      ac.speed = onFinal ? cruiseSpeed * 0.68 : cruiseSpeed;
      ac.throttle = ac.kind === 'rafale' ? (onFinal ? 0.35 : 0.85) : 0.6;
      ac.gear = onFinal ? Math.min(1, ac.gear + dt * 0.9) : Math.max(0, ac.gear - dt * 0.9);

      const reachedEnd = advanceAlongWaypoints(ac, dt, true);
      // Enforce terrain clearance (except final touchdown) & hard airspace ceiling.
      if (!onFinal) {
        const minY = losHeightAt(terrain, ac.pos.x, ac.pos.z) + 16;
        if (ac.pos.y < minY) ac.pos.y = minY;
      }
      if (ac.pos.y > maxAlt) ac.pos.y = maxAlt;

      if (reachedEnd) {
        if (airport.runwayDamaged) {
          // Runway damaged: circle safely on a fresh holding loop!
          ac.phase = 'cruise';
          ac.waypoints = buildFlightRoute(ac, terrain).slice(0, -1);
          ac.wpIndex = 0;
        } else {
          ac.phase = 'landing';
          ac.gear = 1;
          ac.bankRad = 0;
        }
      }
      ac.tracked = isTrackedFn(ac.pos);
      continue;
    }

    if (ac.phase === 'landing') {
      ac.gear = 1;
      ac.throttle = 0.12;
      ac.bankRad = 0;
      ac.speed = Math.max(48, ac.speed - 64 * dt);
      ac.pos = vec3(
        ac.pos.x + ac.speed * dt,
        Math.max(gy + 3.2, ac.pos.y - 18 * dt),
        A.runwayZ,
      );
      ac.dir = vec3(1, 0, 0);

      if (ac.pos.x >= A.runwayEndX - 24) {
        const taxiZ = A.runwayZ - 32;
        ac.phase = 'taxi-in';
        ac.waypoints = [
          vec3(A.runwayEndX - 24, gy + 3.2, taxiZ),
          vec3(ac.parkPos.x, gy + 3.2, taxiZ),
          cloneVec3(ac.parkPos),
        ];
        ac.wpIndex = 0;
      }
      ac.tracked = isTrackedFn(ac.pos);
      continue;
    }

    if (ac.phase === 'taxi-in') {
      ac.gear = 1;
      ac.throttle = 0.2;
      ac.bankRad = 0;
      ac.speed = 54;
      if (advanceAlongWaypoints(ac, dt)) {
        ac.phase = 'parked';
        ac.speed = 0;
        ac.dir = vec3(1, 0, 0);
        ac.waitTimer = ac.kind === 'rafale' ? 3.5 + ac.rng() * 3.0 : 5.0 + ac.rng() * 4.0;
      }
      ac.tracked = isTrackedFn(ac.pos);
    }
  }
}

function advanceAlongWaypoints(ac: FriendlyAircraft, dt: number, bankInTurns = false): boolean {
  if (ac.wpIndex >= ac.waypoints.length) return true;
  const target = ac.waypoints[ac.wpIndex];
  const toTarget = subVec3(target, ac.pos);
  const dist = distVec3(ac.pos, target);
  const step = ac.speed * dt;

  if (dist <= Math.max(2.5, step)) {
    ac.pos = cloneVec3(target);
    ac.wpIndex += 1;
    return ac.wpIndex >= ac.waypoints.length;
  }

  const desiredDir = normalizeVec3(toTarget);
  // Smooth turn rate for airborne craft so flights bank gracefully across the sky.
  const turnBlend = bankInTurns ? Math.min(1, dt * 2.6) : 1.0;
  const prevDir = ac.dir;
  const nextDir = normalizeVec3(
    vec3(
      prevDir.x + (desiredDir.x - prevDir.x) * turnBlend,
      prevDir.y + (desiredDir.y - prevDir.y) * turnBlend,
      prevDir.z + (desiredDir.z - prevDir.z) * turnBlend,
    ),
  );

  if (bankInTurns) {
    // Cross product Y of horizontal prevDir x desiredDir estimates turn bank direction.
    const crossY = prevDir.x * desiredDir.z - prevDir.z * desiredDir.x;
    const targetBank = Math.max(-0.55, Math.min(0.55, crossY * 1.4));
    ac.bankRad += (targetBank - ac.bankRad) * Math.min(1, dt * 4);
  } else {
    ac.bankRad = 0;
  }

  ac.dir = nextDir;
  ac.pos = vec3(
    ac.pos.x + nextDir.x * step,
    ac.pos.y + nextDir.y * step,
    ac.pos.z + nextDir.z * step,
  );
  return false;
}
