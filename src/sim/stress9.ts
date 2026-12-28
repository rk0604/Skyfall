import { CONFIG } from '../config';
import { mulberry32 } from './rng';
import { SpatialGrid } from './spatialGrid';
import { coastlineX, type Terrain } from './terrain';
import { vec3, type Vec3 } from './vec3';
import type { SimWorld } from './world';

export interface StressAgent {
  readonly id: number;
  readonly side: 'enemy' | 'friendly' | 'awacs' | 'ship';
  pos: Vec3;
  dir: Vec3;
  speed: number;
  orbitX: number;
  orbitZ: number;
  orbitR: number;
  angle: number;
  targetId: number;
}

export interface StressCityBlock {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  readonly district: 0 | 1 | 2;
  readonly colorHex: number;
}

/**
 * 9A Worst-Case Stress Simulation (pure sim, zero Three.js):
 * - 12 enemy jets (Su-57 placeholders) + 8 friendly jets (Rafale placeholders) + 1 AWACS
 * - 3 coastal cargo ships + 3 moving port cranes
 * - 3x bigger city placeholder (Downtown, Residential, Industrial districts)
 * - 60 Hz fixed-timestep movement + 10 Hz AI target-search decisions via SpatialGrid.
 */
export class Stress9Scenario {
  readonly activeAgents: StressAgent[] = [];
  readonly cityBlocks: StressCityBlock[] = [];
  readonly cranes: { x: number; y: number; z: number; phase: number }[] = [];
  readonly grid: SpatialGrid;

  active = false;
  aiAccum = 0;
  aiTicks = 0;
  private readonly queryScratch: number[] = [];

  constructor(terrain: Terrain) {
    const M9 = CONFIG.milestone9;
    this.grid = new SpatialGrid(terrain.width, terrain.depth, M9.spatialGridCells);
    this.buildPlaceholderLayout(terrain);
  }

  private buildPlaceholderLayout(_terrain: Terrain): void {
    const rand = mulberry32(9009);
    const M9 = CONFIG.milestone9;

    // 1. 12 enemy jets sweeping across the northern & mid-map corridors
    for (let i = 0; i < M9.stressEnemyJets; i++) {
      const ang = (i / M9.stressEnemyJets) * Math.PI * 2;
      const ox = 600 + (i % 4) * 820;
      const oz = 900 + Math.floor(i / 4) * 650;
      const r = 340 + rand() * 240;
      this.activeAgents.push({
        id: 100 + i,
        side: 'enemy',
        pos: vec3(ox + Math.cos(ang) * r, 130 + rand() * 80, oz + Math.sin(ang) * r),
        dir: vec3(0, 0, 1),
        speed: 240 + rand() * 40,
        orbitX: ox,
        orbitZ: oz,
        orbitR: r,
        angle: ang,
        targetId: -1,
      });
    }

    // 2. 8 friendly jets patrolling southern & central airspace
    for (let i = 0; i < M9.stressFriendlyJets; i++) {
      const ang = (i / M9.stressFriendlyJets) * Math.PI * 2;
      const ox = 1100 + (i % 4) * 580;
      const oz = 2100 + Math.floor(i / 4) * 620;
      const r = 280 + rand() * 200;
      this.activeAgents.push({
        id: 200 + i,
        side: 'friendly',
        pos: vec3(ox + Math.cos(ang) * r, 145 + rand() * 65, oz + Math.sin(ang) * r),
        dir: vec3(0, 0, -1),
        speed: 255 + rand() * 30,
        orbitX: ox,
        orbitZ: oz,
        orbitR: r,
        angle: ang,
        targetId: -1,
      });
    }

    // 3. 1 high-altitude AWACS orbiting central valley
    this.activeAgents.push({
      id: 300,
      side: 'awacs',
      pos: vec3(2000, 260, 2200),
      dir: vec3(1, 0, 0),
      speed: 140,
      orbitX: 2000,
      orbitZ: 2200,
      orbitR: 420,
      angle: 0,
      targetId: -1,
    });

    // 4. 3 coastal cargo ships & 3 port cranes on eastern coast south of river
    for (let i = 0; i < M9.stressShips; i++) {
      const sz = 2900 + i * 260;
      const sx = coastlineX(sz) + 120 + i * 55;
      this.activeAgents.push({
        id: 400 + i,
        side: 'ship',
        pos: vec3(sx, CONFIG.terrain.seaLevel + 2, sz),
        dir: vec3(0, 0, -1),
        speed: 28,
        orbitX: sx + 80,
        orbitZ: sz,
        orbitR: 160,
        angle: i * 2.1,
        targetId: -1,
      });
      this.cranes.push({
        x: coastlineX(sz) - 18,
        y: CONFIG.terrain.seaLevel + 4,
        z: sz,
        phase: i * 1.4,
      });
    }

    // 5. 3x bigger city placeholder (Downtown, Residential, Industrial districts)
    const cx = CONFIG.city.x;
    const cz = CONFIG.city.z;
    const gy = CONFIG.terrain.cityGroundHeight;
    const districtSpecs: { dx: number; dz: number; count: number; minH: number; maxH: number; colors: number[]; id: 0 | 1 | 2 }[] = [
      { dx: 0, dz: 0, count: 55, minH: 36, maxH: 108, colors: [0xc4ccd6, 0xd9d4c7, 0xa9b4bf], id: 0 }, // Downtown
      { dx: -240, dz: 35, count: 65, minH: 14, maxH: 34, colors: [0xd6c7b2, 0xe2d5c1, 0xb8a995], id: 1 }, // Residential
      { dx: 240, dz: -25, count: 55, minH: 18, maxH: 46, colors: [0x8b95a1, 0x737d87, 0x9ca3af], id: 2 }, // Industrial
    ];
    for (const d of districtSpecs) {
      for (let i = 0; i < d.count; i++) {
        const bx = cx + d.dx + (rand() - 0.5) * 210;
        const bz = cz + d.dz + (rand() - 0.5) * 210;
        const h = d.minH + rand() * (d.maxH - d.minH);
        const w = 16 + rand() * 18;
        const dp = 16 + rand() * 18;
        this.cityBlocks.push({
          x: bx,
          y: gy + h * 0.5,
          z: bz,
          sx: w,
          sy: h,
          sz: dp,
          district: d.id,
          colorHex: d.colors[Math.floor(rand() * d.colors.length)],
        });
      }
    }
  }

