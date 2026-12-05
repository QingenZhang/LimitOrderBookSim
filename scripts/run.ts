// Headless entry. Runs the noise-only simulation, or the market preset with strategic agents, and
// prints a summary. Usage: npm run sim -- [--seed N] [--seeds a,b,c] [--events N | --seconds N]
//   [--agents mm,momentum,informed] [--shock time:sweep:side:qty] [--shock time:param:agent:name:value]
//   [--drought time[:length]]
// --shock and --drought repeat, and switch to the market preset. See docs/DESIGN.md, "Liquidity shocks (phase 6)".
import { MetricsRunner, marketMetrics } from '../src/metrics';
import { ShockResponse } from '../src/metrics/shockResponse';
import { hashLog } from '../src/sim/hash';
import { marketSimulation, noiseSimulation, type MarketConfig } from '../src/sim/presets';
import { parseDroughtFlag, parseShockFlag, shockTimes } from '../src/sim/shockArgs';
import type { Shock } from '../src/sim/simulation';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}
function args(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => {
    if (a === `--${name}` && process.argv[i + 1] !== undefined) out.push(process.argv[i + 1]!);
  });
  return out;
}

const seeds = (arg('seeds') ?? arg('seed') ?? '1').split(',').map(Number);
const AGENT_FLAGS: Record<string, keyof MarketConfig> = { mm: 'marketMaker', momentum: 'momentum', informed: 'informed' };
const agentArg = arg('agents');
let config: MarketConfig | null = agentArg === undefined ? null : {};
for (const name of agentArg?.split(',').filter(Boolean) ?? []) {
  const key = AGENT_FLAGS[name];
  if (!key) throw new Error(`unknown agent ${name}; use ${Object.keys(AGENT_FLAGS).join(', ')}`);
  (config as Record<string, boolean>)[key] = true;
}

// Shocks need the market preset (the noise-only preset has no shock account).
const shockFlags = args('shock');
const droughtFlags = args('drought');
const shocks: Shock[] = [];
/** What the shock-response rows measure: every --shock, and each --drought at its start only. */
const measured: Shock[] = [];
if (shockFlags.length + droughtFlags.length > 0) {
  config ??= {};
  try {
    for (const f of shockFlags) shocks.push(parseShockFlag(f, config));
    measured.push(...shocks);
    for (const f of droughtFlags) {
      const drought = parseDroughtFlag(f, config);
      shocks.push(...drought);
      measured.push(drought[0]!);
    }
  } catch (e) {
    console.error(`error: ${(e as Error).message}`);
    process.exit(2);
  }
  config.shocks = shocks;
}

// Run length: --seconds, else --events, else (with shocks) to the last shock plus 180 s, else 100,000 events.
const secondsArg = arg('seconds');
const eventsArg = arg('events');
const lastShock = Math.max(...shocks.map((s) => s.time));
const seconds = secondsArg !== undefined ? Number(secondsArg) : eventsArg === undefined && shocks.length > 0 ? lastShock + 180 : null;
const events = Number(eventsArg ?? 100_000);
const responses: Array<Record<string, unknown>> = [];
const unfired: string[] = [];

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

  const more = () => (seconds === null ? sim.log.length < events : (sim.nextWakeTime() ?? Infinity) <= seconds);
  while (more() && sim.step()) {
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
  for (const s of sim.pendingShocks()) unfired.push(`seed ${seed}: ${s.kind} at ${s.time} s did not fire (the run ended at ${sim.now.toFixed(1)} s)`);
  for (const { time, direction } of shockTimes(measured)) {
    if (time > sim.now) continue;
    const c = new ShockResponse(time, direction);
    new MetricsRunner(sim.log, [c]).update();
    const r = c.snapshot();
    const f = (v: number | null) => (v === null ? null : v === Infinity ? 'one-sided' : +v.toFixed(3));
    responses.push({
      seed,
      time,
      direction,
      baseSpread: f(r.baselineSpread),
      peakSpread: f(r.peakSpread),
      spreadExcess: f(r.spreadExcess),
      oneSidedTime: f(r.oneSidedTime),
      depthTrough: f(r.depthTrough),
      spreadHalfLife: f(r.spreadHalfLife),
      depthHalfLife: f(r.depthHalfLife),
      peakMoveAbs: f(r.peakMoveAbs),
      peakImpact: f(r.peakImpact),
      permanentImpact: f(r.permanentImpact),
      makerWindowPnl: f(r.maker.pnl),
    });
  }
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
if (shocks.length > 0) {
  for (const u of unfired) console.warn(`warning: ${u}`);
  if (responses.length > 0) {
    console.log('Shock response, one row per seed and shock time:');
    console.table(responses);
  }
}
const bad = rows.filter((r) => r.violations > 0);
if (bad.length > 0 && shocks.length > 0) {
  // A sweep can empty a side on purpose, so with shocks a one-sided book is reported, not a failure.
  console.log(`Note: the book was one-sided after some wake-ups for seeds ${bad.map((r) => r.seed).join(', ')} (shocks were scheduled).`);
} else if (bad.length > 0) {
  console.error(`FAIL: book was one-sided or crossed for seeds ${bad.map((r) => r.seed).join(', ')}`);
  process.exit(1);
} else {
  console.log('OK: book stayed two-sided and uncrossed after every wake-up.');
}
