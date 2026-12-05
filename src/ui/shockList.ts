// The UI's list of scheduled shocks, kept DOM-free so it runs under tests. The list applies at
// reset, like agent toggles. See docs/DESIGN.md, "Liquidity shocks (phase 6)", UI.
import { checkParam } from '../agents/agent';
import type { Side } from '../engine/types';
import { droughtShocks, type MarketConfig } from '../sim/presets';
import type { Shock } from '../sim/simulation';
import { KINDS, type KindInfo } from './params';

export type AgentKindKey = KindInfo['kind'];

export type ShockRow =
  | { id: number; time: number; kind: 'sweep'; side: Side; qty: number }
  | { id: number; time: number; kind: 'param'; agent: AgentKindKey; name: string; value: number };

export const SWEEP_QTY = { min: 1, max: 500 } as const;

export const kindInfo = (k: AgentKindKey): KindInfo => KINDS.find((x) => x.kind === k)!;

const enabled = (k: AgentKindKey, config: MarketConfig): boolean => k === 'noise' || config[k] === true;

/**
 * Turn rows into shocks for a reset with this config, or say which row stops it: a time that is
 * not a number >= 0, a bad sweep size, an agent that is toggled off, or a value its spec refuses.
 */
export function rowsToShocks(rows: readonly ShockRow[], config: MarketConfig): { shocks: Shock[] } | { error: string } {
  const shocks: Shock[] = [];
  for (const [i, r] of rows.entries()) {
    const where = `Shock row ${i + 1} (${r.kind} at ${r.time} s)`;
    if (!Number.isFinite(r.time) || r.time < 0) return { error: `${where}: time must be a number >= 0` };
    if (r.kind === 'sweep') {
      if (!Number.isInteger(r.qty) || r.qty < SWEEP_QTY.min || r.qty > SWEEP_QTY.max) {
        return { error: `${where}: quantity must be a whole number from ${SWEEP_QTY.min} to ${SWEEP_QTY.max}` };
      }
      shocks.push({ time: r.time, kind: 'sweep', side: r.side, qty: r.qty });
      continue;
    }
    const k = kindInfo(r.agent);
    if (!enabled(r.agent, config)) return { error: `${where}: ${k.label} is toggled off; turn it on or remove the row` };
    const spec = k.specs.find((s) => s.name === r.name);
    if (!spec) return { error: `${where}: ${k.label} has no parameter ${r.name}` };
    const problem = checkParam(spec, r.value);
    if (problem) return { error: `${where}: ${spec.label} = ${r.value} is ${problem}` };
    shocks.push({ time: r.time, kind: 'param', agent: k.id, name: r.name, value: r.value });
  }
  return { shocks };
}

/** Rows for the standard drought at `time`, maker rows only if the maker is toggled on. */
export function droughtRows(time: number, length: number, config: MarketConfig, nextId: () => number): ShockRow[] {
  const limitRate = config.noiseParams?.limitRate ?? kindInfo('noise').defaults.limitRate!;
  return droughtShocks(time, { length, maker: config.marketMaker === true, limitRate }).map((s) => {
    if (s.kind !== 'param') throw new Error('a drought is param shocks only');
    const agent = KINDS.find((k) => k.id === s.agent)!.kind;
    return { id: nextId(), time: s.time, kind: 'param', agent, name: s.name, value: s.value };
  });
}
