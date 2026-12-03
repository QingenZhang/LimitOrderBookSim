// Playback controller for the UI: owns a simulation and the display book rebuilt from its log.
// No DOM, so it runs under tests. See docs/DESIGN.md, "Visualisation" (phase 3 conventions).
import { LogBook } from '../sim/logBook';
import { noiseSimulation } from '../sim/presets';
import type { LogEntry, Simulation } from '../sim/simulation';

/** Best bid, best ask and mid of the display book at one simulated time. */
export interface SeriesPoint {
  time: number;
  bid: number | null;
  ask: number | null;
  mid: number | null;
}

export class Player {
  sim!: Simulation;
  view!: LogBook;
  series: SeriesPoint[] = [];
  /** Levels changed by the most recent step or advance, as `side:price`. */
  touched: string[] = [];

  constructor(
    seed: number,
    private readonly seriesLimit = 50_000,
  ) {
    this.reset(seed);
  }

  get seed(): number {
    return this.sim.seed;
  }

  reset(seed: number): void {
    this.sim = noiseSimulation(seed);
    this.view = new LogBook(this.sim.log);
    this.series = [];
    this.touched = [];
  }

  /** Show the next log entry, running one wake-up first if the view has caught up with the log. */
  step(): LogEntry | null {
    if (!this.fill(1)) return null;
    const [entry] = this.play(1);
    return entry ?? null;
  }

  /** Show up to n more log entries (fewer only if the simulation runs out of wake-ups). */
  advance(n: number): LogEntry[] {
    this.fill(n);
    return this.play(n);
  }

  /**
   * Show entries until the next one is the first fill of a market order, so that the following
   * steps walk it through the book. Gives up after `limit` entries; returns whether it got there.
   */
  toNextMarket(limit = 1_000_000): boolean {
    for (let i = 0; i < limit; i++) {
      if (!this.fill(1)) return false;
      if (this.view.nextStartsMarket()) return true;
      this.play(1);
    }
    return false;
  }

  /** Run whole wake-ups until at least n entries are pending. Returns whether they are. */
  private fill(n: number): boolean {
    while (this.view.pending < n && this.sim.step());
    return this.view.pending >= n;
  }

  private play(n: number): LogEntry[] {
    const out = this.view.advance(n);
    for (const entry of out) this.record(entry.time);
    this.touched = this.view.drainTouched();
    return out;
  }

  private record(time: number): void {
    const v = this.view;
    const point = { time, bid: v.bestBid(), ask: v.bestAsk(), mid: v.mid() };
    const last = this.series.at(-1);
    if (last && last.time === time) this.series[this.series.length - 1] = point;
    else this.series.push(point);
    // Trim in chunks so a long run does not pay for a shift on every point.
    if (this.series.length > this.seriesLimit * 1.25) this.series.splice(0, this.series.length - this.seriesLimit);
  }
}
