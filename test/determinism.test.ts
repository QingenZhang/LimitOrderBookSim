// Determinism, golden run and the Phase 2 acceptance run. See docs/DESIGN.md, "Testing strategy" and "Milestones".
import { describe, expect, it } from 'vitest';
import { hashLog } from '../src/sim/hash';
import { noiseSimulation } from '../src/sim/presets';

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
