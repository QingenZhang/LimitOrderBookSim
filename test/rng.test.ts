import { describe, expect, it } from 'vitest';
import { createRng, deriveSeed } from '../src/sim/rng';

const draws = (seed: number, n: number): number[] => {
  const rng = createRng(seed);
  return Array.from({ length: n }, () => rng.next());
};

describe('seeded rng', () => {
  it('gives the same sequence for the same seed', () => {
    expect(draws(42, 100)).toEqual(draws(42, 100));
  });

  it('gives a different sequence for a different seed', () => {
    expect(draws(42, 100)).not.toEqual(draws(43, 100));
  });

  it('next() is in [0, 1)', () => {
    for (const x of draws(7, 10_000)) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });

  it('int(min, max) is an integer in the inclusive range and hits both ends', () => {
    const rng = createRng(1);
    const seen = new Set<number>();
    for (let i = 0; i < 5_000; i++) {
      const v = rng.int(1, 10);
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(1);
      expect(v).toBeLessThanOrEqual(10);
      seen.add(v);
    }
    expect([...seen].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('exponential(rate) is positive with mean close to 1 / rate', () => {
    const rng = createRng(3);
    let total = 0;
    const n = 20_000;
    for (let i = 0; i < n; i++) {
      const v = rng.exponential(4);
      expect(v).toBeGreaterThan(0);
      total += v;
    }
    expect(total / n).toBeCloseTo(0.25, 1);
  });

  it('derived seeds are deterministic and differ by key', () => {
    expect(deriveSeed(42, 1)).toBe(deriveSeed(42, 1));
    expect(deriveSeed(42, 1)).not.toBe(deriveSeed(42, 2));
    expect(deriveSeed(42, 1)).not.toBe(deriveSeed(43, 1));
    expect(deriveSeed(42, 0, 1)).not.toBe(deriveSeed(42, 1, 0));
  });

  it('normal draws have mean about 0 and standard deviation about 1', () => {
    const rng = createRng(11);
    const n = 50_000;
    let sum = 0;
    let sq = 0;
    for (let i = 0; i < n; i++) {
      const v = rng.normal();
      expect(Number.isFinite(v)).toBe(true);
      sum += v;
      sq += v * v;
    }
    const mean = sum / n;
    expect(mean).toBeCloseTo(0, 1);
    expect(Math.sqrt(sq / n - mean * mean)).toBeCloseTo(1, 1);
  });
});
