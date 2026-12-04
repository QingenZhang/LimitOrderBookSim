// Phase 6a shock schedule, shock account and maker withdrawal. See docs/DESIGN.md, "Liquidity shocks (phase 6)".
import { describe, expect, it } from 'vitest';
import type { Agent } from '../src/agents/agent';
import { MarketMaker } from '../src/agents/marketMaker';
import { ShockAccount } from '../src/agents/shock';
import { Engine } from '../src/engine/engine';
import { hashLog } from '../src/sim/hash';
import { AGENT_IDS, droughtShocks, marketSimulation } from '../src/sim/presets';
import { createRng } from '../src/sim/rng';
import { Simulation, type Shock } from '../src/sim/simulation';

/** Rests one bid and one ask ladder at time 0, then wakes at the given times doing nothing. */
function liquidity(id: number, wakes: number[]): Agent & { seen: number[] } {
  let i = 0;
  const seen: number[] = [];
  return {
    id,
    name: 'liquidity',
    seen,
    params: { x: 1 },
    paramSpecs: [{ name: 'x', label: 'x', min: 0, max: 10, step: 1, integer: true }],
    onWake: (ctx) => {
      seen.push(ctx.now);
      const messages =
        ctx.now === 0
          ? [
              { kind: 'limit' as const, agent: id, side: 'buy' as const, price: 99, qty: 5 },
              { kind: 'limit' as const, agent: id, side: 'buy' as const, price: 98, qty: 5 },
              { kind: 'limit' as const, agent: id, side: 'sell' as const, price: 101, qty: 5 },
            ]
          : [];
      return { messages, nextWake: wakes[i++] ?? Infinity };
    },
    onFill: () => {},
  };
}

const sweep = (time: number, qty: number, side: 'buy' | 'sell' = 'sell'): Shock => ({ time, kind: 'sweep', side, qty });

describe('shock schedule', () => {
  it('applies a sweep before the first wake-up at or after its time, logged at its own time', () => {
    const agent = liquidity(1, [3, 7]);
    const sim = new Simulation({ seed: 1, agents: [agent, new ShockAccount(5)], shocks: [sweep(5, 7)] });
    sim.runUntil(3);
    expect(sim.log.some((e) => e.event.kind === 'trade')).toBe(false);
    sim.step(); // the wake at 7: the sweep at 5 goes first
    const trades = sim.log.filter((e) => e.event.kind === 'trade');
    expect(trades.map((e) => [e.time, e.event.kind === 'trade' && [e.event.price, e.event.qty, e.event.takerAgent]])).toEqual([
      [5, [99, 5, 5]],
      [5, [98, 2, 5]],
    ]);
    expect(agent.seen).toEqual([0, 3, 7]);
    expect(sim.account(5)).toEqual({ cash: 99 * 5 + 98 * 2, inventory: -7 });
    expect(sim.now).toBe(7);
  });

  it('a wake-up exactly at the shock time runs after the shock', () => {
    const agent = liquidity(1, [5]);
    const sim = new Simulation({ seed: 1, agents: [agent, new ShockAccount(5)], shocks: [sweep(5, 1)] });
    sim.runUntil(5);
    expect(sim.log.at(-1)!.event.kind).toBe('trade');
    expect(sim.log.at(-1)!.time).toBe(5);
  });

  it('logs a market remainder as cancelled when the sweep empties the side', () => {
    const sim = new Simulation({ seed: 1, agents: [liquidity(1, [9]), new ShockAccount(5)], shocks: [sweep(2, 12)] });
    sim.runUntil(9);
    const last = sim.log.at(-1)!;
    expect(last).toEqual({ time: 2, event: { kind: 'cancelled', orderId: expect.any(Number), agent: 5, remaining: 2 } });
    expect(sim.book.bestBid()).toBeNull();
  });

  it('applies a param shock through setParam, logged as a param entry at its time', () => {
    const agent = liquidity(1, [4]);
    const sim = new Simulation({
      seed: 1,
      agents: [agent],
      shocks: [{ time: 2.5, kind: 'param', agent: 1, name: 'x', value: 3 }],
    });
    sim.runUntil(4);
    expect(sim.log.at(-1)).toEqual({ time: 2.5, event: { kind: 'param', agent: 1, name: 'x', value: 3 } });
    expect(sim.param(1, 'x')).toBe(3);
  });

  it('applies shocks in time order, list order breaking ties, with a fundamental step first at a shared time', () => {
    const sim = new Simulation({
      seed: 1,
      agents: [liquidity(1, [3])],
      fundamental: { initial: 100, sigma: 1 },
      shocks: [
        { time: 2, kind: 'param', agent: 1, name: 'x', value: 2 },
        { time: 1, kind: 'param', agent: 1, name: 'x', value: 7 },
        { time: 2, kind: 'param', agent: 1, name: 'x', value: 4 },
      ],
    });
    sim.runUntil(3);
    const tail = sim.log.filter((e) => e.event.kind === 'param' || e.event.kind === 'fundamental').slice(1);
    expect(tail.map((e) => [e.time, e.event.kind, e.event.kind === 'param' ? e.event.value : null])).toEqual([
      [1, 'fundamental', null],
      [1, 'param', 7],
      [2, 'fundamental', null],
      [2, 'param', 2],
      [2, 'param', 4],
      [3, 'fundamental', null],
    ]);
  });

  it('rejects bad shocks at construction', () => {
    const make = (shock: Shock) => () => new Simulation({ seed: 1, agents: [liquidity(1, []), new ShockAccount(5)], shocks: [shock] });
    expect(make(sweep(-1, 5))).toThrow(/time/);
    expect(make(sweep(NaN, 5))).toThrow(/time/);
    expect(make(sweep(1, 0))).toThrow(/qty/);
    expect(make(sweep(1, 2.5))).toThrow(/qty/);
    expect(make({ time: 1, kind: 'param', agent: 9, name: 'x', value: 1 })).toThrow(/no parameter/);
    expect(make({ time: 1, kind: 'param', agent: 1, name: 'y', value: 1 })).toThrow(/no parameter/);
    expect(make({ time: 1, kind: 'param', agent: 1, name: 'x', value: 11 })).toThrow(/outside/);
    expect(() => new Simulation({ seed: 1, agents: [liquidity(1, [])], shocks: [sweep(1, 5)] })).toThrow(/shock account/);
  });

  it('shockNow applies a shock at the current time through the same path', () => {
    const sim = new Simulation({ seed: 1, agents: [liquidity(1, [4, 8]), new ShockAccount(5)] });
    sim.runUntil(4);
    sim.shockNow({ kind: 'sweep', side: 'sell', qty: 6 });
    sim.shockNow({ kind: 'param', agent: 1, name: 'x', value: 0 });
    expect(sim.log.slice(-3).map((e) => [e.time, e.event.kind])).toEqual([
      [4, 'trade'],
      [4, 'trade'],
      [4, 'param'],
    ]);
    expect(() => sim.shockNow({ kind: 'sweep', side: 'buy', qty: 0 })).toThrow(/qty/);
  });
});

