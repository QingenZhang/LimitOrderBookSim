// How the book responds to one shock at time T: baselines, peak spread, spread excess, depth trough,
// recovery half-lives, impact, the maker's PnL over a window, and event-study curves. See
// docs/DESIGN.md, "Liquidity shocks (phase 6)", shock response collector.
import type { AgentId } from '../engine/types';
import { Ledger } from '../sim/ledger';
import type { LogBook } from '../sim/logBook';
import { AGENT_IDS } from '../sim/presets';
import type { LogEntry } from '../sim/simulation';
import { HorizonQueue, TakerTracker } from './arrival';
import type { Collector } from './collector';
import { DEPTH_TICKS } from './depth';
import { ADVERSE_SELECTION_HORIZON } from './makerPnl';

/** Windows in seconds relative to T, and the sampling grid. */
export const SHOCK_WINDOWS = {
  /** Samples every 0.1 s, as tenths so the grid is exact: T + i / 10. */
  samplesPerSecond: 10,
  pre: 60,
  post: 120,
  /** Rolling mean length, in samples (1 s). */
  smooth: 10,
  peak: 5,
  excess: 30,
  impact: 60,
  maker: 60,
} as const;

export interface CurvePoint {
  offset: number;
  spread: number | null;
  depth: number | null;
  /** mark - m0, times the direction when there is one. */
  move: number | null;
}

export interface ShockMakerWindow {
  fills: number;
  volume: number;
  spreadCapture: number | null;
  adverseSelection: number | null;
  inventoryDrift: number | null;
  pnl: number | null;
  /** pnl - (capture - adverse selection + drift). Zero to rounding. */
  residual: number | null;
  /** Inventory held just before T, revalued from m0 to mE. */
  carryRevaluation: number | null;
}

export interface ShockResponseSnapshot {
  T: number;
  direction: 1 | -1 | null;
  baselineSpread: number | null;
  baselineDepth: number | null;
  m0: number | null;
  /** Infinity if the book was one-sided at any sample in the peak window. */
  peakSpread: number | null;
  spreadExcess: number | null;
  oneSidedTime: number;
  depthTrough: number | null;
  spreadHalfLife: number | null;
  depthHalfLife: number | null;
  peakMoveAbs: number | null;
  peakImpact: number | null;
  permanentImpact: number | null;
  permanentShare: number | null;
  maker: ShockMakerWindow;
  curves: CurvePoint[];
}

interface State {
  spread: number | null;
  depth: number | null;
  mark: number | null;
}

interface WindowFill {
  s: number;
  q: number;
  p: number;
  m0: number;
  mh: number | null;
}

export class ShockResponse implements Collector<ShockResponseSnapshot> {
  private readonly first: number;
  private readonly last: number;
  /** Next grid index to sample. Index i is the time T + i / samplesPerSecond. */
  private next: number;
  private readonly samples: State[] = [];
  private prev: State = { spread: null, depth: null, mark: null };
  private readonly tracker = new TakerTracker();
  private readonly ledger = new Ledger();
  private readonly queue = new HorizonQueue<WindowFill>();
  private readonly fills: WindowFill[] = [];
  private m0: number | null | undefined = undefined;
  private inv0 = 0;

  constructor(
    readonly T: number,
    readonly direction: 1 | -1 | null,
    private readonly makerAgent: AgentId = AGENT_IDS.marketMaker,
    private readonly depthTicks = DEPTH_TICKS,
    private readonly horizon = ADVERSE_SELECTION_HORIZON,
  ) {
    const n = SHOCK_WINDOWS.samplesPerSecond;
    this.first = -SHOCK_WINDOWS.pre * n;
    this.last = SHOCK_WINDOWS.post * n;
    this.next = this.first;
  }

  private gridTime(i: number): number {
    return this.T + i / SHOCK_WINDOWS.samplesPerSecond;
  }

