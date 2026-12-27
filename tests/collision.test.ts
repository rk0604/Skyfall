import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { sweptSphereHit } from '../src/sim/collision';
import { generateTerrain } from '../src/sim/terrain';
import { vec3 } from '../src/sim/vec3';
import { createWorld, fireInterceptor, placeUnit, startWave, stepWorld } from '../src/sim/world';

describe('swept hit detection', () => {
  it('catches fast head-on pass-through where endpoints are far apart', () => {
    // Object A flies from x=0 to x=100; Object B flies from x=100 to x=0 in one step.
    // Endpoint distance is 100 (way outside radius 2), but they collide at x=50, t=0.5.
    const res = sweptSphereHit(vec3(0, 10, 0), vec3(100, 10, 0), vec3(100, 10, 0), vec3(0, 10, 0), 2.0);
    expect(res.hit).toBe(true);
    expect(res.t).toBeCloseTo(0.5, 4);
    expect(res.point.x).toBeCloseTo(50, 4);
    expect(res.minDist).toBeCloseTo(0, 4);
  });

  it('catches crossing paths that pass within combined radius mid-step', () => {
    // A moves along X at z=0, B moves along Z at x=10; closest at (10, 10, 0) with offset y=1.5.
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

    // Place a radar and a launcher in the open southern clearing approaching the city.
    placeUnit(world, 'radar', 150, 204, 'search');
    placeUnit(world, 'launcher', 136, 218, 'long');
    startWave(world);

    const dt = CONFIG.sim.fixedDt;
    let firedId: number | null = null;

    // Advance until a missile is tracked AND within launcher range, then fire.
    for (let step = 0; step < 60 * 15; step++) {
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

    // Continue stepping until the interceptor catches and destroys the missile.
    for (let step = 0; step < 60 * 10; step++) {
      stepWorld(world, dt);
      const target = world.missiles.find((m) => m.id === firedId)!;
      if (target.status === 'destroyed') break;
    }

    const target = world.missiles.find((m) => m.id === firedId)!;
    expect(target.status).toBe('destroyed');
    expect(world.explosions.some((e) => e.kind === 'intercept')).toBe(true);
  });
});
