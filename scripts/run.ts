// Headless entry. Runs the noise-only simulation, or the market preset with strategic agents, and
// prints a summary. Usage: npm run sim -- [--seed N] [--seeds a,b,c] [--events N] [--agents mm,momentum,informed]
import { marketMetrics } from '../src/metrics';
import { hashLog } from '../src/sim/hash';
import { marketSimulation, noiseSimulation, type MarketConfig } from '../src/sim/presets';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

const events = Number(arg('events') ?? 100_000);
const seeds = (arg('seeds') ?? arg('seed') ?? '1').split(',').map(Number);
const AGENT_FLAGS: Record<string, keyof MarketConfig> = { mm: 'marketMaker', momentum: 'momentum', informed: 'informed' };
const agentArg = arg('agents');
const config: MarketConfig | null = agentArg === undefined ? null : {};
for (const name of agentArg?.split(',').filter(Boolean) ?? []) {
  const key = AGENT_FLAGS[name];
  if (!key) throw new Error(`unknown agent ${name}; use ${Object.keys(AGENT_FLAGS).join(', ')}`);
  (config as Record<string, boolean>)[key] = true;
}

const rows = seeds.map((seed) => {
  // Without --agents, the phase 2 noise-only run (no fundamental), so its hashes are unchanged.
  const sim = config === null ? noiseSimulation(seed) : marketSimulation(seed, config);
  let violations = 0;
  let trades = 0;
  let spreadTime = 0; // integral of spread over time
  let minBidDepth = Infinity;
  let minAskDepth = Infinity;
  let maxSpread = 0;
  let last = { time: 0, spread: 0 };
  let seen = sim.log.length;
  const spreadCounts = new Map<number, number>();

  while (sim.log.length < events && sim.step()) {
    for (; seen < sim.log.length; seen++) if (sim.log[seen]!.event.kind === 'trade') trades++;
    spreadTime += last.spread * (sim.now - last.time);
    const bid = sim.book.bestBid();
    const ask = sim.book.bestAsk();
    if (bid === null || ask === null || bid >= ask) {
      violations++;
      last = { time: sim.now, spread: 0 };
      continue;
    }
    const spread = ask - bid;
    maxSpread = Math.max(maxSpread, spread);
    spreadCounts.set(spread, (spreadCounts.get(spread) ?? 0) + 1);
    minBidDepth = Math.min(minBidDepth, sim.book.depth('buy', Infinity).length);
    minAskDepth = Math.min(minAskDepth, sim.book.depth('sell', Infinity).length);
    last = { time: sim.now, spread };
  }

  const steps = [...spreadCounts.values()].reduce((a, b) => a + b, 0);
  const median = (() => {
    let acc = 0;
    for (const [s, c] of [...spreadCounts].sort((a, b) => a[0] - b[0])) if ((acc += c) * 2 >= steps) return s;
    return NaN;
  })();
  const metrics = config === null ? null : marketMetrics(sim.log);
  return {
    seed,
    events: sim.log.length,
    simSeconds: +sim.now.toFixed(1),
    trades,
    violations,
    meanSpread: +(spreadTime / sim.now).toFixed(2),
    medianSpread: median,
    maxSpread,
    minLevels: `${minBidDepth}/${minAskDepth}`,
    finalMid: sim.book.mid(),
    ...(metrics && {
      volatility: metrics.volatility === null ? null : +metrics.volatility.toFixed(3),
      trackingError: metrics.trackingError === null ? null : +metrics.trackingError.toFixed(2),
    }),
    hash: hashLog(sim.log),
  };
});

console.table(rows);
const bad = rows.filter((r) => r.violations > 0);
if (bad.length > 0) {
  console.error(`FAIL: book was one-sided or crossed for seeds ${bad.map((r) => r.seed).join(', ')}`);
  process.exit(1);
}
console.log('OK: book stayed two-sided and uncrossed after every wake-up.');
