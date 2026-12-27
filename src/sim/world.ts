import { CONFIG } from '../config';
import { createWave, sampleRoute, type Missile } from './missiles';
import type { Terrain } from './terrain';
import { cloneVec3 } from './vec3';

export interface SimWorld {
  readonly terrain: Terrain;
  time: number;
  paused: boolean;
  slowMo: boolean;
  missiles: Missile[];
  cityHits: number;
}

export function createWorld(terrain: Terrain): SimWorld {
  return {
    terrain,
    time: 0,
    paused: false,
    slowMo: false,
    missiles: createWave(),
    cityHits: 0,
  };
}

export function resetWave(world: SimWorld): void {
  world.time = 0;
  world.cityHits = 0;
  world.missiles = createWave();
}

/** Advance simulation by one fixed timestep `dt` (seconds). */
export function stepWorld(world: SimWorld, dt: number): void {
  if (world.paused) return;
  world.time += dt;

  const city = CONFIG.city;

  for (const m of world.missiles) {
    if (m.status === 'impacted' || m.status === 'destroyed') continue;

    if (m.status === 'pending') {
      if (world.time >= m.spawnTime) {
        m.status = 'flying';
        const s = sampleRoute(m.route, 0);
        m.pos = cloneVec3(s.pos);
        m.prevPos = cloneVec3(s.pos);
        m.dir = cloneVec3(s.dir);
      }
      continue;
    }

    // Advance along route.
    m.prevPos = cloneVec3(m.pos);
    m.distance += m.speed * dt;

    if (m.distance >= m.route.totalLength) {
      const end = sampleRoute(m.route, m.route.totalLength);
      m.pos = end.pos;
      m.dir = end.dir;
      m.status = 'impacted';
      world.cityHits += 1;
      continue;
    }

    const s = sampleRoute(m.route, m.distance);
    m.pos = s.pos;
    m.dir = s.dir;

    // Also impact if within the city's hit sphere (near end of dive).
    const dx = m.pos.x - city.x;
    const dz = m.pos.z - city.z;
    const dy = m.pos.y - CONFIG.missiles.targetY;
    if (dx * dx + dy * dy + dz * dz <= city.hitRadius * city.hitRadius * 0.25) {
      m.status = 'impacted';
      world.cityHits += 1;
    }
  }
}

/** Returns true when all missiles in the wave have either impacted or been destroyed. */
export function isWaveComplete(world: SimWorld): boolean {
  return world.missiles.every((m) => m.status === 'impacted' || m.status === 'destroyed');
}
