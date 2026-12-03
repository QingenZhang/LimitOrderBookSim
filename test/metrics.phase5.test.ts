// Phase 5 metrics on a hand-built log with hand-computed values. See docs/DESIGN.md, "Metrics and
// experiments" (phase 5 conventions).
import { describe, expect, it } from 'vitest';
import { Engine } from '../src/engine/engine';
import type { Message } from '../src/engine/types';
import {
  Depth,
  EffectiveSpread,
  MakerPnl,
  MetricsRunner,
  PriceImpact,
  RealisedVolatility,
  excessKurtosis,
} from '../src/metrics';
import { EXPERIMENTS, fullMetrics, runExperiments, toCsv, CSV_COLUMNS } from '../src/metrics/experiments';
import { marketSimulation } from '../src/sim/presets';
import type { LogEntry } from '../src/sim/simulation';

function buildLog(steps: Array<[number, Message]>): LogEntry[] {
  const engine = new Engine();
  const log: LogEntry[] = [];
  for (const [time, m] of steps) for (const event of engine.submit(m)) log.push({ time, event });
  return log;
}

// Agent 2 is the maker under test. Order ids in brackets.
//   t=0    [1] maker sell 102 x5, [2] sell 103 x5, [3] buy 100 x5            mid 101
//   t=1    [4] market buy 3: 3 @ 102 from the maker                          mid 101
//   t=2    [5] buy 101 x5                                                    mid 101.5
//   t=4    [6] market buy 4: 2 @ 102 from the maker, 2 @ 103                 mid 102
//   t=5.5  [7] sell 102 x1                                                   mid 101.5
//   t=6.5  [8] market sell 1: 1 @ 101                                        mid 101.5
//   t=10   cancel [3]                                                        mid 101.5
const log = buildLog([
  [0, { kind: 'limit', agent: 2, side: 'sell', price: 102, qty: 5 }],
  [0, { kind: 'limit', agent: 1, side: 'sell', price: 103, qty: 5 }],
  [0, { kind: 'limit', agent: 1, side: 'buy', price: 100, qty: 5 }],
  [1, { kind: 'market', agent: 3, side: 'buy', qty: 3 }],
  [2, { kind: 'limit', agent: 1, side: 'buy', price: 101, qty: 5 }],
  [4, { kind: 'market', agent: 3, side: 'buy', qty: 4 }],
  [5.5, { kind: 'limit', agent: 1, side: 'sell', price: 102, qty: 1 }],
  [6.5, { kind: 'market', agent: 3, side: 'sell', qty: 1 }],
  [10, { kind: 'cancel', agent: 1, orderId: 3 }],
]);

function run<C extends { snapshot(): unknown }>(c: C, entries: readonly LogEntry[] = log): C {
  new MetricsRunner(entries, [c as never]).update();
  return c;
}

describe('effective spread', () => {
  it('measures every fill of an order from its arrival mid, weighted by quantity', () => {
    // t=1: 3 lots at |102-101|; t=4: 2 at |102-101.5| and 2 at |103-101.5|; t=6.5: 1 at |101-101.5|
    // 2 * (3*1 + 2*0.5 + 2*1.5 + 1*0.5) / 8
    expect(run(new EffectiveSpread()).snapshot()).toBeCloseTo(15 / 8, 12);
  });

  it('is null without trades', () => {
    expect(run(new EffectiveSpread(), log.slice(0, 3)).snapshot()).toBeNull();
  });
});

describe('depth', () => {
  it('time-weights the quantity within k ticks of mid on each side', () => {
    // Stretches [0,1) [1,2) [2,4) [4,5.5) [5.5,6.5) [6.5,10):
    //   bid 5 5 10 10 10 9,  ask 10 7 7 3 4 4
    const s = run(new Depth(5)).snapshot();
    expect(s.bid).toBeCloseTo((5 + 5 + 20 + 15 + 10 + 31.5) / 10, 12);
    expect(s.ask).toBeCloseTo((10 + 7 + 14 + 4.5 + 4 + 14) / 10, 12);
  });

  it('excludes levels beyond k ticks', () => {
    // k = 1 at mid 101: bid 100 is in, ask 102 is in, ask 103 is out.
    const s = run(new Depth(1), [...log.slice(0, 3), { time: 1, event: { kind: 'rejected', agent: 1, reason: 'invalid qty' } }]).snapshot();
    expect(s).toEqual({ bid: 5, ask: 5 });
  });
});

describe('price impact', () => {
  it('buckets market orders by size and takes the signed mid move one second after the last fill', () => {
    // Order 4 (buy 3): arrival 101, mid at t=2 is 101.5  -> +0.5
    // Order 6 (buy 4): arrival 101.5, mid at t=5 is 102  -> +0.5
    // Order 8 (sell 1): arrival 101.5, mid at t=7.5 is 101.5 -> 0
    const s = run(new PriceImpact()).snapshot();
    expect(s).toEqual([
      { label: '1-2', min: 1, max: 2, count: 1, mean: 0 },
      { label: '3-5', min: 3, max: 5, count: 2, mean: 0.5 },
      { label: '6-10', min: 6, max: 10, count: 0, mean: null },
      { label: '11+', min: 11, max: Infinity, count: 0, mean: null },
    ]);
  });

  it('counts a cancelled remainder in the size and uses the final mid past the end of the log', () => {
    const short = buildLog([
      [0, { kind: 'limit', agent: 1, side: 'sell', price: 102, qty: 2 }],
      [0, { kind: 'limit', agent: 1, side: 'sell', price: 104, qty: 2 }],
      [0, { kind: 'limit', agent: 1, side: 'buy', price: 100, qty: 5 }],
      // Buy 12: fills 2 @ 102 and 2 @ 104, cancels 8, so size 12. Then the ask side is empty.
      [1, { kind: 'market', agent: 3, side: 'buy', qty: 12 }],
      [1.2, { kind: 'limit', agent: 1, side: 'sell', price: 106, qty: 1 }],
    ]);
    // Arrival 101, horizon t=2 is past the end: final mid (100 + 106) / 2 = 103.
    const s = run(new PriceImpact(), short).snapshot();
    expect(s[3]).toEqual({ label: '11+', min: 11, max: Infinity, count: 1, mean: 2 });
  });
});

