import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildSu57LowModel, buildSu57Model } from '../src/models/su57';
import { getSharedS400Material } from '../src/models/s400';

describe('Sukhoi Su-57 Felon adversary models', () => {
  it('builds full-detail Su-57 under 5,000 tris with CoM origin, stealth weapons bay, and flight controls', () => {
    const rig = buildSu57Model();
    expect(rig.triangleCount).toBeGreaterThan(0);
    expect(rig.triangleCount).toBeLessThan(5000);

    for (const partName of [
      'fuselage',
      'levconLeft',
      'levconRight',
      'aileronLeft',
      'aileronRight',
      'stabilatorLeft',
      'stabilatorRight',
      'tailLeft',
      'tailRight',
      'weaponsBay',
      'bayDoorLeft',
      'bayDoorRight',
      'bayMissiles',
      'landingGear',
      'afterburnerLeft',
      'afterburnerRight',
    ]) {
      expect(rig.parts[partName], `missing part ${partName}`).toBeDefined();
    }

    // Check clean airframe dimensions (gear down, throttle off)
    rig.setFlightState({ gear: 1, weaponsBay: 0, throttle: 0 });
    rig.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(rig.root);
    const size = box.getSize(new THREE.Vector3());

    // Target: ~14.1 m wingspan (X), ~4.6 m height (Y), ~20.1 m length (Z)
    expect(size.x).toBeGreaterThan(13.2);
    expect(size.x).toBeLessThan(14.8);
    expect(size.y).toBeGreaterThan(4.0);
    expect(size.y).toBeLessThan(5.4);
    expect(size.z).toBeGreaterThan(19.0);
    expect(size.z).toBeLessThan(21.0);

    // CoM origin check
    expect(Math.abs(box.min.x + box.max.x)).toBeLessThan(0.25);

    // Stealth bay closed -> missiles hidden; open -> doors swing open & missiles revealed
    expect(rig.parts.bayMissiles.visible).toBe(false);
    rig.setFlightState({ weaponsBay: 1, gear: 0, pitch: 1, roll: 0.6, yaw: -1, throttle: 1 });
    expect(rig.parts.bayMissiles.visible).toBe(true);
    expect(rig.parts.bayDoorLeft.rotation.z).toBeLessThan(-1);
    expect(rig.parts.bayDoorRight.rotation.z).toBeGreaterThan(1);
    expect(rig.parts.landingGear.visible).toBe(false);
    expect(rig.parts.tailLeft.rotation.y).toBeLessThan(0);
    expect(rig.parts.afterburnerLeft.visible).toBe(true);

    expect((rig.parts.fuselage as THREE.Mesh).material).toBe(getSharedS400Material());

    console.log(
      `[Su-57 Full] triangles=${rig.triangleCount}, size=${size.x.toFixed(1)}x${size.y.toFixed(1)}x${size.z.toFixed(1)}m`,
    );
  });

  it('builds low-detail LOD Su-57 under 500 triangles', () => {
    const low = buildSu57LowModel();
    expect(low.triangleCount).toBeGreaterThan(0);
    expect(low.triangleCount).toBeLessThan(500);

    low.root.updateMatrixWorld(true);
    const size = new THREE.Box3().setFromObject(low.root).getSize(new THREE.Vector3());
    console.log(
      `[Su-57 Low LOD] triangles=${low.triangleCount}, size=${size.x.toFixed(1)}x${size.y.toFixed(1)}x${size.z.toFixed(1)}m`,
    );
  });
});
