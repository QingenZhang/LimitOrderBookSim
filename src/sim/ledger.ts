// Cash and inventory per agent, derived from the event log. See docs/DESIGN.md, "Agents": the
// simulation tracks cash and inventory from the event log. This is the only place a trade turns
// into account changes; the simulation, the display book and the metrics each keep a Ledger and
// feed it the entries they have applied.
import type { AgentId } from '../engine/types';
import type { LogEvent } from './simulation';

export interface Account {
  cash: number; // integer ticks x lots
  inventory: number; // integer lots
}

export class Ledger {
  private readonly accounts = new Map<AgentId, Account>();

  /** Apply one log event. Only trades change accounts. */
  apply(event: LogEvent): void {
    if (event.kind !== 'trade') return;
    const signed = event.aggressor === 'buy' ? event.qty : -event.qty;
    this.settle(event.takerAgent, signed, event.price);
    this.settle(event.makerAgent, -signed, event.price);
  }

  /** A copy of the agent's account; zeros if it has not traded. */
  account(agent: AgentId): Account {
    const a = this.accounts.get(agent);
    return a ? { ...a } : { cash: 0, inventory: 0 };
  }

  /** Agents that have traded, ascending. */
  agents(): AgentId[] {
    return [...this.accounts.keys()].sort((a, b) => a - b);
  }

  private settle(agent: AgentId, signedQty: number, price: number): void {
    let a = this.accounts.get(agent);
    if (!a) this.accounts.set(agent, (a = { cash: 0, inventory: 0 }));
    a.inventory += signedQty;
    a.cash -= signedQty * price;
  }
}

/** Cash plus inventory valued at mid: the one definition of an agent's PnL. */
export function markToMid(account: Account, mid: number): number {
  return account.cash + account.inventory * mid;
}
