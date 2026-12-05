// Metric collectors, and the phase 4 metric set run over a simulation's log. See docs/DESIGN.md, "Agents" (phase 4 acceptance check).
import type { LogEntry } from '../sim/simulation';
import { MetricsRunner } from './collector';
import { QuotedSpread } from './quotedSpread';
import { TrackingError } from './trackingError';
import { RealisedVolatility } from './volatility';

export { MetricsRunner, TimeWeightedMean, type Collector } from './collector';
export { QuotedSpread } from './quotedSpread';
export { TrackingError } from './trackingError';
export { RealisedVolatility, excessKurtosis, type VolatilitySnapshot } from './volatility';
export { TakerTracker, HorizonQueue, type TakerOrder } from './arrival';
export { EffectiveSpread } from './effectiveSpread';
export { Depth, DEPTH_TICKS, type DepthSnapshot } from './depth';
export { PriceImpact, IMPACT_BUCKETS, IMPACT_HORIZON, type ImpactBucket } from './priceImpact';
export { MakerPnl, ADVERSE_SELECTION_HORIZON, type MakerPnlSnapshot } from './makerPnl';
export { ShockResponse, SHOCK_WINDOWS, type ShockResponseSnapshot, type CurvePoint } from './shockResponse';

export interface MarketMetrics {
  quotedSpread: number | null;
  volatility: number | null;
  trackingError: number | null;
}

/** Quoted spread, realised volatility (1 s samples) and tracking error over a whole log. */
export function marketMetrics(log: readonly LogEntry[]): MarketMetrics {
  const spread = new QuotedSpread();
  const vol = new RealisedVolatility(1);
  const tracking = new TrackingError();
  new MetricsRunner(log, [spread, vol, tracking]).update();
  return { quotedSpread: spread.snapshot(), volatility: vol.snapshot().stdev, trackingError: tracking.snapshot() };
}