describe('maker PnL decomposition', () => {
  it('splits maker PnL into spread capture, adverse selection and inventory drift', () => {
    // Fill 1 at t=1: sold 3 @ 102, arrival 101, mid at t=6 is 101.5.
    // Fill 2 at t=4: sold 2 @ 102, arrival 101.5, mid at t=9 is 101.5. Final mid 101.5.
    //   capture  = -3*(101 - 102) + -2*(101.5 - 102)  = 3 + 1 = 4
    //   adverse  = -3*(101 - 101.5) + -2*(101.5 - 101.5) = 1.5
    //   drift    = -3*(101.5 - 101.5) + -2*(0)          = 0
    //   PnL      = 510 cash - 5 * 101.5                 = 2.5
    const s = run(new MakerPnl(2, 5)).snapshot();
    expect(s).toEqual({
      fills: 2,
      volume: 5,
      inventory: -5,
      pnl: 2.5,
      spreadCapture: 4,
      adverseSelection: 1.5,
      inventoryDrift: 0,
      residual: 0,
    });
  });

  it('measures a horizon past the end of the log at the final mid, so it lands in adverse selection', () => {
    // Cut the log after t=6.5: fill 2's horizon (t=9) runs past the end. Final mid 101.5 as before.
    const s = run(new MakerPnl(2, 5), log.slice(0, -1)).snapshot();
    expect(s.adverseSelection).toBe(1.5);
    expect(s.inventoryDrift).toBe(0);
    expect(s.residual).toBe(0);
  });

  it('reconciles exactly over a real run with every agent', () => {
    const sim = marketSimulation(1, { marketMaker: true, momentum: true, informed: true });
    sim.runUntil(300);
    const s = run(new MakerPnl(), sim.log).snapshot();
    expect(s.fills).toBeGreaterThan(100);
    expect(s.pnl).not.toBeNull();
    expect(Math.abs(s.residual!)).toBeLessThan(1e-6);
    expect(s.pnl!).toBeCloseTo(s.spreadCapture! - s.adverseSelection! + s.inventoryDrift!, 6);
  });

  it('is all zero for an agent that never traded', () => {
    const s = run(new MakerPnl(9, 5)).snapshot();
    expect(s.fills).toBe(0);
    expect(s.pnl).toBe(0);
    expect(s.residual).toBe(0);
  });
});

describe('return tails', () => {
  it('excess kurtosis uses central moments divided by n', () => {
    expect(excessKurtosis([1, -1, 1, -1])).toBeCloseTo(-2, 12);
    // mean 1, deviations -1 -1 -1 3: m2 = 3, m4 = 21
    expect(excessKurtosis([0, 0, 0, 4])).toBeCloseTo(21 / 9 - 3, 12);
    expect(excessKurtosis([1, 2, 3])).toBeNull();
    expect(excessKurtosis([2, 2, 2, 2])).toBeNull();
  });

  it('realised volatility reports the kurtosis of the same samples', () => {
    const c = run(new RealisedVolatility(1));
    // Sampled at t = 1..9 (the last entry is at t = 10): 101, 101.5, 101.5, 102, 102, 101.5, 101.5, 101.5, 101.5
    const changes = [0.5, 0, 0.5, 0, -0.5, 0, 0, 0];
    const s = c.snapshot();
    expect(s.samples).toBe(8);
    expect(s.excessKurtosis).toBeCloseTo(excessKurtosis(changes)!, 12);
  });
});

describe('experiments', () => {
  it('runs every experiment arm and seed, and writes one CSV row per run', () => {
    const result = runExperiments([1], 200);
    expect(result.runs).toHaveLength(EXPERIMENTS.length * 2);
    const metricCount = EXPERIMENTS.reduce((n, e) => n + e.metrics.length, 0);
    expect(result.comparisons).toHaveLength(metricCount);
    for (const r of result.runs) expect(Math.abs(r.metrics.makerResidual ?? 0)).toBeLessThan(1e-6);

    const lines = toCsv(result.runs).trim().split('\n');
    expect(lines).toHaveLength(1 + result.runs.length);
    expect(lines[0]).toBe(CSV_COLUMNS.join(','));
    expect(lines[1]!.startsWith('marketMaker,base,1,')).toBe(true);
  }, 30_000);

  it('full metrics have no maker figures without a market maker', () => {
    const sim = marketSimulation(2, {});
    sim.runUntil(50);
    const m = fullMetrics(sim.log);
    expect(m.quotedSpread).not.toBeNull();
    expect(m.makerFills).toBe(0);
  });
});
