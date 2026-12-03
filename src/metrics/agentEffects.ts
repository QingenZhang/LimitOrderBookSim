// The phase 4 acceptance check: each strategic agent against the population it was added to.
// See docs/DESIGN.md, "Agents" (phase 4 acceptance check).
import { marketSimulation, type AgentKind, type MarketConfig } from '../sim/presets';
import { marketMetrics, type MarketMetrics } from './index';

export interface AgentCheck {
  agent: AgentKind;
  /** The population before this agent is added. */
  base: MarketConfig;
  metric: keyof MarketMetrics;
  expect: 'falls' | 'rises';
}

export const AGENT_CHECKS: readonly AgentCheck[] = [
  { agent: 'marketMaker', base: {}, metric: 'quotedSpread', expect: 'falls' },
  { agent: 'momentum', base: { marketMaker: true }, metric: 'volatility', expect: 'rises' },
  { agent: 'informed', base: { marketMaker: true, momentum: true }, metric: 'trackingError', expect: 'falls' },
];

export const CHECK_SEEDS: readonly number[] = [1, 2, 3];
/** Both arms run for the same simulated time, so that an agent adding log entries does not shorten its run. */
export const CHECK_SECONDS = 3_000;

export interface AgentCheckRow {
  agent: AgentKind;
  seed: number;
  metric: keyof MarketMetrics;
  expect: 'falls' | 'rises';
  without: number | null;
  with: number | null;
  pass: boolean;
}

/** Run a market preset for `seconds` of simulated time and measure it. */
export function measure(seed: number, config: MarketConfig, seconds: number): MarketMetrics {
  const sim = marketSimulation(seed, config);
  sim.runUntil(seconds);
  return marketMetrics(sim.log);
}

export function runAgentChecks(seeds = CHECK_SEEDS, seconds = CHECK_SECONDS): AgentCheckRow[] {
  const rows: AgentCheckRow[] = [];
  for (const check of AGENT_CHECKS) {
    for (const seed of seeds) {
      const without = measure(seed, check.base, seconds)[check.metric];
      const withAgent = measure(seed, { ...check.base, [check.agent]: true }, seconds)[check.metric];
      const pass =
        without !== null && withAgent !== null && (check.expect === 'falls' ? withAgent < without : withAgent > without);
      rows.push({ agent: check.agent, seed, metric: check.metric, expect: check.expect, without, with: withAgent, pass });
    }
  }
  return rows;
}
