// Phase 4 metrics on a hand-built log with hand-computed values. See docs/DESIGN.md, "Metrics and experiments".
import { describe, expect, it } from 'vitest';
import { Engine } from '../src/engine/engine';
import type { Message } from '../src/engine/types';
import { MetricsRunner, QuotedSpread, RealisedVolatility, TimeWeightedMean, TrackingError, marketMetrics } from '../src/metrics';
import type { LogEntry } from '../src/sim/simulation';

/** Submit messages to a fresh engine at the given times; `fundamental` entries are inserted as given. */
function buildLog(steps: Array<[number, Message | { fundamental: number }]>): LogEntry[] {
  const engine = new Engine();
  const log: LogEntry[] = [];
  for (const [time, m] of steps) {
    if ('fundamental' in m) log.push({ time, event: { kind: 'fundamental', value: m.fundamental } });
    else for (const event of engine.submit(m)) log.push({ time, event });
  }
  return log;
}

// Timeline (bid / ask / mid / fundamental):
//   [0, 2)  100 / 102 / 101    F 100
//   [2, 3)  101 / 102 / 101.5
//   [3, 4)  101 / 102 / 101.5  F 102
//   [4, 5)  101 / -   / -      (market buy takes the whole ask)
//   [5, 6)  101 / 103 / 102
//   t = 6   a cancel closes the last stretch
const log = buildLog([
  [0, { fundamental: 100 }],
  [0, { kind: 'limit', agent: 1, side: 'sell', price: 102, qty: 5 }],
  [0, { kind: 'limit', agent: 1, side: 'buy', price: 100, qty: 5 }],
  [2, { kind: 'limit', agent: 1, side: 'buy', price: 101, qty: 5 }],
  [3, { fundamental: 102 }],
  [4, { kind: 'market', agent: 2, side: 'buy', qty: 5 }],
  [5, { kind: 'limit', agent: 1, side: 'sell', price: 103, qty: 5 }],
  [6, { kind: 'cancel', agent: 1, orderId: 1 }], // order 1 is filled: a reject, but it still marks time 6
]);

describe('metrics', () => {
  it('quoted spread is time-weighted and skips one-sided stretches', () => {
    const c = new QuotedSpread();
    new MetricsRunner(log, [c]).update();
    // (2*2 + 1*1 + 1*1 + 2*1) / (2 + 1 + 1 + 1)
    expect(c.snapshot()).toBeCloseTo(8 / 5, 12);
  });

  it('tracking error is the time-weighted mean of abs(mid - fundamental)', () => {
    const c = new TrackingError();
    new MetricsRunner(log, [c]).update();
    // [0,2) |101-100| = 1, [2,3) |101.5-100| = 1.5, [3,4) |101.5-102| = 0.5, [4,5) none, [5,6) |102-102| = 0
    expect(c.snapshot()).toBeCloseTo((2 * 1 + 1.5 + 0.5 + 0) / 5, 12);
  });

  it('realised volatility samples the mid every interval and takes the sample stdev of the changes', () => {
    const c = new RealisedVolatility(1);
    new MetricsRunner(log, [c]).update();
    // Mid at t = 1..5: 101, 101.5, 101.5, null, 102. Changes with both ends defined: +0.5, 0.
    const s = c.snapshot();
    expect(s.samples).toBe(2);
    expect(s.stdev).toBeCloseTo(Math.sqrt(0.125), 12);
  });

  it('reports null without a fundamental or with too few samples', () => {
    const plain = buildLog([
      [0, { kind: 'limit', agent: 1, side: 'sell', price: 102, qty: 5 }],
      [0, { kind: 'limit', agent: 1, side: 'buy', price: 100, qty: 5 }],
      [1.5, { kind: 'cancel', agent: 1, orderId: 9 }],
    ]);
    expect(marketMetrics(plain)).toEqual({ quotedSpread: 2, volatility: null, trackingError: null });
  });

  it('a runner fed a growing log gives the same result as one run over the whole log', () => {
    const growing: LogEntry[] = [];
    const a = new QuotedSpread();
    const runner = new MetricsRunner(growing, [a]);
    for (const e of log) {
      growing.push(e);
      runner.update();
    }
    const b = new QuotedSpread();
    new MetricsRunner(log, [b]).update();
    expect(a.snapshot()).toBe(b.snapshot());
  });

  it('TimeWeightedMean gives zero weight to states that share a time', () => {
    const m = new TimeWeightedMean();
    m.set(0, 4);
    m.set(1, 100); // instantly replaced
    m.set(1, 2);
    m.set(3, null);
    expect(m.mean).toBeCloseTo((4 * 1 + 2 * 2) / 3, 12);
  });
});
