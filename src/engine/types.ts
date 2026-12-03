// Core engine types. See docs/DESIGN.md, "Data model" and "Matching engine spec".
// Prices are integer ticks and quantities are integer lots.

export type Side = 'buy' | 'sell';
export type OrderId = number; // assigned by the engine, monotonically increasing
export type AgentId = number;

export type Message =
  | { kind: 'limit'; agent: AgentId; side: Side; price: number; qty: number }
  | { kind: 'market'; agent: AgentId; side: Side; qty: number }
  | { kind: 'cancel'; agent: AgentId; orderId: OrderId };

export interface RestingOrder {
  id: OrderId;
  agent: AgentId;
  side: Side;
  price: number;
  remaining: number;
  seq: number; // arrival sequence, defines time priority
}

export type EngineEvent =
  | { kind: 'accepted'; orderId: OrderId; agent: AgentId; side: Side; price: number; qty: number }
  | {
      kind: 'trade';
      price: number;
      qty: number;
      aggressor: Side;
      takerAgent: AgentId;
      takerOrderId: OrderId;
      makerAgent: AgentId;
      makerOrderId: OrderId;
    }
  | { kind: 'cancelled'; orderId: OrderId; agent: AgentId; remaining: number }
  | { kind: 'rejected'; agent: AgentId; reason: RejectReason };

/** Fixed reject reasons so that two engines can be compared event for event. */
export const RejectReason = {
  InvalidQty: 'invalid qty',
  InvalidPrice: 'invalid price',
  UnknownOrder: 'unknown order',
  NotOwner: 'not owner',
} as const;
export type RejectReason = (typeof RejectReason)[keyof typeof RejectReason];

export interface PriceLevel {
  price: number;
  qty: number;
}

export interface BookView {
  bestBid(): number | null;
  bestAsk(): number | null;
  mid(): number | null;
  /** Aggregated levels, best price first. */
  depth(side: Side, levels: number): PriceLevel[];
}

/** A full price level with its queue, for tests and debugging. */
export interface LevelSnapshot {
  price: number;
  orders: RestingOrder[];
}

/** What every engine implementation (real and reference) provides. */
export interface MatchingEngine extends BookView {
  submit(message: Message): EngineEvent[];
  /** Copies of all levels on one side, best price first, queue in time priority. */
  levels(side: Side): LevelSnapshot[];
  /** A copy of a resting order, or undefined if it is not resting. */
  getOrder(id: OrderId): RestingOrder | undefined;
}
