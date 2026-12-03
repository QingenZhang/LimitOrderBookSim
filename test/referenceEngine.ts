// A deliberately naive engine: one unsorted array, linear scans everywhere.
// It exists only to cross-check src/engine in property tests. Keep it obviously correct, not fast.
import type {
  EngineEvent,
  LevelSnapshot,
  MatchingEngine,
  Message,
  OrderId,
  PriceLevel,
  RestingOrder,
  Side,
} from '../src/engine/types';
import { RejectReason } from '../src/engine/types';

const isPositiveInt = (n: number) => Number.isSafeInteger(n) && n > 0;

export class ReferenceEngine implements MatchingEngine {
  private orders: RestingOrder[] = [];
  private nextId = 1;

  submit(m: Message): EngineEvent[] {
    if (m.kind === 'cancel') return this.cancel(m.agent, m.orderId);
    if (!isPositiveInt(m.qty)) return [{ kind: 'rejected', agent: m.agent, reason: RejectReason.InvalidQty }];
    if (m.kind === 'limit' && !isPositiveInt(m.price)) {
      return [{ kind: 'rejected', agent: m.agent, reason: RejectReason.InvalidPrice }];
    }

    const id = this.nextId++;
    const events: EngineEvent[] = [];
    const limitPrice = m.kind === 'limit' ? m.price : null;
    if (limitPrice !== null) {
      events.push({ kind: 'accepted', orderId: id, agent: m.agent, side: m.side, price: limitPrice, qty: m.qty });
    }

    let remaining = m.qty;
    while (remaining > 0) {
      const maker = this.bestOpposite(m.side, limitPrice);
      if (!maker) break;
      const qty = Math.min(remaining, maker.remaining);
      remaining -= qty;
      maker.remaining -= qty;
      events.push({
        kind: 'trade',
        price: maker.price,
        qty,
        aggressor: m.side,
        takerAgent: m.agent,
        takerOrderId: id,
        makerAgent: maker.agent,
        makerOrderId: maker.id,
      });
      if (maker.remaining === 0) this.orders = this.orders.filter((o) => o !== maker);
    }

    if (remaining > 0) {
      if (limitPrice !== null) {
        this.orders.push({ id, agent: m.agent, side: m.side, price: limitPrice, remaining, seq: id });
      } else {
        events.push({ kind: 'cancelled', orderId: id, agent: m.agent, remaining });
      }
    }
    return events;
  }

  /** The best opposite-side order that the taker can trade with, or undefined. */
  private bestOpposite(takerSide: Side, limitPrice: number | null): RestingOrder | undefined {
    let best: RestingOrder | undefined;
    for (const o of this.orders) {
      if (o.side === takerSide) continue;
      if (limitPrice !== null && (takerSide === 'buy' ? o.price > limitPrice : o.price < limitPrice)) continue;
      if (!best) {
        best = o;
        continue;
      }
      const better = takerSide === 'buy' ? o.price < best.price : o.price > best.price;
      if (better || (o.price === best.price && o.seq < best.seq)) best = o;
    }
    return best;
  }

  private cancel(agent: number, orderId: OrderId): EngineEvent[] {
    const order = this.orders.find((o) => o.id === orderId);
    if (!order) return [{ kind: 'rejected', agent, reason: RejectReason.UnknownOrder }];
    if (order.agent !== agent) return [{ kind: 'rejected', agent, reason: RejectReason.NotOwner }];
    this.orders = this.orders.filter((o) => o !== order);
    return [{ kind: 'cancelled', orderId, agent, remaining: order.remaining }];
  }

  bestBid(): number | null {
    const bids = this.orders.filter((o) => o.side === 'buy').map((o) => o.price);
    return bids.length ? Math.max(...bids) : null;
  }

  bestAsk(): number | null {
    const asks = this.orders.filter((o) => o.side === 'sell').map((o) => o.price);
    return asks.length ? Math.min(...asks) : null;
  }

  mid(): number | null {
    const bid = this.bestBid();
    const ask = this.bestAsk();
    return bid === null || ask === null ? null : (bid + ask) / 2;
  }

  levels(side: Side): LevelSnapshot[] {
    const prices = [...new Set(this.orders.filter((o) => o.side === side).map((o) => o.price))];
    prices.sort((a, b) => (side === 'buy' ? b - a : a - b));
    return prices.map((price) => ({
      price,
      orders: this.orders
        .filter((o) => o.side === side && o.price === price)
        .sort((a, b) => a.seq - b.seq)
        .map((o) => ({ ...o })),
    }));
  }

  depth(side: Side, levels: number): PriceLevel[] {
    return this.levels(side)
      .slice(0, Math.max(0, levels))
      .map((l) => ({ price: l.price, qty: l.orders.reduce((a, o) => a + o.remaining, 0) }));
  }

  getOrder(id: OrderId): RestingOrder | undefined {
    const o = this.orders.find((x) => x.id === id);
    return o ? { ...o } : undefined;
  }
}
