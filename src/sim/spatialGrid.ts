/**
 * Zero-allocation uniform 2D spatial hash grid for fast O(1) local target
 * searches across jets, missiles, ships, and defence units (Milestone 9A / 11A).
 *
 * Uses pre-allocated typed arrays (`xs`, `zs`) indexed by entity ID instead of
 * `Map` lookups so rebuilding and querying every 10 Hz tick creates zero garbage.
 */
export class SpatialGrid {
  readonly cols: number;
  readonly rows: number;
  readonly cellW: number;
  readonly cellD: number;
  private readonly buckets: number[][];
  private xs: Float32Array;
  private zs: Float32Array;

  constructor(
    readonly width: number,
    readonly depth: number,
    cellsPerAxis = 16,
    initialIdCapacity = 512,
  ) {
    this.cols = Math.max(1, cellsPerAxis);
    this.rows = Math.max(1, cellsPerAxis);
    this.cellW = width / this.cols;
    this.cellD = depth / this.rows;
    this.buckets = Array.from({ length: this.cols * this.rows }, () => []);
    const cap = Math.max(64, initialIdCapacity);
    this.xs = new Float32Array(cap);
    this.zs = new Float32Array(cap);
  }

  private ensureCapacity(id: number): void {
    if (id < this.xs.length) return;
    let nextCap = this.xs.length * 2;
    while (nextCap <= id) nextCap *= 2;
    const nextXs = new Float32Array(nextCap);
    const nextZs = new Float32Array(nextCap);
    nextXs.set(this.xs);
    nextZs.set(this.zs);
    this.xs = nextXs;
    this.zs = nextZs;
  }

  clear(): void {
    for (let i = 0; i < this.buckets.length; i++) {
      this.buckets[i].length = 0;
    }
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
    if (id < 0) return;
    this.ensureCapacity(id);
    const idx = this.clampRow(z) * this.cols + this.clampCol(x);
    this.buckets[idx].push(id);
    this.xs[id] = x;
    this.zs[id] = z;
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
    const xs = this.xs;
    const zs = this.zs;
    let found = 0;

    for (let r = minR; r <= maxR; r++) {
      const rowOff = r * this.cols;
      for (let c = minC; c <= maxC; c++) {
        const bucket = this.buckets[rowOff + c];
        for (let i = 0; i < bucket.length; i++) {
          const id = bucket[i];
          const dx = xs[id] - x;
          const dz = zs[id] - z;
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
