# Voxel 3D Models (`public/models/`)

Store MagicaVoxel `.vox` files here to replace any procedural model in Skyfall.
Vite serves everything in `public/models/` at `/models/...` in both `npm run dev` and production builds.

## Folder & Filename Convention

Match each unit's `modelId` from `src/config.ts`:

| Folder | Model IDs |
| --- | --- |
| `radars/` | `radar-search.vox`, `radar-fire-control.vox`, `radar-mobile.vox` |
| `launchers/` | `launcher-short.vox`, `launcher-long.vox`, `launcher-high.vox` |
| `threats/` | `threat-ballistic.vox`, `threat-cruise.vox`, `threat-hypersonic.vox`, `threat-evasive.vox`, `threat-decoy.vox` |
| `interceptors/` | `ic-short.vox`, `ic-long.vox`, `ic-high.vox` |
| `environment/` | `city.vox`, `tree.vox`, `rock.vox` |

## Orientation & Loading

- **Up axis:** MagicaVoxel uses Z-up; `src/render/voxLoader.ts` automatically converts Z-up to Three.js Y-up and centers X/Z on the ground (`y = 0`).
- **Forward direction:** Radars & launchers face North (`-Z` in Three.js); flying threats & interceptors point along `+Z`.
- **Runtime override:** Call `loadVoxOverride(modelId, '/models/<folder>/<modelId>.vox')` from `src/render/modelRegistry.ts`.
