// A book rebuilt from the event log, one entry at a time. See docs/DESIGN.md, "Visualisation"
// (phase 3 conventions). The engine fills a whole message in one call, so the UI steps through
// this view instead, which lets a market order be watched taking one level fill per step.
import type { AgentId, BookView, OrderId, PriceLevel, Side } from '../engine/types';
import type { LogEntry } from './simulation';

/** The order whose events are being replayed: an accepted limit order or a market order. */
export interface IncomingOrder {
  orderId: OrderId;
  agent: AgentId;
  side: Side;
  kind: 'limit' | 'market';
  /** Limit price, or null for a market order. */
  price: number | null;
  /** Submitted size. Null for a market order until it is done (the log does not carry it). */
  qty: number | null;
  filled: number;
  /** Distinct price levels it has traded at. */
  levels: number;
  /** Quantity cancelled unfilled (market remainder). */
  cancelled: number;
}

export interface ViewAccount {
  cash: number;
  inventory: number;
  /** Valid orders submitted (limit and market). */
  orders: number;
  /** Orders resting in the view. */
  open: number;
}

export interface TapeTrade {
  time: number;
  price: number;
  qty: number;
  aggressor: Side;
  takerAgent: AgentId;
  makerAgent: AgentId;
}

interface ViewOrder {
  agent: AgentId;
  side: Side;
  price: number;
  remaining: number;
}

export class LogBook implements BookView {
  private readonly orders = new Map<OrderId, ViewOrder>();
  private readonly qty: Record<Side, Map<number, number>> = { buy: new Map(), sell: new Map() };
  private readonly accounts = new Map<AgentId, ViewAccount>();
  private readonly touched = new Set<string>();
  private readonly tape: TapeTrade[] = [];
  private pos = 0;
  private time = 0;
  private current: IncomingOrder | null = null;
  private lastPrice: number | null = null;
  private last: IncomingOrder | null = null;
  private fundamentalValue: number | null = null;

  /** `log` is read live: entries appended later become pending. */
  constructor(
    private readonly log: readonly LogEntry[],
    private readonly tapeLimit = 200,
  ) {}

  /** Entries applied so far. */
  get cursor(): number {
    return this.pos;
  }

  /** Entries in the log not yet applied. */
  get pending(): number {
    return this.log.length - this.pos;
  }

  /** Time of the last applied entry. */
  get now(): number {
    return this.time;
  }

  /** The order mid-replay, or null between messages. */
  get incoming(): Readonly<IncomingOrder> | null {
    return this.current;
  }

  /** The most recent limit or market order, finished or not. */
  get lastTaker(): Readonly<IncomingOrder> | null {
    return this.current ?? this.last;
  }

  get recentTrades(): readonly TapeTrade[] {
    return this.tape;
  }

  /** Whether the next pending entry is the first fill of a market order. */
  nextStartsMarket(): boolean {
    const e = this.log[this.pos]?.event;
    return e?.kind === 'trade' && e.takerOrderId !== this.current?.orderId;
  }

  /**
   * Apply up to n pending entries and return them. After each entry the next one is peeked: if
   * it does not belong to the order being replayed, that order is finished (a limit remainder
   * rests). The end of the log also ends it, since the simulation appends a whole wake-up at once.
   */
  advance(n = 1): LogEntry[] {
    const out: LogEntry[] = [];
    while (out.length < n && this.pos < this.log.length) {
      const entry = this.log[this.pos++]!;
      this.apply(entry);
      out.push(entry);
      const next = this.log[this.pos];
      if (!next || !this.continuesCurrent(next)) this.finishIncoming();
    }
    return out;
  }

  /** Levels changed since the last call, as `side:price`, in first-touched order. */
  drainTouched(): string[] {
    const out = [...this.touched];
    this.touched.clear();
    return out;
  }

  account(agent: AgentId): ViewAccount {
    const a = this.accounts.get(agent);
    return a ? { ...a } : { cash: 0, inventory: 0, orders: 0, open: 0 };
  }

  /** Agents seen in the log so far, ascending. */
  agents(): AgentId[] {
    return [...this.accounts.keys()].sort((a, b) => a - b);
  }

  get lastTradePrice(): number | null {
    return this.lastPrice;
  }

  /** The hidden fundamental value as of the cursor, or null if the run has none. */
  get fundamental(): number | null {
    return this.fundamentalValue;
  }

  bestBid(): number | null {
    return best(this.qty.buy, 'buy');
  }

  bestAsk(): number | null {
    return best(this.qty.sell, 'sell');
  }

  /** Same convention as the engine: the average (may be a half tick), null if a side is empty. */
  mid(): number | null {
    const b = this.bestBid();
    const a = this.bestAsk();
    return b === null || a === null ? null : (a + b) / 2;
  }

