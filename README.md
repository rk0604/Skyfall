# Skyfall

A small browser prototype of a 3D voxel missile-defence game. It exists to test one question:
**is it fun to deal with mountains hiding incoming missiles and choose the right moment to fire?**

Built with Three.js, TypeScript and Vite. No backend.

## Run

```bash
npm install
npm run dev      # open the printed URL (default http://localhost:5173)
npm test         # Vitest unit tests
npm run build    # type-check + production build into dist/
```

## Controls

Designed to work with a trackpad or a mouse.

| Input | Action |
| --- | --- |
| Drag (one finger / left button) | Pan the map |
| Two-finger scroll up/down, pinch, or mouse wheel | Zoom (towards the cursor) |
| Two-finger scroll left/right | Rotate |
| Right-drag or middle-drag | Rotate and tilt |
| W A S D / arrow keys | Pan |
| Q / E | Rotate |
| R / F | Tilt |
| 0 / Esc | Select / inspect placed unit (shows stats & range dome) |
| 1 / 2 | Select Radar or Launcher (setup) |
| Click (without dragging) | Place unit (setup) · Fire interceptor at tracked missile (wave) · Inspect unit |
| Z | Undo last placement (setup) |
| Space | Pause / resume (during wave) |
| Hold Shift | Slow motion |
| Enter | Start wave / reset setup |

## Project layout

```
src/
  config.ts        all tunable numbers
  sim/             game logic (no Three.js imports)
  render/          Three.js scene, voxel models, camera
  main.ts          wiring + main loop
tests/             Vitest tests
```
