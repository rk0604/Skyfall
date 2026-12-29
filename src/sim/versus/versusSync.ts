import type {
  VersusOrderKind,
  VersusPhase,
  VersusProjectileKind,
  VersusSide,
  VersusUnitKind,
} from './types';
import {
  getSideState,
  getVisibleProjectilesForSide,
  getVisibleUnitIdsForSide,
  type VersusWorld,
} from './versusWorld';

export interface NetUnitRecord {
  id: number;
  owner: VersusSide;
  kind: VersusUnitKind;
  x: number;
  y: number;
  z: number;
  heading: number;
  hp: number;
  maxHp: number;
  ammo: number;
  maxAmmo: number;
  orderKind: VersusOrderKind;
  ox: number;
  oz: number;
}

export interface NetProjRecord {
  id: number;
  owner: VersusSide;
  kind: VersusProjectileKind;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

export interface VersusSyncPacket {
  kind: 'snapshot' | 'delta';
  seq: number;
  time: number;
  phase: VersusPhase;
  seed: number;
  viewerSide: VersusSide;
  budget: number;
  incomePerSec: number;
  portTimer: number;
  southCapHp: number;
  northCapHp: number;
  units: NetUnitRecord[];
  removedUnitIds: number[];
  projs: NetProjRecord[];
  removedProjIds: number[];
}

export interface PrevSentState {
  readonly units: Map<number, NetUnitRecord>;
  readonly projs: Map<number, NetProjRecord>;
}

export function createPrevSentState(): PrevSentState {
  return {
    units: new Map(),
    projs: new Map(),
  };
}

function round1(n: number): number {
  return Math.round(n * 10) * 0.1;
}

function round2(n: number): number {
  return Math.round(n * 100) * 0.01;
}

function unitChanged(a: NetUnitRecord, b: NetUnitRecord): boolean {
  return (
    Math.abs(a.x - b.x) > 0.4 ||
    Math.abs(a.y - b.y) > 0.4 ||
    Math.abs(a.z - b.z) > 0.4 ||
    Math.abs(a.heading - b.heading) > 0.03 ||
    a.hp !== b.hp ||
    a.ammo !== b.ammo ||
    a.orderKind !== b.orderKind ||
    Math.abs(a.ox - b.ox) > 1.0 ||
    Math.abs(a.oz - b.oz) > 1.0
  );
}

function projChanged(a: NetProjRecord, b: NetProjRecord): boolean {
  return (
    Math.abs(a.x - b.x) > 0.6 ||
    Math.abs(a.y - b.y) > 0.6 ||
    Math.abs(a.z - b.z) > 0.6 ||
    Math.abs(a.vx - b.vx) > 0.8 ||
    Math.abs(a.vy - b.vy) > 0.8 ||
    Math.abs(a.vz - b.vz) > 0.8
  );
}

function buildHeader(
  world: VersusWorld,
  viewerSide: VersusSide,
  kind: 'snapshot' | 'delta',
  seq: number,
): Omit<VersusSyncPacket, 'units' | 'removedUnitIds' | 'projs' | 'removedProjIds'> {
  // STRICT FOG OF WAR: Only send viewerSide's OWN budget & income (never enemy economy!)
  const st = getSideState(world, viewerSide);
  const sCap = world.units.getById(world.south.capitalUnitId);
  const nCap = world.units.getById(world.north.capitalUnitId);
  return {
    kind,
    seq,
    time: round2(world.time),
    phase: world.phase,
    seed: world.seed,
    viewerSide,
    budget: Math.floor(st.budget),
    incomePerSec: round1(st.incomePerSec),
    portTimer: round1(st.portTimer),
    southCapHp: sCap ? sCap.hp : 0,
    northCapHp: nCap ? nCap.hp : 0,
  };
}

/**
 * Build a complete fog-of-war-filtered snapshot for `viewerSide`.
 * Hidden enemy units, hidden enemy strike missiles, and enemy budget are NEVER included.
 */
export function buildFogFilteredSnapshot(
  world: VersusWorld,
  viewerSide: VersusSide,
  seq: number,
  prevSentOut?: PrevSentState,
): VersusSyncPacket {
  const visUnits: number[] = [];
  const visProjs: number[] = [];
  getVisibleUnitIdsForSide(world, viewerSide, visUnits);
  getVisibleProjectilesForSide(world, viewerSide, visProjs);

  if (prevSentOut) {
    prevSentOut.units.clear();
    prevSentOut.projs.clear();
  }

  const units: NetUnitRecord[] = [];
  for (let i = 0; i < visUnits.length; i++) {
    const u = world.units.getById(visUnits[i]);
    if (!u) continue;
    const rec: NetUnitRecord = {
      id: u.id,
      owner: u.owner,
      kind: u.kind,
      x: round1(u.pos.x),
      y: round1(u.pos.y),
      z: round1(u.pos.z),
      heading: round2(u.headingRad),
      hp: u.hp,
      maxHp: u.maxHp,
      ammo: u.ammo,
      maxAmmo: u.maxAmmo,
      orderKind: u.orderKind,
      ox: round1(u.orderPos.x),
      oz: round1(u.orderPos.z),
    };
    units.push(rec);
    prevSentOut?.units.set(rec.id, rec);
  }

  const projs: NetProjRecord[] = [];
  for (let i = 0; i < visProjs.length; i++) {
    const p = world.projectiles.items[visProjs[i]];
    if (!p || !p.active) continue;
    const rec: NetProjRecord = {
      id: p.id,
      owner: p.owner,
      kind: p.kind,
      x: round1(p.pos.x),
      y: round1(p.pos.y),
      z: round1(p.pos.z),
      vx: round1(p.vel.x),
      vy: round1(p.vel.y),
      vz: round1(p.vel.z),
    };
    projs.push(rec);
    prevSentOut?.projs.set(rec.id, rec);
  }

  return {
    ...buildHeader(world, viewerSide, 'snapshot', seq),
    units,
    removedUnitIds: [],
    projs,
    removedProjIds: [],
  };
}

/**
 * Build a bandwidth-efficient 10 Hz delta packet containing ONLY added/changed visible
 * entities and IDs that were destroyed or slipped back into fog of war.
 */
export function buildFogFilteredDelta(
  world: VersusWorld,
  viewerSide: VersusSide,
  prevSent: PrevSentState,
  seq: number,
): VersusSyncPacket {
  const visUnits: number[] = [];
  const visProjs: number[] = [];
  getVisibleUnitIdsForSide(world, viewerSide, visUnits);
  getVisibleProjectilesForSide(world, viewerSide, visProjs);

  const seenUnits = new Set<number>();
  const units: NetUnitRecord[] = [];
  for (let i = 0; i < visUnits.length; i++) {
    const u = world.units.getById(visUnits[i]);
    if (!u) continue;
    seenUnits.add(u.id);
    const rec: NetUnitRecord = {
      id: u.id,
      owner: u.owner,
      kind: u.kind,
      x: round1(u.pos.x),
      y: round1(u.pos.y),
      z: round1(u.pos.z),
      heading: round2(u.headingRad),
      hp: u.hp,
      maxHp: u.maxHp,
      ammo: u.ammo,
      maxAmmo: u.maxAmmo,
      orderKind: u.orderKind,
      ox: round1(u.orderPos.x),
      oz: round1(u.orderPos.z),
    };
    const old = prevSent.units.get(rec.id);
    if (!old || unitChanged(old, rec)) {
      units.push(rec);
      prevSent.units.set(rec.id, rec);
    }
  }

  const removedUnitIds: number[] = [];
  for (const id of prevSent.units.keys()) {
    if (!seenUnits.has(id)) {
      removedUnitIds.push(id);
    }
  }
  for (let i = 0; i < removedUnitIds.length; i++) {
    prevSent.units.delete(removedUnitIds[i]);
  }

  const seenProjs = new Set<number>();
  const projs: NetProjRecord[] = [];
  for (let i = 0; i < visProjs.length; i++) {
    const p = world.projectiles.items[visProjs[i]];
    if (!p || !p.active) continue;
    seenProjs.add(p.id);
    const rec: NetProjRecord = {
      id: p.id,
      owner: p.owner,
      kind: p.kind,
      x: round1(p.pos.x),
      y: round1(p.pos.y),
      z: round1(p.pos.z),
      vx: round1(p.vel.x),
      vy: round1(p.vel.y),
      vz: round1(p.vel.z),
    };
    const old = prevSent.projs.get(rec.id);
    if (!old || projChanged(old, rec)) {
      projs.push(rec);
      prevSent.projs.set(rec.id, rec);
    }
  }

  const removedProjIds: number[] = [];
  for (const id of prevSent.projs.keys()) {
    if (!seenProjs.has(id)) {
      removedProjIds.push(id);
    }
  }
  for (let i = 0; i < removedProjIds.length; i++) {
    prevSent.projs.delete(removedProjIds[i]);
  }

  return {
    ...buildHeader(world, viewerSide, 'delta', seq),
    units,
    removedUnitIds,
    projs,
    removedProjIds,
  };
}

export interface SmoothedNetUnit {
  rec: NetUnitRecord;
  rx: number;
  ry: number;
  rz: number;
  rHeading: number;
}

export interface SmoothedNetProj {
  rec: NetProjRecord;
  rx: number;
  ry: number;
  rz: number;
}

/** Client-side smoothed mirror rendered by the remote Guest between 10 Hz host updates. */
export interface GuestMirror {
  side: VersusSide;
  seed: number;
  time: number;
  phase: VersusPhase;
  budget: number;
  incomePerSec: number;
  portTimer: number;
  southCapHp: number;
  northCapHp: number;
  lastSeq: number;
  readonly units: Map<number, SmoothedNetUnit>;
  readonly projs: Map<number, SmoothedNetProj>;
}

export function createGuestMirror(side: VersusSide = 'north'): GuestMirror {
  return {
    side,
    seed: 1337,
    time: 0,
    phase: 'playing',
    budget: 0,
    incomePerSec: 0,
    portTimer: 0,
    southCapHp: 0,
    northCapHp: 0,
    lastSeq: -1,
    units: new Map(),
    projs: new Map(),
  };
}

export function applySyncPacket(mirror: GuestMirror, packet: VersusSyncPacket): void {
  if (packet.kind === 'delta' && packet.seq <= mirror.lastSeq) return;
  mirror.lastSeq = packet.seq;
  mirror.side = packet.viewerSide;
  mirror.seed = packet.seed;
  mirror.time = packet.time;
  mirror.phase = packet.phase;
  mirror.budget = packet.budget;
  mirror.incomePerSec = packet.incomePerSec;
  mirror.portTimer = packet.portTimer;
  mirror.southCapHp = packet.southCapHp;
  mirror.northCapHp = packet.northCapHp;

  if (packet.kind === 'snapshot') {
    mirror.units.clear();
    mirror.projs.clear();
  } else {
    for (let i = 0; i < packet.removedUnitIds.length; i++) {
      mirror.units.delete(packet.removedUnitIds[i]);
    }
    for (let i = 0; i < packet.removedProjIds.length; i++) {
      mirror.projs.delete(packet.removedProjIds[i]);
    }
  }

  for (let i = 0; i < packet.units.length; i++) {
    const rec = packet.units[i];
    const ex = mirror.units.get(rec.id);
    if (ex) {
      ex.rec = rec;
    } else {
      mirror.units.set(rec.id, {
        rec,
        rx: rec.x,
        ry: rec.y,
        rz: rec.z,
        rHeading: rec.heading,
      });
    }
  }

  for (let i = 0; i < packet.projs.length; i++) {
    const rec = packet.projs[i];
    const ex = mirror.projs.get(rec.id);
    if (ex) {
      ex.rec = rec;
    } else {
      mirror.projs.set(rec.id, {
        rec,
        rx: rec.x,
        ry: rec.y,
        rz: rec.z,
      });
    }
  }
}

/** Smoothly interpolate remote entities between 10 Hz host delta updates. */
export function stepGuestSmoothing(mirror: GuestMirror, dt: number): void {
  const k = Math.min(1, dt * 11);
  for (const u of mirror.units.values()) {
    u.rx += (u.rec.x - u.rx) * k;
    u.ry += (u.rec.y - u.ry) * k;
    u.rz += (u.rec.z - u.rz) * k;
    let dH = u.rec.heading - u.rHeading;
    while (dH > Math.PI) dH -= Math.PI * 2;
    while (dH < -Math.PI) dH += Math.PI * 2;
    u.rHeading += dH * k;
  }
  for (const p of mirror.projs.values()) {
    // Light dead-reckoning along velocity + correction toward latest host position
    p.rx += p.rec.vx * dt * 0.5 + (p.rec.x - p.rx) * k;
    p.ry += p.rec.vy * dt * 0.5 + (p.rec.y - p.ry) * k;
    p.rz += p.rec.vz * dt * 0.5 + (p.rec.z - p.rz) * k;
  }
}
