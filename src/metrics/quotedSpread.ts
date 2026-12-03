// Quoted spread: bestAsk - bestBid, time-weighted. See docs/DESIGN.md, "Metrics and experiments".
import type { LogBook } from '../sim/logBook';
import type { LogEntry } from '../sim/simulation';
import { TimeWeightedMean, type Collector } from './collector';

export class QuotedSpread implements Collector<number | null> {
  private readonly mean = new TimeWeightedMean();

  onEntry({ time }: LogEntry, view: LogBook): void {
    const bid = view.bestBid();
    const ask = view.bestAsk();
    this.mean.set(time, bid === null || ask === null ? null : ask - bid);
  }

  /** Mean quoted spread in ticks, or null before any two-sided time. */
  snapshot(): number | null {
    return this.mean.mean;
  }
}
