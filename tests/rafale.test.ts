import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildRafaleLowModel, buildRafaleModel } from '../src/models/rafale';
import { getSharedS400Material } from '../src/models/s400';

describe('Dassault Rafale C voxel models', () => {
  it('builds full-detail Rafale C under 5,000 tris with CoM origin, named parts, and flight controls', () => {
    const rig = buildRafaleModel();
    expect(rig.triangleCount).toBeGreaterThan(0);
    expect(rig.triangleCount).toBeLessThan(5000);

    // Check required named moving parts
    for (const partName of [
      'fuselage',
      'canardLeft',
      'canardRight',
      'elevonLeft',
      'elevonRight',
      'rudder',
      'landingGear',
      'afterburnerLeft',
      'afterburnerRight',
    ]) {
      expect(rig.parts[partName], `missing part ${partName}`).toBeDefined();
    }

    // Check dimensions with gear down and throttle off (clean airframe bounds)
    rig.setFlightState({ gear: 1, throttle: 0 });
    rig.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(rig.root);
    const size = box.getSize(new THREE.Vector3());

    // Target: ~10.9 m span (X), ~5.3 m height (Y), ~15.3 m length (Z)
    expect(size.x).toBeGreaterThan(10.0);
    expect(size.x).toBeLessThan(11.6);
    expect(size.y).toBeGreaterThan(4.6);
    expect(size.y).toBeLessThan(5.8);
    expect(size.z).toBeGreaterThan(14.5);
    expect(size.z).toBeLessThan(16.0);

    // CoM origin check: X centered near 0, nose in -Z, tail in +Z
    expect(Math.abs(box.min.x + box.max.x)).toBeLessThan(0.25);
    expect(box.min.z).toBeLessThan(-6.5);
    expect(box.max.z).toBeGreaterThan(6.5);

    // Control surface & gear checks
    rig.setFlightState({ gear: 0, pitch: 1, roll: 0.5, yaw: -1, throttle: 1 });
    expect(rig.parts.landingGear.visible).toBe(false);
    expect(rig.parts.canardLeft.rotation.x).toBeGreaterThan(0);
    expect(rig.parts.elevonLeft.rotation.x).not.toBe(rig.parts.elevonRight.rotation.x);
    expect(rig.parts.rudder.rotation.y).toBeLessThan(0);
    expect(rig.parts.afterburnerLeft.visible).toBe(true);

    // Shared voxel material check on fuselage
    expect((rig.parts.fuselage as THREE.Mesh).material).toBe(getSharedS400Material());

    console.log(
      `[Rafale C Full] triangles=${rig.triangleCount}, size=${size.x.toFixed(1)}x${size.y.toFixed(1)}x${size.z.toFixed(1)}m`,
    );
  });

  it('builds low-detail LOD Rafale C under 500 triangles', () => {
    const low = buildRafaleLowModel();
    expect(low.triangleCount).toBeGreaterThan(0);
    expect(low.triangleCount).toBeLessThan(500);

    low.root.updateMatrixWorld(true);
    const size = new THREE.Box3().setFromObject(low.root).getSize(new THREE.Vector3());
    console.log(
      `[Rafale C Low LOD] triangles=${low.triangleCount}, size=${size.x.toFixed(1)}x${size.y.toFixed(1)}x${size.z.toFixed(1)}m`,
    );
  });
});
