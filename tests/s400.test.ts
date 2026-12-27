import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  CURRENT_MISSILE_SPECS,
  buildAllMissilesLineupRig,
  buildMissilePreviewRig,
  buildS400LauncherModel,
  getSharedS400Material,
} from '../src/models/s400';

describe('S-400 Launcher & Current Missiles preview', () => {
  it('builds Launcher under 5,000 triangles with shared material and named moving tubePack', () => {
    const rig = buildS400LauncherModel();
    expect(rig.triangleCount).toBeGreaterThan(0);
    expect(rig.triangleCount).toBeLessThan(5000);
    expect(rig.parts.chassis).toBeDefined();
    expect(rig.parts.tubePack).toBeDefined();
    expect(rig.controls).toHaveLength(1);
    expect(rig.controls[0]?.name).toBe('tubePack');

    const sharedMat = getSharedS400Material();
    rig.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        expect(obj.material).toBe(sharedMat);
      }
    });

    // Check stowed (0 deg) vs vertical (90 deg) bounding boxes
    rig.controls[0]!.apply(0);
    rig.root.updateMatrixWorld(true);
    const stowedSize = new THREE.Box3().setFromObject(rig.root).getSize(new THREE.Vector3());

    rig.controls[0]!.apply(90);
    rig.root.updateMatrixWorld(true);
    const verticalSize = new THREE.Box3().setFromObject(rig.root).getSize(new THREE.Vector3());

    expect(verticalSize.y).toBeGreaterThan(stowedSize.y + 4);
    console.log(
      `[S-400 Launcher] triangles=${rig.triangleCount}, stowed=${stowedSize.x.toFixed(1)}x${stowedSize.y.toFixed(1)}x${stowedSize.z.toFixed(1)}m, vertical=${verticalSize.x.toFixed(1)}x${verticalSize.y.toFixed(1)}x${verticalSize.z.toFixed(1)}m`,
    );
  });

  it('builds all 8 current Skyfall missiles and the side-by-side lineup', () => {
    for (const spec of CURRENT_MISSILE_SPECS) {
      const rig = buildMissilePreviewRig(spec);
      expect(rig.triangleCount).toBeGreaterThan(0);
      expect(rig.triangleCount).toBeLessThan(500);
      console.log(`[${spec.id}] triangles=${rig.triangleCount}`);
    }
    const lineup = buildAllMissilesLineupRig();
    expect(lineup.triangleCount).toBeGreaterThan(0);
    expect(lineup.triangleCount).toBeLessThan(2000);
    console.log(`[all-missiles-lineup] triangles=${lineup.triangleCount}`);
  });
});
