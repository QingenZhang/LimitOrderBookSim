// Strategic agents in small scripted scenarios. See docs/DESIGN.md, "Agents" (phase 4 conventions).
import { describe, expect, it } from 'vitest';
import type { AgentContext } from '../src/agents/agent';
import { InformedTrader } from '../src/agents/informed';
import { MARKET_MAKER_DEFAULTS, MarketMaker, bestExcluding } from '../src/agents/marketMaker';
import { MOMENTUM_DEFAULTS, MomentumTrader } from '../src/agents/momentum';
import { Engine } from '../src/engine/engine';
import type { Message, RestingOrder } from '../src/engine/types';
import { AGENT_IDS, marketSimulation } from '../src/sim/presets';
import { createRng } from '../src/sim/rng';

const OTHER = 9;
const MM = 2;

function bookWith(orders: Array<[agent: number, side: 'buy' | 'sell', price: number, qty: number]>) {
  const engine = new Engine();
  for (const [agent, side, price, qty] of orders) engine.submit({ kind: 'limit', agent, side, price, qty });
  return engine;
}

function ctx(engine: Engine, extra: Partial<AgentContext> = {}): AgentContext {
  return { now: 10, book: engine, rng: createRng(1), recentTrades: [], openOrders: [], ...extra };
}

const own = (engine: Engine, agent: number): RestingOrder[] =>
  [...engine.levels('buy'), ...engine.levels('sell')]
    .flatMap((l) => l.orders)
    .filter((o) => o.agent === agent)
    .sort((a, b) => a.id - b.id);

const quotes = (messages: Message[]) =>
  messages.filter((m) => m.kind === 'limit').map((m) => (m.kind === 'limit' ? [m.side, m.price, m.qty] : null));

const fill = (mm: MarketMaker, side: 'buy' | 'sell', qty: number) => mm.onFill({ orderId: 0, side, price: 100, qty, time: 0 });

describe('market maker', () => {
  it('quotes halfSpread either side of the mid, rounded outward, and wakes after requoteInterval', () => {
    const mm = new MarketMaker(MM);
    const out = mm.onWake(ctx(bookWith([[OTHER, 'buy', 100, 5], [OTHER, 'sell', 104, 5]])));
    expect(quotes(out.messages)).toEqual([['buy', 101, 5], ['sell', 103, 5]]);
    expect(out.nextWake).toBe(10 + MARKET_MAKER_DEFAULTS.requoteInterval);

    const odd = mm.onWake(ctx(bookWith([[OTHER, 'buy', 100, 5], [OTHER, 'sell', 105, 5]]))); // mid 102.5
    expect(quotes(odd.messages)).toEqual([['buy', 101, 5], ['sell', 104, 5]]);
  });

  it('cancels all its resting quotes first and prices off the book without them', () => {
    const engine = bookWith([[OTHER, 'buy', 100, 5], [OTHER, 'sell', 104, 5], [MM, 'buy', 102, 5], [MM, 'sell', 103, 5], [MM, 'sell', 104, 2]]);
    const open = own(engine, MM);
    const out = new MarketMaker(MM).onWake(ctx(engine, { openOrders: open }));
    expect(out.messages.slice(0, 3)).toEqual(open.map((o) => ({ kind: 'cancel', agent: MM, orderId: o.id })));
    expect(quotes(out.messages)).toEqual([['buy', 101, 5], ['sell', 103, 5]]); // around 102, not 102.5
  });

  it('shifts both quotes against inventory by skew per lot', () => {
    const mm = new MarketMaker(MM);
    fill(mm, 'buy', 20); // long 20 lots * 0.05 = 1 tick down
    const book = bookWith([[OTHER, 'buy', 100, 5], [OTHER, 'sell', 104, 5]]);
    expect(quotes(mm.onWake(ctx(book)).messages)).toEqual([['buy', 100, 5], ['sell', 102, 5]]);
    fill(mm, 'sell', 40); // short 20
    expect(quotes(mm.onWake(ctx(book)).messages)).toEqual([['buy', 102, 5], ['sell', 104, 5]]);
  });

  it('never crosses the book: each quote stays one tick inside the opposite best', () => {
    const mm = new MarketMaker(MM, { ...MARKET_MAKER_DEFAULTS, skew: 0.1 });
    fill(mm, 'sell', 40); // short 40 * 0.1 = 4 ticks up
    const book = bookWith([[OTHER, 'buy', 100, 5], [OTHER, 'sell', 101, 5]]); // mid 100.5
    // bid would be floor(100.5 - 1 + 4) = 103, clamped to 100; ask ceil(100.5 + 1 + 4) = 106
    expect(quotes(mm.onWake(ctx(book)).messages)).toEqual([['buy', 100, 5], ['sell', 106, 5]]);
  });

  it('at the inventory limit quotes only the side that reduces inventory', () => {
    const book = bookWith([[OTHER, 'buy', 100, 5], [OTHER, 'sell', 104, 5]]);
    const params = { ...MARKET_MAKER_DEFAULTS, skew: 0, inventoryLimit: 10 };
    const long = new MarketMaker(MM, { ...params });
    fill(long, 'buy', 10);
    expect(quotes(long.onWake(ctx(book)).messages)).toEqual([['sell', 103, 5]]);
    const short = new MarketMaker(MM, { ...params });
    fill(short, 'sell', 12);
    expect(short.inventory).toBe(-12);
    expect(quotes(short.onWake(ctx(book)).messages)).toEqual([['buy', 101, 5]]);
  });

  it('falls back to the last trade price when the book is one-sided, and does not quote with neither', () => {
    const mm = new MarketMaker(MM);
    const oneSided = bookWith([[OTHER, 'buy', 100, 5]]);
    const trades = [{ time: 1, price: 105, qty: 1 }];
    // ref 105: bid floor(104) = 104, ask ceil(106) = 106 (at least bid + 1 = 101)
    expect(quotes(mm.onWake(ctx(oneSided, { recentTrades: trades })).messages)).toEqual([['buy', 104, 5], ['sell', 106, 5]]);
    expect(mm.onWake(ctx(oneSided)).messages).toEqual([]);
  });

  it('bestExcluding skips levels made up only of the given orders', () => {
    const engine = bookWith([[OTHER, 'sell', 103, 1], [MM, 'sell', 103, 4], [MM, 'sell', 102, 3], [OTHER, 'sell', 105, 1]]);
    expect(bestExcluding(engine, 'sell', own(engine, MM))).toBe(103); // 103 still has another agent's lot
    expect(bestExcluding(engine, 'buy', own(engine, MM))).toBeNull();
    expect(bestExcluding(engine, 'sell', [])).toBe(102);
  });

  it('keeps its inventory in step with the simulation accounts in a full run', () => {
    const sim = marketSimulation(5, { marketMaker: true });
    sim.runUntil(300);
    // Reach the agent object itself: its own inventory is private state the simulation never reads.
    const mm = (sim as unknown as { agents: Map<number, MarketMaker> }).agents.get(AGENT_IDS.marketMaker)!;
    expect(mm.inventory).toBe(sim.account(AGENT_IDS.marketMaker).inventory);
    expect(sim.log.some((e) => e.event.kind === 'trade' && e.event.makerAgent === AGENT_IDS.marketMaker)).toBe(true);
  });
});

