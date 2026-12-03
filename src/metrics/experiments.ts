// Phase 5: the three starter experiments, each a base and a variant arm over several seeds.
// See docs/DESIGN.md, "Metrics and experiments" (phase 5 conventions).
import { marketSimulation, type MarketConfig } from '../sim/presets';
import type { LogEntry } from '../sim/simulation';
import { MetricsRunner } from './collector';
import { Depth } from './depth';
import { EffectiveSpread } from './effectiveSpread';
import { MakerPnl } from './makerPnl';
import { PriceImpact } from './priceImpact';
import { QuotedSpread } from './quotedSpread';
import { TrackingError } from './trackingError';
import { RealisedVolatility } from './volatility';

/** Every metric for one run, flat so it maps onto CSV columns. Null where undefined. */
export interface FullMetrics {
  quotedSpread: number | null;
  effectiveSpread: number | null;
  depthBid: number | null;
  depthAsk: number | null;
  volatility: number | null;
  excessKurtosis: number | null;
  trackingError: number | null;
  impact1to2: number | null;
  impact3to5: number | null;
  impact6to10: number | null;
  impact11plus: number | null;
  impactCount1to2: number;
  impactCount3to5: number;
  impactCount6to10: number;
  impactCount11plus: number;
  makerFills: number;
  makerVolume: number;
  makerInventory: number;
  makerPnl: number | null;
  makerSpreadCapture: number | null;
  makerAdverseSelection: number | null;
  makerInventoryDrift: number | null;
  makerResidual: number | null;
}

export type MetricName = keyof FullMetrics;

export function fullMetrics(log: readonly LogEntry[]): FullMetrics {
  const quoted = new QuotedSpread();
  const effective = new EffectiveSpread();
  const depth = new Depth();
  const vol = new RealisedVolatility(1);
  const tracking = new TrackingError();
  const impact = new PriceImpact();
  const maker = new MakerPnl();
  new MetricsRunner(log, [quoted, effective, depth, vol, tracking, impact, maker]).update();

  const d = depth.snapshot();
  const v = vol.snapshot();
  const [i1, i2, i3, i4] = impact.snapshot();
  const m = maker.snapshot();
  return {
    quotedSpread: quoted.snapshot(),
    effectiveSpread: effective.snapshot(),
    depthBid: d.bid,
    depthAsk: d.ask,
    volatility: v.stdev,
    excessKurtosis: v.excessKurtosis,
    trackingError: tracking.snapshot(),
    impact1to2: i1!.mean,
    impact3to5: i2!.mean,
    impact6to10: i3!.mean,
    impact11plus: i4!.mean,
    impactCount1to2: i1!.count,
    impactCount3to5: i2!.count,
    impactCount6to10: i3!.count,
    impactCount11plus: i4!.count,
    makerFills: m.fills,
    makerVolume: m.volume,
    makerInventory: m.inventory,
    makerPnl: m.pnl,
    makerSpreadCapture: m.spreadCapture,
    makerAdverseSelection: m.adverseSelection,
    makerInventoryDrift: m.inventoryDrift,
    makerResidual: m.residual,
  };
}

export type Direction = 'rises' | 'falls';

export interface Experiment {
  key: string;
  label: string;
  base: MarketConfig;
  variant: MarketConfig;
  metrics: ReadonlyArray<{ metric: MetricName; expect: Direction }>;
}

const ALL: MarketConfig = { marketMaker: true, momentum: true, informed: true };

export const EXPERIMENTS: readonly Experiment[] = [
  {
    key: 'marketMaker',
    label: 'Market maker on',
    base: {},
    variant: { marketMaker: true },
    metrics: [{ metric: 'quotedSpread', expect: 'falls' }],
  },
  {
    key: 'informedRate',
    label: 'Informed wakeRate 1 -> 3',
    base: { ...ALL, informedParams: { wakeRate: 1 } },
    variant: { ...ALL, informedParams: { wakeRate: 3 } },
    metrics: [
      { metric: 'makerAdverseSelection', expect: 'rises' },
      { metric: 'makerPnl', expect: 'falls' },
    ],
  },
  {
    key: 'momentum',
    label: 'Momentum on',
    base: { marketMaker: true },
    variant: { marketMaker: true, momentum: true },
    metrics: [
      { metric: 'volatility', expect: 'rises' },
      { metric: 'excessKurtosis', expect: 'rises' },
    ],
  },
];

export const EXPERIMENT_SEEDS: readonly number[] = [1, 2, 3];
export const EXPERIMENT_SECONDS = 3_000;

export interface ExperimentRun {
  experiment: string;
  arm: 'base' | 'variant';
  seed: number;
  metrics: FullMetrics;
}

export interface Comparison {
  experiment: string;
  seed: number;
  metric: MetricName;
  expect: Direction;
  base: number | null;
  variant: number | null;
  /** Whether the variant moved the metric in the expected direction. False if either is null. */
  asExpected: boolean;
}

export function runExperiments(
  seeds: readonly number[] = EXPERIMENT_SEEDS,
  seconds = EXPERIMENT_SECONDS,
  experiments: readonly Experiment[] = EXPERIMENTS,
): { runs: ExperimentRun[]; comparisons: Comparison[] } {
  const runs: ExperimentRun[] = [];
  const comparisons: Comparison[] = [];
  for (const exp of experiments) {
    for (const seed of seeds) {
      const arms = (['base', 'variant'] as const).map((arm) => {
        const sim = marketSimulation(seed, exp[arm]);
        sim.runUntil(seconds);
        const run: ExperimentRun = { experiment: exp.key, arm, seed, metrics: fullMetrics(sim.log) };
        runs.push(run);
        return run.metrics;
      });
      const [base, variant] = arms as [FullMetrics, FullMetrics];
      for (const { metric, expect } of exp.metrics) {
        const b = base[metric];
        const v = variant[metric];
        const asExpected = b !== null && v !== null && (expect === 'rises' ? v > b : v < b);
        comparisons.push({ experiment: exp.key, seed, metric, expect, base: b, variant: v, asExpected });
      }
    }
  }
  // Group runs by experiment, then arm, then seed, so the CSV reads in blocks.
  const order = new Map(experiments.map((e, i) => [e.key, i]));
  runs.sort(
    (a, b) =>
      order.get(a.experiment)! - order.get(b.experiment)! ||
      (a.arm === b.arm ? 0 : a.arm === 'base' ? -1 : 1) ||
      a.seed - b.seed,
  );
  return { runs, comparisons };
}

const METRIC_COLUMNS: readonly MetricName[] = [
  'quotedSpread',
  'effectiveSpread',
  'depthBid',
  'depthAsk',
  'volatility',
  'excessKurtosis',
  'trackingError',
  'impact1to2',
  'impact3to5',
  'impact6to10',
  'impact11plus',
  'impactCount1to2',
  'impactCount3to5',
  'impactCount6to10',
  'impactCount11plus',
  'makerFills',
  'makerVolume',
  'makerInventory',
  'makerPnl',
  'makerSpreadCapture',
  'makerAdverseSelection',
  'makerInventoryDrift',
  'makerResidual',
];

export const CSV_COLUMNS: readonly string[] = ['experiment', 'arm', 'seed', ...METRIC_COLUMNS];

/** One row per run; empty cells for null metrics. */
export function toCsv(runs: readonly ExperimentRun[]): string {
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of runs) {
    const cells = METRIC_COLUMNS.map((c) => (r.metrics[c] === null ? '' : String(r.metrics[c])));
    lines.push([r.experiment, r.arm, String(r.seed), ...cells].join(','));
  }
  return lines.join('\n') + '\n';
}
