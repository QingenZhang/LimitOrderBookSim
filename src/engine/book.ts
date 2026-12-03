// Order book storage. See docs/DESIGN.md, "Data model": each side keeps a map from price to a
// FIFO queue of resting orders plus a sorted list of live prices, and a separate map from
// order id to order gives O(1) cancel lookup. No matching logic lives here.
import type { LevelSnapshot, OrderId, PriceLevel, RestingOrder, Side } from './types';

/** One side of the book. Prices are kept ascending; "best" is the end nearest the spread. */
export class BookSide {
  private readonly queues = new Map<number, RestingOrder[]>();
  private readonly prices: number[] = []; // ascending, no duplicates, every price has a non-empty queue

  constructor(readonly side: Side) {}

  get isEmpty(): boolean {
    return this.prices.length === 0;
  }

  bestPrice(): number | null {
    if (this.prices.length === 0) return null;
    return (this.side === 'buy' ? this.prices[this.prices.length - 1] : this.prices[0]) ?? null;
  }

  /** The order at the front of the best level, or undefined if the side is empty. */
  bestOrder(): RestingOrder | undefined {
    const price = this.bestPrice();
    return price === null ? undefined : this.queues.get(price)?.[0];
  }

  /** Append an order to the back of its price level. */
  add(order: RestingOrder): void {
    let queue = this.queues.get(order.price);
    if (!queue) {
      queue = [];
      this.queues.set(order.price, queue);
      this.prices.splice(lowerBound(this.prices, order.price), 0, order.price);
    }
    queue.push(order);
  }

  /** Remove an order from its level, dropping the level if it becomes empty. */
  remove(order: RestingOrder): void {
    const queue = this.queues.get(order.price);
    if (!queue) return;
    const i = queue.indexOf(order);
    if (i === -1) return;
    queue.splice(i, 1);
    if (queue.length === 0) {
      this.queues.delete(order.price);
      this.prices.splice(lowerBound(this.prices, order.price), 1);
    }
  }

  /** Prices best first. */
  private pricesBestFirst(): number[] {
    return this.side === 'buy' ? [...this.prices].reverse() : [...this.prices];
  }

  depth(levels: number): PriceLevel[] {
    return this.pricesBestFirst()
      .slice(0, Math.max(0, levels))
      .map((price) => ({ price, qty: sum(this.queues.get(price) ?? []) }));
  }

  levels(): LevelSnapshot[] {
    return this.pricesBestFirst().map((price) => ({
      price,
      orders: (this.queues.get(price) ?? []).map((o) => ({ ...o })),
    }));
  }
}

export class Book {
  readonly bids = new BookSide('buy');
  readonly asks = new BookSide('sell');
  private readonly byId = new Map<OrderId, RestingOrder>();

  side(side: Side): BookSide {
    return side === 'buy' ? this.bids : this.asks;
  }

  get(id: OrderId): RestingOrder | undefined {
    return this.byId.get(id);
  }

  add(order: RestingOrder): void {
    this.side(order.side).add(order);
    this.byId.set(order.id, order);
  }

  remove(order: RestingOrder): void {
    this.side(order.side).remove(order);
    this.byId.delete(order.id);
  }
}

function sum(orders: readonly RestingOrder[]): number {
  let total = 0;
  for (const o of orders) total += o.remaining;
  return total;
}

/** First index i with sorted[i] >= value. */
function lowerBound(sorted: readonly number[], value: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((sorted[mid] as number) < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
