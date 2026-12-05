// The discrete-event run loop. See docs/DESIGN.md, "Architecture" (tick order) and "Simulation loop".
import { checkParam, type Agent, type AgentContext, type ParamSpec } from '../agents/agent';
import { SHOCK_AGENT_ID } from '../agents/shock';
import { Engine } from '../engine/engine';
import type { AgentId, BookView, EngineEvent, Message, OrderId, RestingOrder, Side } from '../engine/types';
import { Ledger, type Account } from './ledger';
import { createRng, deriveSeed, type Rng } from './rng';
import { Scheduler } from './scheduler';

/** Log events that come from the simulation rather than the engine. See docs/DESIGN.md, "Agents" (phase 4 conventions). */
export type SimEvent =
  | { kind: 'param'; agent: AgentId; name: string; value: number }
  | { kind: 'fundamental'; value: number };

export type LogEvent = EngineEvent | SimEvent;

/** One entry of the event log: an engine or simulation event and the simulated time it happened. */
export interface LogEntry {
  time: number;
  event: LogEvent;
}

export interface FundamentalOptions {
  /** Starting value in ticks. */
  initial: number;
  /** Standard deviation of each one-second step, in ticks. */
  sigma: number;
}

export interface AgentInfo {
  id: AgentId;
  name: string;
  informed: boolean;
  paramSpecs: readonly ParamSpec[];
}

export type { Account } from './ledger';

/**
 * A liquidity shock. See docs/DESIGN.md, "Liquidity shocks (phase 6)". A sweep is one market order
 * sent by the shock account; a param shock is a parameter change made as `setParam` makes it.
 */
export type Shock =
  | { time: number; kind: 'sweep'; side: Side; qty: number }
  | { time: number; kind: 'param'; agent: AgentId; name: string; value: number };

/** A shock to apply now, through `Simulation.shockNow`. */
export type ShockNow = Shock extends infer S ? (S extends Shock ? Omit<S, 'time'> : never) : never;

export interface SimulationOptions {
  seed: number;
  agents: Agent[];
  /** Submitted at time 0, in order, before the first wake-up (for example a seed ladder). */
  initialMessages?: Message[];
  /** How many recent trades agents see. Default 100. */
  recentTradeLimit?: number;
  /** Run a hidden fundamental value (a Gaussian random walk, one step per whole second). */
  fundamental?: FundamentalOptions;
  /** Shocks to apply at their times. Sweeps need the shock account among the agents. */
  shocks?: readonly Shock[];
}

/** Stream key for agent rngs, so other derived streams cannot collide with agent ids. */
export const AGENT_STREAM = 0;
/** Stream key for the fundamental value's random walk. (Stream 1 is set-up; see presets.) */
export const FUNDAMENTAL_STREAM = 2;

export class Simulation {
  readonly seed: number;
  private readonly engine = new Engine();
  private readonly scheduler = new Scheduler();
  private readonly agents = new Map<AgentId, Agent>();
  private readonly rngs = new Map<AgentId, Rng>();
  private readonly ledger = new Ledger();
  /** Resting order ids per agent, in ascending id order. */
  private readonly open = new Map<AgentId, Set<OrderId>>();
  /** Owner of every order id the engine has issued and that may still rest. */
  private readonly owner = new Map<OrderId, AgentId>();
  private readonly trades: Array<{ time: number; price: number; qty: number }> = [];
  private readonly recentTradeLimit: number;
  private readonly entries: LogEntry[] = [];
  private time = 0;
  private readonly fundamentalOptions: FundamentalOptions | undefined;
  private readonly fundamentalRng: Rng | undefined;
  private fundamentalValue: number | undefined;
  /** The next whole second at which the fundamental steps. */
  private nextFundamentalStep = 1;
  /** Scheduled shocks in time order (list order breaking ties), and the next one to apply. */
  private readonly shocks: Shock[];
  private nextShock = 0;

