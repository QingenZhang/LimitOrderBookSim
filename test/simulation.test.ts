// Simulation loop with small scripted agents. See docs/DESIGN.md, "Simulation loop" and "Agents".
import { describe, expect, it } from 'vitest';
import type { Agent, AgentContext, Fill } from '../src/agents/agent';
import type { Message } from '../src/engine/types';
import { Simulation } from '../src/sim/simulation';

/** An agent that plays back a fixed script: one list of messages per wake, then sleeps forever. */
class Scripted implements Agent {
  readonly name = 'scripted';
  readonly fills: Fill[] = [];
  readonly contexts: AgentContext[] = [];
  private i = 0;
  constructor(
    readonly id: number,
    private readonly script: Array<{ at: number; messages: (ctx: AgentContext) => Message[] }>,
  ) {}
  onWake(ctx: AgentContext) {
    this.contexts.push({ ...ctx, openOrders: [...ctx.openOrders], recentTrades: [...ctx.recentTrades] });
    const step = this.script[this.i++];
    const messages = step ? step.messages(ctx) : [];
    const next = this.script[this.i];
    return { messages, nextWake: next ? next.at : Infinity };
  }
  onFill(fill: Fill) {
    this.fills.push(fill);
  }
}

describe('simulation', () => {
  it('wakes agents in (time, sequence) order, starting all agents at time 0', () => {
    const order: Array<[number, number]> = [];
    const mk = (id: number, times: number[]): Agent => {
      let i = 0;
      return {
        id,
        name: `a${id}`,
        onWake: (ctx) => {
          order.push([ctx.now, id]);
          return { messages: [], nextWake: times[i++] ?? Infinity };
        },
        onFill: () => {},
      };
    };
    const sim = new Simulation({ seed: 1, agents: [mk(1, [2, 3]), mk(2, [1, 3])] });
    while (sim.step());
    expect(order).toEqual([
      [0, 1],
      [0, 2],
      [1, 2],
      [2, 1],
      [3, 2], // agent 2 scheduled time 3 before agent 1 did
      [3, 1],
    ]);
  });

  it('submits messages, logs events with the wake time, and routes fills to maker and taker', () => {
    const maker = new Scripted(1, [{ at: 0, messages: () => [{ kind: 'limit', agent: 1, side: 'sell', price: 101, qty: 5 }] }]);
    const taker = new Scripted(2, [
      { at: 0, messages: () => [] },
      { at: 2.5, messages: () => [{ kind: 'market', agent: 2, side: 'buy', qty: 3 }] },
    ]);
    const sim = new Simulation({ seed: 1, agents: [maker, taker] });
    while (sim.step());

    expect(sim.log.map((e) => [e.time, e.event.kind])).toEqual([
      [0, 'accepted'],
      [2.5, 'trade'],
    ]);
    expect(maker.fills).toEqual([{ orderId: 1, side: 'sell', price: 101, qty: 3, time: 2.5 }]);
    expect(taker.fills).toEqual([{ orderId: 2, side: 'buy', price: 101, qty: 3, time: 2.5 }]);
    expect(sim.account(1)).toEqual({ cash: 303, inventory: -3 });
    expect(sim.account(2)).toEqual({ cash: -303, inventory: 3 });
    expect(sim.now).toBe(2.5);
  });

  it('gives each agent its own open orders, which it can cancel', () => {
    const a = new Scripted(1, [
      {
        at: 0,
        messages: () => [
          { kind: 'limit', agent: 1, side: 'buy', price: 99, qty: 2 },
          { kind: 'limit', agent: 1, side: 'sell', price: 105, qty: 4 },
        ],
      },
      { at: 1, messages: (ctx) => ctx.openOrders.filter((o) => o.side === 'buy').map((o) => ({ kind: 'cancel', agent: 1, orderId: o.id })) },
      { at: 2, messages: () => [] },
    ]);
    const b = new Scripted(2, [
      { at: 0, messages: () => [] },
      { at: 0.5, messages: () => [{ kind: 'market', agent: 2, side: 'buy', qty: 1 }] },
    ]);
    const sim = new Simulation({ seed: 1, agents: [a, b] });
    while (sim.step());

    expect(a.contexts[0]!.openOrders).toEqual([]);
    expect(a.contexts[1]!.openOrders.map((o) => [o.id, o.remaining])).toEqual([
      [1, 2],
      [2, 3], // partially filled at t=0.5
    ]);
    expect(a.contexts[2]!.openOrders.map((o) => o.id)).toEqual([2]);
    expect(b.contexts[1]!.openOrders).toEqual([]);
    expect(sim.openOrders(1).map((o) => o.id)).toEqual([2]);
  });

  it('removes fully filled orders from openOrders and passes recent trades', () => {
    const a = new Scripted(1, [
      { at: 0, messages: () => [{ kind: 'limit', agent: 1, side: 'sell', price: 100, qty: 1 }] },
      { at: 2, messages: () => [] },
    ]);
    const b = new Scripted(2, [
      { at: 0, messages: () => [] },
      { at: 1, messages: () => [{ kind: 'limit', agent: 2, side: 'buy', price: 100, qty: 1 }] },
    ]);
    const sim = new Simulation({ seed: 1, agents: [a, b] });
    while (sim.step());
    expect(a.contexts[1]!.openOrders).toEqual([]);
    expect(a.contexts[1]!.recentTrades).toEqual([{ time: 1, price: 100, qty: 1 }]);
  });

  it('submits initial messages at time 0 before the first wake', () => {
    const a = new Scripted(1, [{ at: 0, messages: () => [] }]);
    const sim = new Simulation({
      seed: 1,
      agents: [a],
      initialMessages: [
        { kind: 'limit', agent: 1, side: 'buy', price: 99, qty: 1 },
        { kind: 'limit', agent: 1, side: 'sell', price: 101, qty: 1 },
      ],
    });
    expect(sim.log).toHaveLength(2);
    sim.step();
    expect(a.contexts[0]!.book.bestBid()).toBe(99);
    expect(a.contexts[0]!.openOrders.map((o) => o.id)).toEqual([1, 2]);
  });

  it('runUntil stops before the first wake-up after the given time', () => {
    const times: number[] = [];
    const agent: Agent = {
      id: 1,
      name: 'ticker',
      onWake: (ctx) => {
        times.push(ctx.now);
        return { messages: [], nextWake: ctx.now + 1 };
      },
      onFill: () => {},
    };
    const sim = new Simulation({ seed: 1, agents: [agent] });
    sim.runUntil(3);
    expect(times).toEqual([0, 1, 2, 3]);
  });

  it('runEvents(n) steps until the log has grown by at least n entries', () => {
    const agent: Agent = {
      id: 1,
      name: 'quoter',
      onWake: (ctx) => ({
        messages: [
          { kind: 'limit', agent: 1, side: 'buy', price: 99, qty: 1 },
          { kind: 'limit', agent: 1, side: 'sell', price: 101, qty: 1 },
          { kind: 'limit', agent: 1, side: 'sell', price: 102, qty: 1 },
        ],
        nextWake: ctx.now + 1,
      }),
      onFill: () => {},
    };
    const sim = new Simulation({ seed: 1, agents: [agent] });
    sim.runEvents(7);
    expect(sim.log).toHaveLength(9); // whole wake-ups of 3 events each
  });

  it('rejects a nextWake in the past', () => {
    const agent: Agent = { id: 1, name: 'bad', onWake: () => ({ messages: [], nextWake: -1 }), onFill: () => {} };
    const sim = new Simulation({ seed: 1, agents: [agent] });
    expect(() => sim.step()).toThrow();
  });

  it('rejects duplicate agent ids', () => {
    const mk = (): Agent => ({ id: 1, name: 'x', onWake: () => ({ messages: [], nextWake: Infinity }), onFill: () => {} });
    expect(() => new Simulation({ seed: 1, agents: [mk(), mk()] })).toThrow();
  });

  it('gives each agent its own rng stream, unaffected by other agents', () => {
    const firstDraw = (agents: number[]) => {
      const draws = new Map<number, number>();
      const sim = new Simulation({
        seed: 9,
        agents: agents.map((id) => ({
          id,
          name: `a${id}`,
          onWake: (ctx: AgentContext) => {
            draws.set(id, ctx.rng.next());
            return { messages: [], nextWake: Infinity };
          },
          onFill: () => {},
        })),
      });
      while (sim.step());
      return draws;
    };
    const solo = firstDraw([5]);
    const both = firstDraw([3, 5]);
    expect(both.get(5)).toBe(solo.get(5));
    expect(both.get(3)).not.toBe(both.get(5));
  });

  it('setParam checks the spec, applies the value and logs a param entry at the current time', () => {
    const seen: number[] = [];
    const agent: Agent = {
      id: 1,
      name: 'p',
      params: { size: 3, rate: 0.5 },
      paramSpecs: [
        { name: 'size', label: 'size', min: 1, max: 10, step: 1, integer: true },
        { name: 'rate', label: 'rate', min: 0, max: 1, step: 0.1 },
      ],
      onWake: (ctx) => {
        seen.push(agent.params!.size!);
        return { messages: [], nextWake: ctx.now + 1 };
      },
      onFill: () => {},
    };
    const sim = new Simulation({ seed: 1, agents: [agent] });
    sim.step(); // t = 0
    sim.step(); // t = 1
    sim.setParam(1, 'size', 7);
    sim.step(); // t = 2
    expect(seen).toEqual([3, 3, 7]);
    expect(sim.param(1, 'size')).toBe(7);
    expect(sim.log).toEqual([{ time: 1, event: { kind: 'param', agent: 1, name: 'size', value: 7 } }]);

    expect(() => sim.setParam(1, 'size', 2.5)).toThrow(/integer/);
    expect(() => sim.setParam(1, 'size', 11)).toThrow(/outside/);
    expect(() => sim.setParam(1, 'rate', Number.NaN)).toThrow(/finite/);
    expect(() => sim.setParam(1, 'nope', 1)).toThrow(/no parameter/);
    expect(() => sim.setParam(2, 'size', 1)).toThrow(/no parameter/);
    expect(sim.log).toHaveLength(1); // rejected changes are not logged
  });

  it('steps the fundamental at every whole second before the wake-up that passes it, logged at that second', () => {
    const got: Array<number | undefined> = [];
    const wakeAt = [2.5, 2.7, 6];
    const mk = (id: number, informed: boolean): Agent => {
      let i = 0;
      return {
        id,
        name: `a${id}`,
        informed,
        onWake: (ctx) => {
          if (informed) got.push(ctx.fundamental);
          else expect(ctx.fundamental).toBeUndefined();
          return { messages: [], nextWake: wakeAt[i++] ?? Infinity };
        },
        onFill: () => {},
      };
    };
    const sim = new Simulation({ seed: 4, agents: [mk(1, true), mk(2, false)], fundamental: { initial: 100, sigma: 2 } });
    expect(sim.log).toEqual([{ time: 0, event: { kind: 'fundamental', value: 100 } }]);
    while (sim.step());
    const steps = sim.log.map((e) => [e.time, e.event.kind]);
    expect(steps).toEqual([0, 1, 2, 3, 4, 5, 6].map((t) => [t, 'fundamental']));
    const values = sim.log.map((e) => (e.event as { value: number }).value);
    // Informed agent wakes at 0, 2.5, 2.7 and 6: it sees the value as of the last whole second.
    expect(got).toEqual([values[0], values[2], values[2], values[6]]);
    expect(sim.fundamental).toBe(values[6]);
    expect(new Set(values).size).toBe(7);
  });

  it('the fundamental path depends only on the seed, not on which agents run', () => {
    const path = (agents: Agent[]) => {
      const sim = new Simulation({ seed: 8, agents, fundamental: { initial: 50, sigma: 1 } });
      sim.runUntil(20.5); // both populations wake after 20 and before 20.5, so steps 1..20 are taken
      return sim.log.filter((e) => e.event.kind === 'fundamental').map((e) => [e.time, (e.event as { value: number }).value]);
    };
    const sleeper = (id: number, every: number): Agent => ({
      id,
      name: 's',
      onWake: (ctx) => {
        ctx.rng.next();
        return { messages: [], nextWake: ctx.now + every };
      },
      onFill: () => {},
    });
    const a = path([sleeper(1, 0.3)]);
    const b = path([sleeper(1, 0.7), sleeper(2, 1.1)]);
    expect(a).toEqual(b);
    expect(a).toHaveLength(21);
  });
});
