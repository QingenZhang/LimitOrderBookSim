// Market maker. See docs/DESIGN.md, "Agents" (table and phase 4 conventions).
import type { AgentId, BookView, Message, RestingOrder, Side } from '../engine/types';
import type { Agent, AgentContext, Fill, ParamSpec } from './agent';

export type MarketMakerParams = {
  /** Distance from the reference price to each quote, in ticks (before rounding outward). */
  halfSpread: number;
  /** Lots per quote. */
  quoteSize: number;
  /** Ticks both quotes shift down per lot of long inventory (up per lot short). */
  skew: number;
  /** At this absolute inventory it quotes only the side that reduces it. */
  inventoryLimit: number;
  /** Seconds between requotes. */
  requoteInterval: number;
  /** 1 to quote, 0 to withdraw: it still wakes and cancels its quotes but sends none. */
  active: number;
};

export const MARKET_MAKER_DEFAULTS: Readonly<MarketMakerParams> = {
  halfSpread: 1,
  quoteSize: 5,
  skew: 0.05,
  inventoryLimit: 50,
  requoteInterval: 0.5,
  active: 1,
};

export const MARKET_MAKER_PARAM_SPECS: readonly ParamSpec[] = [
  { name: 'halfSpread', label: 'half-spread (ticks)', min: 0.5, max: 10, step: 0.5 },
  { name: 'quoteSize', label: 'quote size', min: 1, max: 50, step: 1, integer: true },
  { name: 'skew', label: 'skew (ticks / lot)', min: 0, max: 0.5, step: 0.01 },
  { name: 'inventoryLimit', label: 'inventory limit', min: 1, max: 500, step: 1, integer: true },
  { name: 'requoteInterval', label: 'requote interval (s)', min: 0.1, max: 5, step: 0.1 },
  { name: 'active', label: 'active (0 withdraws)', min: 0, max: 1, step: 1, integer: true },
];

/** Absorbs float noise such as 0.05 * 20 = 1.0000000000000002 before rounding to a tick. */
const EPS = 1e-9;

/**
 * Each wake: cancel every resting quote, then quote a bid and an ask around the mid of the book
 * without its own orders, both shifted against inventory, never crossing that book.
 */
export class MarketMaker implements Agent {
  readonly name = 'market maker';
  readonly paramSpecs = MARKET_MAKER_PARAM_SPECS;
  private inv = 0;

  constructor(
    readonly id: AgentId,
    readonly params: MarketMakerParams = { ...MARKET_MAKER_DEFAULTS },
  ) {}

  /** Inventory in lots, from its own fills. */
  get inventory(): number {
    return this.inv;
  }

  onWake(ctx: AgentContext): { messages: Message[]; nextWake: number } {
    const p = this.params;
    const nextWake = ctx.now + p.requoteInterval;
    const messages: Message[] = ctx.openOrders.map((o) => ({ kind: 'cancel', agent: this.id, orderId: o.id }));
    if (p.active === 0) return { messages, nextWake };

    const bid = bestExcluding(ctx.book, 'buy', ctx.openOrders);
    const ask = bestExcluding(ctx.book, 'sell', ctx.openOrders);
    const ref = bid !== null && ask !== null ? (bid + ask) / 2 : (ctx.recentTrades.at(-1)?.price ?? null);
    if (ref === null) return { messages, nextWake };

    const shift = p.skew * this.inv;
    let quoteBid = Math.floor(ref - p.halfSpread - shift + EPS);
    let quoteAsk = Math.ceil(ref + p.halfSpread - shift - EPS);
    if (ask !== null) quoteBid = Math.min(quoteBid, ask - 1);
    if (bid !== null) quoteAsk = Math.max(quoteAsk, bid + 1);

    if (this.inv < p.inventoryLimit && quoteBid >= 1) {
      messages.push({ kind: 'limit', agent: this.id, side: 'buy', price: quoteBid, qty: p.quoteSize });
    }
    if (this.inv > -p.inventoryLimit) {
      messages.push({ kind: 'limit', agent: this.id, side: 'sell', price: quoteAsk, qty: p.quoteSize });
    }
    return { messages, nextWake };
  }

  onFill(fill: Fill): void {
    this.inv += fill.side === 'buy' ? fill.qty : -fill.qty;
  }
}

/** The best price on one side once the given orders are taken out, or null if nothing else rests there. */
export function bestExcluding(book: BookView, side: Side, own: ReadonlyArray<RestingOrder>): number | null {
  const mine = new Map<number, number>();
  for (const o of own) if (o.side === side) mine.set(o.price, (mine.get(o.price) ?? 0) + o.remaining);
  // At most own.length levels can be made up of own orders only.
  for (const level of book.depth(side, own.length + 1)) {
    if (level.qty > (mine.get(level.price) ?? 0)) return level.price;
  }
  return null;
}
