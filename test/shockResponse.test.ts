// Shock response collector on scripted logs with hand-computed values. See docs/DESIGN.md,
// "Liquidity shocks (phase 6)", shock response collector.
import { describe, expect, it } from 'vitest';
import type { Side } from '../src/engine/types';
import { MetricsRunner } from '../src/metrics/collector';
import { ShockResponse, type ShockResponseSnapshot } from '../src/metrics/shockResponse';
import { DEFAULT_SHOCK_SETTINGS, checkShockSettings, curvesToCsv, runShockExperiments, shocksToCsv } from '../src/metrics/shocks';
import { marketSimulation } from '../src/sim/presets';
import type { LogEntry } from '../src/sim/simulation';

const accepted = (time: number, orderId: number, agent: number, side: Side, price: number, qty: number): LogEntry => ({
  time,
  event: { kind: 'accepted', orderId, agent, side, price, qty },
});
const trade = (time: number, price: number, qty: number, aggressor: Side, takerAgent: number, takerOrderId: number, makerAgent: number, makerOrderId: number): LogEntry => ({
  time,
  event: { kind: 'trade', price, qty, aggressor, takerAgent, takerOrderId, makerAgent, makerOrderId },
});

function respond(log: LogEntry[], T: number, direction: 1 | -1 | null): ShockResponseSnapshot {
  const c = new ShockResponse(T, direction);
  new MetricsRunner(log, [c]).update();
  return c.snapshot();
}

describe('shock response', () => {
  // Before the shock: bid 99 x10 (noise), bid 98 x5 (maker), ask 101 x10. Spread 2, mid 100, depth 25.
  // At 100 a 12-lot sell sweep takes 99 x10 and 98 x2: spread 3, mid 99.5, depth 3 + 10 = 13.
  // At 102 a new bid at 99 x10: spread 2, mid 100, depth 23.
  const log: LogEntry[] = [
    accepted(0, 1, 1, 'buy', 99, 10),
    accepted(0, 2, 1, 'sell', 101, 10),
    accepted(0, 3, 2, 'buy', 98, 5),
    trade(100, 99, 10, 'sell', 5, 4, 1, 1),
    trade(100, 98, 2, 'sell', 5, 4, 2, 3),
    accepted(102, 5, 1, 'buy', 99, 10),
  ];

  it('measures baselines, peak, excess, trough, half-lives and impact', () => {
    const r = respond(log, 100, -1);
    expect(r.baselineSpread).toBe(2);
    expect(r.baselineDepth).toBe(25);
    expect(r.m0).toBe(100);
    expect(r.peakSpread).toBe(3);
    expect(r.spreadExcess).toBeCloseTo(2, 9); // 1 tick over baseline for 2 s
    expect(r.oneSidedTime).toBe(0);
    expect(r.depthTrough).toBeCloseTo(13 / 25, 12);
    // Smoothed spread peaks at 3 from offset 0.9; it is 2 + (29 - i) / 10 at sample i >= 20, so <= 2.5 from i = 24.
    expect(r.spreadHalfLife).toBeCloseTo(2.4, 9);
    // Smoothed depth is 23 - (29 - i) at i >= 20, so >= 19 from i = 25.
    expect(r.depthHalfLife).toBeCloseTo(2.5, 9);
    expect(r.peakMoveAbs).toBe(0.5);
    expect(r.peakImpact).toBe(0.5);
    expect(r.permanentImpact).toBe(0);
    expect(r.permanentShare).toBe(0);
  });

  it('decomposes the maker fills in the window exactly', () => {
    const r = respond(log, 100, -1);
    // The maker bought 2 at 98; arrival mid 100, mark 100 at fill + 5 and at T + 60.
    expect(r.maker).toEqual({
      fills: 1,
      volume: 2,
      spreadCapture: 4,
      adverseSelection: 0,
      inventoryDrift: 0,
      pnl: 4,
      residual: 0,
      carryRevaluation: 0,
    });
  });

  it('returns event-study curves on the 0.1 s grid from -60 to +120 s', () => {
    const r = respond(log, 100, -1);
    expect(r.curves).toHaveLength(1801);
    const at = (offset: number) => r.curves[Math.round(offset * 10) + 600]!;
    expect(at(-60)).toEqual({ offset: -60, spread: 2, depth: 25, move: 0 });
    expect(at(0)).toEqual({ offset: 0, spread: 3, depth: 13, move: 0.5 }); // direction -1: a fall is positive
    expect(at(2)).toEqual({ offset: 2, spread: 2, depth: 23, move: 0 });
  });

  it('without a direction leaves the signed impact null', () => {
    const r = respond(log, 100, null);
    expect(r.peakMoveAbs).toBe(0.5);
    expect(r.peakImpact).toBeNull();
    expect(r.permanentImpact).toBeNull();
    expect(r.permanentShare).toBeNull();
    expect(r.curves[600]!.move).toBe(-0.5);
  });

  it('reports a peak as one-sided (infinite) and counts one-sided time', () => {
    const oneSided: LogEntry[] = [
      accepted(0, 1, 1, 'buy', 99, 10),
      accepted(0, 2, 1, 'sell', 101, 10),
      trade(100, 99, 10, 'sell', 5, 3, 1, 1),
      accepted(101.5, 4, 1, 'buy', 99, 10),
    ];
    const r = respond(oneSided, 100, -1);
    expect(r.peakSpread).toBe(Infinity);
    expect(r.oneSidedTime).toBeCloseTo(1.5, 9);
    expect(r.spreadExcess).toBe(0);
    // Depth is null while one-sided, and smoothing skips nulls, so the trough only sees two-sided
    // samples (all 20 lots here): one-sided time is the measure for this case.
    expect(r.depthTrough).toBe(1);
    expect(r.depthHalfLife).toBeNull();
  });

  it('on a real run, the window decomposition is exact', () => {
    const sim = marketSimulation(2, { marketMaker: true, shocks: [{ time: 300, kind: 'sweep', side: 'sell', qty: 100 }] });
    sim.runUntil(480);
    const r = respond(sim.log as LogEntry[], 300, -1);
    expect(r.maker.fills).toBeGreaterThan(0);
    expect(Math.abs(r.maker.residual!)).toBeLessThan(1e-6);
    expect(r.peakSpread).toBeGreaterThan(r.baselineSpread!);
    expect(r.peakImpact).toBeGreaterThan(0);
  });
});

