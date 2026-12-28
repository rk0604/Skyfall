import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  buildCargoShipLowModel,
  buildCargoShipModel,
  buildPortCraneLowModel,
  buildPortCraneModel,
} from '../src/models/port';

describe('Milestone 9D — Cargo Ship & Port Gantry Crane voxel models', () => {
  it('builds Cargo Ship full-detail (< 5,000 tris) and low-detail LOD (< 500 tris) with moving parts', () => {
    const full = buildCargoShipModel();
    const low = buildCargoShipLowModel();
    const box = new THREE.Box3().setFromObject(full.root);
    const size = new THREE.Vector3();
    box.getSize(size);
    console.log(
      `[Cargo Ship Full] triangles=${full.triangleCount}, size=${size.x.toFixed(1)}x${size.y.toFixed(1)}x${size.z.toFixed(1)}m`,
    );
    console.log(`[Cargo Ship Low LOD] triangles=${low.triangleCount}`);

    expect(full.triangleCount).toBeGreaterThan(100);
    expect(full.triangleCount).toBeLessThan(5000);
    expect(low.triangleCount).toBeGreaterThan(20);
    expect(low.triangleCount).toBeLessThan(500);
    expect(full.parts.radarMast).toBeDefined();
    expect(full.parts.cargoStack).toBeDefined();
    expect(full.controls.length).toBeGreaterThanOrEqual(2);
  });

  it('builds Port Gantry Crane full-detail (< 5,000 tris) and low-detail LOD (< 500 tris) with moving trolley & spreader', () => {
    const full = buildPortCraneModel();
    const low = buildPortCraneLowModel();
    const box = new THREE.Box3().setFromObject(full.root);
    const size = new THREE.Vector3();
    box.getSize(size);
    console.log(
      `[Port Crane Full] triangles=${full.triangleCount}, size=${size.x.toFixed(1)}x${size.y.toFixed(1)}x${size.z.toFixed(1)}m`,
    );
    console.log(`[Port Crane Low LOD] triangles=${low.triangleCount}`);

    expect(full.triangleCount).toBeGreaterThan(100);
    expect(full.triangleCount).toBeLessThan(5000);
    expect(low.triangleCount).toBeGreaterThan(20);
    expect(low.triangleCount).toBeLessThan(500);
    expect(full.parts.trolley).toBeDefined();
    expect(full.parts.spreader).toBeDefined();
    expect(full.controls.length).toBeGreaterThanOrEqual(2);
  });
});
