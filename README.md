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

| Input | Action |
| --- | --- |
| Right-drag (or middle-drag) | Rotate / tilt camera |
| Q / E | Rotate camera |
| Mouse wheel | Zoom |

## Project layout

```
src/
  config.ts        all tunable numbers
  sim/             game logic (no Three.js imports)
  render/          Three.js scene, voxel models, camera
  main.ts          wiring + main loop
tests/             Vitest tests
```
