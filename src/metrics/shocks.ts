// Phase 6a shock experiments: maker as shock absorber, drought vs sweep, and sweep size.
// See docs/DESIGN.md, "Liquidity shocks (phase 6)", experiments.
import { droughtShocks, marketSimulation, type MarketConfig } from '../sim/presets';
import type { Shock } from '../sim/simulation';
import { MetricsRunner } from './collector';
import { ShockResponse, type ShockResponseSnapshot } from './shockResponse';

export interface ShockSettings {
  seeds: readonly number[];
  /** Shock time T in seconds. At least 60, so the baseline window fits. */
  time: number;
  /** Sweep size in the absorber and drought-vs-sweep experiments. */
  qty: number;
  /** Drought length D in seconds. */
  droughtLength: number;
  /** Sweep sizes for the sweep-size experiment. */
  sizes: readonly number[];
}

export const DEFAULT_SHOCK_SETTINGS: Readonly<ShockSettings> = {
  seeds: [1, 2, 3],
  time: 600,
  qty: 100,
  droughtLength: 30,
  sizes: [25, 50, 100, 200],
};

/** Seconds each run lasts past T: the 120 s response window plus slack for the 5 s horizon. */
export const RUN_PAST_SHOCK = 180;

/** Problems with the settings that stop a run, and warnings that do not. */
export function checkShockSettings(s: ShockSettings): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!(s.time >= 60) || !Number.isFinite(s.time)) errors.push(`--time ${s.time}: must be at least 60, so the 60 s baseline window fits`);
  else if (s.time < 300) warnings.push(`--time ${s.time}: under 300 s the seed ladder may not have decayed`);
  const posInt = (v: number) => Number.isInteger(v) && v > 0;
  if (!posInt(s.qty)) errors.push(`--qty ${s.qty}: must be a positive integer`);
  if (!(s.droughtLength > 0) || !Number.isFinite(s.droughtLength)) errors.push(`--drought-length ${s.droughtLength}: must be positive`);
  if (s.sizes.length === 0 || !s.sizes.every(posInt)) errors.push(`--sizes ${s.sizes.join(',')}: must be positive integers`);
  if (s.seeds.length === 0 || !s.seeds.every(Number.isInteger)) errors.push(`--seeds ${s.seeds.join(',')}: must be integers`);
  return { errors, warnings };
}

export type ShockMetric =
  | 'peakSpread'
  | 'spreadExcess'
  | 'oneSidedTime'
  | 'depthTrough'
  | 'spreadHalfLife'
  | 'depthHalfLife'
  | 'peakMoveAbs'
  | 'peakImpact'
  | 'permanentImpact'
  | 'permanentShare';

export interface ShockArm {
  arm: string;
  config: MarketConfig;
  /** Direction for the collector: -1 for a sell sweep, null when the arm has no sweep. */
  direction: -1 | null;
  /** Sweep size, or null for a drought arm. */
  sweepQty: number | null;
  droughtLength: number | null;
}

export interface ShockExperiment {
  key: string;
  label: string;
  arms: ShockArm[];
  /** Base-vs-variant comparisons: the first arm is the base, the second the variant. */
  metrics: ReadonlyArray<{ metric: ShockMetric; expect: 'rises' | 'falls'; acceptance?: boolean }>;
}

const sellSweep = (time: number, qty: number): Shock => ({ time, kind: 'sweep', side: 'sell', qty });

function sweepArm(arm: string, config: MarketConfig, time: number, qty: number): ShockArm {
  return { arm, config: { ...config, shocks: [sellSweep(time, qty)] }, direction: -1, sweepQty: qty, droughtLength: null };
}

export function shockExperiments(s: ShockSettings): ShockExperiment[] {
  const mm: MarketConfig = { marketMaker: true };
  return [
    {
      key: 'absorber',
      label: 'Maker as shock absorber',
      arms: [sweepArm('base', {}, s.time, s.qty), sweepArm('variant', mm, s.time, s.qty)],
      metrics: [{ metric: 'peakSpread', expect: 'falls', acceptance: true }],
    },
    {
      key: 'drought',
      label: 'Drought vs sweep',
      arms: [
        sweepArm('base', mm, s.time, s.qty),
        {
          arm: 'variant',
          config: { ...mm, shocks: droughtShocks(s.time, { length: s.droughtLength }) },
          direction: null,
          sweepQty: null,
          droughtLength: s.droughtLength,
        },
      ],
      metrics: [
        { metric: 'spreadExcess', expect: 'rises' },
        { metric: 'peakMoveAbs', expect: 'rises' },
      ],
    },
    {
      key: 'size',
      label: 'Sweep size',
      arms: s.sizes.map((q) => sweepArm(`q${q}`, mm, s.time, q)),
      metrics: [],
    },
  ];
}

export interface ShockRun {
  experiment: string;
  arm: ShockArm;
  seed: number;
  response: ShockResponseSnapshot;
}

export interface ShockComparison {
  experiment: string;
  seed: number;
  metric: ShockMetric;
  expect: 'rises' | 'falls';
  acceptance: boolean;
  base: number | null;
  variant: number | null;
  asExpected: boolean;
}

