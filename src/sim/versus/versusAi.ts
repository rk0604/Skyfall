import { CONFIG } from '../../config';
import { mulberry32 } from '../rng';
import type { VersusCommand } from './commands';
import type { VersusSide, VersusUnit, VersusUnitKind } from './types';
import type { VersusBaseLayout } from './versusTerrain';
import {
  applyVersusCommand,
  getSideState,
  getVisibleUnitIdsForSide,
  type VersusWorld,
} from './versusWorld';

export type VersusAiDifficulty = 'easy' | 'normal' | 'hard';

export interface VersusAiController {
  readonly side: VersusSide;
  difficulty: VersusAiDifficulty;
  readonly rng: () => number;
  readonly ownBase: VersusBaseLayout;
  readonly enemyCapGuess: { readonly x: number; readonly z: number };
  readonly enemyPowerGuess: { readonly x: number; readonly z: number };
  readonly enemyPortGuess: { readonly x: number; readonly z: number };
  readonly visScratch: number[];
  readonly ownScratch: VersusUnit[];
  readonly enemyScratch: VersusUnit[];
  readonly strikeReadyScratch: number[];
  readonly mobileAttackScratch: number[];
  decisionAccum: number;
  buildSlot: number;
  commandsIssued: number;
}

export function createVersusAi(
  side: VersusSide,
  difficulty: VersusAiDifficulty,
  seed: number,
  ownBase: VersusBaseLayout,
): VersusAiController {
  const depth = CONFIG.versus.map.depth;
  const mirrorZ = (z: number) => depth - z;
  return {
    side,
    difficulty,
    rng: mulberry32((seed ^ (side === 'south' ? 0x1a2b3c : 0x4d5e6f)) >>> 0),
    ownBase,
    // Fair symmetric map knowledge (mirrors own base coordinates — never reads hidden enemy state!)
    enemyCapGuess: { x: ownBase.capital.x, z: mirrorZ(ownBase.capital.z) },
    enemyPowerGuess: { x: ownBase.powerPlant.x, z: mirrorZ(ownBase.powerPlant.z) },
    enemyPortGuess: { x: ownBase.port.x, z: mirrorZ(ownBase.port.z) },
    visScratch: [],
    ownScratch: [],
    enemyScratch: [],
    strikeReadyScratch: [],
    mobileAttackScratch: [],
    decisionAccum: 0,
    buildSlot: 0,
    commandsIssued: 0,
  };
}

function issue(
  ai: VersusAiController,
  world: VersusWorld,
  cmd: VersusCommand,
  outCommands?: VersusCommand[],
): boolean {
  if (outCommands) outCommands.push(cmd);
  const res = applyVersusCommand(world, cmd);
  if (res.ok) ai.commandsIssued++;
  return res.ok;
}

function targetPriorityScore(u: VersusUnit, diff: VersusAiDifficulty): number {
  if (diff === 'hard') {
    if (u.kind === 'capital') return 100;
    if (u.kind === 'power-plant') return 90;
    if (u.kind === 'port') return 82;
    if (u.kind === 'strike-launcher') return 78;
    if (u.kind.startsWith('radar')) return 72;
    if (u.kind.startsWith('sam-')) return 65;
    if (u.domain === 'sea') return 55;
    return 40;
  }
  if (u.kind === 'capital') return 85;
  if (u.kind === 'power-plant') return 75;
  if (u.kind === 'port') return 70;
  if (u.kind.startsWith('sam-')) return 60;
  return 45;
}

/**
 * Step the fair Versus AI opponent at `cfg.decisionHz` (1.5–4 Hz).
 * Strictly obeys fog of war (only reads `getVisibleUnitIdsForSide`) and acts
 * exclusively through standard serializable `VersusCommand` calls.
 */
