// Realised volatility: the standard deviation of mid changes, in ticks, sampled every `interval`
// seconds of simulated time. See docs/DESIGN.md, "Metrics and experiments".
import type { LogBook } from '../sim/logBook';
import type { LogEntry } from '../sim/simulation';
import type { Collector } from './collector';

export interface VolatilitySnapshot {
  /** Sample standard deviation of mid changes per interval, in ticks. Null with fewer than 2 changes. */
  stdev: number | null;
  /** Number of mid changes sampled (intervals with a two-sided book at both ends). */
  samples: number;
  /** Excess kurtosis of the same changes: fat tails are positive. Null with fewer than 4 or no variance. */
  excessKurtosis: number | null;
}

/** m4 / m2² - 3, central moments divided by n. See docs/DESIGN.md, "Metrics and experiments" (phase 5 conventions). */
export function excessKurtosis(xs: readonly number[]): number | null {
  const n = xs.length;
  if (n < 4) return null;
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  let m2 = 0;
  let m4 = 0;
  for (const x of xs) {
    const d2 = (x - mean) ** 2;
    m2 += d2;
    m4 += d2 * d2;
  }
  m2 /= n;
  m4 /= n;
  return m2 > 0 ? m4 / (m2 * m2) - 3 : null;
}

export class RealisedVolatility implements Collector<VolatilitySnapshot> {
  private nextSample: number;
  /** Mid after the previous entry: the state at every time up to the current entry's. */
  private lastMid: number | null = null;
  private prevSampleMid: number | null = null;
  private n = 0;
  private mean = 0;
  private m2 = 0;
  private readonly changes: number[] = [];

  constructor(private readonly interval = 1) {
    this.nextSample = interval;
  }

  onEntry({ time }: LogEntry, view: LogBook): void {
    // The state at sample time g is the one after every entry with time <= g.
    while (this.nextSample < time) {
      this.sample(this.lastMid);
      this.nextSample += this.interval;
    }
    this.lastMid = view.mid();
  }

  private sample(mid: number | null): void {
    if (mid !== null && this.prevSampleMid !== null) {
      const x = mid - this.prevSampleMid;
      this.changes.push(x);
      this.n++;
      const d = x - this.mean;
      this.mean += d / this.n;
      this.m2 += d * (x - this.mean);
    }
    this.prevSampleMid = mid;
  }

  snapshot(): VolatilitySnapshot {
    return {
      stdev: this.n >= 2 ? Math.sqrt(this.m2 / (this.n - 1)) : null,
      samples: this.n,
      excessKurtosis: excessKurtosis(this.changes),
    };
  }
}