  onEntry(entry: LogEntry, view: LogBook): void {
    const { time, event: e } = entry;
    // The state at grid time g is the one after every entry with time <= g: the previous state.
    while (this.next <= this.last && this.gridTime(this.next) < time) {
      this.samples.push(this.prev);
      this.next++;
    }
    if (this.m0 === undefined && time >= this.T) {
      this.m0 = this.tracker.mark;
      this.inv0 = this.ledger.account(this.makerAgent).inventory;
    }
    this.queue.resolve(time, this.tracker.mark, (f, mark) => (f.mh = mark ?? f.p));
    this.tracker.onEntry(entry, view);
    this.ledger.apply(e);

    if (e.kind === 'trade' && e.makerAgent === this.makerAgent && time >= this.T && time <= this.T + SHOCK_WINDOWS.maker) {
      const p = e.price;
      const fill: WindowFill = { s: e.aggressor === 'sell' ? 1 : -1, q: e.qty, p, m0: this.tracker.current?.arrivalMid ?? p, mh: null };
      this.fills.push(fill);
      this.queue.push(time + this.horizon, fill);
    }

    // Book state is only needed while samples remain.
    if (this.next <= this.last) this.prev = this.state(view);
  }

  snapshot(): ShockResponseSnapshot {
    const finalMark = this.tracker.mark;
    const samples = [...this.samples];
    const end = { ...this.prev, mark: finalMark };
    while (samples.length < this.last - this.first + 1) samples.push(end);
    const at = (i: number) => samples[i - this.first]!;
    const m0 = this.m0 === undefined ? finalMark : this.m0;
    const n = SHOCK_WINDOWS.samplesPerSecond;
    const dt = 1 / n;

    const pre = samples.slice(0, -this.first);
    const baselineSpread = mean(pre.map((s) => s.spread));
    const baselineDepth = mean(pre.map((s) => s.depth));

    // Rolling means over the samples ending at each index, skipping nulls.
    const smooth = (key: 'spread' | 'depth') => (i: number) => {
      const vals: Array<number | null> = [];
      for (let j = Math.max(this.first, i - SHOCK_WINDOWS.smooth + 1); j <= i; j++) vals.push(at(j)[key]);
      return mean(vals);
    };
    const sSpread = smooth('spread');
    const sDepth = smooth('depth');

    const peakEnd = SHOCK_WINDOWS.peak * n; // exclusive
    let peakSpread: number | null = null;
    for (let i = 0; i < peakEnd; i++) {
      const s = at(i).spread;
      peakSpread = s === null ? Infinity : Math.max(peakSpread ?? -Infinity, s);
    }

    let spreadExcess: number | null = null;
    if (baselineSpread !== null) {
      spreadExcess = 0;
      for (let i = 0; i < SHOCK_WINDOWS.excess * n; i++) {
        const s = at(i).spread;
        if (s !== null) spreadExcess += dt * Math.max(0, s - baselineSpread);
      }
    }

    let oneSided = 0;
    for (let i = 0; i <= this.last; i++) if (at(i).spread === null) oneSided++;

    // Spread half-life: from the first smoothed maximum in the peak window back to half the gap.
    let spreadHalfLife: number | null = null;
    {
      let iMax = -1;
      let sMax = -Infinity;
      for (let i = 0; i < peakEnd; i++) {
        const v = sSpread(i);
        if (v !== null && v > sMax) [iMax, sMax] = [i, v];
      }
      if (iMax >= 0 && baselineSpread !== null && sMax > baselineSpread) {
        const threshold = baselineSpread + 0.5 * (sMax - baselineSpread);
        for (let i = iMax; i <= this.last; i++) {
          const v = sSpread(i);
          if (v !== null && v <= threshold) {
            spreadHalfLife = i / n;
            break;
          }
        }
      }
    }

    let depthTrough: number | null = null;
    let depthHalfLife: number | null = null;
    {
      let iMin = -1;
      let dMin = Infinity;
      for (let i = 0; i < peakEnd; i++) {
        const v = sDepth(i);
        if (v !== null && v < dMin) [iMin, dMin] = [i, v];
      }
      if (iMin >= 0 && baselineDepth !== null && baselineDepth > 0) {
        depthTrough = dMin / baselineDepth;
        if (dMin < baselineDepth) {
          const threshold = dMin + 0.5 * (baselineDepth - dMin);
          for (let i = iMin; i <= this.last; i++) {
            const v = sDepth(i);
            if (v !== null && v >= threshold) {
              depthHalfLife = i / n;
              break;
            }
          }
        }
      }
    }

    const dir = this.direction;
    let peakMoveAbs: number | null = null;
    let peakImpact: number | null = null;
    const impactEnd = SHOCK_WINDOWS.impact * n;
    if (m0 !== null) {
      for (let i = 0; i <= impactEnd; i++) {
        const mark = at(i).mark;
        if (mark === null) continue;
        peakMoveAbs = Math.max(peakMoveAbs ?? -Infinity, Math.abs(mark - m0));
        if (dir !== null) peakImpact = Math.max(peakImpact ?? -Infinity, dir * (mark - m0) + 0);
      }
    }
    const markAtImpact = at(impactEnd).mark;
    const permanentImpact = dir !== null && m0 !== null && markAtImpact !== null ? dir * (markAtImpact - m0) + 0 : null;
    const permanentShare = permanentImpact !== null && peakImpact !== null && peakImpact > 0 ? permanentImpact / peakImpact : null;

    const curves: CurvePoint[] = [];
    for (let i = this.first; i <= this.last; i++) {
      const s = at(i);
      const move = s.mark === null || m0 === null ? null : (dir ?? 1) * (s.mark - m0) + 0; // + 0 turns -0 into 0
      curves.push({ offset: i / n, spread: s.spread, depth: s.depth, move });
    }

    return {
      T: this.T,
      direction: dir,
      baselineSpread,
      baselineDepth,
      m0,
      peakSpread,
      spreadExcess,
      oneSidedTime: oneSided / n,
      depthTrough,
      spreadHalfLife,
      depthHalfLife,
      peakMoveAbs,
      peakImpact,
      permanentImpact,
      permanentShare,
      maker: this.makerWindow(at(SHOCK_WINDOWS.maker * n).mark ?? finalMark, m0, finalMark),
      curves,
    };
  }

