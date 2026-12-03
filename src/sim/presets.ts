// Ready-made simulation configurations, shared by tests, the headless runner and the UI.
import { INFORMED_DEFAULTS, InformedTrader, type InformedParams } from '../agents/informed';
import { MARKET_MAKER_DEFAULTS, MarketMaker, type MarketMakerParams } from '../agents/marketMaker';
import { MOMENTUM_DEFAULTS, MomentumTrader, type MomentumParams } from '../agents/momentum';
import { NOISE_DEFAULTS, NoiseTrader, noiseLadder, type NoiseParams } from '../agents/noise';
import type { Agent } from '../agents/agent';
import { createRng, deriveSeed } from './rng';
import { Simulation } from './simulation';

/** Stream key for set-up randomness (the seed ladder), separate from agent streams. */
export const SETUP_STREAM = 1;

/** Fixed per type, so enabling one agent never changes another's rng stream. */
export const AGENT_IDS = { noise: 1, marketMaker: 2, momentum: 3, informed: 4 } as const;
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
  return new Simulation({
    seed,
    agents,
    initialMessages: noiseLadder(AGENT_IDS.noise, noise, createRng(deriveSeed(seed, SETUP_STREAM))),
    fundamental: { initial: noise.initialMid, sigma: config.sigma ?? FUNDAMENTAL_SIGMA },
  });
}
