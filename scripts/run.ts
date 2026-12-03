// Headless entry. Runs the phase 2 noise-only simulation and prints a summary.
// Usage: npm run sim -- [--seed N] [--events N] [--seeds a,b,c]
import { hashLog } from '../src/sim/hash';
import { noiseSimulation } from '../src/sim/presets';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

const events = Number(arg('events') ?? 100_000);
const seeds = (arg('seeds') ?? arg('seed') ?? '1').split(',').map(Number);

const rows = seeds.map((seed) => {
  const sim = noiseSimulation(seed);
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
