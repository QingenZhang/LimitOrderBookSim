// The ledger: the one place a trade turns into cash and inventory. Hand-computed values.
import { describe, expect, it } from 'vitest';
import type { EngineEvent } from '../src/engine/types';
import { Ledger, markToMid } from '../src/sim/ledger';
import { marketSimulation } from '../src/sim/presets';

const trade = (aggressor: 'buy' | 'sell', taker: number, maker: number, price: number, qty: number): EngineEvent => ({
  kind: 'trade',
  price,
  qty,
  aggressor,
  takerAgent: taker,
  takerOrderId: 100,
  makerAgent: maker,
  makerOrderId: 1,
});

describe('ledger', () => {
  it('a taker buy: the taker gains inventory and pays cash, the maker the opposite', () => {
    const l = new Ledger();
    l.apply(trade('buy', 2, 1, 101, 3));
    expect(l.account(2)).toEqual({ cash: -303, inventory: 3 });
    expect(l.account(1)).toEqual({ cash: 303, inventory: -3 });
  });

  it('a taker sell: the taker loses inventory and receives cash', () => {
    const l = new Ledger();
    l.apply(trade('sell', 2, 1, 99, 4));
    expect(l.account(2)).toEqual({ cash: 396, inventory: -4 });
    expect(l.account(1)).toEqual({ cash: -396, inventory: 4 });
  });

  it('accumulates across trades and nets a self-trade to zero', () => {
    const l = new Ledger();
    l.apply(trade('buy', 2, 1, 100, 5));
    l.apply(trade('sell', 2, 1, 102, 2));
    expect(l.account(2)).toEqual({ cash: -500 + 204, inventory: 3 });
    l.apply(trade('buy', 3, 3, 105, 7));
    expect(l.account(3)).toEqual({ cash: 0, inventory: 0 });
  });

  it('ignores every event but trades, and reports zeros for an agent it has not seen', () => {
    const l = new Ledger();
    l.apply({ kind: 'accepted', orderId: 1, agent: 1, side: 'buy', price: 100, qty: 5 });
    l.apply({ kind: 'cancelled', orderId: 1, agent: 1, remaining: 5 });
    l.apply({ kind: 'rejected', agent: 1, reason: 'invalid qty' });
    l.apply({ kind: 'param', agent: 1, name: 'x', value: 1 });
    l.apply({ kind: 'fundamental', value: 100 });
    expect(l.agents()).toEqual([]);
    expect(l.account(1)).toEqual({ cash: 0, inventory: 0 });
  });

  it('returns copies and lists traded agents ascending', () => {
    const l = new Ledger();
    l.apply(trade('buy', 5, 2, 100, 1));
    l.account(5).cash = 999;
    expect(l.account(5).cash).toBe(-100);
    expect(l.agents()).toEqual([2, 5]);
  });

  it('markToMid values inventory at mid, and PnL sums to zero across agents at any mid', () => {
    expect(markToMid({ cash: -303, inventory: 3 }, 102.5)).toBe(4.5);
    const sim = marketSimulation(3, { marketMaker: true, momentum: true, informed: true });
    sim.runUntil(300);
    const l = new Ledger();
    for (const { event } of sim.log) l.apply(event);
    for (const mid of [9_000, 10_000.5, 11_000]) {
      expect(l.agents().reduce((sum, id) => sum + markToMid(l.account(id), mid), 0)).toBe(0);
    }
  });
});