describe('momentum trader', () => {
  const trades = (...prices: number[]) => prices.map((price, i) => ({ time: i, price, qty: 1 }));
  const empty = new Engine();

  it('buys after an up move of at least threshold over the last lookback trades, sells after a down move', () => {
    const m = new MomentumTrader(3, { ...MOMENTUM_DEFAULTS, lookback: 3, threshold: 3 });
    // Last 3 trades: 100 -> 103 (the 90 is outside the lookback).
    expect(m.onWake(ctx(empty, { recentTrades: trades(90, 100, 101, 103) })).messages).toEqual([
      { kind: 'market', agent: 3, side: 'buy', qty: 5 },
    ]);
    expect(m.onWake(ctx(empty, { recentTrades: trades(110, 104, 101) })).messages).toEqual([
      { kind: 'market', agent: 3, side: 'sell', qty: 5 },
    ]);
  });

  it('does nothing below the threshold or with fewer than two trades, and uses what is there if lookback is longer', () => {
    const m = new MomentumTrader(3, { ...MOMENTUM_DEFAULTS, lookback: 50, threshold: 3 });
    expect(m.onWake(ctx(empty, { recentTrades: trades(100, 102) })).messages).toEqual([]);
    expect(m.onWake(ctx(empty, { recentTrades: trades(100) })).messages).toEqual([]);
    expect(m.onWake(ctx(empty, { recentTrades: trades(100, 99, 103) })).messages).toHaveLength(1);
    expect(m.onWake(ctx(empty)).nextWake).toBe(10 + MOMENTUM_DEFAULTS.wakeInterval);
  });
});

describe('informed trader', () => {
  const book = bookWith([[OTHER, 'buy', 100, 5], [OTHER, 'sell', 102, 5]]); // mid 101

  it('trades toward the fundamental when it is at least threshold away from mid', () => {
    const t = new InformedTrader(4); // threshold 2
    expect(t.onWake(ctx(book, { fundamental: 103 })).messages).toEqual([{ kind: 'market', agent: 4, side: 'buy', qty: 5 }]);
    expect(t.onWake(ctx(book, { fundamental: 98.5 })).messages).toEqual([{ kind: 'market', agent: 4, side: 'sell', qty: 5 }]);
    expect(t.onWake(ctx(book, { fundamental: 102.9 })).messages).toEqual([]);
  });

  it('does nothing without a fundamental or a mid, and wakes at exponential gaps', () => {
    const t = new InformedTrader(4);
    expect(t.onWake(ctx(book)).messages).toEqual([]);
    expect(t.onWake(ctx(bookWith([[OTHER, 'buy', 100, 5]]), { fundamental: 200 })).messages).toEqual([]);
    const rng = createRng(3);
    const gaps = Array.from({ length: 2000 }, () => t.onWake(ctx(book, { rng })).nextWake - 10);
    expect(Math.min(...gaps)).toBeGreaterThan(0);
    expect(gaps.reduce((a, b) => a + b, 0) / gaps.length).toBeCloseTo(1, 1);
  });

  it('is the only agent in the market preset that sees the fundamental', () => {
    const sim = marketSimulation(1, { marketMaker: true, momentum: true, informed: true });
    expect(sim.agentList().filter((a) => a.informed).map((a) => a.id)).toEqual([AGENT_IDS.informed]);
  });
});