export function stepVersusAi(
  ai: VersusAiController,
  world: VersusWorld,
  dt: number,
  outCommands?: VersusCommand[],
): void {
  if (world.phase !== 'playing') return;

  const cfg = CONFIG.versus.ai[ai.difficulty];
  const interval = 1 / cfg.decisionHz;
  ai.decisionAccum += dt;
  if (ai.decisionAccum + 1e-6 < interval) return;
  ai.decisionAccum -= interval;

  // Occasionally skip a decision tick on Easy/Normal for realistic human pacing
  if (cfg.errorChance > 0 && ai.rng() < cfg.errorChance * 0.45) return;

  const sideState = getSideState(world, ai.side);
  const depth = CONFIG.versus.map.depth;
  const isSouth = ai.side === 'south';
  const dirZ = isSouth ? -1 : 1;

  // Strict Fog-of-War snapshot: NEVER iterates world.units.items for enemy units!
  getVisibleUnitIdsForSide(world, ai.side, ai.visScratch);
  const own = ai.ownScratch;
  const enemies = ai.enemyScratch;
  own.length = 0;
  enemies.length = 0;

  let radars = 0;
  let sams = 0;
  let strikes = 0;
  let rafales = 0;
  let awacsCount = 0;
  let ships = 0;
  let airbaseOk = false;

  const strikeReady = ai.strikeReadyScratch;
  strikeReady.length = 0;

  for (let i = 0; i < ai.visScratch.length; i++) {
    const u = world.units.getById(ai.visScratch[i]);
    if (!u) continue;
    if (u.owner === ai.side) {
      own.push(u);
      if (u.kind.startsWith('radar')) radars++;
      else if (u.kind.startsWith('sam-')) sams++;
      else if (u.kind === 'strike-launcher') {
        strikes++;
        if (u.ammo > 0 && u.weaponCooldown <= 0.1 && u.orderKind === 'idle') {
          strikeReady.push(u.id);
        }
      } else if (u.kind === 'rafale') rafales++;
      else if (u.kind === 'awacs') awacsCount++;
      else if (u.domain === 'sea') ships++;
      else if (u.kind === 'airport') airbaseOk = true;
    } else {
      enemies.push(u);
    }
  }

  const spendCap = sideState.budget * cfg.maxSpendFrac;
  const canAfford = (kind: VersusUnitKind): boolean => {
    const cost = CONFIG.versus.unitSpecs[kind].cost;
    return cost > 0 && cost <= sideState.budget && (sideState.budget >= cost * 1.15 || cost <= spendCap);
  };

  // Clamp static build positions cleanly inside own half
  const clampStaticZ = (z: number) => (isSouth ? Math.max(2120, Math.min(3780, z)) : Math.max(220, Math.min(1880, z)));

  // 1. Build & Defend (Radars -> SAMs -> Strike -> Scouts -> Naval Fleet)
  let builtThisTick = false;
  const slot = ai.buildSlot;

  if (!builtThisTick && radars < cfg.targetRadars && canAfford('radar-search')) {
    const rx = 950 + ((slot * 470) % 2100);
    const rz = clampStaticZ(ai.ownBase.capital.z + dirZ * (420 + (slot % 3) * 180));
    const kind: VersusUnitKind = radars % 2 === 0 ? 'radar-search' : 'radar-fc';
    if (canAfford(kind)) {
      builtThisTick = issue(ai, world, { type: 'BUILD_UNIT', side: ai.side, kind, x: rx, z: rz }, outCommands);
      ai.buildSlot++;
    }
  }

  if (!builtThisTick && sams < cfg.targetSams) {
    const kind: VersusUnitKind =
      sams < 2 ? 'sam-short' : sams % 3 === 0 ? 'sam-high' : 'sam-long';
    if (canAfford(kind)) {
      const sx = 1150 + ((slot * 380) % 1900);
      const sz = clampStaticZ(ai.ownBase.capital.z + dirZ * (260 + (slot % 4) * 150));
      builtThisTick = issue(ai, world, { type: 'BUILD_UNIT', side: ai.side, kind, x: sx, z: sz }, outCommands);
      ai.buildSlot++;
    }
  }

  if (!builtThisTick && strikes < cfg.targetStrikes && canAfford('strike-launcher')) {
    const tx = ai.ownBase.capital.x - 360 + (strikes % 4) * 240;
    const tz = clampStaticZ(ai.ownBase.capital.z + dirZ * 180);
    builtThisTick = issue(
      ai,
      world,
      { type: 'BUILD_UNIT', side: ai.side, kind: 'strike-launcher', x: tx, z: tz },
      outCommands,
    );
    ai.buildSlot++;
  }

  if (!builtThisTick && airbaseOk && awacsCount < 1 && canAfford('awacs')) {
    builtThisTick = issue(
      ai,
      world,
      { type: 'BUILD_UNIT', side: ai.side, kind: 'awacs', x: ai.ownBase.airport.x, z: ai.ownBase.airport.z },
      outCommands,
    );
  }

  if (!builtThisTick && airbaseOk && rafales < cfg.targetRafales && canAfford('rafale')) {
    builtThisTick = issue(
      ai,
      world,
      {
        type: 'BUILD_UNIT',
        side: ai.side,
        kind: 'rafale',
        x: ai.ownBase.airport.x + (rafales - 1) * 90,
        z: ai.ownBase.airport.z,
      },
      outCommands,
    );
  }

  if (!builtThisTick && ships < cfg.targetShips) {
    const kind: VersusUnitKind =
      ships === 0
        ? 'dd-small'
        : ships === 1
          ? 'dd-medium'
          : ships === 2
            ? 'dd-large'
            : ships === 4 && ai.difficulty === 'hard'
              ? 'carrier'
              : 'dd-large';
    if (canAfford(kind)) {
      const wx = 3950 + (ships % 3) * 280;
      const wz = isSouth
        ? Math.max(2300, ai.ownBase.port.z - Math.floor(ships / 3) * 240)
        : Math.min(1700, ai.ownBase.port.z + Math.floor(ships / 3) * 240);
      builtThisTick = issue(
        ai,
        world,
        { type: 'BUILD_UNIT', side: ai.side, kind, x: wx, z: wz },
        outCommands,
      );
    }
  }

  // 2. Pick highest-priority DETECTED enemy target (strictly from visible snapshot!)
  let bestEnemy: VersusUnit | null = null;
  let bestScore = -1;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    const sc = targetPriorityScore(e, ai.difficulty);
    if (sc > bestScore) {
      bestScore = sc;
      bestEnemy = e;
    }
  }

  // 3. Coordinated Strike Salvo (launches once >= salvoSize strike launchers are loaded!)
  if (strikeReady.length >= cfg.salvoSize) {
    const batch = strikeReady.slice(0, cfg.salvoSize);
    if (bestEnemy && (bestEnemy.domain === 'static' || bestEnemy.domain === 'sea') && ai.rng() > cfg.errorChance) {
      issue(
        ai,
        world,
        { type: 'ATTACK_UNIT', side: ai.side, unitIds: batch, targetUnitId: bestEnemy.id },
        outCommands,
      );
    } else {
      // Fair blind coordinate strike at mirrored known enemy base sites
      const roll = ai.rng();
      const guess =
        roll < 0.55
          ? ai.enemyCapGuess
          : roll < 0.8
            ? ai.enemyPowerGuess
            : ai.enemyPortGuess;
      const jitterX = (ai.rng() - 0.5) * (ai.difficulty === 'easy' ? 220 : 60);
      const jitterZ = (ai.rng() - 0.5) * (ai.difficulty === 'easy' ? 220 : 60);
      issue(
        ai,
        world,
        { type: 'ATTACK_POS', side: ai.side, unitIds: batch, x: guess.x + jitterX, z: guess.z + jitterZ },
        outCommands,
      );
    }
  }

  // 4. Scout & Naval Advance (mirror scoutPushZ cleanly for North vs South!)
  const pushZ = isSouth ? cfg.scoutPushZ : depth - cfg.scoutPushZ;
  const mobileAttack = ai.mobileAttackScratch;
  mobileAttack.length = 0;

  for (let i = 0; i < own.length; i++) {
    const u = own[i];
    if (u.kind === 'awacs' && u.orderKind === 'idle') {
      const orbitZ = isSouth ? Math.max(2150, pushZ + 520) : Math.min(1850, pushZ - 520);
      issue(
        ai,
        world,
        { type: 'SET_PATROL', side: ai.side, unitIds: [u.id], x: 2000, z: orbitZ },
        outCommands,
      );
    } else if (u.kind === 'rafale') {
      if (bestEnemy && u.ammo > 0 && u.orderKind !== 'attack-unit') {
        mobileAttack.push(u.id);
      } else if (u.orderKind === 'idle') {
        const px = 1100 + ((u.id * 530) % 2100);
        issue(
          ai,
          world,
          { type: 'SET_PATROL', side: ai.side, unitIds: [u.id], x: px, z: pushZ },
          outCommands,
        );
      }
    } else if (u.domain === 'sea') {
      if (bestEnemy && bestEnemy.domain === 'sea' && u.orderKind !== 'attack-unit') {
        mobileAttack.push(u.id);
      } else if (u.orderKind === 'idle') {
        const seaTargetZ = isSouth ? Math.max(750, pushZ) : Math.min(3250, pushZ);
        issue(
          ai,
          world,
          { type: 'MOVE_GROUP', side: ai.side, unitIds: [u.id], x: Math.max(3950, u.pos.x), z: seaTargetZ },
          outCommands,
        );
      }
    }
  }

  if (bestEnemy && mobileAttack.length > 0) {
    issue(
      ai,
      world,
      { type: 'ATTACK_UNIT', side: ai.side, unitIds: mobileAttack, targetUnitId: bestEnemy.id },
      outCommands,
    );
  }
}