  constructor(options: SimulationOptions) {
    this.seed = options.seed;
    this.recentTradeLimit = options.recentTradeLimit ?? 100;
    for (const agent of options.agents) {
      if (this.agents.has(agent.id)) throw new Error(`duplicate agent id ${agent.id}`);
      this.agents.set(agent.id, agent);
      this.rngs.set(agent.id, createRng(deriveSeed(options.seed, AGENT_STREAM, agent.id)));
      this.open.set(agent.id, new Set());
    }
    this.fundamentalOptions = options.fundamental;
    if (options.fundamental) {
      this.fundamentalRng = createRng(deriveSeed(options.seed, FUNDAMENTAL_STREAM));
      this.fundamentalValue = options.fundamental.initial;
      this.entries.push({ time: 0, event: { kind: 'fundamental', value: this.fundamentalValue } });
    }
    // Stable sort: shocks that share a time keep their list order.
    this.shocks = (options.shocks ?? []).map((sh, i) => ({ sh, i })).sort((a, b) => a.sh.time - b.sh.time || a.i - b.i).map((x) => x.sh);
    for (const sh of this.shocks) this.checkShock(sh);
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

  /** The current fundamental value, or undefined if this run has none. */
  get fundamental(): number | undefined {
    return this.fundamentalValue;
  }

  /** The agent's current value for a parameter, or undefined if it has no such parameter. */
  param(agent: AgentId, name: string): number | undefined {
    return this.agents.get(agent)?.params?.[name];
  }

  /**
   * Change an agent parameter mid-run and log it, so that replays stay exact. The value must
   * satisfy the agent's spec for it. It takes effect from the agent's next wake.
   */
  setParam(agentId: AgentId, name: string, value: number): void {
    this.checkParamChange(agentId, name, value);
    this.agents.get(agentId)!.params![name] = value;
    this.entries.push({ time: this.time, event: { kind: 'param', agent: agentId, name, value } });
  }

  /** Apply a shock now, at the current time, through the same code as a scheduled shock. */
  shockNow(shock: ShockNow): void {
    const sh = { ...shock, time: this.time } as Shock;
    this.checkShock(sh);
    this.applyShock(sh);
  }

  /** Scheduled shocks not yet applied, in the order they will be. */
  pendingShocks(): readonly Shock[] {
    return this.shocks.slice(this.nextShock);
  }

  /** Agents in the order they were given: name, whether informed, and the parameters that can be changed. */
  agentList(): AgentInfo[] {
    return [...this.agents.values()].map((a) => ({
      id: a.id,
      name: a.name,
      informed: a.informed === true,
      paramSpecs: a.paramSpecs ?? [],
    }));
  }

  /** Cash and inventory as of the last logged entry. */
  account(agent: AgentId): Account {
    return this.ledger.account(agent);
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
    this.advanceTo(wake.time);
    this.time = wake.time;

    const ctx: AgentContext = {
      now: this.time,
      book: this.engine,
      rng: this.rngs.get(agent.id)!,
      recentTrades: this.trades,
      openOrders: this.openOrders(agent.id),
    };
    if (agent.informed && this.fundamentalValue !== undefined) ctx.fundamental = this.fundamentalValue;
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

  /**
   * Take every fundamental step and apply every scheduled shock with time up to `time`, in time
   * order, a fundamental step first when the two share a time. Each is logged at its own time.
   */
  private advanceTo(time: number): void {
    const hasFundamental = this.fundamentalOptions !== undefined && this.fundamentalValue !== undefined;
    for (;;) {
      const step = hasFundamental && this.nextFundamentalStep <= time ? this.nextFundamentalStep : Infinity;
      const shock = this.shocks[this.nextShock];
      const shockTime = shock && shock.time <= time ? shock.time : Infinity;
      if (step === Infinity && shockTime === Infinity) return;
      if (step <= shockTime) {
        this.fundamentalValue! += this.fundamentalOptions!.sigma * this.fundamentalRng!.normal();
        this.entries.push({ time: step, event: { kind: 'fundamental', value: this.fundamentalValue! } });
        this.nextFundamentalStep++;
      } else {
        this.nextShock++;
        this.time = shockTime;
        this.applyShock(shock!);
      }
    }
  }

  private applyShock(sh: Shock): void {
    if (sh.kind === 'sweep') this.submit({ kind: 'market', agent: SHOCK_AGENT_ID, side: sh.side, qty: sh.qty });
    else this.setParam(sh.agent, sh.name, sh.value);
  }

  private checkShock(sh: Shock): void {
    if (!Number.isFinite(sh.time) || sh.time < 0) throw new Error(`shock time ${sh.time}: must be finite and >= 0`);
    if (sh.kind === 'sweep') {
      if (!Number.isInteger(sh.qty) || sh.qty <= 0) throw new Error(`sweep qty ${sh.qty}: must be a positive integer`);
      if (sh.side !== 'buy' && sh.side !== 'sell') throw new Error(`sweep side ${String(sh.side)}: must be buy or sell`);
      if (!this.agents.has(SHOCK_AGENT_ID)) throw new Error(`a sweep needs the shock account (agent ${SHOCK_AGENT_ID})`);
    } else {
      this.checkParamChange(sh.agent, sh.name, sh.value);
    }
  }

  private checkParamChange(agentId: AgentId, name: string, value: number): void {
    const agent = this.agents.get(agentId);
    const spec = agent?.paramSpecs?.find((s) => s.name === name);
    if (!agent?.params || !spec) throw new Error(`agent ${agentId} has no parameter ${name}`);
    const problem = checkParam(spec, value);
    if (problem) throw new Error(`parameter ${name} = ${value}: ${problem}`);
  }

  private submit(message: Message): void {
    const events = this.engine.submit(message);
    for (const event of events) {
      this.entries.push({ time: this.time, event });
      this.apply(event);
    }
  }

  /** Update accounts, open orders and recent trades, and route fills. */
  private apply(event: LogEvent): void {
    this.ledger.apply(event);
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
        this.syncOrder(event.makerOrderId);
        this.trades.push({ time: this.time, price, qty });
        if (this.trades.length > this.recentTradeLimit) this.trades.shift();
        const fill = { price, qty, time: this.time };
        this.agents.get(event.makerAgent)?.onFill({ ...fill, orderId: event.makerOrderId, side: makerSide });
        this.agents.get(event.takerAgent)?.onFill({ ...fill, orderId: event.takerOrderId, side: aggressor });
        break;
      }
      case 'rejected':
      case 'param':
      case 'fundamental':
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
}