describe('shock account and market preset', () => {
  it('the shock account never sends anything and sleeps after its first wake', () => {
    const out = new ShockAccount(5).onWake();
    expect(out).toEqual({ messages: [], nextWake: Infinity });
  });

  it('is always in the market preset, listed last, and leaves the golden hash unchanged', () => {
    const all = { marketMaker: true, momentum: true, informed: true };
    const sim = marketSimulation(1, all);
    expect(sim.agentList().at(-1)).toMatchObject({ id: AGENT_IDS.shock, name: 'shock' });
    sim.runUntil(600);
    expect({ events: sim.log.length, hash: hashLog(sim.log) }).toEqual({ events: 18336, hash: '549fddfa9c9d5a9d' });
  });

  it('passes MarketConfig.shocks through, and a scheduled sweep replays exactly', () => {
    const run = () => {
      const sim = marketSimulation(3, { marketMaker: true, shocks: [sweep(50, 40)] });
      sim.runUntil(80);
      return sim;
    };
    const a = run();
    const shockTrades = a.log.filter((e) => e.event.kind === 'trade' && e.event.takerAgent === AGENT_IDS.shock);
    expect(shockTrades.length).toBeGreaterThan(0);
    expect(shockTrades.every((e) => e.time === 50)).toBe(true);
    expect(hashLog(a.log)).toBe(hashLog(run().log));
  });

  it('droughtShocks builds the standard drought, maker rows only when the maker runs', () => {
    expect(droughtShocks(600)).toEqual([
      { time: 600, kind: 'param', agent: AGENT_IDS.marketMaker, name: 'active', value: 0 },
      { time: 600, kind: 'param', agent: AGENT_IDS.noise, name: 'limitRate', value: 1 },
      { time: 630, kind: 'param', agent: AGENT_IDS.marketMaker, name: 'active', value: 1 },
      { time: 630, kind: 'param', agent: AGENT_IDS.noise, name: 'limitRate', value: 10 },
    ]);
    expect(droughtShocks(100, { length: 45, maker: false, limitRate: 12 })).toEqual([
      { time: 100, kind: 'param', agent: AGENT_IDS.noise, name: 'limitRate', value: 1 },
      { time: 145, kind: 'param', agent: AGENT_IDS.noise, name: 'limitRate', value: 12 },
    ]);
  });
});

describe('market maker withdrawal', () => {
  it('with active 0 it cancels its quotes and sends no new ones, still waking every requoteInterval', () => {
    const engine = new Engine();
    engine.submit({ kind: 'limit', agent: 9, side: 'buy', price: 100, qty: 5 });
    engine.submit({ kind: 'limit', agent: 9, side: 'sell', price: 104, qty: 5 });
    engine.submit({ kind: 'limit', agent: 2, side: 'buy', price: 101, qty: 5 });
    const open = [engine.getOrder(3)!];
    const mm = new MarketMaker(2);
    mm.params.active = 0;
    const out = mm.onWake({ now: 10, book: engine, rng: createRng(1), recentTrades: [], openOrders: open });
    expect(out.messages).toEqual([{ kind: 'cancel', agent: 2, orderId: 3 }]);
    expect(out.nextWake).toBe(10.5);
    mm.params.active = 1;
    const back = mm.onWake({ now: 11, book: engine, rng: createRng(1), recentTrades: [], openOrders: [] });
    expect(back.messages.filter((m) => m.kind === 'limit')).toHaveLength(2);
  });
});
