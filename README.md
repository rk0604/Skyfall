# Skyfall

A playable browser MVP of a 3D voxel missile-defence game built to test one question:
**is it fun to deal with mountains hiding incoming missiles and choose the right moment to fire?**

Built with Three.js, TypeScript, Vite, and Vitest. No backend.

## Run

```bash
npm install
npm run dev      # start local dev server (default http://localhost:5173)
npm test         # run Vitest unit tests (terrain, LOS, missiles, swept hits, game flow)
npm run build    # type-check + production bundle into dist/
```

## How to Play

1. **Setup Phase:** Spend your budget (\$350) placing **Radars** (\$75) and **Launchers** (\$100) anywhere in the valley or on hilltops. Hovering previews a see-through holographic range dome. Placements lock once the wave begins.
2. **Wave Phase:** Press **Start Wave**. Six fast missiles with varied speeds and 3D weaving trajectories (cruise, boost-glide, aeroballistic) approach from beyond the northern mountain ridge.
3. **Line of Sight:** Missiles are only revealed and targetable when at least one placed radar has clear line of sight to them — mountains and hills hide them.
4. **Intercept:** Click a tracked missile (or toggle **Auto-Fire** with `T`) to launch a homing interceptor from the closest in-range launcher with ammo. If radar loses sight behind a hill, the interceptor flies to the missile's last known position and resumes homing if it reappears.
5. **Win / Lose:** The city survives 3 hits and the 4th loses. Clear all 6 missiles with the city standing to win.

## Controls

Designed for both trackpads and mice.

| Input | Action |
| --- | --- |
| Drag (one finger / left button) | Pan the map |
| Two-finger scroll up/down, pinch, or mouse wheel | Zoom (towards cursor) |
| Two-finger scroll left/right, `Q` / `E`, or right-drag | Rotate camera |
| `R` / `F` or right-drag vertically | Tilt camera |
| `W A S D` / arrow keys | Pan camera |
| `0` / `Esc` | Select mode / clear selection |
| `1` / `2` / `3` | Select Short-Range / Long-Range / High-Altitude interceptor (setup & wave) |
| `X` | Rotate Fire Control radar sector aim 45° (setup) |
| Click (without dragging) | Place unit (setup) · Fire selected interceptor at tracked threat (wave) · Inspect unit & dome |
| `Z` | Undo last placement (setup) |
| `T` | Toggle Auto-Fire mode (ON / OFF) |
| `G` | Toggle Graphics preset (High / Low) |
| `P` | Toggle Performance overlay (FPS, frame/sim ms, draws, tris, memory) |
| `B` | Run repeatable full-wave benchmark + 10-reset memory check (or open `?bench=1`) |
| `Space` | Pause / resume (during wave) |
| Hold `Shift` | Slow motion |
| `Enter` | Start wave / replay wave |

## Architecture

```
src/
  config.ts          All tunable gameplay, terrain, economy, and rendering numbers
  sim/               Pure TypeScript simulation (no Three.js imports), fixed 60 Hz timestep
    terrain.ts       Deterministic voxel heightmap generator
    los.ts           Shared 2D DDA line-of-sight test
    collision.ts     Continuous swept sphere-vs-sphere hit detection
    missiles.ts      Varied 3D weaving missile trajectories & deterministic wave builder
    world.ts         Simulation state, budget placement, auto-fire, interceptors, win/lose
    vec3.ts, rng.ts  Math & seeded PRNG helpers
  render/            Three.js scene, instanced terrain, original voxel models, domes, explosions
  main.ts            Fixed-timestep loop, input wiring, HUD & outcome overlays
tests/               Vitest test suite (terrain, LOS, missiles, swept hit detection, game flow)
```
