// Ready-made simulation configurations, shared by tests, the headless runner and the UI.
import { INFORMED_DEFAULTS, InformedTrader, type InformedParams } from '../agents/informed';
import { MARKET_MAKER_DEFAULTS, MarketMaker, type MarketMakerParams } from '../agents/marketMaker';
import { MOMENTUM_DEFAULTS, MomentumTrader, type MomentumParams } from '../agents/momentum';
import { NOISE_DEFAULTS, NoiseTrader, noiseLadder, type NoiseParams } from '../agents/noise';
import type { Agent } from '../agents/agent';
import { SHOCK_AGENT_ID, ShockAccount } from '../agents/shock';
import { createRng, deriveSeed } from './rng';
import { Simulation, type Shock } from './simulation';

/** Stream key for set-up randomness (the seed ladder), separate from agent streams. */
export const SETUP_STREAM = 1;

/** Fixed per type, so enabling one agent never changes another's rng stream. */
export const AGENT_IDS = { noise: 1, marketMaker: 2, momentum: 3, informed: 4, shock: SHOCK_AGENT_ID } as const;
export const NOISE_AGENT_ID = AGENT_IDS.noise;

/** Standard deviation of each one-second step of the fundamental, in ticks. */
export const FUNDAMENTAL_SIGMA = 1;

/** The phase 2 baseline: one noise trader and a seed ladder. */
export function noiseSimulation(seed: number, params: Partial<NoiseParams> = {}): Simulation {
  const p: NoiseParams = { ...NOISE_DEFAULTS, ...params };
  const ladderRng = createRng(deriveSeed(seed, SETUP_STREAM));
  return new Simulation({
    seed,
    agents: [new NoiseTrader(NOISE_AGENT_ID, p)],
    initialMessages: noiseLadder(NOISE_AGENT_ID, p, ladderRng),
  });
}

/** Which strategic agents run, and parameter overrides. The noise trader always runs. */
export interface MarketConfig {
  marketMaker?: boolean;
  momentum?: boolean;
  informed?: boolean;
  noiseParams?: Partial<NoiseParams>;
  marketMakerParams?: Partial<MarketMakerParams>;
  momentumParams?: Partial<MomentumParams>;
  informedParams?: Partial<InformedParams>;
  /** Fundamental step size in ticks. Default FUNDAMENTAL_SIGMA. */
  sigma?: number;
  /** Scheduled liquidity shocks. See docs/DESIGN.md, "Liquidity shocks (phase 6)". */
  shocks?: readonly Shock[];
}

export type AgentKind = 'marketMaker' | 'momentum' | 'informed';

/**
 * The phase 4 market: the phase 2 noise flow and seed ladder, plus the enabled strategic agents,
 * and always a fundamental value so that toggling the informed trader does not change its path.
 */
export function marketSimulation(seed: number, config: MarketConfig = {}): Simulation {
  const noise: NoiseParams = { ...NOISE_DEFAULTS, ...config.noiseParams };
  const agents: Agent[] = [new NoiseTrader(AGENT_IDS.noise, noise)];
  if (config.marketMaker) {
    agents.push(new MarketMaker(AGENT_IDS.marketMaker, { ...MARKET_MAKER_DEFAULTS, ...config.marketMakerParams }));
  }
  if (config.momentum) {
    agents.push(new MomentumTrader(AGENT_IDS.momentum, { ...MOMENTUM_DEFAULTS, ...config.momentumParams }));
  }
  if (config.informed) {
    agents.push(new InformedTrader(AGENT_IDS.informed, { ...INFORMED_DEFAULTS, ...config.informedParams }));
  }
  // Always present and listed last: it adds no log entries, so runs without shocks are unchanged.
  agents.push(new ShockAccount(AGENT_IDS.shock));
  return new Simulation({
    seed,
    agents,
    initialMessages: noiseLadder(AGENT_IDS.noise, noise, createRng(deriveSeed(seed, SETUP_STREAM))),
    fundamental: { initial: noise.initialMid, sigma: config.sigma ?? FUNDAMENTAL_SIGMA },
    shocks: config.shocks ?? [],
  });
}

/** The standard drought: noise limitRate and (optionally) the maker withdraw at `time` for `length` seconds. */
export const DROUGHT = { length: 30, limitRate: 1 } as const;

export function droughtShocks(
  time: number,
  opts: { length?: number; maker?: boolean; limitRate?: number } = {},
): Shock[] {
  const end = time + (opts.length ?? DROUGHT.length);
  const maker = opts.maker ?? true;
  const restore = opts.limitRate ?? NOISE_DEFAULTS.limitRate;
  const at = (t: number, active: number, limitRate: number): Shock[] => [
    ...(maker ? [{ time: t, kind: 'param' as const, agent: AGENT_IDS.marketMaker, name: 'active', value: active }] : []),
    { time: t, kind: 'param', agent: AGENT_IDS.noise, name: 'limitRate', value: limitRate },
  ];
  return [...at(time, 0, DROUGHT.limitRate), ...at(end, 1, restore)];
}
