// The playback controller behind the UI. See docs/DESIGN.md, "Visualisation" (phase 3 conventions).
import { describe, expect, it } from 'vitest';
import { hashLog } from '../src/sim/hash';
import { noiseSimulation } from '../src/sim/presets';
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
    const headless = noiseSimulation(42);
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

  it('lists agents with names', () => {
    expect(new Player(1).sim.agentList()).toEqual([{ id: 1, name: 'noise' }]);
  });
});
