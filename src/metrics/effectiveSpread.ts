// Effective spread: 2 * abs(tradePrice - arrivalMid), volume-weighted over every taker order.
// See docs/DESIGN.md, "Metrics and experiments" (phase 5 conventions).
import type { LogBook } from '../sim/logBook';
import type { LogEntry } from '../sim/simulation';
import { TakerTracker } from './arrival';
import type { Collector } from './collector';

export class EffectiveSpread implements Collector<number | null> {
  private readonly tracker = new TakerTracker();
  private sum = 0;
  private volume = 0;

  onEntry(entry: LogEntry, view: LogBook): void {
    this.tracker.onEntry(entry, view);
    const e = entry.event;
    const arrival = this.tracker.current?.arrivalMid ?? null;
    if (e.kind !== 'trade' || arrival === null) return;
    this.sum += 2 * Math.abs(e.price - arrival) * e.qty;
    this.volume += e.qty;
  }

  /** Mean effective spread in ticks, or null with no measurable trade. */
  snapshot(): number | null {
    return this.volume > 0 ? this.sum / this.volume : null;
  }
}
