// The agent interface. See docs/DESIGN.md, "Agents".
import type { AgentId, BookView, Message, OrderId, RestingOrder, Side } from '../engine/types';
import type { Rng } from '../sim/rng';

export interface AgentContext {
  now: number;
  book: BookView;
  /** This agent's own stream, derived from the master seed and the agent id. */
  rng: Rng;
  recentTrades: ReadonlyArray<{ time: number; price: number; qty: number }>;
  /** This agent's resting orders (copies), in ascending id order. */
  openOrders: ReadonlyArray<RestingOrder>;
  fundamental?: number; // only populated for agents flagged as informed
}

export interface Fill {
  orderId: OrderId;
  side: Side;
  price: number;
  qty: number;
  time: number;
}

export interface Agent {
  id: AgentId;
  name: string;
  /** Return messages to submit now and the next wake time (>= now; Infinity for never). */
  onWake(ctx: AgentContext): { messages: Message[]; nextWake: number };
  onFill(fill: Fill): void;
}
