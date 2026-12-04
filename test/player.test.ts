// The playback controller behind the UI. See docs/DESIGN.md, "Visualisation" (phase 3 conventions).
import { describe, expect, it } from 'vitest';
import { hashLog } from '../src/sim/hash';
import { AGENT_IDS, marketSimulation } from '../src/sim/presets';
import { Player } from '../src/ui/player';

describe('Player', () => {
  it('single-steps one log entry at a time, running a wake-up only when the view has caught up', () => {
    const p = new Player(1);
    const initial = p.view.cursor;
    expect(initial).toBe(0);
    const e = p.step();
    expect(e).not.toBeNull();
    expect(p.view.cursor).toBe(1);
    for (let i = 0; i < 100; i++) p.step();
    expect(p.view.cursor).toBe(101);
    expect(p.sim.log.length).toBeGreaterThanOrEqual(101);
  });

  it('runs to the next market order and then walks it one level fill per step', () => {
    const p = new Player(3);
    // Find a market order that takes more than one level.
    for (let tries = 0; tries < 500; tries++) {
      p.toNextMarket();
      expect(p.view.nextStartsMarket()).toBe(true);
      const asksBefore = p.view.depth('sell', Infinity);
      const bidsBefore = p.view.depth('buy', Infinity);
      const fills: Array<{ price: number; qty: number }> = [];
      do {
        const entry = p.step()!;
        if (entry.event.kind === 'trade') fills.push(entry.event);
      } while (p.view.incoming?.kind === 'market');
      const levels = new Set(fills.map((f) => f.price)).size;
      if (levels < 2) continue;
      // Fills come in price priority, one engine trade per step.
      const side = p.view.lastTaker!.side;
      const prices = fills.map((f) => f.price);
      expect(prices).toEqual([...prices].sort((a, b) => (side === 'buy' ? a - b : b - a)));
      expect((side === 'buy' ? asksBefore : bidsBefore)[0]!.price).toBe(prices[0]);
      return;
    }
    throw new Error('no multi-level market order found');
  });

  it('advance(n) plays n entries and does not change the run: same log as a headless run', () => {
    const p = new Player(42);
    for (let i = 0; i < 50; i++) p.advance(37);
    p.step();
    p.toNextMarket();
    p.advance(5000);
    const n = p.view.cursor;
    const headless = marketSimulation(42);
    headless.runEvents(n);
    expect(hashLog(headless.log.slice(0, n))).toBe(hashLog(p.sim.log.slice(0, n)));
  });

  it('records one bid/ask/mid point per distinct time and resets to a fresh run for a seed', () => {
    const p = new Player(5);
    p.advance(2000);
    const times = p.series.map((s) => s.time);
    expect(new Set(times).size).toBe(times.length);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    const last = p.series.at(-1)!;
    expect(last.bid).toBe(p.view.bestBid());
    expect(last.ask).toBe(p.view.bestAsk());

    const hash = hashLog(p.sim.log.slice(0, 2000));
    p.reset(5);
    expect(p.view.cursor).toBe(0);
    expect(p.series).toEqual([]);
    p.advance(2000);
    expect(hashLog(p.sim.log.slice(0, 2000))).toBe(hash);
    p.reset(6);
    p.advance(2000);
    expect(hashLog(p.sim.log.slice(0, 2000))).not.toBe(hash);
  });

  it('lists agents with names and parameter specs, and resets with a new population', () => {
    const p = new Player(1);
    expect(p.sim.agentList().map((a) => [a.id, a.name])).toEqual([[1, 'noise'], [5, 'shock']]);
    expect(p.sim.agentList()[0]!.paramSpecs.map((s) => s.name)).toContain('limitRate');
    p.reset(1, { marketMaker: true, informed: true });
    expect(p.sim.agentList().map((a) => a.name)).toEqual(['noise', 'market maker', 'informed', 'shock']);
    expect(p.config).toEqual({ marketMaker: true, informed: true });
    p.reset(2); // keeps the population
    expect(p.sim.agentList()).toHaveLength(4);
  });

  it('applies a parameter change through the simulation log, and a run with it replays exactly', () => {
    const run = () => {
      const p = new Player(9, { marketMaker: true });
      p.advance(500);
      p.setParam(AGENT_IDS.marketMaker, 'halfSpread', 2.5);
      p.advance(500);
      return p;
    };
    const p = run();
    expect(p.sim.param(AGENT_IDS.marketMaker, 'halfSpread')).toBe(2.5);
    const entry = p.sim.log.find((e) => e.event.kind === 'param');
    expect(entry?.event).toEqual({ kind: 'param', agent: AGENT_IDS.marketMaker, name: 'halfSpread', value: 2.5 });
    expect(hashLog(p.sim.log)).toBe(hashLog(run().sim.log));
  });

  it('records the fundamental value in the series', () => {
    const p = new Player(4);
    p.advance(3000);
    expect(p.series.at(-1)!.fundamental).toBe(p.view.fundamental);
    expect(p.view.fundamental).not.toBeNull();
  });
  it('records one sweep marker per shock-account market order, scheduled or from shockNow', () => {
    const p = new Player(2, { marketMaker: true, shocks: [{ time: 20, kind: 'sweep', side: 'sell', qty: 30 }] });
    while (p.view.now < 25) p.advance(100);
    expect(p.sweeps).toEqual([20]);
    p.shockNow({ kind: 'sweep', side: 'buy', qty: 15 });
    const at = p.sim.now;
    p.advance(p.view.pending + 1);
    expect(p.sweeps).toEqual([20, at]);
    const log = p.sim.log.filter((e) => e.event.kind === 'trade' && e.event.takerAgent === AGENT_IDS.shock);
    expect(new Set(log.map((e) => e.time))).toEqual(new Set([20, at]));
    p.reset(2);
    expect(p.sweeps).toEqual([]);
  });
});
