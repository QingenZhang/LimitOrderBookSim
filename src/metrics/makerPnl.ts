// Maker PnL decomposition: spread capture, adverse selection over horizon h, and inventory drift.
// PnL itself comes from the ledger, so the residual is a real check on the accounting. See
// docs/DESIGN.md, "Metrics and experiments" (phase 5 conventions).
import type { AgentId } from '../engine/types';
import { Ledger, markToMid } from '../sim/ledger';
import type { LogBook } from '../sim/logBook';
import { AGENT_IDS } from '../sim/presets';
import type { LogEntry } from '../sim/simulation';
import { HorizonQueue, TakerTracker } from './arrival';
import type { Collector } from './collector';

export interface MakerPnlSnapshot {
  /** Number of the maker's fills. */
  fills: number;
  /** Lots filled. */
  volume: number;
  inventory: number;
  /** Ledger cash plus inventory at the final mark. Null only if there is no mark and inventory is open. */
  pnl: number | null;
  spreadCapture: number | null;
  adverseSelection: number | null;
  inventoryDrift: number | null;
  /** pnl - (spreadCapture - adverseSelection + inventoryDrift). Zero to rounding if the accounting is sound. */
  residual: number | null;
}

/** Seconds of simulated time over which adverse selection is measured. */
export const ADVERSE_SELECTION_HORIZON = 5;

interface Fill {
  /** +1 if the maker bought, -1 if it sold. */
  s: number;
  q: number;
  p: number;
}

export class MakerPnl implements Collector<MakerPnlSnapshot> {
  private readonly tracker = new TakerTracker();
  private readonly queue = new HorizonQueue<Fill>();
  private readonly ledger = new Ledger();
  private fills = 0;
  private volume = 0;
  private capture = 0;
  private adverse = 0;
  /** Σ s * q * mh over resolved fills; drift is Σ s * q * mT minus this. */
  private sqMh = 0;
  /** Σ s * q over all fills: the maker's inventory change from fills. */
  private sq = 0;

  constructor(
    private readonly agent: AgentId = AGENT_IDS.marketMaker,
    private readonly horizon = ADVERSE_SELECTION_HORIZON,
  ) {}

  onEntry(entry: LogEntry, view: LogBook): void {
    const before = this.tracker.mark;
    this.queue.resolve(entry.time, before, (f, mark) => this.resolve(f, mark));
    this.tracker.onEntry(entry, view);
    this.ledger.apply(entry.event);

    const e = entry.event;
    if (e.kind !== 'trade' || e.makerAgent !== this.agent) return;
    const fill: Fill = { s: e.aggressor === 'sell' ? 1 : -1, q: e.qty, p: e.price };
    const m0 = this.tracker.current?.arrivalMid ?? fill.p;
    this.fills++;
    this.volume += fill.q;
    this.sq += fill.s * fill.q;
    this.capture += fill.s * fill.q * (m0 - fill.p);
    // adverse = Σ s q (m0 - mh): add the m0 part now, subtract the mh part on resolve.
    this.adverse += fill.s * fill.q * m0;
    this.queue.push(entry.time + this.horizon, fill);
  }

  snapshot(): MakerPnlSnapshot {
    const mT = this.tracker.mark;
    let adverse = this.adverse;
    let sqMh = this.sqMh;
    for (const f of this.queue.pending()) {
      const mh = mT ?? f.p;
      adverse -= f.s * f.q * mh;
      sqMh += f.s * f.q * mh;
    }
    const account = this.ledger.account(this.agent);
    if (mT === null) {
      // No mid ever: every mark fell back to the fill price, so only a flat maker has a PnL.
      const flat = account.inventory === 0;
      return {
        fills: this.fills,
        volume: this.volume,
        inventory: account.inventory,
        pnl: flat ? account.cash : null,
        spreadCapture: flat ? this.capture : null,
        adverseSelection: flat ? adverse : null,
        inventoryDrift: flat ? 0 : null,
        residual: flat ? account.cash - (this.capture - adverse) : null,
      };
    }
    const pnl = markToMid(account, mT);
    const drift = this.sq * mT - sqMh;
    return {
      fills: this.fills,
      volume: this.volume,
      inventory: account.inventory,
      pnl,
      spreadCapture: this.capture,
      adverseSelection: adverse,
      inventoryDrift: drift,
      residual: pnl - (this.capture - adverse + drift),
    };
  }

  private resolve(f: Fill, mark: number | null): void {
    const mh = mark ?? f.p;
    this.adverse -= f.s * f.q * mh;
    this.sqMh += f.s * f.q * mh;
  }
}
