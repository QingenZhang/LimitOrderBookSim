// Metric collectors consume the event log, never the engine. See docs/DESIGN.md, "Metrics and experiments".
// Phase 4 builds the minimum needed to check the strategic agents; phase 5 adds the rest.
import { LogBook } from '../sim/logBook';
import type { LogEntry } from '../sim/simulation';

export interface Collector<S> {
  /** Called once per log entry, with the display book as it stands after that entry. */
  onEntry(entry: LogEntry, view: LogBook): void;
  snapshot(): S;
}

/** Feeds a log to collectors through a display book rebuilt from it. Call `update` as the log grows. */
export class MetricsRunner {
  private readonly view: LogBook;

  constructor(
    log: readonly LogEntry[],
    private readonly collectors: ReadonlyArray<Collector<unknown>>,
  ) {
    this.view = new LogBook(log, 0);
  }

  update(): void {
    while (this.view.pending > 0) {
      const [entry] = this.view.advance(1);
      for (const c of this.collectors) c.onEntry(entry!, this.view);
    }
  }
}

/**
 * A time-weighted mean of a quantity that holds between entries. Undefined stretches (the value
 * is null) carry no weight. Entries that share a time are intermediate states and weigh nothing.
 */
export class TimeWeightedMean {
  private sum = 0;
  private weight = 0;
  private lastTime = 0;
  private lastValue: number | null = null;

  /** Record that the quantity is `value` from `time` on. */
  set(time: number, value: number | null): void {
    if (this.lastValue !== null) {
      this.sum += this.lastValue * (time - this.lastTime);
      this.weight += time - this.lastTime;
    }
    this.lastTime = time;
    this.lastValue = value;
  }

  /** The mean up to the last recorded time, or null if nothing has weight yet. */
  get mean(): number | null {
    return this.weight > 0 ? this.sum / this.weight : null;
  }
}
