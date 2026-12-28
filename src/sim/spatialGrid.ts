/**
 * Zero-allocation uniform 2D spatial hash grid for fast O(1) local target
 * searches across jets, missiles, ships, and defence units (Milestone 9A).
 *
 * Buckets are pre-allocated once and cleared by resetting `.length = 0`, so
 * rebuilding the grid every 10 Hz AI tick creates zero garbage.
 */
export class SpatialGrid {
  readonly cols: number;
  readonly rows: number;
  readonly cellW: number;
  readonly cellD: number;
  private readonly buckets: number[][];
  private readonly xs: Map<number, number> = new Map();
  private readonly zs: Map<number, number> = new Map();

  constructor(
    readonly width: number,
    readonly depth: number,
    cellsPerAxis = 16,
  ) {
    this.cols = Math.max(1, cellsPerAxis);
    this.rows = Math.max(1, cellsPerAxis);
    this.cellW = width / this.cols;
    this.cellD = depth / this.rows;
    this.buckets = Array.from({ length: this.cols * this.rows }, () => []);
  }

  clear(): void {
    for (let i = 0; i < this.buckets.length; i++) {
      this.buckets[i].length = 0;
    }
    this.xs.clear();
    this.zs.clear();
  }

  private clampCol(x: number): number {
    const c = Math.floor(x / this.cellW);
    return c < 0 ? 0 : c >= this.cols ? this.cols - 1 : c;
  }

  private clampRow(z: number): number {
    const r = Math.floor(z / this.cellD);
    return r < 0 ? 0 : r >= this.rows ? this.rows - 1 : r;
  }

  insert(id: number, x: number, z: number): void {
    const idx = this.clampRow(z) * this.cols + this.clampCol(x);
    this.buckets[idx].push(id);
    this.xs.set(id, x);
    this.zs.set(id, z);
  }

  /**
   * Append all entity IDs within `radius` (horizontal XZ) of `(x, z)` into
   * caller-owned `outIds` (caller should reset `outIds.length = 0` before call).
   */
  queryRadius(x: number, z: number, radius: number, outIds: number[]): number {
    const rSq = radius * radius;
    const minC = this.clampCol(x - radius);
    const maxC = this.clampCol(x + radius);
    const minR = this.clampRow(z - radius);
    const maxR = this.clampRow(z + radius);
    let found = 0;

    for (let r = minR; r <= maxR; r++) {
      const rowOff = r * this.cols;
      for (let c = minC; c <= maxC; c++) {
        const bucket = this.buckets[rowOff + c];
        for (let i = 0; i < bucket.length; i++) {
          const id = bucket[i];
          const dx = (this.xs.get(id) ?? 0) - x;
          const dz = (this.zs.get(id) ?? 0) - z;
          if (dx * dx + dz * dz <= rSq) {
            outIds.push(id);
            found++;
          }
        }
      }
    }
    return found;
  }
}
