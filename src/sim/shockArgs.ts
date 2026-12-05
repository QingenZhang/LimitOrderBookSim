// Parse shock flags for the headless runner. See docs/DESIGN.md, "Liquidity shocks (phase 6)",
// one-off headless runs. No Node APIs, so it runs under tests.
import { checkParam } from '../agents/agent';
import { INFORMED_PARAM_SPECS } from '../agents/informed';
import { MARKET_MAKER_PARAM_SPECS } from '../agents/marketMaker';
import { MOMENTUM_PARAM_SPECS } from '../agents/momentum';
import { NOISE_DEFAULTS, NOISE_PARAM_SPECS } from '../agents/noise';
import type { AgentId } from '../engine/types';
import { AGENT_IDS, droughtShocks, type MarketConfig } from './presets';
import type { Shock } from './simulation';

/** Agent names as `--agents` spells them, with whether the config enables them. */
const AGENTS = {
  noise: { id: AGENT_IDS.noise, specs: NOISE_PARAM_SPECS, enabled: () => true },
  mm: { id: AGENT_IDS.marketMaker, specs: MARKET_MAKER_PARAM_SPECS, enabled: (c: MarketConfig) => c.marketMaker === true },
  momentum: { id: AGENT_IDS.momentum, specs: MOMENTUM_PARAM_SPECS, enabled: (c: MarketConfig) => c.momentum === true },
  informed: { id: AGENT_IDS.informed, specs: INFORMED_PARAM_SPECS, enabled: (c: MarketConfig) => c.informed === true },
} as const;

/**
 * `time:sweep:side:qty` or `time:param:agent:name:value`. Throws with a readable message on a
 * malformed flag, an agent the config does not enable, or a value its spec does not allow.
 */
export function parseShockFlag(text: string, config: MarketConfig): Shock {
  const parts = text.split(':');
  const time = Number(parts[0]);
  if (parts[0] === '' || !Number.isFinite(time) || time < 0) throw new Error(`--shock ${text}: time must be a number >= 0`);
  if (parts[1] === 'sweep' && parts.length === 4) {
    const side = parts[2];
    const qty = Number(parts[3]);
    if (side !== 'buy' && side !== 'sell') throw new Error(`--shock ${text}: side must be buy or sell`);
    if (!Number.isInteger(qty) || qty <= 0) throw new Error(`--shock ${text}: qty must be a positive integer`);
    return { time, kind: 'sweep', side, qty };
  }
  if (parts[1] === 'param' && parts.length === 5) {
    const [, , agentName, name, raw] = parts as [string, string, string, string, string];
    const agent = AGENTS[agentName as keyof typeof AGENTS];
    if (!agent) throw new Error(`--shock ${text}: unknown agent ${agentName}; use ${Object.keys(AGENTS).join(', ')}`);
    if (!agent.enabled(config)) throw new Error(`--shock ${text}: agent ${agentName} is not enabled; add it to --agents`);
    const spec = agent.specs.find((s) => s.name === name);
    if (!spec) throw new Error(`--shock ${text}: ${agentName} has no parameter ${name}; use ${agent.specs.map((s) => s.name).join(', ')}`);
    const value = Number(raw);
    const problem = raw === '' ? 'not a number' : checkParam(spec, value);
    if (problem) throw new Error(`--shock ${text}: value ${raw} ${problem}`);
    return { time, kind: 'param', agent: agent.id as AgentId, name, value };
  }
  throw new Error(`--shock ${text}: expected time:sweep:side:qty or time:param:agent:name:value`);
}

/** `time` or `time:length`: the standard drought, with maker rows only if the maker is enabled. */
export function parseDroughtFlag(text: string, config: MarketConfig): Shock[] {
  const [t, len, ...rest] = text.split(':');
  const time = Number(t);
  const length = len === undefined ? undefined : Number(len);
  if (t === '' || !Number.isFinite(time) || time < 0 || rest.length > 0) throw new Error(`--drought ${text}: expected time or time:length`);
  if (length !== undefined && !(length > 0 && Number.isFinite(length))) throw new Error(`--drought ${text}: length must be positive`);
  const limitRate = config.noiseParams?.limitRate ?? NOISE_DEFAULTS.limitRate;
  return droughtShocks(time, { ...(length !== undefined && { length }), maker: config.marketMaker === true, limitRate });
}

/**
 * The shock times to measure: one per distinct time, with a direction when every sweep at that
 * time shares a side (+1 buy, -1 sell), and null otherwise.
 */
export function shockTimes(shocks: readonly Shock[]): Array<{ time: number; direction: 1 | -1 | null }> {
  const times = [...new Set(shocks.map((s) => s.time))].sort((a, b) => a - b);
  return times.map((time) => {
    const sides = new Set(shocks.filter((s) => s.time === time && s.kind === 'sweep').map((s) => (s.kind === 'sweep' ? s.side : null)));
    const direction = sides.size === 1 ? (sides.has('buy') ? 1 : -1) : null;
    return { time, direction };
  });
}
