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
  /** The hidden fundamental value. Only populated for agents flagged as informed. */
  fundamental?: number;
}

export interface Fill {
  orderId: OrderId;
  side: Side;
  price: number;
  qty: number;
  time: number;
}

/** A flat set of numeric parameters. */
export type Params = Record<string, number>;

/** Describes one parameter that can be changed mid-run with `Simulation.setParam`. */
export interface ParamSpec {
  name: string;
  label: string;
  min: number;
  max: number;
  step: number;
  integer?: boolean;
}

export interface Agent {
  id: AgentId;
  name: string;
  /** Set to receive `AgentContext.fundamental`. */
  informed?: boolean;
  /** Current parameters. Changed only through `Simulation.setParam`, which logs the change. */
  params?: Params;
  /** The parameters in `params` that may be changed mid-run. */
  paramSpecs?: readonly ParamSpec[];
  /** Return messages to submit now and the next wake time (>= now; Infinity for never). */
  onWake(ctx: AgentContext): { messages: Message[]; nextWake: number };
  onFill(fill: Fill): void;
}

/** Why a value is not allowed by a spec, or null if it is. */
export function checkParam(spec: ParamSpec, value: number): string | null {
  if (!Number.isFinite(value)) return 'not a finite number';
  if (value < spec.min || value > spec.max) return `outside ${spec.min}..${spec.max}`;
  if (spec.integer && !Number.isInteger(value)) return 'not an integer';
  return null;
}
