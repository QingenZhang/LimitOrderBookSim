// Unit tests: one per rule and edge case in docs/DESIGN.md, "Matching engine spec".
// Every test runs against both the real engine and the naive reference engine.
import { describe, expect, it } from 'vitest';
import { Engine } from '../src/engine/engine';
import type { EngineEvent, MatchingEngine, Message, Side } from '../src/engine/types';
import { RejectReason } from '../src/engine/types';
import { ReferenceEngine } from './referenceEngine';

const engines: Array<[string, () => MatchingEngine]> = [
  ['Engine', () => new Engine()],
  ['ReferenceEngine', () => new ReferenceEngine()],
];

const limit = (agent: number, side: Side, price: number, qty: number): Message => ({
  kind: 'limit',
  agent,
  side,
  price,
  qty,
});
const market = (agent: number, side: Side, qty: number): Message => ({ kind: 'market', agent, side, qty });
const cancel = (agent: number, orderId: number): Message => ({ kind: 'cancel', agent, orderId });

const trades = (events: EngineEvent[]) => events.filter((e) => e.kind === 'trade');

describe.each(engines)('%s', (_name, make) => {
  describe('limit orders', () => {
    it('rests a non-crossing limit order and emits accepted with a new id', () => {
      const e = make();
      const ev = e.submit(limit(1, 'buy', 100, 5));
      expect(ev).toEqual([{ kind: 'accepted', orderId: 1, agent: 1, side: 'buy', price: 100, qty: 5 }]);
      expect(e.bestBid()).toBe(100);
      expect(e.bestAsk()).toBeNull();
      expect(e.getOrder(1)).toEqual({ id: 1, agent: 1, side: 'buy', price: 100, remaining: 5, seq: 1 });
    });

    it('assigns monotonically increasing order ids', () => {
      const e = make();
      e.submit(limit(1, 'buy', 99, 1));
      e.submit(limit(1, 'sell', 101, 1));
      const ev = e.submit(limit(2, 'buy', 98, 1));
      expect(ev[0]).toMatchObject({ kind: 'accepted', orderId: 3 });
    });

    it('a crossing limit order matches until filled and does not rest', () => {
      const e = make();
      e.submit(limit(1, 'sell', 101, 5)); // id 1
      const ev = e.submit(limit(2, 'buy', 102, 3)); // id 2
      expect(ev).toEqual([
        { kind: 'accepted', orderId: 2, agent: 2, side: 'buy', price: 102, qty: 3 },
        {
          kind: 'trade',
          price: 101,
          qty: 3,
          aggressor: 'buy',
          takerAgent: 2,
          takerOrderId: 2,
          makerAgent: 1,
          makerOrderId: 1,
        },
      ]);
      expect(e.getOrder(2)).toBeUndefined();
      expect(e.getOrder(1)?.remaining).toBe(2);
      expect(e.bestBid()).toBeNull();
    });

    it('a crossing limit order stops when it no longer crosses and rests the remainder at its limit', () => {
      const e = make();
      e.submit(limit(1, 'sell', 101, 2)); // id 1
      e.submit(limit(1, 'sell', 102, 2)); // id 2
      e.submit(limit(1, 'sell', 104, 2)); // id 3
      const ev = e.submit(limit(2, 'buy', 103, 10)); // id 4
      expect(trades(ev).map((t) => [t.price, t.qty])).toEqual([
        [101, 2],
        [102, 2],
      ]);
      expect(e.getOrder(4)).toMatchObject({ price: 103, remaining: 6 });
      expect(e.bestBid()).toBe(103);
      expect(e.bestAsk()).toBe(104);
    });

    it('a sell limit order crossing the bids matches from the highest bid down', () => {
      const e = make();
      e.submit(limit(1, 'buy', 99, 1)); // id 1
      e.submit(limit(1, 'buy', 100, 1)); // id 2
      const ev = e.submit(limit(2, 'sell', 98, 3)); // id 3
      expect(trades(ev).map((t) => [t.price, t.makerOrderId, t.aggressor])).toEqual([
        [100, 2, 'sell'],
        [99, 1, 'sell'],
      ]);
      expect(e.getOrder(3)).toMatchObject({ side: 'sell', price: 98, remaining: 1 });
    });

    it('an order at the opposite best price crosses (the book is never locked)', () => {
      const e = make();
      e.submit(limit(1, 'sell', 101, 1));
      const ev = e.submit(limit(2, 'buy', 101, 1));
      expect(trades(ev)).toHaveLength(1);
      expect(e.bestBid()).toBeNull();
      expect(e.bestAsk()).toBeNull();
    });
  });

  describe('price-time priority', () => {
    it('matches the best price first', () => {
      const e = make();
      e.submit(limit(1, 'sell', 103, 1)); // id 1
      e.submit(limit(1, 'sell', 101, 1)); // id 2
      e.submit(limit(1, 'sell', 102, 1)); // id 3
      const ev = e.submit(market(2, 'buy', 3));
      expect(trades(ev).map((t) => t.makerOrderId)).toEqual([2, 3, 1]);
    });

    it('matches the earliest order first within a level', () => {
      const e = make();
      e.submit(limit(1, 'buy', 100, 1)); // id 1
      e.submit(limit(2, 'buy', 100, 1)); // id 2
      e.submit(limit(3, 'buy', 100, 1)); // id 3
      const ev = e.submit(market(4, 'sell', 2));
      expect(trades(ev).map((t) => t.makerOrderId)).toEqual([1, 2]);
      expect(e.levels('buy')).toEqual([
        { price: 100, orders: [{ id: 3, agent: 3, side: 'buy', price: 100, remaining: 1, seq: 3 }] },
      ]);
    });

    it('partial fills keep the resting order at the front of its level', () => {
      const e = make();
      e.submit(limit(1, 'sell', 101, 5)); // id 1
      e.submit(limit(2, 'sell', 101, 5)); // id 2
      e.submit(market(3, 'buy', 2)); // partially fills id 1
      const ev = e.submit(market(3, 'buy', 4));
      expect(trades(ev).map((t) => [t.makerOrderId, t.qty])).toEqual([
        [1, 3],
        [2, 1],
      ]);
    });
  });

  describe('market orders', () => {
    it('match until filled, emit no accepted event, and never rest', () => {
      const e = make();
      e.submit(limit(1, 'sell', 101, 5)); // id 1
      const ev = e.submit(market(2, 'buy', 3)); // id 2
      expect(ev).toEqual([
        {
          kind: 'trade',
          price: 101,
          qty: 3,
          aggressor: 'buy',
          takerAgent: 2,
          takerOrderId: 2,
          makerAgent: 1,
          makerOrderId: 1,
        },
      ]);
      expect(e.getOrder(2)).toBeUndefined();
      expect(e.bestBid()).toBeNull();
    });

    it('walk the book through several levels', () => {
      const e = make();
      e.submit(limit(1, 'sell', 101, 1));
      e.submit(limit(1, 'sell', 102, 2));
      e.submit(limit(1, 'sell', 105, 3));
      const ev = e.submit(market(2, 'buy', 6));
      expect(trades(ev).map((t) => [t.price, t.qty])).toEqual([
        [101, 1],
        [102, 2],
        [105, 3],
      ]);
      expect(e.bestAsk()).toBeNull();
    });

    it('cancel any unfilled remainder when the opposite side runs out', () => {
      const e = make();
      e.submit(limit(1, 'buy', 100, 2)); // id 1
      const ev = e.submit(market(2, 'sell', 5)); // id 2
      expect(ev).toEqual([
        {
          kind: 'trade',
          price: 100,
          qty: 2,
          aggressor: 'sell',
          takerAgent: 2,
          takerOrderId: 2,
          makerAgent: 1,
          makerOrderId: 1,
        },
        { kind: 'cancelled', orderId: 2, agent: 2, remaining: 3 },
      ]);
      expect(e.bestAsk()).toBeNull();
      expect(e.bestBid()).toBeNull();
    });

    it('against an empty side emit one cancelled event for the full quantity', () => {
      const e = make();
      e.submit(limit(1, 'buy', 100, 2)); // id 1, same side as the market order
      const ev = e.submit(market(2, 'buy', 7)); // id 2
      expect(ev).toEqual([{ kind: 'cancelled', orderId: 2, agent: 2, remaining: 7 }]);
      expect(e.levels('buy')).toHaveLength(1);
    });
  });

  describe('trade price', () => {
    it('trades execute at the resting order price, not the aggressor limit', () => {
      const e = make();
      e.submit(limit(1, 'buy', 100, 1));
      const ev = e.submit(limit(2, 'sell', 90, 1));
      expect(trades(ev)[0]).toMatchObject({ price: 100 });
    });
  });

  describe('cancel', () => {
    it('removes the remaining quantity of an own resting order', () => {
      const e = make();
      e.submit(limit(1, 'sell', 101, 5)); // id 1
      e.submit(market(2, 'buy', 2));
      const ev = e.submit(cancel(1, 1));
      expect(ev).toEqual([{ kind: 'cancelled', orderId: 1, agent: 1, remaining: 3 }]);
      expect(e.getOrder(1)).toBeUndefined();
      expect(e.bestAsk()).toBeNull();
      expect(e.levels('sell')).toEqual([]);
    });

    it('removes only the cancelled order from a shared level', () => {
      const e = make();
      e.submit(limit(1, 'buy', 100, 1)); // id 1
      e.submit(limit(2, 'buy', 100, 2)); // id 2
      e.submit(limit(3, 'buy', 100, 3)); // id 3
      e.submit(cancel(2, 2));
      expect(e.levels('buy')[0]?.orders.map((o) => o.id)).toEqual([1, 3]);
      expect(e.depth('buy', 5)).toEqual([{ price: 100, qty: 4 }]);
    });

    it('rejects cancelling another agent’s order and leaves it resting', () => {
      const e = make();
      e.submit(limit(1, 'buy', 100, 1)); // id 1
      const ev = e.submit(cancel(2, 1));
      expect(ev).toEqual([{ kind: 'rejected', agent: 2, reason: RejectReason.NotOwner }]);
      expect(e.getOrder(1)).toBeDefined();
    });

    it('rejects cancelling an unknown order', () => {
      const e = make();
      expect(e.submit(cancel(1, 42))).toEqual([{ kind: 'rejected', agent: 1, reason: RejectReason.UnknownOrder }]);
    });

    it('rejects cancelling an already filled order', () => {
      const e = make();
      e.submit(limit(1, 'sell', 101, 1)); // id 1
      e.submit(market(2, 'buy', 1));
      expect(e.submit(cancel(1, 1))).toEqual([{ kind: 'rejected', agent: 1, reason: RejectReason.UnknownOrder }]);
    });

    it('rejects cancelling an already cancelled order', () => {
      const e = make();
      e.submit(limit(1, 'sell', 101, 1)); // id 1
      e.submit(cancel(1, 1));
      expect(e.submit(cancel(1, 1))).toEqual([{ kind: 'rejected', agent: 1, reason: RejectReason.UnknownOrder }]);
    });

    it('rejects cancelling a market order id', () => {
      const e = make();
      e.submit(market(1, 'buy', 1)); // id 1, cancelled at once
      expect(e.submit(cancel(1, 1))).toEqual([{ kind: 'rejected', agent: 1, reason: RejectReason.UnknownOrder }]);
    });
  });

  describe('validation', () => {
    const badQty = [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY];
    const badPrice = [0, -5, 100.5, Number.NaN, Number.POSITIVE_INFINITY];

    it.each(badQty)('rejects a limit order with qty %s', (qty) => {
      const e = make();
      expect(e.submit(limit(1, 'buy', 100, qty))).toEqual([
        { kind: 'rejected', agent: 1, reason: RejectReason.InvalidQty },
      ]);
      expect(e.bestBid()).toBeNull();
    });

    it.each(badQty)('rejects a market order with qty %s', (qty) => {
      const e = make();
      e.submit(limit(1, 'sell', 101, 5));
      expect(e.submit(market(2, 'buy', qty))).toEqual([
        { kind: 'rejected', agent: 2, reason: RejectReason.InvalidQty },
      ]);
      expect(e.getOrder(1)?.remaining).toBe(5);
    });

    it.each(badPrice)('rejects a limit order with price %s', (price) => {
      const e = make();
      expect(e.submit(limit(1, 'sell', price, 1))).toEqual([
        { kind: 'rejected', agent: 1, reason: RejectReason.InvalidPrice },
      ]);
      expect(e.bestAsk()).toBeNull();
    });

    it('checks qty before price when both are invalid', () => {
      const e = make();
      expect(e.submit(limit(1, 'buy', 0, 0))).toEqual([
        { kind: 'rejected', agent: 1, reason: RejectReason.InvalidQty },
      ]);
    });

    it('rejected messages do not consume an order id', () => {
      const e = make();
      e.submit(limit(1, 'buy', 100, 0));
      e.submit(market(1, 'buy', -1));
      e.submit(cancel(1, 99));
      expect(e.submit(limit(1, 'buy', 100, 1))[0]).toMatchObject({ kind: 'accepted', orderId: 1 });
    });
  });

  describe('self-trade (allowed in v1)', () => {
    it('lets an agent trade against its own resting order', () => {
      const e = make();
      e.submit(limit(1, 'sell', 101, 1));
      const ev = e.submit(market(1, 'buy', 1));
      expect(trades(ev)[0]).toMatchObject({ takerAgent: 1, makerAgent: 1 });
    });
  });

  describe('book view', () => {
    it('reports best prices, mid and aggregated depth, best first', () => {
      const e = make();
      expect(e.mid()).toBeNull();
      e.submit(limit(1, 'buy', 98, 1));
      e.submit(limit(1, 'buy', 100, 2));
      e.submit(limit(2, 'buy', 100, 3));
      e.submit(limit(1, 'buy', 99, 4));
      expect(e.mid()).toBeNull();
      e.submit(limit(1, 'sell', 103, 1));
      e.submit(limit(1, 'sell', 105, 2));
      expect(e.bestBid()).toBe(100);
      expect(e.bestAsk()).toBe(103);
      expect(e.mid()).toBe(101.5);
      expect(e.depth('buy', 2)).toEqual([
        { price: 100, qty: 5 },
        { price: 99, qty: 4 },
      ]);
      expect(e.depth('sell', 10)).toEqual([
        { price: 103, qty: 1 },
        { price: 105, qty: 2 },
      ]);
      expect(e.depth('sell', 0)).toEqual([]);
    });

    it('returns copies, so callers cannot mutate the book', () => {
      const e = make();
      e.submit(limit(1, 'buy', 100, 5)); // id 1
      const snap = e.levels('buy');
      snap[0]!.orders[0]!.remaining = 999;
      const order = e.getOrder(1)!;
      order.remaining = 999;
      expect(e.getOrder(1)?.remaining).toBe(5);
      expect(e.depth('buy', 1)).toEqual([{ price: 100, qty: 5 }]);
    });
  });
});
