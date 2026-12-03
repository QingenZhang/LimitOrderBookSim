// Property tests: random message sequences against the real engine and the naive reference engine.
// Phase 1 acceptance: all invariants hold over at least 1,000 random sequences,
// and the event stream matches the reference model.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Engine } from '../src/engine/engine';
import type { Message } from '../src/engine/types';
import { newLedger, submitAndCheck } from './invariants';
import { ReferenceEngine } from './referenceEngine';

const NUM_RUNS = 1_000;

const agent = fc.integer({ min: 0, max: 3 });
const side = fc.constantFrom('buy' as const, 'sell' as const);
const badNumber = fc.constantFrom(0, -1, -100, 0.5, 2.5, Number.NaN, Number.POSITIVE_INFINITY);

const validLimit = fc.record({
  kind: fc.constant('limit' as const),
  agent,
  side,
  price: fc.integer({ min: 90, max: 110 }),
  qty: fc.integer({ min: 1, max: 10 }),
});
const validMarket = fc.record({
  kind: fc.constant('market' as const),
  agent,
  side,
  qty: fc.integer({ min: 1, max: 25 }),
});
// Order ids start at 1. Ids up to 80 mix live, filled, cancelled, foreign and never-issued orders.
const anyCancel = fc.record({
  kind: fc.constant('cancel' as const),
  agent,
  orderId: fc.integer({ min: 0, max: 80 }),
});
const invalidLimit = fc.oneof(
  fc.record({ kind: fc.constant('limit' as const), agent, side, price: fc.integer({ min: 90, max: 110 }), qty: badNumber }),
  fc.record({ kind: fc.constant('limit' as const), agent, side, price: badNumber, qty: fc.integer({ min: 1, max: 10 }) }),
);
const invalidMarket = fc.record({ kind: fc.constant('market' as const), agent, side, qty: badNumber });

const message: fc.Arbitrary<Message> = fc.oneof(
  { arbitrary: validLimit, weight: 8 },
  { arbitrary: validMarket, weight: 2 },
  { arbitrary: anyCancel, weight: 4 },
  { arbitrary: invalidLimit, weight: 1 },
  { arbitrary: invalidMarket, weight: 1 },
);

const sequence = fc.array(message, { minLength: 1, maxLength: 200 });

describe('engine properties', () => {
  it(`holds every invariant and matches the reference engine over ${NUM_RUNS} random sequences`, () => {
    fc.assert(
      fc.property(sequence, (messages) => {
        const engine = new Engine();
        const reference = new ReferenceEngine();
        const ledger = newLedger();
        const refLedger = newLedger();
        for (const m of messages) {
          const got = submitAndCheck(engine, ledger, m);
          const want = submitAndCheck(reference, refLedger, m);
          expect(got).toEqual(want);
          expect(engine.levels('buy')).toEqual(reference.levels('buy'));
          expect(engine.levels('sell')).toEqual(reference.levels('sell'));
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('is deterministic: the same sequence gives the same event stream', () => {
    fc.assert(
      fc.property(sequence, (messages) => {
        const a = new Engine();
        const b = new Engine();
        expect(messages.flatMap((m) => a.submit(m))).toEqual(messages.flatMap((m) => b.submit(m)));
      }),
      { numRuns: 200 },
    );
  });

  it('exercises every event kind (guards against a generator that never trades)', () => {
    const seen = new Set<string>();
    fc.assert(
      fc.property(sequence, (messages) => {
        const engine = new Engine();
        for (const m of messages) for (const e of engine.submit(m)) seen.add(e.kind);
      }),
      { numRuns: 200, seed: 1 },
    );
    expect([...seen].sort()).toEqual(['accepted', 'cancelled', 'rejected', 'trade']);
  });
});