  /** Step 60 Hz movement + 10 Hz AI target-search decisions via SpatialGrid. */
  step(world: SimWorld, dt: number): void {
    if (!this.active) return;

    // 1. 60 Hz smooth orbital/patrol movement
    for (let i = 0; i < this.activeAgents.length; i++) {
      const a = this.activeAgents[i];
      const omega = a.speed / Math.max(50, a.orbitR);
      a.angle += omega * dt;
      const nx = a.orbitX + Math.cos(a.angle) * a.orbitR;
      const nz = a.orbitZ + Math.sin(a.angle) * a.orbitR;
      const dx = nx - a.pos.x;
      const dz = nz - a.pos.z;
      const len = Math.hypot(dx, dz) || 1;
      a.dir.x = dx / len;
      a.dir.y = 0;
      a.dir.z = dz / len;
      a.pos.x = nx;
      a.pos.z = nz;
    }

    for (let i = 0; i < this.cranes.length; i++) {
      this.cranes[i].phase += dt * 0.8;
    }

    // 2. 10 Hz AI decision accumulator using zero-allocation SpatialGrid
    const aiStep = 1 / CONFIG.milestone9.aiDecisionHz;
    this.aiAccum += dt;
    while (this.aiAccum + 1e-6 >= aiStep) {
      this.aiAccum = Math.max(0, this.aiAccum - aiStep);
      this.aiTicks += 1;

      this.grid.clear();
      for (let i = 0; i < this.activeAgents.length; i++) {
        const a = this.activeAgents[i];
        this.grid.insert(a.id, a.pos.x, a.pos.z);
      }
      for (let i = 0; i < world.missiles.length; i++) {
        const m = world.missiles[i];
        if (m.status === 'flying') {
          this.grid.insert(1000 + m.id, m.pos.x, m.pos.z);
        }
      }

      // Each jet queries nearby entities within 1100 m via spatial grid (zero allocations).
      for (let i = 0; i < this.activeAgents.length; i++) {
        const a = this.activeAgents[i];
        if (a.side !== 'enemy' && a.side !== 'friendly') continue;
        this.queryScratch.length = 0;
        this.grid.queryRadius(a.pos.x, a.pos.z, 1100, this.queryScratch);
        a.targetId = this.queryScratch.length > 0 ? this.queryScratch[0] : -1;
      }
    }
  }
}