/** Mean curve across seeds for one experiment and arm. */
export interface MeanCurve {
  experiment: string;
  arm: string;
  points: Array<{ offset: number; spread: number | null; depth: number | null; move: number | null }>;
}

export function metricOf(r: ShockResponseSnapshot, m: ShockMetric): number | null {
  return r[m];
}

/** One run of an arm and seed: simulate to T + 180 s and measure the shock response. */
export function runShockArm(arm: ShockArm, seed: number, time: number): ShockResponseSnapshot {
  const sim = marketSimulation(seed, arm.config);
  sim.runUntil(time + RUN_PAST_SHOCK);
  const c = new ShockResponse(time, arm.direction);
  new MetricsRunner(sim.log, [c]).update();
  return c.snapshot();
}

export function runShockExperiments(settings: ShockSettings = DEFAULT_SHOCK_SETTINGS, keys?: readonly string[]): {
  runs: ShockRun[];
  comparisons: ShockComparison[];
  curves: MeanCurve[];
} {
  const runs: ShockRun[] = [];
  const comparisons: ShockComparison[] = [];
  const curves: MeanCurve[] = [];
  const experiments = shockExperiments(settings).filter((e) => !keys || keys.includes(e.key));
  for (const exp of experiments) {
    for (const arm of exp.arms) {
      const responses = settings.seeds.map((seed) => {
        const response = runShockArm(arm, seed, settings.time);
        runs.push({ experiment: exp.key, arm, seed, response });
        return response;
      });
      curves.push({ experiment: exp.key, arm: arm.arm, points: meanCurve(responses) });
    }
    for (const seed of settings.seeds) {
      const of = (armName: string) => runs.find((r) => r.experiment === exp.key && r.arm.arm === armName && r.seed === seed)!.response;
      for (const { metric, expect, acceptance } of exp.metrics) {
        const b = metricOf(of('base'), metric);
        const v = metricOf(of('variant'), metric);
        const asExpected = b !== null && v !== null && (expect === 'rises' ? v > b : v < b);
        comparisons.push({ experiment: exp.key, seed, metric, expect, acceptance: acceptance === true, base: b, variant: v, asExpected });
      }
    }
  }
  return { runs, comparisons, curves };
}

function meanCurve(responses: readonly ShockResponseSnapshot[]): MeanCurve['points'] {
  const avg = (xs: Array<number | null>) => {
    const ok = xs.filter((x): x is number => x !== null);
    return ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : null;
  };
  return responses[0]!.curves.map((p, i) => ({
    offset: p.offset,
    spread: avg(responses.map((r) => r.curves[i]!.spread)),
    depth: avg(responses.map((r) => r.curves[i]!.depth)),
    move: avg(responses.map((r) => r.curves[i]!.move)),
  }));
}

export const SHOCK_METRIC_COLUMNS: readonly ShockMetric[] = [
  'peakSpread',
  'spreadExcess',
  'oneSidedTime',
  'depthTrough',
  'spreadHalfLife',
  'depthHalfLife',
  'peakMoveAbs',
  'peakImpact',
  'permanentImpact',
  'permanentShare',
];

const MAKER_COLUMNS = ['fills', 'volume', 'spreadCapture', 'adverseSelection', 'inventoryDrift', 'pnl', 'residual', 'carryRevaluation'] as const;

export const SHOCK_CSV_COLUMNS: readonly string[] = [
  'experiment',
  'arm',
  'seed',
  'shockTime',
  'sweepQty',
  'droughtLength',
  'baselineSpread',
  'baselineDepth',
  ...SHOCK_METRIC_COLUMNS,
  ...MAKER_COLUMNS.map((c) => `maker${c[0]!.toUpperCase()}${c.slice(1)}`),
];

const cell = (v: number | null): string => (v === null ? '' : v === Infinity ? 'inf' : String(v));

/** One row per experiment, arm and seed. Empty cells for null; `inf` for a one-sided peak spread. */
export function shocksToCsv(runs: readonly ShockRun[]): string {
  const lines = [SHOCK_CSV_COLUMNS.join(',')];
  for (const { experiment, arm, seed, response: r } of runs) {
    lines.push(
      [
        experiment,
        arm.arm,
        String(seed),
        String(r.T),
        cell(arm.sweepQty),
        cell(arm.droughtLength),
        cell(r.baselineSpread),
        cell(r.baselineDepth),
        ...SHOCK_METRIC_COLUMNS.map((m) => cell(r[m])),
        ...MAKER_COLUMNS.map((c) => cell(r.maker[c])),
      ].join(','),
    );
  }
  return lines.join('\n') + '\n';
}

/** One row per experiment, arm and offset, with the seed-averaged curves. */
export function curvesToCsv(curves: readonly MeanCurve[], settings: ShockSettings): string {
  const lines = ['experiment,arm,shockTime,seeds,offset,spread,depth,move'];
  for (const c of curves) {
    for (const p of c.points) {
      lines.push([c.experiment, c.arm, settings.time, settings.seeds.join(' '), p.offset, cell(p.spread), cell(p.depth), cell(p.move)].join(','));
    }
  }
  return lines.join('\n') + '\n';
}
