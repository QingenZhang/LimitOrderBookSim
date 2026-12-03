// The matching engine. See docs/DESIGN.md, "Matching engine spec".
// Synchronous and deterministic: no clock, no randomness, no imports outside src/engine.
import { Book } from './book';
import type {
  EngineEvent,
  LevelSnapshot,
  MatchingEngine,
  Message,
  OrderId,
  PriceLevel,
  RestingOrder,
  Side,
} from './types';
import { RejectReason } from './types';

const isPositiveInt = (n: number): boolean => Number.isSafeInteger(n) && n > 0;

export class Engine implements MatchingEngine {
  private readonly book = new Book();
  private nextId: OrderId = 1;

  submit(message: Message): EngineEvent[] {
    switch (message.kind) {
      case 'limit':
        return this.submitLimit(message);
      case 'market':
        return this.submitMarket(message);
      case 'cancel':
        return this.cancel(message.agent, message.orderId);
    }
  }

  private submitLimit(m: Extract<Message, { kind: 'limit' }>): EngineEvent[] {
    if (!isPositiveInt(m.qty)) return [reject(m.agent, RejectReason.InvalidQty)];
    if (!isPositiveInt(m.price)) return [reject(m.agent, RejectReason.InvalidPrice)];

    const id = this.nextId++;
    const events: EngineEvent[] = [
      { kind: 'accepted', orderId: id, agent: m.agent, side: m.side, price: m.price, qty: m.qty },
    ];
    const remaining = this.match(m.agent, id, m.side, m.qty, m.price, events);
    if (remaining > 0) {
      this.book.add({ id, agent: m.agent, side: m.side, price: m.price, remaining, seq: id });
    }
    return events;
  }

  private submitMarket(m: Extract<Message, { kind: 'market' }>): EngineEvent[] {
    if (!isPositiveInt(m.qty)) return [reject(m.agent, RejectReason.InvalidQty)];

    const id = this.nextId++;
    const events: EngineEvent[] = [];
    const remaining = this.match(m.agent, id, m.side, m.qty, null, events);
    if (remaining > 0) events.push({ kind: 'cancelled', orderId: id, agent: m.agent, remaining });
    return events;
  }

  /**
   * Match an incoming order against the opposite side in price-time priority.
   * A null limit means a market order. Appends trade events and returns the unfilled quantity.
   */
  private match(
    agent: number,
    takerOrderId: OrderId,
    side: Side,
    qty: number,
    limit: number | null,
    events: EngineEvent[],
  ): number {
    const opposite = this.book.side(side === 'buy' ? 'sell' : 'buy');
    let remaining = qty;
    while (remaining > 0) {
      const maker = opposite.bestOrder();
      if (!maker) break;
      if (limit !== null && (side === 'buy' ? maker.price > limit : maker.price < limit)) break;

      const fill = Math.min(remaining, maker.remaining);
      remaining -= fill;
      maker.remaining -= fill; // a partial fill leaves the maker at the front of its queue
      events.push({
        kind: 'trade',
        price: maker.price,
        qty: fill,
        aggressor: side,
        takerAgent: agent,
        takerOrderId,
        makerAgent: maker.agent,
        makerOrderId: maker.id,
      });
      if (maker.remaining === 0) this.book.remove(maker);
    }
    return remaining;
  }

  private cancel(agent: number, orderId: OrderId): EngineEvent[] {
    const order = this.book.get(orderId);
    if (!order) return [reject(agent, RejectReason.UnknownOrder)];
    if (order.agent !== agent) return [reject(agent, RejectReason.NotOwner)];
    this.book.remove(order);
    return [{ kind: 'cancelled', orderId, agent, remaining: order.remaining }];
  }

  // BookView

  bestBid(): number | null {
    return this.book.bids.bestPrice();
  }

  bestAsk(): number | null {
    return this.book.asks.bestPrice();
  }

  mid(): number | null {
    const bid = this.bestBid();
    const ask = this.bestAsk();
    return bid === null || ask === null ? null : (bid + ask) / 2;
  }

  depth(side: Side, levels: number): PriceLevel[] {
    return this.book.side(side).depth(levels);
  }

  levels(side: Side): LevelSnapshot[] {
    return this.book.side(side).levels();
  }

  getOrder(id: OrderId): RestingOrder | undefined {
    const o = this.book.get(id);
    return o ? { ...o } : undefined;
  }
}

function reject(agent: number, reason: RejectReason): EngineEvent {
  return { kind: 'rejected', agent, reason };
}
