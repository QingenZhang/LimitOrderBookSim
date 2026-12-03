// The discrete-event run loop. See docs/DESIGN.md, "Architecture" (tick order) and "Simulation loop".
import type { Agent, AgentContext } from '../agents/agent';
import { Engine } from '../engine/engine';
import type { AgentId, BookView, EngineEvent, Message, OrderId, RestingOrder } from '../engine/types';
import { createRng, deriveSeed, type Rng } from './rng';
import { Scheduler } from './scheduler';

/** One entry of the event log: an engine event and the simulated time it happened. */
export interface LogEntry {
  time: number;
  event: EngineEvent;
}

export interface Account {
  cash: number; // integer ticks x lots
  inventory: number; // integer lots
}

export interface SimulationOptions {
  seed: number;
  agents: Agent[];
  /** Submitted at time 0, in order, before the first wake-up (for example a seed ladder). */
  initialMessages?: Message[];
  /** How many recent trades agents see. Default 100. */
  recentTradeLimit?: number;
}

/** Stream key for agent rngs, so other derived streams cannot collide with agent ids. */
export const AGENT_STREAM = 0;

export class Simulation {
  readonly seed: number;
  private readonly engine = new Engine();
  private readonly scheduler = new Scheduler();
  private readonly agents = new Map<AgentId, Agent>();
  private readonly rngs = new Map<AgentId, Rng>();
  private readonly accounts = new Map<AgentId, Account>();
  /** Resting order ids per agent, in ascending id order. */
  private readonly open = new Map<AgentId, Set<OrderId>>();
  /** Owner of every order id the engine has issued and that may still rest. */
  private readonly owner = new Map<OrderId, AgentId>();
  private readonly trades: Array<{ time: number; price: number; qty: number }> = [];
  private readonly recentTradeLimit: number;
  private readonly entries: LogEntry[] = [];
  private time = 0;

  constructor(options: SimulationOptions) {
    this.seed = options.seed;
    this.recentTradeLimit = options.recentTradeLimit ?? 100;
    for (const agent of options.agents) {
      if (this.agents.has(agent.id)) throw new Error(`duplicate agent id ${agent.id}`);
      this.agents.set(agent.id, agent);
      this.rngs.set(agent.id, createRng(deriveSeed(options.seed, AGENT_STREAM, agent.id)));
      this.accounts.set(agent.id, { cash: 0, inventory: 0 });
      this.open.set(agent.id, new Set());
    }
    for (const m of options.initialMessages ?? []) this.submit(m);
    for (const agent of options.agents) this.scheduler.push(0, agent.id);
  }

  /** Current simulated time: the time of the last processed wake-up. */
  get now(): number {
    return this.time;
  }

  get book(): BookView {
    return this.engine;
  }

  get log(): readonly LogEntry[] {
    return this.entries;
  }

  /** Agents in the order they were given, with their names. */
  agentList(): Array<{ id: AgentId; name: string }> {
    return [...this.agents.values()].map((a) => ({ id: a.id, name: a.name }));
  }

  account(agent: AgentId): Account {
    const a = this.accounts.get(agent);
    return a ? { ...a } : { cash: 0, inventory: 0 };
  }

  openOrders(agent: AgentId): RestingOrder[] {
    const out: RestingOrder[] = [];
    for (const id of this.open.get(agent) ?? []) {
      const o = this.engine.getOrder(id);
      if (o) out.push(o);
    }
    return out;
  }

  /** Time of the next wake-up, or undefined when nothing is scheduled. */
  nextWakeTime(): number | undefined {
    return this.scheduler.peek()?.time;
  }

  /** Process one wake-up. Returns false if nothing was scheduled. */
  step(): boolean {
    const wake = this.scheduler.pop();
    if (!wake) return false;
    const agent = this.agents.get(wake.agentId)!;
    this.time = wake.time;

    const ctx: AgentContext = {
      now: this.time,
      book: this.engine,
      rng: this.rngs.get(agent.id)!,
      recentTrades: this.trades,
      openOrders: this.openOrders(agent.id),
    };
    const { messages, nextWake } = agent.onWake(ctx);
    if (!(nextWake >= this.time)) {
      throw new Error(`agent ${agent.id} asked to wake at ${nextWake}, before now (${this.time})`);
    }
    for (const m of messages) {
      if (m.agent !== agent.id) throw new Error(`agent ${agent.id} sent a message as agent ${m.agent}`);
      this.submit(m);
    }
    if (nextWake !== Infinity) this.scheduler.push(nextWake, agent.id);
    return true;
  }

  /** Process every wake-up at or before `time`. */
  runUntil(time: number): void {
    for (let t = this.nextWakeTime(); t !== undefined && t <= time; t = this.nextWakeTime()) this.step();
  }

  /** Process whole wake-ups until the log has grown by at least n entries (or nothing is scheduled). */
  runEvents(n: number): void {
    const target = this.entries.length + n;
    while (this.entries.length < target && this.step());
  }

  private submit(message: Message): void {
    const events = this.engine.submit(message);
    for (const event of events) {
      this.entries.push({ time: this.time, event });
      this.apply(event);
    }
  }

  /** Update open orders, accounts and recent trades, and route fills. */
  private apply(event: EngineEvent): void {
    switch (event.kind) {
      case 'accepted':
        this.owner.set(event.orderId, event.agent);
        this.syncOrder(event.orderId);
        break;
      case 'cancelled':
        this.syncOrder(event.orderId);
        break;
      case 'trade': {
        const { price, qty, aggressor } = event;
        const makerSide = aggressor === 'buy' ? 'sell' : 'buy';
        this.settle(event.takerAgent, aggressor === 'buy' ? qty : -qty, price);
        this.settle(event.makerAgent, makerSide === 'buy' ? qty : -qty, price);
        this.syncOrder(event.makerOrderId);
        this.trades.push({ time: this.time, price, qty });
        if (this.trades.length > this.recentTradeLimit) this.trades.shift();
        const fill = { price, qty, time: this.time };
        this.agents.get(event.makerAgent)?.onFill({ ...fill, orderId: event.makerOrderId, side: makerSide });
        this.agents.get(event.takerAgent)?.onFill({ ...fill, orderId: event.takerOrderId, side: aggressor });
        break;
      }
      case 'rejected':
        break;
    }
  }

  /** Keep the per-agent open set in step with whether the order still rests in the engine. */
  private syncOrder(id: OrderId): void {
    const agent = this.owner.get(id);
    if (agent === undefined) return;
    if (this.engine.getOrder(id)) {
      this.open.get(agent)?.add(id);
    } else {
      this.open.get(agent)?.delete(id);
      this.owner.delete(id);
    }
  }

  private settle(agent: AgentId, signedQty: number, price: number): void {
    const a = this.accounts.get(agent);
    if (!a) return;
    a.inventory += signedQty;
    a.cash -= signedQty * price;
  }
}
