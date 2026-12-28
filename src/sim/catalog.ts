import { CONFIG } from '../config';

export type RadarVariantId = keyof typeof CONFIG.radars;
export type ThreatVariantId = keyof typeof CONFIG.threats;
export type InterceptorVariantId = keyof typeof CONFIG.interceptorVariants;

export interface RadarDef {
  readonly id: RadarVariantId;
  readonly name: string;
  readonly shortName: string;
  readonly description: string;
  readonly modelId: string;
  readonly cost: number;
  readonly range: number;
  readonly dishHeight: number;
  readonly fovDeg: number;
  readonly scanIntervalSec: number;
  readonly decoyRevealMult: number;
  readonly spinSpeed: number;
  readonly modelScale: number;
  readonly colorHex: number;
}

export interface ThreatDef {
  readonly id: ThreatVariantId;
  readonly name: string;
  readonly modelId: string;
  readonly speed: number;
  readonly baseAlt: number;
  readonly arcPeak: number;
  readonly verticalAmp: number;
  readonly verticalCycles: number;
  readonly lateralAmp: number;
  readonly lateralCycles: number;
  readonly hitRadius: number;
  readonly damage: number;
  readonly isDecoy: boolean;
  /** True for Avangard-inspired hypersonic boost-glide threats (bright plasma trail + warning alert, 8C). */
  readonly isHypersonic: boolean;
  /** True for SEAD launcher/radar hunter threats (8D). */
  readonly isHunter: boolean;
  readonly revealTrackTime: number;
  /** Number of evasive sideways jinks (0 for non-evasive threats). */
  readonly maxDodges: number;
  /** Proximity distance to incoming interceptor that triggers a dodge. */
  readonly dodgeTriggerDist: number;
  /** Cooldown between dodges in seconds. */
  readonly dodgeCooldownSec: number;
  /** Fractional permanent speed loss after each dodge (e.g. 0.22 = -22%). */
  readonly dodgeSpeedLoss: number;
  /** Sideways displacement (voxels) executed over `dodgeDurationSec`. */
  readonly dodgeImpulse: number;
  readonly dodgeDurationSec: number;
  /** Track time required before remaining dodges are revealed on HUD/reticle. */
  readonly dodgeRevealTrackTime: number;
  readonly modelScale: number;
  readonly trailHeadHex: number;
}

export interface InterceptorDef {
  readonly id: InterceptorVariantId;
  readonly name: string;
  readonly shortName: string;
  readonly description: string;
  readonly hotkey: string;
  readonly modelId: string;
  readonly launcherModelId: string;
  readonly cost: number;
  readonly ammoPerLauncher: number;
  readonly range: number;
  readonly maxAltitude: number;
  readonly speed: number;
  readonly turnRateRad: number;
  readonly fuelSec: number;
  /** Continuous radar tracking time (seconds) required before this launcher can fire (8A). */
  readonly reactionTimeSec: number;
  /** Baseline intercept probability before range/speed/manoeuvre penalties (8B). */
  readonly baseHitChance: number;
  readonly hitRadius: number;
  readonly maxFlightTime: number;
  readonly modelScale: number;
  readonly launcherScale: number;
  readonly colorHex: number;
  readonly trailHeadHex: number;
}

/**
 * Pure data-driven unit catalogs. Adding a new radar, threat, or interceptor
 * requires only adding a data entry in `src/config.ts` and a model entry in
 * `src/render/modelRegistry.ts` (or a `.vox` override) — no new game logic.
 */
export const RADAR_CATALOG: readonly RadarDef[] = (
  Object.keys(CONFIG.radars) as RadarVariantId[]
).map((id) => ({ id, ...CONFIG.radars[id] }));

export const THREAT_CATALOG: readonly ThreatDef[] = (
  Object.keys(CONFIG.threats) as ThreatVariantId[]
).map((id) => ({ id, ...CONFIG.threats[id] }));

export const INTERCEPTOR_CATALOG: readonly InterceptorDef[] = (
  Object.keys(CONFIG.interceptorVariants) as InterceptorVariantId[]
).map((id) => ({ id, ...CONFIG.interceptorVariants[id] }));

export function getRadarDef(id: RadarVariantId): RadarDef {
  const def = RADAR_CATALOG.find((r) => r.id === id);
  if (!def) throw new Error(`Unknown radar variant: ${id}`);
  return def;
}

export function getThreatDef(id: ThreatVariantId): ThreatDef {
  const def = THREAT_CATALOG.find((t) => t.id === id);
  if (!def) throw new Error(`Unknown threat variant: ${id}`);
  return def;
}

export function getInterceptorDef(id: InterceptorVariantId): InterceptorDef {
  const def = INTERCEPTOR_CATALOG.find((ic) => ic.id === id);
  if (!def) throw new Error(`Unknown interceptor variant: ${id}`);
  return def;
}
