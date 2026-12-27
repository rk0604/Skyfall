import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { sweptSphereHit } from '../src/sim/collision';
import { generateTerrain } from '../src/sim/terrain';
import { vec3 } from '../src/sim/vec3';
import { createWorld, fireInterceptor, placeUnit, startWave, stepWorld } from '../src/sim/world';

describe('swept hit detection', () => {
  it('catches fast head-on pass-through where endpoints are far apart', () => {
    const res = sweptSphereHit(vec3(0, 10, 0), vec3(100, 10, 0), vec3(100, 10, 0), vec3(0, 10, 0), 2.0);
    expect(res.hit).toBe(true);
    expect(res.t).toBeCloseTo(0.5, 4);
    expect(res.point.x).toBeCloseTo(50, 4);
    expect(res.minDist).toBeCloseTo(0, 4);
  });

  it('catches crossing paths that pass within combined radius mid-step', () => {
    const res = sweptSphereHit(vec3(0, 10, 0), vec3(20, 10, 0), vec3(10, 11.5, -10), vec3(10, 11.5, 10), 2.0);
    expect(res.hit).toBe(true);
    expect(res.t).toBeCloseTo(0.5, 4);
    expect(res.minDist).toBeCloseTo(1.5, 4);
  });

  it('rejects a near-miss outside combined radius', () => {
    const res = sweptSphereHit(vec3(0, 10, 0), vec3(20, 10, 0), vec3(10, 13.0, -10), vec3(10, 13.0, 10), 2.0);
    expect(res.hit).toBe(false);
    expect(res.minDist).toBeCloseTo(3.0, 4);
  });

  it('rejects parallel non-colliding trajectories', () => {
    const res = sweptSphereHit(vec3(0, 10, 0), vec3(40, 10, 0), vec3(0, 10, 5), vec3(40, 10, 5), 2.0);
    expect(res.hit).toBe(false);
    expect(res.minDist).toBeCloseTo(5.0, 4);
  });

  it('destroys a tracked missile when an interceptor is fired from an in-range launcher', () => {
    const terrain = generateTerrain();
    const world = createWorld(terrain);
    const s = terrain.width / 1000;

    placeUnit(world, 'radar', 520 * s, 708 * s, 'search');
    placeUnit(world, 'launcher', 472 * s, 756 * s, 'long');
    startWave(world);

    const dt = CONFIG.sim.fixedDt;
    let firedId: number | null = null;

    for (let step = 0; step < 60 * 25; step++) {
      stepWorld(world, dt);
      if (firedId === null) {
        const tracked = world.missiles.find((m) => m.status === 'flying' && m.tracked);
        if (tracked) {
          const res = fireInterceptor(world, tracked.id);
          if (res.ok) {
            firedId = tracked.id;
            break;
          }
        }
      }
    }

    expect(firedId).not.toBeNull();

    for (let step = 0; step < 60 * 12; step++) {
      stepWorld(world, dt);
      const target = world.missiles.find((m) => m.id === firedId)!;
      if (target.status === 'destroyed') break;
    }

    const target = world.missiles.find((m) => m.id === firedId)!;
    expect(target.status).toBe('destroyed');
    expect(world.explosions.some((e) => e.kind === 'intercept')).toBe(true);
  });
});
