import { CONFIG } from '../../config';
import type { VersusSide, VersusUnitKind } from './types';

/**
 * Serializable command union shared identically by the local player, AI opponent,
 * and remote PeerJS guest. Every state mutation flows through `applyVersusCommand`.
 */
export type VersusCommand =
  | {
      type: 'BUILD_UNIT';
      side: VersusSide;
      kind: VersusUnitKind;
      x: number;
      z: number;
      facingRad?: number;
      seq?: number;
    }
  | {
      type: 'MOVE_GROUP';
      side: VersusSide;
      unitIds: readonly number[];
      x: number;
      z: number;
      seq?: number;
    }
  | {
      type: 'ATTACK_UNIT';
      side: VersusSide;
      unitIds: readonly number[];
      targetUnitId: number;
      seq?: number;
    }
  | {
      type: 'ATTACK_POS';
      side: VersusSide;
      unitIds: readonly number[];
      x: number;
      z: number;
      seq?: number;
    }
  | {
      type: 'SET_PATROL';
      side: VersusSide;
      unitIds: readonly number[];
      x: number;
      z: number;
      seq?: number;
    }
  | {
      type: 'STOP_GROUP';
      side: VersusSide;
      unitIds: readonly number[];
      seq?: number;
    }
  | {
      type: 'SELL_UNIT';
      side: VersusSide;
      unitId: number;
      seq?: number;
    };

export interface CommandResult {
  readonly ok: boolean;
  readonly reason?: string;
  readonly unitId?: number;
  readonly affected?: number;
}

const VALID_UNIT_KINDS = new Set<string>(Object.keys(CONFIG.versus.unitSpecs));

function isSide(v: unknown): v is VersusSide {
  return v === 'south' || v === 'north';
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isValidIdList(v: unknown): v is number[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > 64) return false;
  for (let i = 0; i < v.length; i++) {
    if (typeof v[i] !== 'number' || !Number.isInteger(v[i]) || v[i] < 0) return false;
  }
  return true;
}

export function serializeCommand(cmd: VersusCommand): string {
  return JSON.stringify(cmd);
}

/**
 * Strictly parse and runtime-validate a JSON command payload (safe for untrusted
 * remote PeerJS messages). Returns `null` if malformed or invalid.
 */
export function deserializeCommand(json: string): VersusCommand | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!isSide(obj.side)) return null;
  if (obj.seq !== undefined && (!isFiniteNum(obj.seq) || !Number.isInteger(obj.seq))) return null;

  switch (obj.type) {
    case 'BUILD_UNIT': {
      if (typeof obj.kind !== 'string' || !VALID_UNIT_KINDS.has(obj.kind)) return null;
      if (!isFiniteNum(obj.x) || !isFiniteNum(obj.z)) return null;
      if (obj.facingRad !== undefined && !isFiniteNum(obj.facingRad)) return null;
      return {
        type: 'BUILD_UNIT',
        side: obj.side,
        kind: obj.kind as VersusUnitKind,
        x: obj.x,
        z: obj.z,
        ...(obj.facingRad !== undefined ? { facingRad: obj.facingRad } : {}),
        ...(obj.seq !== undefined ? { seq: obj.seq } : {}),
      };
    }
    case 'MOVE_GROUP':
    case 'ATTACK_POS':
    case 'SET_PATROL': {
      if (!isValidIdList(obj.unitIds)) return null;
      if (!isFiniteNum(obj.x) || !isFiniteNum(obj.z)) return null;
      return {
        type: obj.type,
        side: obj.side,
        unitIds: obj.unitIds.slice(),
        x: obj.x,
        z: obj.z,
        ...(obj.seq !== undefined ? { seq: obj.seq } : {}),
      };
    }
    case 'ATTACK_UNIT': {
      if (!isValidIdList(obj.unitIds)) return null;
      if (typeof obj.targetUnitId !== 'number' || !Number.isInteger(obj.targetUnitId) || obj.targetUnitId < 0) {
        return null;
      }
      return {
        type: 'ATTACK_UNIT',
        side: obj.side,
        unitIds: obj.unitIds.slice(),
        targetUnitId: obj.targetUnitId,
        ...(obj.seq !== undefined ? { seq: obj.seq } : {}),
      };
    }
    case 'STOP_GROUP': {
      if (!isValidIdList(obj.unitIds)) return null;
      return {
        type: 'STOP_GROUP',
        side: obj.side,
        unitIds: obj.unitIds.slice(),
        ...(obj.seq !== undefined ? { seq: obj.seq } : {}),
      };
    }
    case 'SELL_UNIT': {
      if (typeof obj.unitId !== 'number' || !Number.isInteger(obj.unitId) || obj.unitId < 0) {
        return null;
      }
      return {
        type: 'SELL_UNIT',
        side: obj.side,
        unitId: obj.unitId,
        ...(obj.seq !== undefined ? { seq: obj.seq } : {}),
      };
    }
    default:
      return null;
  }
}
