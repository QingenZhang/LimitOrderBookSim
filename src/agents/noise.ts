// Zero-intelligence noise trader. See docs/DESIGN.md, "Zero-intelligence noise flow".
import type { AgentId, BookView, Message, Side } from '../engine/types';
import type { Rng } from '../sim/rng';
import type { Agent, AgentContext, ParamSpec } from './agent';

export type NoiseParams = {
  /** Limit order arrivals per second. */
  limitRate: number;
  /** Market order arrivals per second. */
  marketRate: number;
  /** Cancel probability per resting order per second (a Poisson rate). */
  cancelRate: number;
  /** Limit prices sit 1..maxOffset ticks behind the opposite best (integer). */
  maxOffset: number;
  /** Order size in lots, uniform in [minQty, maxQty]. */
  minQty: number;
  maxQty: number;
  /** Starting mid in ticks; also the price anchor while the book is empty. */
  initialMid: number;
};

export const NOISE_DEFAULTS: Readonly<NoiseParams> = {
  limitRate: 10,
  marketRate: 1,
  cancelRate: 0.1,
  maxOffset: 20,
  minQty: 1,
  maxQty: 10,
  initialMid: 10_000,
};

/** Live sliders. Sizes and initialMid are fixed for a run. */
export const NOISE_PARAM_SPECS: readonly ParamSpec[] = [
  { name: 'limitRate', label: 'limit orders / s', min: 0, max: 50, step: 0.5 },
  { name: 'marketRate', label: 'market orders / s', min: 0, max: 10, step: 0.1 },
  { name: 'cancelRate', label: 'cancel rate / order / s', min: 0, max: 1, step: 0.01 },
  { name: 'maxOffset', label: 'max offset (ticks)', min: 1, max: 50, step: 1, integer: true },
];

/**
 * One agent that produces the whole noise flow. Each wake is one arrival (limit or market,
 * chosen in proportion to the rates, side 50/50). Before the arrival, each of its resting
 * orders is cancelled with probability 1 - exp(-cancelRate * dt), dt being the time since
 * its last wake.
 */
export class NoiseTrader implements Agent {
  readonly name = 'noise';
  readonly paramSpecs = NOISE_PARAM_SPECS;
  private lastWake: number | null = null;
  private lastTrade: number | null = null;

  constructor(
    readonly id: AgentId,
    readonly params: NoiseParams = { ...NOISE_DEFAULTS },
  ) {}

  onWake(ctx: AgentContext): { messages: Message[]; nextWake: number } {
    const p = this.params;
    const { rng, book } = ctx;
    const messages: Message[] = [];

    const dt = this.lastWake === null ? 0 : ctx.now - this.lastWake;
    this.lastWake = ctx.now;
    const lastTrade = ctx.recentTrades.at(-1);
    if (lastTrade) this.lastTrade = lastTrade.price;

    if (dt > 0 && p.cancelRate > 0) {
      const pCancel = 1 - Math.exp(-p.cancelRate * dt);
      for (const o of ctx.openOrders) {
        if (rng.next() < pCancel) messages.push({ kind: 'cancel', agent: this.id, orderId: o.id });
      }
    }

    const totalRate = p.limitRate + p.marketRate;
    if (totalRate <= 0) return { messages, nextWake: Infinity };

    const isMarket = rng.next() * totalRate < p.marketRate;
    const side: Side = rng.next() < 0.5 ? 'buy' : 'sell';
    const qty = rng.int(p.minQty, p.maxQty);
    if (isMarket) {
      messages.push({ kind: 'market', agent: this.id, side, qty });
    } else {
      const k = rng.int(1, p.maxOffset);
      const ref = this.oppositeReference(book, side);
      const price = Math.max(1, side === 'buy' ? ref - k : ref + k);
      messages.push({ kind: 'limit', agent: this.id, side, price, qty });
    }

    return { messages, nextWake: ctx.now + rng.exponential(totalRate) };
  }

  onFill(): void {}

  /**
   * The opposite best. If that side is empty, one tick beyond our own best, so the new order
   * joins or sits behind it. If both are empty, the last trade price, else initialMid.
   */
  private oppositeReference(book: BookView, side: Side): number {
    const opposite = side === 'buy' ? book.bestAsk() : book.bestBid();
    if (opposite !== null) return opposite;
    const own = side === 'buy' ? book.bestBid() : book.bestAsk();
    if (own !== null) return side === 'buy' ? own + 1 : own - 1;
    return this.lastTrade ?? this.params.initialMid;
  }
}

/**
 * The seed ladder: one order per tick from 1 to maxOffset ticks either side of initialMid,
 * sizes uniform in [minQty, maxQty], owned by the noise agent so it decays by cancellation
 * like any other noise order.
 */
export function noiseLadder(agent: AgentId, params: NoiseParams, rng: Rng): Message[] {
  const out: Message[] = [];
  for (let k = 1; k <= params.maxOffset; k++) {
    for (const side of ['buy', 'sell'] as const) {
      const price = side === 'buy' ? params.initialMid - k : params.initialMid + k;
      if (price <= 0) continue;
      out.push({ kind: 'limit', agent, side, price, qty: rng.int(params.minQty, params.maxQty) });
    }
  }
  return out;
}
