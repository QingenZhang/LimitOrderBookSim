// Informed trader. See docs/DESIGN.md, "Agents" (table and phase 4 conventions).
import type { AgentId, Message } from '../engine/types';
import type { Agent, AgentContext, ParamSpec } from './agent';

export type InformedParams = {
  /** Minimum gap between the fundamental and mid, in ticks, that triggers an order. */
  threshold: number;
  /** Lots per market order. */
  orderSize: number;
  /** Wakes per second (exponential gaps). */
  wakeRate: number;
};

export const INFORMED_DEFAULTS: Readonly<InformedParams> = {
  threshold: 2,
  orderSize: 5,
  wakeRate: 1,
};

export const INFORMED_PARAM_SPECS: readonly ParamSpec[] = [
  { name: 'threshold', label: 'threshold (ticks)', min: 0.5, max: 20, step: 0.5 },
  { name: 'orderSize', label: 'order size', min: 1, max: 50, step: 1, integer: true },
  { name: 'wakeRate', label: 'wakes / s', min: 0.1, max: 10, step: 0.1 },
];

/** Sees the hidden fundamental. Buys when it is above mid by the threshold, sells when below. */
export class InformedTrader implements Agent {
  readonly name = 'informed';
  readonly informed = true;
  readonly paramSpecs = INFORMED_PARAM_SPECS;

  constructor(
    readonly id: AgentId,
    readonly params: InformedParams = { ...INFORMED_DEFAULTS },
  ) {}

  onWake(ctx: AgentContext): { messages: Message[]; nextWake: number } {
    const p = this.params;
    const nextWake = ctx.now + ctx.rng.exponential(p.wakeRate);
    const mid = ctx.book.mid();
    if (mid === null || ctx.fundamental === undefined) return { messages: [], nextWake };
    const gap = ctx.fundamental - mid;
    if (Math.abs(gap) < p.threshold) return { messages: [], nextWake };
    return {
      messages: [{ kind: 'market', agent: this.id, side: gap > 0 ? 'buy' : 'sell', qty: p.orderSize }],
      nextWake,
    };
  }

  onFill(): void {}
}
