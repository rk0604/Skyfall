/** Small deterministic random helpers (no Math.random in game logic). */

/** Integer hash of 2D lattice coordinates + seed → [0, 1). */
export function hash2(ix: number, iz: number, seed: number): number {
  let h = (ix * 374761393 + iz * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Smooth value noise in [0, 1). */
export function valueNoise(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = smooth(x - ix);
  const fz = smooth(z - iz);
  const a = hash2(ix, iz, seed);
  const b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed);
  const d = hash2(ix + 1, iz + 1, seed);
  const top = a + (b - a) * fx;
  const bottom = c + (d - c) * fx;
  return top + (bottom - top) * fz;
}

/** Two-octave fractal noise in [0, 1). */
export function fbm(x: number, z: number, seed: number): number {
  return (valueNoise(x, z, seed) * 2 + valueNoise(x * 2.03, z * 2.03, seed + 17)) / 3;
}

/** Multi-octave fBm in [0, 1). */
export function fbmOctaves(x: number, z: number, seed: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise(x * freq, z * freq, seed + i * 31) * amp;
    norm += amp;
    freq *= 2.04;
    amp *= 0.5;
  }
  return sum / norm;
}

/**
 * Ridged multifractal noise in [0, 1] creating sharp alpine crests, spurs, and
 * saddles rather than rounded domes.
 */
export function ridgedFbm(x: number, z: number, seed: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.55;
  let norm = 0;
  let freq = 1;
  let weight = 1;

  for (let i = 0; i < octaves; i++) {
    const v = valueNoise(x * freq, z * freq, seed + i * 47);
    let signal = 1 - Math.abs(v * 2 - 1);
    signal = signal * signal * weight;
    weight = Math.min(1, Math.max(0.25, signal * 1.9));
    sum += signal * amp;
    norm += amp;
    freq *= 2.07;
    amp *= 0.48;
  }
  return Math.min(1, Math.max(0, sum / norm));
}

/** Mulberry32 seeded PRNG, returns a function producing [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