  private makerWindow(mE: number | null, m0: number | null, finalMark: number | null): ShockMakerWindow {
    const volume = this.fills.reduce((a, f) => a + f.q, 0);
    if (mE === null) {
      return { fills: this.fills.length, volume, spreadCapture: null, adverseSelection: null, inventoryDrift: null, pnl: null, residual: null, carryRevaluation: null };
    }
    let capture = 0;
    let adverse = 0;
    let drift = 0;
    let pnl = 0;
    for (const f of this.fills) {
      const mh = f.mh ?? finalMark ?? f.p;
      capture += f.s * f.q * (f.m0 - f.p);
      adverse += f.s * f.q * (f.m0 - mh);
      drift += f.s * f.q * (mE - mh);
      pnl += f.s * f.q * (mE - f.p);
    }
    return {
      fills: this.fills.length,
      volume,
      spreadCapture: capture,
      adverseSelection: adverse,
      inventoryDrift: drift,
      pnl,
      residual: pnl - (capture - adverse + drift),
      carryRevaluation: m0 === null ? null : this.inv0 * (mE - m0),
    };
  }

  private state(view: LogBook): State {
    const bid = view.bestBid();
    const ask = view.bestAsk();
    const mark = this.tracker.mark;
    if (bid === null || ask === null) return { spread: null, depth: null, mark };
    const mid = (bid + ask) / 2;
    let depth = 0;
    for (const l of view.depth('buy', Infinity)) {
      if (l.price < mid - this.depthTicks) break;
      depth += l.qty;
    }
    for (const l of view.depth('sell', Infinity)) {
      if (l.price > mid + this.depthTicks) break;
      depth += l.qty;
    }
    return { spread: ask - bid, depth, mark };
  }
}

function mean(xs: ReadonlyArray<number | null>): number | null {
  let sum = 0;
  let n = 0;
  for (const x of xs) {
    if (x === null) continue;
    sum += x;
    n++;
  }
  return n > 0 ? sum / n : null;
}
