// Phase 5: the three starter experiments, a comparison table, and every metric to out/experiments.csv.
// Usage: npm run experiments -- [--seeds 1,2,3] [--seconds 3000] [--out out/experiments.csv]
// It does not fail on an unexpected direction: that is a finding, not a broken build.
// See docs/DESIGN.md, "Metrics and experiments" (phase 5 conventions).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  EXPERIMENTS,
  EXPERIMENT_SECONDS,
  EXPERIMENT_SEEDS,
  runExperiments,
  toCsv,
} from '../src/metrics/experiments';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

const seeds = arg('seeds')?.split(',').map(Number) ?? [...EXPERIMENT_SEEDS];
const seconds = Number(arg('seconds') ?? EXPERIMENT_SECONDS);
const outPath = arg('out') ?? 'out/experiments.csv';

const { runs, comparisons } = runExperiments(seeds, seconds);

const fmt = (v: number | null) => (v === null ? '-' : +v.toFixed(3));
const label = new Map(EXPERIMENTS.map((e) => [e.key, e.label]));

console.log(`Starter experiments: base vs variant, ${seconds} simulated seconds per arm, seeds ${seeds.join(', ')}.`);
console.table(
  comparisons.map((c) => ({
    experiment: label.get(c.experiment),
    seed: c.seed,
    metric: c.metric,
    expected: c.expect,
    base: fmt(c.base),
    variant: fmt(c.variant),
    change: c.base === null || c.variant === null ? '-' : +(c.variant - c.base).toFixed(3),
    result: c.asExpected ? 'as expected' : 'UNEXPECTED',
  })),
);

console.log('Seeds moving as expected:');
for (const exp of EXPERIMENTS) {
  for (const { metric, expect } of exp.metrics) {
    const rows = comparisons.filter((c) => c.experiment === exp.key && c.metric === metric);
    const ok = rows.filter((c) => c.asExpected).length;
    console.log(`  ${exp.label}: ${metric} ${expect} on ${ok} of ${rows.length}`);
  }
}

const worst = Math.max(...runs.map((r) => Math.abs(r.metrics.makerResidual ?? 0)));
console.log(`Maker PnL decomposition: largest |residual| over all runs ${worst.toExponential(2)} ticks x lots.`);

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, toCsv(runs));
console.log(`Wrote ${runs.length} rows to ${outPath}.`);
