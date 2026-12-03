// Ready-made simulation configurations, shared by tests and the headless runner.
import { NOISE_DEFAULTS, NoiseTrader, noiseLadder, type NoiseParams } from '../agents/noise';
import { createRng, deriveSeed } from './rng';
import { Simulation } from './simulation';

/** Stream key for set-up randomness (the seed ladder), separate from agent streams. */
export const SETUP_STREAM = 1;
export const NOISE_AGENT_ID = 1;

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