  depth(side: Side, levels: number): PriceLevel[] {
    const prices = [...this.qty[side].keys()].sort(side === 'buy' ? (a, b) => b - a : (a, b) => a - b);
    return prices.slice(0, levels).map((price) => ({ price, qty: this.qty[side].get(price)! }));
  }

  private apply({ time, event: e }: LogEntry): void {
    this.time = time;
    const current = this.current;

    switch (e.kind) {
      case 'accepted':
        this.acct(e.agent).orders++;
        this.current = {
          orderId: e.orderId,
          agent: e.agent,
          side: e.side,
          kind: 'limit',
          price: e.price,
          qty: e.qty,
          filled: 0,
          levels: 0,
          cancelled: 0,
        };
        break;

      case 'trade': {
        let inc = this.current;
        if (!inc) {
          // No accepted event before it: the first fill of a market order.
          this.acct(e.takerAgent).orders++;
          inc = this.current = {
            orderId: e.takerOrderId,
            agent: e.takerAgent,
            side: e.aggressor,
            kind: 'market',
            price: null,
            qty: null,
            filled: 0,
            levels: 0,
            cancelled: 0,
          };
        }
        if (inc.filled === 0 || this.lastPrice !== e.price) inc.levels++;
        inc.filled += e.qty;
        const makerSide: Side = e.aggressor === 'buy' ? 'sell' : 'buy';
        this.reduce(e.makerOrderId, e.qty);
        this.settle(e.takerAgent, e.aggressor === 'buy' ? e.qty : -e.qty, e.price);
        this.settle(e.makerAgent, makerSide === 'buy' ? e.qty : -e.qty, e.price);
        this.lastPrice = e.price;
        this.tape.push({
          time,
          price: e.price,
          qty: e.qty,
          aggressor: e.aggressor,
          takerAgent: e.takerAgent,
          makerAgent: e.makerAgent,
        });
        if (this.tape.length > this.tapeLimit) this.tape.shift();
        break;
      }

      case 'cancelled':
        if (current && e.orderId === current.orderId) {
          current.cancelled += e.remaining;
          this.finishIncoming(); // a market remainder, or a limit order cancelled before resting
        } else if (this.orders.has(e.orderId)) {
          this.reduce(e.orderId, e.remaining);
        } else {
          // A market order that met an empty side: no fills, cancelled in full. The event does
          // not carry its side, so it is counted but not shown as the last order.
          this.acct(e.agent).orders++;
        }
        break;

      case 'fundamental':
        this.fundamentalValue = e.value;
        break;

      case 'rejected':
      case 'param':
        break;
    }
  }

  /** End the message being replayed: rest a limit remainder, record the order as the last taker. */
  private finishIncoming(): void {
    const inc = this.current;
    if (!inc) return;
    this.current = null;
    if (inc.kind === 'market') inc.qty = inc.filled + inc.cancelled;
    this.last = inc;
    const remaining = (inc.qty ?? 0) - inc.filled - inc.cancelled;
    if (inc.kind === 'limit' && inc.price !== null && remaining > 0) {
      this.orders.set(inc.orderId, { agent: inc.agent, side: inc.side, price: inc.price, remaining });
      this.addQty(inc.side, inc.price, remaining);
      this.acct(inc.agent).open++;
    }
  }

  private continuesCurrent({ event: e }: LogEntry): boolean {
    const id = this.current?.orderId;
    return (e.kind === 'trade' && e.takerOrderId === id) || (e.kind === 'cancelled' && e.orderId === id);
  }

  private reduce(id: OrderId, qty: number): void {
    const o = this.orders.get(id);
    if (!o) return;
    o.remaining -= qty;
    this.addQty(o.side, o.price, -qty);
    if (o.remaining <= 0) {
      this.orders.delete(id);
      this.acct(o.agent).open--;
    }
  }

  private addQty(side: Side, price: number, delta: number): void {
    const levels = this.qty[side];
    const q = (levels.get(price) ?? 0) + delta;
    if (q > 0) levels.set(price, q);
    else levels.delete(price);
    this.touched.add(`${side}:${price}`);
  }

  private settle(agent: AgentId, signedQty: number, price: number): void {
    const a = this.acct(agent);
    a.inventory += signedQty;
    a.cash -= signedQty * price;
  }

  private acct(agent: AgentId): ViewAccount {
    let a = this.accounts.get(agent);
    if (!a) this.accounts.set(agent, (a = { cash: 0, inventory: 0, orders: 0, open: 0 }));
    return a;
  }
}

function best(levels: Map<number, number>, side: Side): number | null {
  let out: number | null = null;
  for (const p of levels.keys()) if (out === null || (side === 'buy' ? p > out : p < out)) out = p;
  return out;
}
