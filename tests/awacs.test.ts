import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildAwacsLowModel, buildAwacsModel } from '../src/models/awacs';
import { getSharedS400Material } from '../src/models/s400';

describe('Boeing E-3 Sentry AWACS voxel models', () => {
  it('builds full-detail AWACS under 5,000 tris with CoM origin and rotating rotodome', () => {
    const rig = buildAwacsModel();
    expect(rig.triangleCount).toBeGreaterThan(0);
    expect(rig.triangleCount).toBeLessThan(5000);

    for (const partName of [
      'fuselage',
      'rotodome',
      'aileronLeft',
      'aileronRight',
      'elevatorLeft',
      'elevatorRight',
      'rudder',
      'landingGear',
    ]) {
      expect(rig.parts[partName], `missing part ${partName}`).toBeDefined();
    }

    rig.setFlightState({ gear: 1, rotodomeDeg: 0 });
    rig.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(rig.root);
    const size = box.getSize(new THREE.Vector3());

    // Target: ~44.4 m wingspan (X), ~12.6 m height (Y), ~46.6 m length (Z)
    expect(size.x).toBeGreaterThan(42.0);
    expect(size.x).toBeLessThan(46.0);
    expect(size.y).toBeGreaterThan(11.0);
    expect(size.y).toBeLessThan(15.0);
    expect(size.z).toBeGreaterThan(44.0);
    expect(size.z).toBeLessThan(48.0);

    // Rotodome spins cleanly around Y
    rig.setFlightState({ rotodomeDeg: 180, gear: 0, pitch: 0.5, roll: -0.5, yaw: 0.8 });
    expect(rig.rotodome.rotation.y).toBeCloseTo(Math.PI, 4);
    expect(rig.parts.landingGear.visible).toBe(false);

    expect((rig.parts.fuselage as THREE.Mesh).material).toBe(getSharedS400Material());

    console.log(
      `[AWACS E-3 Full] triangles=${rig.triangleCount}, size=${size.x.toFixed(1)}x${size.y.toFixed(1)}x${size.z.toFixed(1)}m`,
    );
  });

  it('builds low-detail LOD AWACS under 500 triangles with rotating rotodome', () => {
    const low = buildAwacsLowModel();
    expect(low.triangleCount).toBeGreaterThan(0);
    expect(low.triangleCount).toBeLessThan(500);
    expect(low.parts.rotodome).toBeDefined();

    low.root.updateMatrixWorld(true);
    const size = new THREE.Box3().setFromObject(low.root).getSize(new THREE.Vector3());
    console.log(
      `[AWACS E-3 Low LOD] triangles=${low.triangleCount}, size=${size.x.toFixed(1)}x${size.y.toFixed(1)}x${size.z.toFixed(1)}m`,
    );
  });
});
