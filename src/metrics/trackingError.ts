// Tracking error: abs(mid - fundamental), time-weighted. How far the market is from the hidden
// value. See docs/DESIGN.md, "Agents" (phase 4 conventions).
import type { LogBook } from '../sim/logBook';
import type { LogEntry } from '../sim/simulation';
import { TimeWeightedMean, type Collector } from './collector';

export class TrackingError implements Collector<number | null> {
  private readonly mean = new TimeWeightedMean();

  onEntry({ time }: LogEntry, view: LogBook): void {
    const mid = view.mid();
    const f = view.fundamental;
    this.mean.set(time, mid === null || f === null ? null : Math.abs(mid - f));
  }

  /** Mean distance in ticks, or null if the run has no fundamental or no two-sided time. */
  snapshot(): number | null {
    return this.mean.mean;
  }
}