describe('phase 6a experiments', () => {
  it('acceptance: the maker lowers the peak spread after a 100-lot sweep on seeds 1, 2 and 3', () => {
    const { comparisons } = runShockExperiments(DEFAULT_SHOCK_SETTINGS, ['absorber']);
    expect(comparisons).toHaveLength(3);
    expect(comparisons.filter((c) => !c.asExpected)).toEqual([]);
  }, 60_000);

  it('checks settings: errors stop a run, a short warm-up only warns', () => {
    const ok = checkShockSettings(DEFAULT_SHOCK_SETTINGS);
    expect(ok).toEqual({ errors: [], warnings: [] });
    expect(checkShockSettings({ ...DEFAULT_SHOCK_SETTINGS, time: 200 }).warnings).toHaveLength(1);
    const bad = checkShockSettings({ ...DEFAULT_SHOCK_SETTINGS, time: 30, qty: 2.5, droughtLength: 0, sizes: [10, -1] });
    expect(bad.errors).toHaveLength(4);
  });

  it('writes one CSV row per run with the settings, inf for a one-sided peak', () => {
    const settings = { ...DEFAULT_SHOCK_SETTINGS, seeds: [1], sizes: [25] };
    const { runs, curves } = runShockExperiments(settings, ['size']);
    const csv = shocksToCsv(runs).trim().split('\n');
    expect(csv[0]!.split(',').slice(0, 6)).toEqual(['experiment', 'arm', 'seed', 'shockTime', 'sweepQty', 'droughtLength']);
    expect(csv[1]!.split(',').slice(0, 6)).toEqual(['size', 'q25', '1', '600', '25', '']);
    expect(curvesToCsv(curves, settings).trim().split('\n')).toHaveLength(1 + 1801);
  }, 30_000);
});
