import { CONFIG } from '../../config';
import type { Vec3 } from '../vec3';

export type VersusSide = 'south' | 'north';
export type UnitDomain = 'static' | 'ground' | 'air' | 'sea';
export type VersusUnitKind = keyof typeof CONFIG.versus.unitSpecs;
export type VersusCapGroup = keyof typeof CONFIG.versus.caps | 'none';
export type VersusProjectileKind = 'sam' | 'strike' | 'gun' | 'aam' | 'aa-sam';
export type VersusOrderKind = 'idle' | 'move' | 'attack-unit' | 'attack-pos' | 'patrol';
export type VersusPhase = 'playing' | 'south-won' | 'north-won' | 'draw';

export function opposingSide(side: VersusSide): VersusSide {
  return side === 'south' ? 'north' : 'south';
}

export interface VersusWeaponSpec {
  readonly kind: VersusProjectileKind;
  readonly range: number;
  readonly cooldownSec: number;
  readonly damage: number;
  readonly projectileSpeed: number;
  readonly maxAmmo: number;
  readonly hitRadius: number;
  readonly targetDomains: readonly UnitDomain[];
}

export interface VersusUnitSpec {
  readonly name: string;
  readonly domain: UnitDomain;
  readonly cost: number;
  readonly maxHp: number;
  readonly speed: number;
  readonly radius: number;
  readonly sensorRange: number;
  readonly eyeHeight: number;
  readonly capGroup: VersusCapGroup;
  readonly weapon: VersusWeaponSpec | null;
}

/**
 * Army-ready pooled unit struct supporting static buildings, ground vehicles/troops,
 * aircraft, and naval warships via a single shared ownership, health, weapon & order model.
 */
export interface VersusUnit {
  active: boolean;
  id: number;
  owner: VersusSide;
  domain: UnitDomain;
  kind: VersusUnitKind;
  pos: Vec3;
  prevPos: Vec3;
  headingRad: number;
  speed: number;
  maxSpeed: number;
  hp: number;
  maxHp: number;
  radius: number;
  sensorRange: number;
  eyeHeight: number;
  ammo: number;
  maxAmmo: number;
  reloadTimer: number;
  weaponCooldown: number;
  orderKind: VersusOrderKind;
  orderTargetId: number;
  orderPos: Vec3;
  detectedBySouth: boolean;
  detectedByNorth: boolean;
}

/** Pooled projectile struct (SAMs, strike missiles, naval shells, AAMs, AA SAMs). */
export interface VersusProjectile {
  active: boolean;
  id: number;
  owner: VersusSide;
  sourceUnitId: number;
  kind: VersusProjectileKind;
  pos: Vec3;
  prevPos: Vec3;
  vel: Vec3;
  speed: number;
  damage: number;
  targetUnitId: number;
  targetProjId: number;
  targetPos: Vec3;
  age: number;
  maxAge: number;
  hitRadius: number;
  detectedBySouth: boolean;
  detectedByNorth: boolean;
}

export interface VersusSideState {
  readonly side: VersusSide;
  budget: number;
  incomePerSec: number;
  portTimer: number;
  portPayouts: number;
  capitalUnitId: number;
  airportUnitId: number;
  portUnitId: number;
  powerUnitId: number;
  depotUnitId: number;
  unitsDestroyed: number;
  unitsLost: number;
}
