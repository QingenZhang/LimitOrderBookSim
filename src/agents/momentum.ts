// Momentum trader. See docs/DESIGN.md, "Agents" (table and phase 4 conventions).
import type { AgentId, Message } from '../engine/types';
import type { Agent, AgentContext, ParamSpec } from './agent';

export type MomentumParams = {
  /** Number of recent trades the return is measured over (at most 100, the length of recentTrades). */
  lookback: number;
  /** Minimum absolute return, in ticks, that triggers an order. */
  threshold: number;
  /** Lots per market order. */
  orderSize: number;
  /** Seconds between wakes. */
  wakeInterval: number;
};

export const MOMENTUM_DEFAULTS: Readonly<MomentumParams> = {
  lookback: 20,
  threshold: 3,
  orderSize: 5,
  wakeInterval: 1,
};

export const MOMENTUM_PARAM_SPECS: readonly ParamSpec[] = [
  { name: 'lookback', label: 'lookback (trades)', min: 2, max: 100, step: 1, integer: true },
  { name: 'threshold', label: 'threshold (ticks)', min: 1, max: 20, step: 1 },
  { name: 'orderSize', label: 'order size', min: 1, max: 50, step: 1, integer: true },
  { name: 'wakeInterval', label: 'wake interval (s)', min: 0.1, max: 10, step: 0.1 },
];

/**
 * Each wake: the return is the tick change from the oldest to the newest of the last `lookback`
 * trades. At or beyond the threshold it sends a market order in the direction of the move.
 */
export class MomentumTrader implements Agent {
  readonly name = 'momentum';
  readonly paramSpecs = MOMENTUM_PARAM_SPECS;

  constructor(
    readonly id: AgentId,
    readonly params: MomentumParams = { ...MOMENTUM_DEFAULTS },
  ) {}

  onWake(ctx: AgentContext): { messages: Message[]; nextWake: number } {
    const p = this.params;
    const nextWake = ctx.now + p.wakeInterval;
    const trades = ctx.recentTrades;
    const n = Math.min(p.lookback, trades.length);
    if (n < 2) return { messages: [], nextWake };
    const ret = trades[trades.length - 1]!.price - trades[trades.length - n]!.price;
    if (Math.abs(ret) < p.threshold) return { messages: [], nextWake };
    return {
      messages: [{ kind: 'market', agent: this.id, side: ret > 0 ? 'buy' : 'sell', qty: p.orderSize }],
      nextWake,
    };
  }

  onFill(): void {}
}
