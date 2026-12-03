// The display book rebuilt from the event log. See docs/DESIGN.md, "Visualisation" (phase 3 conventions).
import { describe, expect, it } from 'vitest';
import type { Agent } from '../src/agents/agent';
import { Engine } from '../src/engine/engine';
import type { BookView, Message, Side } from '../src/engine/types';
import { LogBook } from '../src/sim/logBook';
import { AGENT_IDS, marketSimulation, noiseSimulation } from '../src/sim/presets';
import { Simulation, type LogEntry } from '../src/sim/simulation';

/** Feed messages straight to an engine and build a log at time 0. */
function logOf(messages: Message[]): { log: LogEntry[]; engine: Engine } {
  const engine = new Engine();
  const log: LogEntry[] = [];
  for (const m of messages) for (const event of engine.submit(m)) log.push({ time: 0, event });
  return { log, engine };
}

const limit = (agent: number, side: Side, price: number, qty: number): Message => ({ kind: 'limit', agent, side, price, qty });

/** Three ask levels (101, 102, 103) and one bid (99). */
const ladder: Message[] = [
  limit(1, 'sell', 101, 5),
  limit(1, 'sell', 102, 5),
  limit(2, 'sell', 102, 2),
  limit(1, 'sell', 103, 5),
  limit(1, 'buy', 99, 4),
];

function expectSameBook(view: LogBook, engine: BookView) {
  for (const side of ['buy', 'sell'] as const) expect(view.depth(side, Infinity)).toEqual(engine.depth(side, Infinity));
  expect(view.bestBid()).toBe(engine.bestBid());
  expect(view.bestAsk()).toBe(engine.bestAsk());
  expect(view.mid()).toBe(engine.mid());
}

