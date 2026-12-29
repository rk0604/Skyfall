import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import type { VersusCommand } from '../src/sim/versus/commands';
import {
  createVersusAi,
  stepVersusAi,
  type VersusAiDifficulty,
} from '../src/sim/versus/versusAi';
import { generateVersusTerrain } from '../src/sim/versus/versusTerrain';
import {
  createVersusWorld,
  getVisibleUnitIdsForSide,
  initializeVersusBases,
  stepVersusWorld,
} from '../src/sim/versus/versusWorld';

function runAiMatch(
  southDiff: VersusAiDifficulty,
  northDiff: VersusAiDifficulty,
  seed: number,
  maxMinutes = 30,
): {
  winner: string;
  simMinutes: number;
  meanTickMs: number;
  p99TickMs: number;
  southCapHp: number;
  northCapHp: number;
  southCmds: number;
  northCmds: number;
} {
  const map = generateVersusTerrain(seed);
  const world = createVersusWorld(map.terrain, seed);
  initializeVersusBases(world, map);
  const southAi = createVersusAi('south', southDiff, seed + 11, map.southBase);
  const northAi = createVersusAi('north', northDiff, seed + 22, map.northBase);

  const dt = 1 / 30; // deterministic 30 Hz headless stepping for fast multi-match balance suite
  const maxTicks = Math.floor(maxMinutes * 60 / dt);
  let totalTickMs = 0;
  let tickCount = 0;
  let maxSampledMs = 0;
  const sampleMs: number[] = [];

  for (let i = 0; i < maxTicks && world.phase === 'playing'; i++) {
    const t0 = performance.now();
    stepVersusAi(southAi, world, dt);
    stepVersusAi(northAi, world, dt);
    stepVersusWorld(world, dt);
    const elapsed = performance.now() - t0;
    totalTickMs += elapsed;
    tickCount++;
    if (i % 20 === 0) sampleMs.push(elapsed);
    if (elapsed > maxSampledMs) maxSampledMs = elapsed;
  }

  sampleMs.sort((a, b) => a - b);
  const p99 = sampleMs[Math.floor(sampleMs.length * 0.99)] ?? maxSampledMs;
  const sCap = world.units.getById(world.south.capitalUnitId);
  const nCap = world.units.getById(world.north.capitalUnitId);

  return {
    winner: world.phase,
    simMinutes: world.time / 60,
    meanTickMs: totalTickMs / Math.max(1, tickCount),
    p99TickMs: p99,
    southCapHp: sCap?.hp ?? 0,
    northCapHp: nCap?.hp ?? 0,
    southCmds: southAi.commandsIssued,
    northCmds: northAi.commandsIssued,
  };
}

describe('Milestone 11D — Fair AI Opponent & Headless AI-vs-AI Balance', () => {
  it('never cheats: AI ATTACK_UNIT commands only ever target units visible to its own sensors', () => {
    const map = generateVersusTerrain(1337);
    const world = createVersusWorld(map.terrain, 1337);
    initializeVersusBases(world, map);
    const ai = createVersusAi('north', 'hard', 1337, map.northBase);
    const emitted: VersusCommand[] = [];
    const visCheck: number[] = [];

    const dt = 1 / 30;
    for (let i = 0; i < 30 * 120; i++) {
      emitted.length = 0;
      getVisibleUnitIdsForSide(world, 'north', visCheck);
      stepVersusAi(ai, world, dt, emitted);
      for (const cmd of emitted) {
        if (cmd.type === 'ATTACK_UNIT') {
          expect(visCheck).toContain(cmd.targetUnitId);
        }
        expect(cmd.side).toBe('north');
      }
      stepVersusWorld(world, dt);
    }

    expect(ai.commandsIssued).toBeGreaterThan(5);
  });

  it(
    'runs headless AI-vs-AI mirror & cross-difficulty matches within <4 ms mean tick',
    { timeout: 60000 },
    () => {
      const m1 = runAiMatch('normal', 'normal', 1337, 30);
      const m2 = runAiMatch('normal', 'normal', 2026, 30);
      const m3 = runAiMatch('hard', 'easy', 4242, 30);
      const m4 = runAiMatch('easy', 'hard', 7777, 30);

      console.log('=== MILESTONE 11D AI-VS-AI REPORT ===');
      for (const [label, r] of [
        ['Normal vs Normal (1337)', m1],
        ['Normal vs Normal (2026)', m2],
        ['Hard vs Easy (4242)', m3],
        ['Easy vs Hard (7777)', m4],
      ] as const) {
        console.log(
          `${label}: winner=${r.winner} | len=${r.simMinutes.toFixed(1)}min | mean=${r.meanTickMs.toFixed(3)}ms p99=${r.p99TickMs.toFixed(3)}ms | capHP S=${r.southCapHp} N=${r.northCapHp} | cmds S=${r.southCmds} N=${r.northCmds}`,
        );
        expect(r.meanTickMs).toBeLessThan(4.0);
        expect(r.southCmds).toBeGreaterThan(5);
        expect(r.northCmds).toBeGreaterThan(5);
      }
      expect(CONFIG.versus.ai.hard.decisionHz).toBeGreaterThan(CONFIG.versus.ai.easy.decisionHz);
    },
  );
});
