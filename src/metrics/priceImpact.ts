// Price impact curve: the signed mid move one second after a market order's last fill, bucketed
// by order size. See docs/DESIGN.md, "Metrics and experiments" (phase 5 conventions).
import type { LogBook } from '../sim/logBook';
import type { LogEntry } from '../sim/simulation';
import { HorizonQueue, TakerTracker, type TakerOrder } from './arrival';
import type { Collector } from './collector';

export interface ImpactBucket {
  label: string;
  min: number;
  max: number;
  count: number;
  /** Mean signed mid move in ticks, or null with no orders. */
  mean: number | null;
}

export const IMPACT_BUCKETS: ReadonlyArray<{ label: string; min: number; max: number }> = [
  { label: '1-2', min: 1, max: 2 },
  { label: '3-5', min: 3, max: 5 },
  { label: '6-10', min: 6, max: 10 },
  { label: '11+', min: 11, max: Infinity },
];

export const IMPACT_HORIZON = 1;

export class PriceImpact implements Collector<ImpactBucket[]> {
  private readonly tracker = new TakerTracker();
  private readonly queue = new HorizonQueue<TakerOrder>();
  private readonly sums = IMPACT_BUCKETS.map(() => ({ count: 0, sum: 0 }));

  constructor(private readonly horizon = IMPACT_HORIZON) {}

  onEntry(entry: LogEntry, view: LogBook): void {
    const before = this.tracker.mark;
    const finished = this.tracker.onEntry(entry, view);
    if (finished) this.enqueue(finished);
    this.queue.resolve(entry.time, before, (o, mark) => this.record(o, mark, this.sums));
  }

  /** One bucket per size range. Orders still waiting on their horizon are measured at the final mark. */
  snapshot(): ImpactBucket[] {
    const sums = this.sums.map((s) => ({ ...s }));
    const pending = this.queue.pending();
    const cur = this.tracker.current;
    if (cur && this.measurable(cur)) pending.push(cur);
    for (const o of pending) this.record(o, this.tracker.mark, sums);
    return IMPACT_BUCKETS.map((b, i) => ({
      ...b,
      count: sums[i]!.count,
      mean: sums[i]!.count > 0 ? sums[i]!.sum / sums[i]!.count : null,
    }));
  }

  private measurable(o: TakerOrder): boolean {
    return o.kind === 'market' && o.arrivalMid !== null && o.lastFillTime !== null;
  }

  private enqueue(o: TakerOrder): void {
    if (this.measurable(o)) this.queue.push(o.lastFillTime! + this.horizon, o);
  }

  private record(o: TakerOrder, mark: number | null, sums: Array<{ count: number; sum: number }>): void {
    if (mark === null) return; // unreachable: a measurable order has an arrival mid, so a mark exists
    const size = o.filled + o.cancelled;
    const i = IMPACT_BUCKETS.findIndex((b) => size >= b.min && size <= b.max);
    if (i === -1) return;
    const sign = o.side === 'buy' ? 1 : -1;
    sums[i]!.count++;
    sums[i]!.sum += sign * (mark - o.arrivalMid!);
  }
}
