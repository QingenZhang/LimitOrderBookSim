// Phase 4 acceptance: each strategic agent against the population it was added to, over several seeds.
// Usage: npm run agents -- [--seeds 1,2,3] [--seconds 3000]
import { CHECK_SECONDS, CHECK_SEEDS, runAgentChecks } from '../src/metrics/agentEffects';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

const seeds = arg('seeds')?.split(',').map(Number) ?? [...CHECK_SEEDS];
const seconds = Number(arg('seconds') ?? CHECK_SECONDS);
const rows = runAgentChecks(seeds, seconds);

const fmt = (v: number | null) => (v === null ? '-' : +v.toFixed(3));
console.log(`Each agent against the population it was added to, ${seconds} simulated seconds per run.`);
console.table(
  rows.map((r) => ({
    agent: r.agent,
    seed: r.seed,
    metric: r.metric,
    expected: r.expect,
    without: fmt(r.without),
    with: fmt(r.with),
    result: r.pass ? 'pass' : 'FAIL',
  })),
);
const failed = rows.filter((r) => !r.pass);
if (failed.length > 0) {
  console.error(`FAIL: ${failed.length} of ${rows.length} comparisons moved the wrong way.`);
  process.exit(1);
}
console.log(`OK: all ${rows.length} comparisons moved in the expected direction.`);
