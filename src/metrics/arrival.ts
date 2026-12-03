// Shared bookkeeping for phase 5 collectors: which taker order each entry belongs to, its arrival
// mid, the mark, and measurements waiting on a horizon. See docs/DESIGN.md, "Metrics and
// experiments" (phase 5 conventions).
import type { AgentId, OrderId, Side } from '../engine/types';
import type { LogBook } from '../sim/logBook';
import type { LogEntry } from '../sim/simulation';

export interface TakerOrder {
  orderId: OrderId;
  agent: AgentId;
  side: Side;
  kind: 'limit' | 'market';
  /** Mid of the display book just before the order's first entry, or null if it was one-sided. */
  arrivalMid: number | null;
  filled: number;
  /** Quantity cancelled unfilled (a market remainder). */
  cancelled: number;
  /** Time of its last fill, or null if it has not traded. */
  lastFillTime: number | null;
}

/**
 * Follows the log entry by entry. Call `onEntry` once per entry with the display book after it;
 * it returns the order that the entry ended, if any. `current` is then the order this entry
 * belongs to.
 */
export class TakerTracker {
  current: TakerOrder | null = null;
  private mid: number | null = null;
  private lastDefinedMid: number | null = null;

  /** The last defined mid as of the entries seen so far, or null before any. */
  get mark(): number | null {
    return this.lastDefinedMid;
  }

  onEntry({ time, event: e }: LogEntry, view: LogBook): TakerOrder | null {
    const cur = this.current;
    const continues =
      cur !== null &&
      ((e.kind === 'trade' && e.takerOrderId === cur.orderId) || (e.kind === 'cancelled' && e.orderId === cur.orderId));
    let finished: TakerOrder | null = null;
    if (cur && !continues) {
      finished = cur;
      this.current = null;
    }

    if (e.kind === 'accepted') {
      this.current = this.start(e.orderId, e.agent, e.side, 'limit');
    } else if (e.kind === 'trade') {
      // A trade that does not continue an order is the first fill of a market order.
      const order = (this.current ??= this.start(e.takerOrderId, e.takerAgent, e.aggressor, 'market'));
      order.filled += e.qty;
      order.lastFillTime = time;
    } else if (e.kind === 'cancelled' && continues) {
      this.current!.cancelled += e.remaining;
    }

    this.mid = view.mid();
    if (this.mid !== null) this.lastDefinedMid = this.mid;
    return finished;
  }

  private start(orderId: OrderId, agent: AgentId, side: Side, kind: 'limit' | 'market'): TakerOrder {
    return { orderId, agent, side, kind, arrivalMid: this.mid, filled: 0, cancelled: 0, lastFillTime: null };
  }
}

/**
 * Items waiting for the mark at a target time. Targets must be pushed in non-decreasing order.
 * Call `resolve(time, mark)` before an entry at `time`, with the mark before that entry: every
 * item whose target is earlier than `time` sees the state after all entries up to its target.
 */
export class HorizonQueue<T> {
  private readonly items: Array<{ target: number; item: T }> = [];
  private head = 0;

  push(target: number, item: T): void {
    this.items.push({ target, item });
  }

  resolve(time: number, mark: number | null, done: (item: T, mark: number | null) => void): void {
    while (this.head < this.items.length && this.items[this.head]!.target < time) {
      done(this.items[this.head++]!.item, mark);
    }
    if (this.head > 1024 && this.head * 2 > this.items.length) {
      this.items.splice(0, this.head);
      this.head = 0;
    }
  }

  /** Items not yet resolved, oldest first. */
  pending(): T[] {
    return this.items.slice(this.head).map((x) => x.item);
  }
}
