// Depth: resting quantity within k ticks of mid, per side, time-weighted. See docs/DESIGN.md,
// "Metrics and experiments" (phase 5 conventions).
import type { LogBook } from '../sim/logBook';
import type { LogEntry } from '../sim/simulation';
import { TimeWeightedMean, type Collector } from './collector';

export interface DepthSnapshot {
  bid: number | null;
  ask: number | null;
}

export const DEPTH_TICKS = 5;

export class Depth implements Collector<DepthSnapshot> {
  private readonly bid = new TimeWeightedMean();
  private readonly ask = new TimeWeightedMean();

  constructor(private readonly k = DEPTH_TICKS) {}

  onEntry({ time }: LogEntry, view: LogBook): void {
    const mid = view.mid();
    if (mid === null) {
      this.bid.set(time, null);
      this.ask.set(time, null);
      return;
    }
    let bid = 0;
    for (const l of view.depth('buy', Infinity)) {
      if (l.price < mid - this.k) break;
      bid += l.qty;
    }
    let ask = 0;
    for (const l of view.depth('sell', Infinity)) {
      if (l.price > mid + this.k) break;
      ask += l.qty;
    }
    this.bid.set(time, bid);
    this.ask.set(time, ask);
  }

  /** Mean lots within k ticks of mid on each side, or null before any two-sided time. */
  snapshot(): DepthSnapshot {
    return { bid: this.bid.mean, ask: this.ask.mean };
  }
}
