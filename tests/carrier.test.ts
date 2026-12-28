import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/config';
import {
  CARRIER_DECK_METRICS,
  buildAircraftCarrierLowModel,
  buildAircraftCarrierModel,
} from '../src/models/naval';
import { getSharedS400Material } from '../src/models/s400';

describe('STOBAR Aircraft Carrier voxel models', () => {
  it('builds full-detail carrier 30% shorter than airport runway and under 5,000 tris', () => {
    const airportRunwayLen = CONFIG.airport.runwayEndX - CONFIG.airport.runwayStartX; // 440 m
    const expectedCarrierLen = airportRunwayLen * 0.7; // 308 m

    const rig = buildAircraftCarrierModel();
    expect(rig.triangleCount).toBeGreaterThan(0);
    expect(rig.triangleCount).toBeLessThan(5000);

    for (const partName of [
      'hull',
      'searchRadar',
      'aftRadar',
      'elevator',
      'blastDeflector',
      'deckRafale',
    ]) {
      expect(rig.parts[partName], `missing part ${partName}`).toBeDefined();
    }

    // Measure carrier-only dimensions (hide preview Rafale)
    rig.setCarrierState({ showDeckRafale: 0 });
    rig.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(rig.parts.hull);
    const size = box.getSize(new THREE.Vector3());

    expect(size.z).toBeCloseTo(expectedCarrierLen, 0); // 308 m exact (30% shorter than 440 m)
    expect(size.x).toBeGreaterThan(70); // wide enough for 28 m in-game Rafale + island
    expect(box.min.y).toBeCloseTo(0, 2); // waterline sits at Y = 0
    expect(CARRIER_DECK_METRICS.lengthM).toBe(308);

    // Controls check
    rig.setCarrierState({ radarDeg: 90, elevator: 0, blastDeflector: 1, showDeckRafale: 1 });
    expect(rig.searchRadar.rotation.y).toBeCloseTo(Math.PI / 2, 4);
    expect(rig.parts.deckRafale.visible).toBe(true);
    expect((rig.parts.hull as THREE.Mesh).material).toBe(getSharedS400Material());

    console.log(
      `[Aircraft Carrier Full] triangles=${rig.triangleCount}, size=${size.x.toFixed(1)}x${size.y.toFixed(1)}x${size.z.toFixed(1)}m (airport runway=${airportRunwayLen}m -> 30% shorter=${expectedCarrierLen}m)`,
    );
  });

  it('builds low-detail LOD carrier under 500 triangles', () => {
    const low = buildAircraftCarrierLowModel();
    expect(low.triangleCount).toBeGreaterThan(0);
    expect(low.triangleCount).toBeLessThan(500);

    low.root.updateMatrixWorld(true);
    const size = new THREE.Box3().setFromObject(low.root).getSize(new THREE.Vector3());
    console.log(
      `[Aircraft Carrier Low LOD] triangles=${low.triangleCount}, size=${size.x.toFixed(1)}x${size.y.toFixed(1)}x${size.z.toFixed(1)}m`,
    );
  });
});
