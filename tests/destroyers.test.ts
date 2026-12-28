import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  NAVAL_SCHEMES,
  buildFleetComparisonModel,
  buildLargeDestroyerLowModel,
  buildLargeDestroyerModel,
  buildMediumDestroyerLowModel,
  buildMediumDestroyerModel,
  buildSmallDestroyerLowModel,
  buildSmallDestroyerModel,
} from '../src/models/destroyers';

describe('Voxel Destroyer models (Large Zumwalt, Medium Arleigh Burke, Small Hatsuyuki)', () => {
  it('builds Large Stealth Destroyer (~185 m) under 5,000 tris with zero-geometry colour swaps', () => {
    const rig = buildLargeDestroyerModel();
    expect(rig.triangleCount).toBeGreaterThan(0);
    expect(rig.triangleCount).toBeLessThan(5000);

    for (const part of ['hull', 'gunFwd1', 'gunFwd2', 'searchRadar', 'ciwsPort', 'ciwsStbd', 'vlsHatchLeft', 'vlsHatchRight']) {
      expect(rig.parts[part], `missing ${part}`).toBeDefined();
    }
    expect(rig.launchPoints.vlsPort).toBeDefined();
    expect(rig.launchPoints.vlsStbd).toBeDefined();

    const hullMesh = rig.parts.hull as THREE.Mesh;
    const origGeom = hullMesh.geometry;
    for (const s of NAVAL_SCHEMES) {
      rig.setColorScheme(s.id, 'red');
      expect(hullMesh.geometry).toBe(origGeom);
      rig.setColorScheme(s.id, 'black');
      expect(hullMesh.geometry).toBe(origGeom);
    }

    rig.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(hullMesh);
    const size = box.getSize(new THREE.Vector3());
    expect(size.z).toBeCloseTo(186, 0);
    expect(box.min.y).toBeCloseTo(0, 2);

    const low = buildLargeDestroyerLowModel();
    expect(low.triangleCount).toBeLessThan(500);
    console.log(`[Large Zumwalt] full=${rig.triangleCount} tris (${size.x}x${size.y}x${size.z}m), low=${low.triangleCount} tris`);
  });

  it('builds Medium Aegis Destroyer (~155 m) under 5,000 tris with SPY faces, VLS, and CIWS', () => {
    const rig = buildMediumDestroyerModel();
    expect(rig.triangleCount).toBeGreaterThan(0);
    expect(rig.triangleCount).toBeLessThan(5000);

    for (const part of ['hull', 'gunFwd', 'searchRadar', 'ciwsFwd', 'ciwsAft', 'vlsHatchFwd', 'vlsHatchAft']) {
      expect(rig.parts[part], `missing ${part}`).toBeDefined();
    }
    expect(rig.launchPoints.vlsFwd).toBeDefined();
    expect(rig.launchPoints.vlsAft).toBeDefined();

    const hullMesh = rig.parts.hull as THREE.Mesh;
    const origGeom = hullMesh.geometry;
    rig.setColorScheme('blue-grey', 'black');
    expect(hullMesh.geometry).toBe(origGeom);

    rig.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(hullMesh);
    const size = box.getSize(new THREE.Vector3());
    expect(size.z).toBeCloseTo(156, 0);
    expect(box.min.y).toBeCloseTo(0, 2);

    const low = buildMediumDestroyerLowModel();
    expect(low.triangleCount).toBeLessThan(500);
    console.log(`[Medium Burke] full=${rig.triangleCount} tris (${size.x}x${size.y}x${size.z}m), low=${low.triangleCount} tris`);
  });

  it('builds Small Escort Destroyer (~130 m) under 5,000 tris with box launchers and hangar', () => {
    const rig = buildSmallDestroyerModel();
    expect(rig.triangleCount).toBeGreaterThan(0);
    expect(rig.triangleCount).toBeLessThan(5000);

    for (const part of ['hull', 'gunFwd', 'searchRadar', 'ciwsPort', 'ciwsStbd', 'boxLauncherFwd', 'boxLauncherAft']) {
      expect(rig.parts[part], `missing ${part}`).toBeDefined();
    }
    expect(rig.launchPoints.asrocFwd).toBeDefined();
    expect(rig.launchPoints.harpoonPort).toBeDefined();
    expect(rig.launchPoints.seaSparrowAft).toBeDefined();

    const hullMesh = rig.parts.hull as THREE.Mesh;
    const origGeom = hullMesh.geometry;
    rig.setColorScheme('dark-stealth', 'red');
    expect(hullMesh.geometry).toBe(origGeom);

    rig.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(hullMesh);
    const size = box.getSize(new THREE.Vector3());
    expect(size.z).toBeCloseTo(130, 0);
    expect(box.min.y).toBeCloseTo(0, 2);

    const low = buildSmallDestroyerLowModel();
    expect(low.triangleCount).toBeLessThan(500);
    console.log(`[Small Hatsuyuki] full=${rig.triangleCount} tris (${size.x}x${size.y}x${size.z}m), low=${low.triangleCount} tris`);
  });

  it('builds true-scale Fleet Comparison beside the 308 m Aircraft Carrier', () => {
    const fleet = buildFleetComparisonModel();
    expect(fleet.parts.carrier).toBeDefined();
    expect(fleet.parts.destroyerLarge).toBeDefined();
    expect(fleet.parts.destroyerMedium).toBeDefined();
    expect(fleet.parts.destroyerSmall).toBeDefined();
    console.log(`[Fleet Comparison] total=${fleet.triangleCount} tris`);
  });
});
