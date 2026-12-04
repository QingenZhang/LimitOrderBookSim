// Playback controller for the UI: owns a simulation and the display book rebuilt from its log.
// No DOM, so it runs under tests. See docs/DESIGN.md, "Visualisation" (phase 3 conventions).
import { LogBook } from '../sim/logBook';
import { AGENT_IDS, marketSimulation, type MarketConfig } from '../sim/presets';
import type { LogEntry, ShockNow, Simulation } from '../sim/simulation';
import type { OrderId } from '../engine/types';

/** Best bid, best ask, mid and fundamental value of the display book at one simulated time. */
export interface SeriesPoint {
  time: number;
  bid: number | null;
  ask: number | null;
  mid: number | null;
  fundamental: number | null;
}

export class Player {
  sim!: Simulation;
  view!: LogBook;
  series: SeriesPoint[] = [];
  /** Levels changed by the most recent step or advance, as `side:price`. */
  touched: string[] = [];
  /** Times of market orders from the shock account shown so far, one per order: the chart's sweep markers. */
  sweeps: number[] = [];
  private readonly sweepOrders = new Set<OrderId>();

  /** Which agents run. Toggles apply at reset; see docs/DESIGN.md, "Agents" (phase 4 conventions). */
  config: MarketConfig;

  constructor(
    seed: number,
    config: MarketConfig = {},
    private readonly seriesLimit = 50_000,
  ) {
    this.config = config;
    this.reset(seed);
  }

  get seed(): number {
    return this.sim.seed;
  }

  /** Start a fresh run for a seed, with a new population if a config is given. */
  reset(seed: number, config: MarketConfig = this.config): void {
    this.config = config;
    this.sim = marketSimulation(seed, config);
    this.view = new LogBook(this.sim.log);
    this.series = [];
    this.touched = [];
    this.sweeps = [];
    this.sweepOrders.clear();
  }

  /**
   * Fire a shock now, through the simulation, which logs it. Like `setParam`, it lands at the
   * simulation's time, which may be up to one wake-up ahead of the view.
   */
  shockNow(shock: ShockNow): void {
    this.sim.shockNow(shock);
  }

  /**
   * Change an agent parameter in the simulation, which logs it. The simulation may be up to one
   * wake-up ahead of the view, so the change shows in the view once the cursor reaches it.
   */
  setParam(agent: number, name: string, value: number): void {
    this.sim.setParam(agent, name, value);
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
    for (const entry of out) {
      this.record(entry.time);
      this.noteSweep(entry);
    }
    this.touched = this.view.drainTouched();
    return out;
  }

  private noteSweep({ time, event: e }: LogEntry): void {
    const id = e.kind === 'trade' && e.takerAgent === AGENT_IDS.shock ? e.takerOrderId : e.kind === 'cancelled' && e.agent === AGENT_IDS.shock ? e.orderId : null;
    if (id === null || this.sweepOrders.has(id)) return;
    this.sweepOrders.add(id);
    this.sweeps.push(time);
  }

  private record(time: number): void {
    const v = this.view;
    const point = { time, bid: v.bestBid(), ask: v.bestAsk(), mid: v.mid(), fundamental: v.fundamental };
    const last = this.series.at(-1);
    if (last && last.time === time) this.series[this.series.length - 1] = point;
    else this.series.push(point);
    // Trim in chunks so a long run does not pay for a shift on every point.
    if (this.series.length > this.seriesLimit * 1.25) this.series.splice(0, this.series.length - this.seriesLimit);
  }
}
