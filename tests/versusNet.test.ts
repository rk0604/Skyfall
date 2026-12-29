import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { deserializeCommand, serializeCommand } from '../src/sim/versus/commands';
import {
  applySyncPacket,
  buildFogFilteredDelta,
  buildFogFilteredSnapshot,
  createGuestMirror,
  createPrevSentState,
  stepGuestSmoothing,
} from '../src/sim/versus/versusSync';
import { generateVersusTerrain } from '../src/sim/versus/versusTerrain';
import {
  applyVersusCommand,
  createVersusWorld,
  initializeVersusBases,
  spawnVersusUnit,
  stepVersusWorld,
} from '../src/sim/versus/versusWorld';

describe('Milestone 11E — Host/Guest 10 Hz Fog-Filtered Delta Sync, Smoothing & Rejoin', () => {
  it('never leaks hidden enemy units, hidden strike missiles, or enemy budget to the guest', () => {
    const map = generateVersusTerrain(1337);
    const world = createVersusWorld(map.terrain, 1337);
    initializeVersusBases(world, map);
    world.south.budget = 9999;
    world.north.budget = 1234;

    const southStrike = spawnVersusUnit(world, 'south', 'strike-launcher', 2000, 3200)!;
    // Launch a South strike missile far away from North sensors
    expect(
      applyVersusCommand(world, {
        type: 'ATTACK_POS',
        side: 'south',
        unitIds: [southStrike.id],
        x: 2000,
        z: 580,
      }).ok,
    ).toBe(true);
    for (let i = 0; i < 10; i++) stepVersusWorld(world, CONFIG.versus.fixedDt);

    const prev = createPrevSentState();
    const snap = buildFogFilteredSnapshot(world, 'north', 1, prev);

    // Guest receives ONLY North's own budget, never South's 9999
    expect(snap.budget).toBe(Math.floor(world.north.budget));
    // All South units & the newly launched South strike missile are hidden from North!
    expect(snap.units.some((u) => u.owner === 'south')).toBe(false);
    expect(snap.projs.some((p) => p.owner === 'south')).toBe(false);

    // Move a North AWACS within sight of South's strike launcher -> reveals in the next 10 Hz delta
    spawnVersusUnit(world, 'north', 'awacs', 2000, 2600);
    for (let i = 0; i < 8; i++) stepVersusWorld(world, CONFIG.versus.fixedDt);

    const delta = buildFogFilteredDelta(world, 'north', prev, 2);
    expect(delta.kind).toBe('delta');
    expect(delta.units.some((u) => u.owner === 'south' && u.id === southStrike.id)).toBe(true);
  });

  it('round-trips guest commands through serialized mock transport, deltas, smoothing, and disconnect/rejoin resync', () => {
    const map = generateVersusTerrain(1337);
    const hostWorld = createVersusWorld(map.terrain, 1337);
    initializeVersusBases(hostWorld, map);

    const hostPrev = createPrevSentState();
    const guestMirror = createGuestMirror('north');

    // Initial full snapshot on connect
    let seq = 1;
    applySyncPacket(guestMirror, buildFogFilteredSnapshot(hostWorld, 'north', seq++, hostPrev));
    expect(guestMirror.units.size).toBe(5); // North sees only its 5 base buildings initially

    // Guest sends serialized BUILD_UNIT command for a Rafale over mock channel
    const buildWire = serializeCommand({
      type: 'BUILD_UNIT',
      side: 'north',
      kind: 'rafale',
      x: map.northBase.airport.x,
      z: map.northBase.airport.z,
    });
    const parsedBuild = deserializeCommand(buildWire)!;
    const resBuild = applyVersusCommand(hostWorld, parsedBuild);
    expect(resBuild.ok).toBe(true);
    const rafId = resBuild.unitId!;

    // Guest sends MOVE_GROUP order
    const moveWire = serializeCommand({
      type: 'MOVE_GROUP',
      side: 'north',
      unitIds: [rafId],
      x: 2000,
      z: 1600,
    });
    expect(applyVersusCommand(hostWorld, deserializeCommand(moveWire)!).ok).toBe(true);

    // Step host simulation & deliver 10 Hz delta to guest
    for (let i = 0; i < 30; i++) stepVersusWorld(hostWorld, CONFIG.versus.fixedDt);
    const delta = buildFogFilteredDelta(hostWorld, 'north', hostPrev, seq++);
    applySyncPacket(guestMirror, delta);

    const gRaf = guestMirror.units.get(rafId)!;
    expect(gRaf).toBeDefined();
    const startX = gRaf.rx;
    // Step host again so Rafale advances, deliver delta, verify smooth interpolation
    for (let i = 0; i < 12; i++) stepVersusWorld(hostWorld, CONFIG.versus.fixedDt);
    applySyncPacket(guestMirror, buildFogFilteredDelta(hostWorld, 'north', hostPrev, seq++));
    const hostRaf = hostWorld.units.getById(rafId)!;
    stepGuestSmoothing(guestMirror, 0.05);
    expect(gRaf.rx).toBeGreaterThan(startX);
    expect(gRaf.rx).toBeLessThanOrEqual(hostRaf.pos.x + 1);

    // Simulate disconnect & rejoin -> stale guest state gets replaced cleanly by full resync snapshot
    guestMirror.units.clear();
    expect(guestMirror.units.size).toBe(0);
    const resync = buildFogFilteredSnapshot(hostWorld, 'north', seq++, hostPrev);
    applySyncPacket(guestMirror, resync);
    expect(guestMirror.units.has(rafId)).toBe(true);
    expect(guestMirror.units.size).toBe(resync.units.length);
  });
});
