// Determinism, golden run and the Phase 2 acceptance run. See docs/DESIGN.md, "Testing strategy" and "Milestones".
import { describe, expect, it } from 'vitest';
import { hashLog } from '../src/sim/hash';
import { marketSimulation, noiseSimulation } from '../src/sim/presets';
import { runAgentChecks } from '../src/metrics/agentEffects';

describe('determinism', () => {
  it('the same seed gives the same event-log hash', () => {
    const a = noiseSimulation(42);
    const b = noiseSimulation(42);
    a.runEvents(20_000);
    b.runEvents(20_000);
    expect(a.log.length).toBe(b.log.length);
    expect(hashLog(a.log)).toBe(hashLog(b.log));
  });

  it('a different seed gives a different hash', () => {
    const a = noiseSimulation(42);
    const b = noiseSimulation(43);
    a.runEvents(20_000);
    b.runEvents(20_000);
    expect(hashLog(a.log)).not.toBe(hashLog(b.log));
  });

  it('hashLog is sensitive to event content and time', () => {
    const base = [{ time: 1, event: { kind: 'cancelled' as const, orderId: 1, agent: 1, remaining: 3 } }];
    const h = hashLog(base);
    expect(hashLog([{ ...base[0]!, time: 1.5 }])).not.toBe(h);
    expect(hashLog([{ ...base[0]!, event: { ...base[0]!.event, remaining: 4 } }])).not.toBe(h);
    const param = (value: number) => [{ time: 1, event: { kind: 'param' as const, agent: 2, name: 'skew', value } }];
    expect(hashLog(param(0.05))).not.toBe(hashLog(param(0.06)));
    const fundamental = (value: number) => [{ time: 1, event: { kind: 'fundamental' as const, value } }];
    expect(hashLog(fundamental(100.25))).not.toBe(hashLog(fundamental(100.5)));
    expect(hashLog(base)).toBe(h);
  });

  it('golden run: seed 1, default noise config, 10,000 events', () => {
    // Update deliberately when behaviour is meant to change.
    const sim = noiseSimulation(1);
    sim.runEvents(10_000);
    expect({ events: sim.log.length, hash: hashLog(sim.log) }).toMatchInlineSnapshot(`
      {
        "events": 10040,
        "hash": "47677e927f320188",
      }
    `);
  });
});

describe('phase 2 acceptance', () => {
  it('a 100,000-event run keeps a two-sided, uncrossed book after every wake-up', () => {
    const sim = noiseSimulation(2026);
    let violations = 0;
    while (sim.log.length < 100_000) {
      sim.step();
      const bid = sim.book.bestBid();
      const ask = sim.book.bestAsk();
      if (bid === null || ask === null || bid >= ask) violations++;
    }
    expect(violations).toBe(0);
  }, 60_000);
});

describe('market preset determinism', () => {
  const all = { marketMaker: true, momentum: true, informed: true };

  it('the same seed and config give the same hash; a different seed or population a different one', () => {
    const run = (seed: number, config = all) => {
      const sim = marketSimulation(seed, config);
      sim.runUntil(300);
      return hashLog(sim.log);
    };
    expect(run(5)).toBe(run(5));
    expect(run(5)).not.toBe(run(6));
    expect(run(5)).not.toBe(run(5, { ...all, momentum: false }));
  });

  it('a logged parameter change replays exactly', () => {
    const run = () => {
      const sim = marketSimulation(5, all);
      sim.runUntil(100);
      sim.setParam(2, 'halfSpread', 3);
      sim.setParam(4, 'wakeRate', 4);
      sim.runUntil(200);
      return sim.log;
    };
    const a = run();
    expect(a.filter((e) => e.event.kind === 'param')).toHaveLength(2);
    expect(hashLog(a)).toBe(hashLog(run()));
  });

  it('golden run: seed 1, all agents, default parameters, 600 simulated seconds', () => {
    // Update deliberately when behaviour is meant to change.
    const sim = marketSimulation(1, all);
    sim.runUntil(600);
    expect({ events: sim.log.length, hash: hashLog(sim.log) }).toMatchInlineSnapshot(`
      {
        "events": 18336,
        "hash": "549fddfa9c9d5a9d",
      }
    `);
  });
});

describe('phase 4 acceptance', () => {
  it('each agent moves its metric in the expected direction on every seed', () => {
    const rows = runAgentChecks();
    expect(rows).toHaveLength(9);
    expect(rows.filter((r) => !r.pass)).toEqual([]);
  }, 60_000);
});
