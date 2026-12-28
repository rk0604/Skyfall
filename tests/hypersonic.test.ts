import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import { getThreatGeometry } from '../src/render/modelRegistry';
import { getThreatDef, THREAT_CATALOG } from '../src/sim/catalog';
import { createWave } from '../src/sim/missiles';
import { coastlineX, generateTerrain } from '../src/sim/terrain';
import { createWorld, fireInterceptor, placeUnit, startWave, stepWorld } from '../src/sim/world';

describe('8C Avangard-inspired hypersonic glider', () => {
  it('is ~1.6x faster than the next fastest threat, has gentle weaving, and is rare (1-2 per wave)', () => {
    const hyper = getThreatDef('hypersonic');
    const others = THREAT_CATALOG.filter((t) => t.id !== 'hypersonic');
    const nextFastest = Math.max(...others.map((t) => t.speed));

    const ratio = hyper.speed / nextFastest;
    expect(hyper.isHypersonic).toBe(true);
    expect(ratio).toBeGreaterThanOrEqual(1.5);
    expect(ratio).toBeLessThanOrEqual(1.7);
    expect(hyper.lateralAmp).toBeGreaterThan(0);
    expect(hyper.verticalAmp).toBeGreaterThan(0);

    const terrain = generateTerrain();
    const wave = createWave(terrain);
    const hypersonics = wave.filter((m) => m.threatId === 'hypersonic');
    expect(hypersonics.length).toBeGreaterThanOrEqual(1);
    expect(hypersonics.length).toBeLessThanOrEqual(2);
  });

  it('builds a distinct Avangard voxel wedge geometry', () => {
    const geom = getThreatGeometry('threat-hypersonic');
    const pos = geom.getAttribute('position');
    expect(pos.count).toBeGreaterThan(100);
    geom.computeBoundingBox();
    const bb = geom.boundingBox!;
    const width = bb.max.x - bb.min.x;
    const height = bb.max.y - bb.min.y;
    const length = bb.max.z - bb.min.z;
    // Sleek flat delta wedge: wider & longer than it is tall!
    expect(width).toBeGreaterThan(height * 2.5);
    expect(length).toBeGreaterThan(height * 3.0);
  });

  it('gives at least 6 seconds from first detection to impact with forward radar placement and is stoppable via swept hit detection', () => {
    const terrain = generateTerrain();
    const s = terrain.width / 1000;

    // 1. Measure first-detection-to-impact time with forward radar network (no firing).
    const wObserve = createWorld(terrain);
    // Forward Search radars in northern/central clearings & foothills overlooking approaches.
    const beachRadarX = coastlineX(420 * s, terrain) - 24 * s;
    expect(placeUnit(wObserve, 'radar', 280 * s, 460 * s, 'search')).not.toBeNull();
    expect(placeUnit(wObserve, 'radar', 588 * s, 372 * s, 'search')).not.toBeNull();
    expect(placeUnit(wObserve, 'radar', beachRadarX, 420 * s, 'search')).not.toBeNull();
    startWave(wObserve);

    const hyperObs = wObserve.missiles.find((m) => m.threatId === 'hypersonic')!;
    expect(hyperObs).toBeDefined();

    const dt = CONFIG.sim.fixedDt;
    let firstDetectedAt = -1;
    let impactedAt = -1;
    for (let i = 0; i < 60 * 45 && wObserve.phase === 'wave'; i++) {
      stepWorld(wObserve, dt);
      if (firstDetectedAt < 0 && hyperObs.tracked) {
        firstDetectedAt = wObserve.time;
      }
      if (hyperObs.status === 'impacted') {
        impactedAt = wObserve.time;
        break;
      }
    }

    expect(firstDetectedAt).toBeGreaterThan(0);
    expect(impactedAt).toBeGreaterThan(firstDetectedAt);
    const warningWindowSec = impactedAt - firstDetectedAt;
    expect(warningWindowSec).toBeGreaterThanOrEqual(6.0);

    // 2. Verify a Long / High-Alt interceptor stops the 392 m/s hypersonic glider via swept collision!
    const wIntercept = createWorld(terrain);
    placeUnit(wIntercept, 'radar', 280 * s, 460 * s, 'search');
    placeUnit(wIntercept, 'radar', 588 * s, 372 * s, 'search');
    placeUnit(wIntercept, 'radar', beachRadarX, 420 * s, 'search');
    placeUnit(wIntercept, 'radar', 500 * s, 720 * s, 'search');
    placeUnit(wIntercept, 'launcher', 460 * s, 770 * s, 'long');
    placeUnit(wIntercept, 'launcher', 540 * s, 770 * s, 'long');
    placeUnit(wIntercept, 'launcher', 500 * s, 780 * s, 'high');
    startWave(wIntercept);

    const hyper = wIntercept.missiles.find((m) => m.threatId === 'hypersonic')!;
    // Deterministic hit roll so we test swept-path intercept geometry without RNG flakiness.
    wIntercept.rng = () => 0.1;

    let fired = false;
    for (let i = 0; i < 60 * 45 && hyper.status !== 'destroyed' && hyper.status !== 'impacted'; i++) {
      stepWorld(wIntercept, dt);
      if (!fired && hyper.status === 'flying' && hyper.tracked) {
        const res = fireInterceptor(wIntercept, hyper.id, 'long');
        if (res.ok) fired = true;
      }
    }

    expect(fired).toBe(true);
    expect(hyper.status).toBe('destroyed');
  });
});
