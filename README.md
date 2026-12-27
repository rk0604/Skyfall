# Skyfall (v1)

A playable 3D voxel missile-defence game in the browser built around terrain line-of-sight, logistics, and layered air defence across a **1000 × 1000 m** theatre.

Built with Three.js, TypeScript, Vite, and Vitest. No backend.

## Run

```bash
npm install
npm run dev        # start local dev server (default http://localhost:5173)
npm test           # run Vitest unit tests
npm run build      # type-check + production bundle into dist/
npx vite preview   # serve production build at http://localhost:4173
```

## Features (v1 / Milestones 1–7)

1. **1000 × 1000 m Seeded World (`2 m` Blocks, 64 3-LOD Worker Chunks):**
   - **West — Ridged Mountains:** Seeded domain-warped ridged-noise mountain ranges, asymmetric spurs, and navigable passes cast sharp radar shadows. Click **New Map** anytime to roll a new seed (or open `?seed=<number>`).
   - **Center — Jungle & River:** Dense instanced jungle canopy blocks low radar LOS; place batteries in clearings. A seeded river carves from the mountain headwaters to the eastern sea with a lightweight scrolling water shader.
   - **East — Beach & Sea:** Open sight lines over the ocean with wave clutter delaying radar locks on low sea-skimming threats.
   - **Performance Architecture:** Flat typed-array terrain (`500 × 500`), Web Worker pool meshing 64 frustum-culled greedy chunks across 3 LOD tiers (`2 m / 4 m / 8 m`) with crack-proof vertical skirts and baked voxel AO + static mountain shadows, zoom-out prop/shadow culling, single-draw-call tactical unit icons, and an interactive click-to-jump **minimap**.
2. **Layered Defence & Data-Driven Unit Variants:**
   - **Radars:** Long-Range Search (`360°`), Fire Control (`105°` directional sector, press `X` to aim), and Mobile gap-filler. Coverage shading and live detection share one heightmap 2D DDA `hasLineOfSight()` function.
   - **Launchers / Interceptors (`1`–`3`):** Short-Range (Iron Dome), Long-Range (S-400/Patriot), and High-Altitude (**S-400 5P85SM2 8×8 TEL**). Interceptors obey turn-rate limits, fuel endurance, terrain collision, and a hard `155 m` playable airspace ceiling.
   - **Threats:** Ballistic, Cruise, Hypersonic Gliders, **Evasive Strikers** (2 sideways dodges with cooldown and speed loss; beat them with staggered shots), and Decoys.
3. **Roads, River Bridges & Resupply Logistics:**
   - Press **`C`** during setup or mid-wave to click waypoints and lay roads from the **Supply Depot** near the city (steep slopes `> 42%` are rejected). Crossing the river automatically constructs a higher-cost **bridge** that incoming missiles can target and destroy.
   - Empty launchers request **resupply trucks** (`21.6 m/s`) that drive the cached road graph (recalculated only when roads/bridges change) and reload the launcher on arrival. No intact route means no resupply; trucks can be destroyed.
4. **Airport, Civilian & Rafale Flights, Power Plant & Scoring:**
   - **Airport** (west of the city): runway, terminal, control tower, and hangars. Civilian airliners and a **Dassault Rafale C** (full detail close / low-poly LOD zoomed out) routinely taxi, take off, fly trajectories across the map, and land. Friendly aircraft show on radar in teal/green and can **never** be targeted (manual or auto-fire).
   - **Power Plant** (east of the city): twin cooling towers, turbine hall, and transformers. Damage slows radar refresh rate and launcher reload speed.
   - **Damaged Runway** halts airport flights. Intercepts add to **Score**; city, plane, airport, power plant, bridge, and truck losses lower **Score**. City health (survives 3 hits, 4th loses) decides win or loss.

## Controls

Designed for both trackpads and mice.

| Input | Action |
| --- | --- |
| Drag (one finger / left button) | Pan the map |
| Two-finger scroll up/down, pinch, or mouse wheel | Zoom (towards cursor) |
| Two-finger scroll left/right, `Q` / `E`, or right-drag | Rotate camera |
| `R` / `F` or right-drag vertically | Tilt camera |
| `W A S D` / arrow keys | Pan camera |
| Click / drag bottom-right **Minimap** | Jump camera to any point on the 1000 × 1000 m map |
| `0` / `Esc` | Select / inspect mode (or end active road chain) |
| `C` | Toggle Road / Bridge builder (setup and mid-wave) |
| `1` / `2` / `3` | Select Short-Range / Long-Range / High-Altitude (S-400) interceptor |
| `X` | Rotate Fire Control radar sector aim 45° (setup) |
| Click (without dragging) | Place unit/road · Fire interceptor at tracked threat · Inspect unit & dome |
| `Z` | Undo last setup placement (unit or road) |
| `T` | Toggle Auto-Fire mode (ON / OFF) |
| `G` | Toggle Graphics preset (High / Low) |
| `P` | Toggle Performance overlay (FPS, frame/sim ms, draws, tris, memory) |
| `B` | Run repeatable multi-zoom full-wave benchmark (`?bench=1` or `?bench=zoomout`) |
| `Space` | Pause / resume (during wave) |
| Hold `Shift` | Slow motion |
| `Enter` | Start wave / replay wave |

