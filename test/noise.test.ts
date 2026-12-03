// Zero-intelligence noise trader. See docs/DESIGN.md, "Zero-intelligence noise flow".
import { describe, expect, it } from 'vitest';
import type { AgentContext } from '../src/agents/agent';
import { NOISE_DEFAULTS, NoiseTrader, noiseLadder } from '../src/agents/noise';
import { Engine } from '../src/engine/engine';
import type { Message, RestingOrder } from '../src/engine/types';
import { createRng } from '../src/sim/rng';

function ctxFor(engine: Engine, now: number, openOrders: RestingOrder[] = [], seed = 1): AgentContext {
  return { now, book: engine, rng: createRng(seed), recentTrades: [], openOrders };
}

describe('noise trader', () => {
  it('prices limit orders 1..maxOffset ticks behind the opposite best, so they never cross', () => {
    const engine = new Engine();
    engine.submit({ kind: 'limit', agent: 9, side: 'buy', price: 9_995, qty: 5 });
    engine.submit({ kind: 'limit', agent: 9, side: 'sell', price: 10_005, qty: 5 });
    const noise = new NoiseTrader(1, { ...NOISE_DEFAULTS, marketRate: 0, cancelRate: 0 });
    const rng = createRng(4);
    const seen = { buy: new Set<number>(), sell: new Set<number>() };
    for (let i = 0; i < 2_000; i++) {
      const { messages } = noise.onWake({ now: i, book: engine, rng, recentTrades: [], openOrders: [] });
      expect(messages).toHaveLength(1);
      const m = messages[0]!;
      if (m.kind !== 'limit') throw new Error('expected limit');
      expect(Number.isInteger(m.price) && Number.isInteger(m.qty)).toBe(true);
      expect(m.qty).toBeGreaterThanOrEqual(1);
      expect(m.qty).toBeLessThanOrEqual(10);
      seen[m.side].add(m.price);
      if (m.side === 'buy') expect(m.price).toBeLessThan(10_005);
      else expect(m.price).toBeGreaterThan(9_995);
    }
    expect(Math.min(...seen.buy)).toBe(10_005 - 20);
    expect(Math.max(...seen.buy)).toBe(10_004);
    expect(Math.min(...seen.sell)).toBe(9_996);
    expect(Math.max(...seen.sell)).toBe(9_995 + 20);
  });

  it('prices against initialMid when the book is empty', () => {
    const engine = new Engine();
    const noise = new NoiseTrader(1, { ...NOISE_DEFAULTS, marketRate: 0, cancelRate: 0, maxOffset: 3 });
    const rng = createRng(2);
    for (let i = 0; i < 200; i++) {
      const m = noise.onWake({ now: i, book: engine, rng, recentTrades: [], openOrders: [] }).messages[0]!;
      if (m.kind !== 'limit') throw new Error('expected limit');
      if (m.side === 'buy') {
        expect(m.price).toBeGreaterThanOrEqual(9_997);
        expect(m.price).toBeLessThan(10_000);
      } else {
        expect(m.price).toBeGreaterThan(10_000);
        expect(m.price).toBeLessThanOrEqual(10_003);
      }
    }
  });

  it('sends market orders at roughly marketRate / (limitRate + marketRate) of arrivals', () => {
    const engine = new Engine();
    const noise = new NoiseTrader(1, { ...NOISE_DEFAULTS, cancelRate: 0 });
    const rng = createRng(5);
    let markets = 0;
    const n = 11_000;
    for (let i = 0; i < n; i++) {
      const m = noise.onWake({ now: i, book: engine, rng, recentTrades: [], openOrders: [] }).messages[0]!;
      if (m.kind === 'market') markets++;
    }
    expect(markets / n).toBeCloseTo(1 / 11, 1);
  });

  it('schedules the next wake at an exponential gap with rate limitRate + marketRate', () => {
    const engine = new Engine();
    const noise = new NoiseTrader(1, NOISE_DEFAULTS);
    const rng = createRng(6);
    let now = 0;
    const n = 10_000;
    for (let i = 0; i < n; i++) {
      const { nextWake } = noise.onWake({ now, book: engine, rng, recentTrades: [], openOrders: [] });
      expect(nextWake).toBeGreaterThan(now);
      now = nextWake;
    }
    expect(now / n).toBeCloseTo(1 / 11, 2);
  });

  it('cancels its own resting orders at about cancelRate per order per second', () => {
    const engine = new Engine();
    const open: RestingOrder[] = Array.from({ length: 1_000 }, (_, i) => ({
      id: i + 1, agent: 1, side: 'buy', price: 100, remaining: 1, seq: i + 1,
    }));
    const noise = new NoiseTrader(1, { ...NOISE_DEFAULTS, cancelRate: 0.1 });
    noise.onWake(ctxFor(engine, 0)); // first wake sets the clock
    const { messages } = noise.onWake(ctxFor(engine, 2, open));
    const cancels = messages.filter((m): m is Extract<Message, { kind: 'cancel' }> => m.kind === 'cancel');
    // P(cancel within 2s) = 1 - exp(-0.2), about 0.181
    expect(cancels.length).toBeGreaterThan(140);
    expect(cancels.length).toBeLessThan(225);
    for (const c of cancels) expect(c.agent).toBe(1);
    expect(messages.at(-1)!.kind).not.toBe('cancel'); // cancels come first, then the new arrival
  });

  it('builds a two-sided ladder of non-crossing orders around initialMid', () => {
    const ladder = noiseLadder(1, NOISE_DEFAULTS, createRng(1));
    const engine = new Engine();
    for (const m of ladder) {
      expect(engine.submit(m).map((e) => e.kind)).toEqual(['accepted']);
    }
    expect(engine.bestBid()).toBe(9_999);
    expect(engine.bestAsk()).toBe(10_001);
    expect(engine.depth('buy', 100)).toHaveLength(NOISE_DEFAULTS.maxOffset);
    expect(engine.depth('sell', 100)).toHaveLength(NOISE_DEFAULTS.maxOffset);
  });
});
