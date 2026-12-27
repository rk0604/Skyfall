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

1. **Unified 288×288 Tri-Biome Map:** Defend one coastal city across three distinct landscapes on a single deterministic map:
   - **West — Mountains:** Tall snow-capped ridges, passes, and alpine foothills cast sharp radar shadows.
   - **Center — Jungle:** Instanced tree canopy hides low-flying threats from radar; place radars and launchers in sunny clearings.
   - **East — Beach & Sea:** Long open sight lines over the ocean, where wave clutter delays radar locks on low sea-skimming threats (shown with amber-striped coverage shading).
2. **Setup Phase:** Spend your **\$1,600 budget** placing any combination of **Radars** (Long-Range Search, Fire Control, Mobile) and **Launchers** (Short-Range Iron Dome, Long-Range S-400/Patriot, High-Altitude THAAD) from the left sidebar. Hover any unit button to view its full stats popup. Press `X` to aim Fire Control's narrow 105° sector.
3. **Wave Phase:** Press **Start Wave**. Twelve threats approach across all three corridors — Ballistic, Cruise, Hypersonic Gliders, **Evasive Strikers** (2 sideways dodges with cooldown and speed loss after each), and Decoys.
4. **Intercept:** Use keys `1`–`3` to choose your interceptor type and click a tracked threat (or toggle **Auto-Fire** with `T`). Interceptors have max turn rates, limited fuel, and collide with mountains/terrain instead of phasing through them. Beat evasive missiles with two staggered interceptors.
5. **Redo / Edit / Win / Lose:** Use **Redo Wave (Same Setup)** or **Edit Current Setup** anytime without losing your layout. The city survives 3 hits and the 4th loses.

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