## Milestone 7 Benchmark (Production Build, High Preset, Intel UHD Graphics D3D11)

Measured on `vite build` + `vite preview` with full 14-threat wave, 1000 × 1000 m ridged terrain + river, road/bridge network, airport + civilian & Rafale flights, power plant, and S-400 batteries (DPR capped at `1`, `0` console errors):

| Zoom Level / Run | Camera Distance | Avg Work (CPU+WebGL) | Sim Step | Avg / Max Draw Calls *(budget `< 150`)* | Avg / Max Triangles *(budget `< 500k`)* | 10-Reset Memory |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| **Full Wave — Fully Zoomed Out (`?bench=zoomout`)** | **1280 m** | **4.66 ms** | **0.522 ms** | **91.2 / 105** | **44,341 / 45,476** | Flat (`95 → 95` geo, `3 → 3` tex) |
| Multi-Zoom (`?bench=1`): Fully Zoomed Out | 1280 m | 4.08 ms | 0.443 ms | 90.1 / 95 | 44,211 / 44,476 | — |
| Multi-Zoom (`?bench=1`): Mid Zoom | 640 m | 4.77 ms | 0.667 ms | 90.2 / 98 | 55,529 / 65,496 | — |
| Multi-Zoom (`?bench=1`): Zoomed In | 240 m | 4.87 ms | 0.508 ms | 73.1 / 94 | 77,264 / 89,614 | Flat (`183 → 183` geo, `3 → 3` tex) |

*(Per-frame work stays under `5 ms` vs the `16.67 ms` 60 FPS frame budget across every zoom tier; verify unlocked 60 FPS at `1920×1080` directly in Chrome via `http://localhost:4173/?bench=zoomout` and `http://localhost:4173/?bench=1`.)*

## Architecture

```
src/
  config.ts             All tunable terrain, airspace, unit, road, facility & scoring numbers
  sim/                  Pure TypeScript simulation (no Three.js imports), fixed 60 Hz timestep
    terrain.ts          1000x1000 m (2 m cell) seeded ridged mountains, river & flat pads (typed arrays)
    terrainMesher.ts    3-LOD greedy chunk mesher with crack-proof skirts + baked AO/shadow baker
    terrainChunkWorker.ts  Web Worker pool for async chunk meshing & lighting
    los.ts              Shared 2D DDA line-of-sight & directional sector test
    coverage.ts / coverageWorker.ts  Async radar coverage texture mask matching hasLineOfSight()
    roads.ts            Road/bridge graph, slope validator, Dijkstra shortest-path cache
    facilities.ts       Airport (runway/buildings), civilian + Rafale flights, power plant state
    missiles.ts         Data-driven threat trajectories, airspace cap & facility/plane targeting
    collision.ts        Swept sphere-vs-sphere and segment-vs-terrain collision tests
    world.ts            Fixed-timestep simulation state, auto-fire, resupply trucks, scoring & win/lose
  render/               Three.js scene, 3-LOD chunks, scrolling river, instanced roads/facilities/icons, minimap
  models/               Custom greedy-meshed voxel models (S-400 8x8 TEL, Dassault Rafale C Full/Low LOD)
  main.ts               Fixed-timestep loop, loading bar, input wiring, HUD & outcome overlays
  benchmark.ts          Repeatable multi-zoom full-wave benchmark & 10-reset WebGL memory check
tests/                  Vitest unit test suite (terrain, LOS, missiles, swept hits, roads, facilities, game flow)
```

## v2 TODOs

- **Road terrain conformity & prop clearing:** Smoothly conform road deck geometry to diagonal 2 m voxel terraces (eliminating road slabs clipping into sloped ground steps) and automatically clear boulders/trees intersecting placed road segments.
- **Additional custom voxel unit models:** Integrate remaining custom S-400 system vehicles (radars, command post) and `.vox` assets.
- **Expanded theatre & campaigns:** Multi-wave escalation, airport/power-plant repair mechanics, and larger map tiers.