describe('LogBook', () => {
  it('starts empty and replays resting limit orders', () => {
    const { log, engine } = logOf(ladder);
    const view = new LogBook(log);
    expect(view.bestAsk()).toBeNull();
    expect(view.pending).toBe(log.length);
    view.advance(log.length);
    expect(view.cursor).toBe(log.length);
    expect(view.pending).toBe(0);
    expectSameBook(view, engine);
  });

  it('shows a market order walking the ladder one level fill per step', () => {
    const { log, engine } = logOf([...ladder, { kind: 'market', agent: 3, side: 'buy', qty: 14 }]);
    const view = new LogBook(log);
    view.advance(5); // the ladder
    view.drainTouched();
    expect(view.incoming).toBeNull();
    expect(view.nextStartsMarket()).toBe(true);

    // Trade 1: all of 101 goes, the incoming order is a market buy with 5 filled.
    view.advance(1);
    expect(view.depth('sell', 3)).toEqual([
      { price: 102, qty: 7 },
      { price: 103, qty: 5 },
    ]);
    expect(view.incoming).toMatchObject({ kind: 'market', side: 'buy', agent: 3, filled: 5, price: null });
    expect(view.drainTouched()).toEqual(['sell:101']);

    // Trade 2: the first order at 102 (agent 1, 5 lots), time priority kept.
    const [e2] = view.advance(1);
    expect(e2?.event).toMatchObject({ kind: 'trade', price: 102, qty: 5, makerAgent: 1 });
    expect(view.depth('sell', 3)).toEqual([
      { price: 102, qty: 2 },
      { price: 103, qty: 5 },
    ]);
    expect(view.incoming?.filled).toBe(10);

    // Trade 3: the second order at 102 (agent 2).
    view.advance(1);
    expect(view.depth('sell', 3)).toEqual([{ price: 103, qty: 5 }]);

    // Trade 4: 2 of 5 at 103. Last entry of the message: the market order is done.
    view.advance(1);
    expect(view.depth('sell', 3)).toEqual([{ price: 103, qty: 3 }]);
    expect(view.incoming).toBeNull();
    expect(view.lastTaker).toMatchObject({ kind: 'market', filled: 14, levels: 3 });
    expectSameBook(view, engine);
  });

  it('closes a market order with its cancelled remainder and never rests it', () => {
    const { log, engine } = logOf([limit(1, 'sell', 101, 3), { kind: 'market', agent: 2, side: 'buy', qty: 10 }, limit(1, 'buy', 90, 1)]);
    const view = new LogBook(log);
    view.advance(2); // accepted, trade
    expect(view.incoming).toMatchObject({ kind: 'market', filled: 3 });
    view.advance(1); // cancelled remainder
    expect(view.incoming).toBeNull();
    expect(view.lastTaker).toMatchObject({ kind: 'market', filled: 3, cancelled: 7 });
    view.advance(log.length);
    expectSameBook(view, engine);
  });

  it('holds a crossing limit order as incoming and rests its remainder after the last trade', () => {
    const { log, engine } = logOf([limit(1, 'sell', 101, 3), limit(1, 'sell', 102, 3), limit(2, 'buy', 101, 10), limit(1, 'buy', 95, 1)]);
    const view = new LogBook(log);
    view.advance(3); // two asks resting, accepted of the crossing buy
    expect(view.incoming).toMatchObject({ kind: 'limit', side: 'buy', price: 101, qty: 10, filled: 0 });
    expect(view.bestBid()).toBeNull(); // not resting yet, so the view is never crossed
    view.advance(1); // trade at 101, its last fill: the remainder of 7 rests in the same step
    expect(view.incoming).toBeNull();
    expect(view.lastTaker).toMatchObject({ kind: 'limit', filled: 3 });
    expect(view.depth('buy', 5)).toEqual([{ price: 101, qty: 7 }]);
    view.advance(1); // a non-crossing limit order rests as soon as it is accepted
    expect(view.depth('buy', 5)).toEqual([
      { price: 101, qty: 7 },
      { price: 95, qty: 1 },
    ]);
    expectSameBook(view, engine);
  });

  it('removes cancelled orders and ignores rejects', () => {
    const { log, engine } = logOf([
      limit(1, 'sell', 101, 3),
      limit(1, 'buy', 99, 3),
      { kind: 'cancel', agent: 2, orderId: 1 }, // foreign: rejected
      { kind: 'cancel', agent: 1, orderId: 1 },
      { kind: 'limit', agent: 1, side: 'buy', price: 0, qty: 1 }, // rejected
    ]);
    const view = new LogBook(log);
    view.advance(log.length);
    expectSameBook(view, engine);
    expect(view.bestAsk()).toBeNull();
  });

  it('tracks cash, inventory and order counts per agent as of the cursor', () => {
    const { log } = logOf([limit(1, 'sell', 101, 5), { kind: 'market', agent: 2, side: 'buy', qty: 3 }]);
    const view = new LogBook(log);
    view.advance(1);
    expect(view.account(1)).toEqual({ cash: 0, inventory: 0, orders: 1, open: 1 });
    view.advance(1);
    expect(view.account(1)).toEqual({ cash: 303, inventory: -3, orders: 1, open: 1 });
    expect(view.account(2)).toEqual({ cash: -303, inventory: 3, orders: 1, open: 0 });
    expect(view.recentTrades.at(-1)).toMatchObject({ price: 101, qty: 3, takerAgent: 2, makerAgent: 1 });
  });

  it('matches the engine at every wake-up of a seeded noise run, stepping one entry at a time', () => {
    const sim = noiseSimulation(7);
    const view = new LogBook(sim.log);
    let wakes = 0;
    while (sim.log.length < 20_000 && sim.step()) {
      while (view.pending > 0) view.advance(1);
      wakes++;
      if (wakes % 50 === 0) expectSameBook(view, sim.book);
    }
    expectSameBook(view, sim.book);
    expect(view.now).toBe(sim.now);
  });

  it('matches the engine and the simulation accounts throughout a run with every agent', () => {
    const sim = marketSimulation(7, { marketMaker: true, momentum: true, informed: true });
    const view = new LogBook(sim.log);
    let wakes = 0;
    while (sim.now < 600 && sim.step()) {
      while (view.pending > 0) view.advance(1);
      if (++wakes % 50 === 0) expectSameBook(view, sim.book);
    }
    expectSameBook(view, sim.book);
    expect(view.fundamental).toBe(sim.fundamental);
    for (const { id } of sim.agentList()) {
      const { cash, inventory } = view.account(id);
      expect({ cash, inventory }).toEqual(sim.account(id));
    }
    expect(sim.account(AGENT_IDS.informed).inventory).not.toBe(0);
  });

  it('agrees with Simulation accounts when two agents trade', () => {
    const buyer: Agent = {
      id: 2,
      name: 'buyer',
      onWake: (ctx) => ({ messages: [{ kind: 'market', agent: 2, side: 'buy', qty: 4 }], nextWake: ctx.now < 3 ? ctx.now + 1 : Infinity }),
      onFill: () => {},
    };
    const sim = new Simulation({
      seed: 1,
      agents: [buyer],
      initialMessages: [limit(1, 'sell', 100, 6), limit(1, 'sell', 104, 20)],
    });
    while (sim.step());
    const view = new LogBook(sim.log);
    view.advance(sim.log.length);
    expect({ cash: view.account(2).cash, inventory: view.account(2).inventory }).toEqual(sim.account(2));
    expect(view.account(2).orders).toBe(4);
  });
});
