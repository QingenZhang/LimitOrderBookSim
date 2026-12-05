// The shock account. See docs/DESIGN.md, "Liquidity shocks (phase 6)". Sweeps are sent in its name,
// so their fills go through the ledger like any other agent's. It never acts on its own.
import type { AgentId, Message } from '../engine/types';
import type { Agent } from './agent';

/** Fixed id of the shock account, so it never shifts another agent's rng stream. */
export const SHOCK_AGENT_ID = 5;

export class ShockAccount implements Agent {
  readonly name = 'shock';

  constructor(readonly id: AgentId = SHOCK_AGENT_ID) {}

  onWake(): { messages: Message[]; nextWake: number } {
    return { messages: [], nextWake: Infinity };
  }

  onFill(): void {}
}
