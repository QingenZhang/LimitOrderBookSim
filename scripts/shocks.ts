// Phase 6a: the three shock experiments, a comparison table, and out/shocks.csv plus out/shock_curves.csv.
// Usage: npm run shocks -- [--seeds 1,2,3] [--time 600] [--qty 100] [--drought-length 30] [--sizes 25,50,100,200]
// Exits non-zero only if the acceptance check fails (the maker lowers the peak spread on every seed).
// See docs/DESIGN.md, "Liquidity shocks (phase 6)".
import { mkdirSync, writeFileSync } from 'node:fs';
import {
  DEFAULT_SHOCK_SETTINGS,
  RUN_PAST_SHOCK,
  checkShockSettings,
  curvesToCsv,
  runShockExperiments,
  shockExperiments,
  shocksToCsv,
  type ShockSettings,
} from '../src/metrics/shocks';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}
const list = (v: string | undefined) => v?.split(',').filter(Boolean).map(Number);

const d = DEFAULT_SHOCK_SETTINGS;
const settings: ShockSettings = {
  seeds: list(arg('seeds')) ?? d.seeds,
  time: Number(arg('time') ?? d.time),
  qty: Number(arg('qty') ?? d.qty),
  droughtLength: Number(arg('drought-length') ?? d.droughtLength),
  sizes: list(arg('sizes')) ?? d.sizes,
};
const { errors, warnings } = checkShockSettings(settings);
for (const w of warnings) console.warn(`warning: ${w}`);
if (errors.length > 0) {
  for (const e of errors) console.error(`error: ${e}`);
  process.exit(2);
}

const isDefault =
  settings.time === d.time &&
  settings.qty === d.qty &&
  settings.droughtLength === d.droughtLength &&
  settings.seeds.join() === d.seeds.join() &&
  settings.sizes.join() === d.sizes.join();
console.log(
  `Shock experiments: shock at T = ${settings.time} s, runs to ${settings.time + RUN_PAST_SHOCK} s, sell sweeps of ${settings.qty} lots, ` +
    `drought ${settings.droughtLength} s, sizes ${settings.sizes.join(', ')}, seeds ${settings.seeds.join(', ')}` +
    (isDefault ? ' (spec defaults).' : ' (not the spec defaults).'),
);

const { runs, comparisons, curves } = runShockExperiments(settings);
const experiments = shockExperiments(settings);
const label = new Map(experiments.map((e) => [e.key, e.label]));
const fmt = (v: number | null) => (v === null ? '-' : v === Infinity ? 'one-sided' : +v.toFixed(3));

console.table(
  comparisons.map((c) => ({
    experiment: label.get(c.experiment),
    seed: c.seed,
    metric: c.metric + (c.acceptance ? ' *' : ''),
    expected: c.expect,
    base: fmt(c.base),
    variant: fmt(c.variant),
    result: c.asExpected ? 'as expected' : c.acceptance ? 'FAIL' : 'UNEXPECTED',
  })),
);
console.log('* acceptance check. Seeds moving as expected:');
for (const exp of experiments) {
  for (const { metric, expect } of exp.metrics) {
    const rows = comparisons.filter((c) => c.experiment === exp.key && c.metric === metric);
    console.log(`  ${exp.label}: ${metric} ${expect} on ${rows.filter((c) => c.asExpected).length} of ${rows.length}`);
  }
}

// Sweep size: means over seeds per size.
const mean = (xs: Array<number | null>) => {
  const ok = xs.filter((x): x is number => x !== null && Number.isFinite(x));
  return ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : null;
};
console.log('Sweep size, noise and maker, means over seeds:');
console.table(
  settings.sizes.map((q) => {
    const rs = runs.filter((r) => r.experiment === 'size' && r.arm.sweepQty === q).map((r) => r.response);
    const impact = mean(rs.map((r) => r.peakImpact));
    return {
      qty: q,
      peakSpread: fmt(mean(rs.map((r) => r.peakSpread))),
      oneSidedRuns: rs.filter((r) => r.peakSpread === Infinity).length,
      peakImpact: fmt(impact),
      impactPerLot: fmt(impact === null ? null : impact / q),
      permanentImpact: fmt(mean(rs.map((r) => r.permanentImpact))),
      depthTrough: fmt(mean(rs.map((r) => r.depthTrough))),
      spreadHalfLife: fmt(mean(rs.map((r) => r.spreadHalfLife))),
      depthHalfLife: fmt(mean(rs.map((r) => r.depthHalfLife))),
      makerWindowPnl: fmt(mean(rs.map((r) => r.maker.pnl))),
    };
  }),
);

const worst = Math.max(...runs.map((r) => Math.abs(r.response.maker.residual ?? 0)));
console.log(`Maker window decomposition: largest |residual| over all runs ${worst.toExponential(2)} ticks x lots.`);

mkdirSync('out', { recursive: true });
writeFileSync('out/shocks.csv', shocksToCsv(runs));
writeFileSync('out/shock_curves.csv', curvesToCsv(curves, settings));
console.log(`Wrote ${runs.length} rows to out/shocks.csv and ${curves.length} seed-averaged curves to out/shock_curves.csv.`);

const failed = comparisons.filter((c) => c.acceptance && !c.asExpected);
if (failed.length > 0) {
  console.error(`FAIL: the maker did not lower the peak spread on seeds ${failed.map((c) => c.seed).join(', ')}.`);
  process.exit(1);
}
console.log('OK: the maker lowered the peak spread on every seed.');
