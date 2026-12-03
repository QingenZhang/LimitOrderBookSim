// Seeded random numbers. See docs/DESIGN.md, "Simulation loop". Math.random is banned in src/.

export interface Rng {
  /** Uniform in [0, 1). */
  next(): number;
  /** Uniform integer in [min, max], both inclusive. */
  int(min: number, max: number): number;
  /** Exponential with the given rate (mean 1 / rate). Always > 0. */
  exponential(rate: number): number;
  /** Standard normal (mean 0, standard deviation 1), by Box-Muller. Uses two draws. */
  normal(): number;
}

/** mulberry32: a small, fast 32-bit generator. Good enough for simulation, not for cryptography. */
export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    exponential: (rate) => -Math.log(1 - next()) / rate, // 1 - next() is in (0, 1]
    normal: () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()),
  };
}

/**
 * Derive an independent 32-bit seed from a master seed and a list of integer keys
 * (for example an agent id), so adding a stream never shifts another stream's draws.
 */
export function deriveSeed(master: number, ...keys: number[]): number {
  let h = mix(master >>> 0);
  for (const k of keys) h = mix((h ^ mix(k >>> 0)) + 0x9e3779b9);
  return h;
}

/** A 32-bit integer finaliser (from murmur3). */
function mix(x: number): number {
  x = x >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return x >>> 0;
}
