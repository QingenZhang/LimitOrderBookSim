// Engine invariants from docs/DESIGN.md, "Matching engine spec". Checked after every message.
import type { EngineEvent, MatchingEngine, Message, RestingOrder, Side } from '../src/engine/types';

/** Running totals of quantity across a whole message sequence. */
export interface Ledger {
  submitted: number; // qty of every non-rejected limit and market order
  traded: number; // sum of trade qty (each trade fills a taker and a maker)
  cancelled: number; // qty removed by cancelled events
}

export const newLedger = (): Ledger => ({ submitted: 0, traded: 0, cancelled: 0 });

const allResting = (engine: MatchingEngine): RestingOrder[] =>
  (['buy', 'sell'] as const).flatMap((s) => engine.levels(s).flatMap((l) => l.orders));

const restingById = (engine: MatchingEngine): Map<number, RestingOrder> =>
  new Map(allResting(engine).map((o) => [o.id, o]));

export class InvariantError extends Error {}

function assert(cond: boolean, msg: string): asserts cond {
  if (!cond) throw new InvariantError(msg);
}

/**
 * Submit one message and check every invariant. Throws InvariantError on the first violation.
 * Returns the events so a caller can compare them with another engine.
 */
export function submitAndCheck(engine: MatchingEngine, ledger: Ledger, message: Message): EngineEvent[] {
  const before = restingById(engine);
  const events = engine.submit(message);
  const after = restingById(engine);

  const rejected = events.some((e) => e.kind === 'rejected');
  if (rejected) assert(events.length === 1, 'a rejected message emits exactly one event');

  // Update the ledger.
  if (!rejected && message.kind !== 'cancel') ledger.submitted += message.qty;
  for (const e of events) {
    if (e.kind === 'trade') ledger.traded += e.qty;
    if (e.kind === 'cancelled') ledger.cancelled += e.remaining;
  }

  // Not crossed or locked.
  const bid = engine.bestBid();
  const ask = engine.bestAsk();
  if (bid !== null && ask !== null) assert(bid < ask, `book crossed or locked: bid ${bid} >= ask ${ask}`);

  // Level structure: sorted best first, non-empty, positive remaining, ascending seq, consistent fields.
  for (const side of ['buy', 'sell'] as Side[]) {
    const levels = engine.levels(side);
    for (let i = 0; i < levels.length; i++) {
      const level = levels[i]!;
      assert(level.orders.length > 0, `empty ${side} level at ${level.price}`);
      if (i > 0) {
        const prev = levels[i - 1]!.price;
        assert(side === 'buy' ? prev > level.price : prev < level.price, `${side} levels not sorted best first`);
      }
      for (let j = 0; j < level.orders.length; j++) {
        const o = level.orders[j]!;
        assert(o.remaining > 0, `order ${o.id} has remaining ${o.remaining}`);
        assert(Number.isInteger(o.remaining) && Number.isInteger(o.price), `order ${o.id} has non-integer fields`);
        assert(o.price === level.price && o.side === side, `order ${o.id} is in the wrong level`);
        if (j > 0) assert(level.orders[j - 1]!.seq < o.seq, `seq not ascending at ${side} ${level.price}`);
      }
    }
    const depth = engine.depth(side, Number.MAX_SAFE_INTEGER);
    assert(
      JSON.stringify(depth) ===
        JSON.stringify(levels.map((l) => ({ price: l.price, qty: l.orders.reduce((a, o) => a + o.remaining, 0) }))),
      `${side} depth disagrees with levels`,
    );
  }

  // Quantity conservation: submitted = filled (taker side + maker side) + resting + cancelled.
  const resting = [...after.values()].reduce((a, o) => a + o.remaining, 0);
  assert(
    ledger.submitted === 2 * ledger.traded + resting + ledger.cancelled,
    `quantity not conserved: submitted ${ledger.submitted}, traded ${ledger.traded}, resting ${resting}, cancelled ${ledger.cancelled}`,
  );

  // Every trade has equal quantity on the taker and maker side.
  const makerFilled = new Map<number, number>();
  let takerFilled = 0;
  for (const e of events) {
    if (e.kind !== 'trade') continue;
    assert(e.qty > 0 && Number.isInteger(e.qty), `trade with qty ${e.qty}`);
    takerFilled += e.qty;
    makerFilled.set(e.makerOrderId, (makerFilled.get(e.makerOrderId) ?? 0) + e.qty);
    const maker = before.get(e.makerOrderId);
    assert(maker !== undefined, `trade against order ${e.makerOrderId} that was not resting`);
    assert(e.price === maker.price, `trade at ${e.price}, not the resting price ${maker.price}`);
    assert(e.makerAgent === maker.agent && e.aggressor !== maker.side, 'trade maker fields do not match the order');
  }
  for (const [id, qty] of makerFilled) {
    const was = before.get(id)!.remaining;
    const now = after.get(id)?.remaining ?? 0;
    assert(was - now === qty, `maker ${id} lost ${was - now} lots but traded ${qty}`);
  }
  if (message.kind !== 'cancel' && !rejected) {
    const takerResting = [...after.values()].find((o) => !before.has(o.id))?.remaining ?? 0;
    const takerCancelled = events.reduce((a, e) => (e.kind === 'cancelled' ? a + e.remaining : a), 0);
    assert(
      takerFilled + takerResting + takerCancelled === message.qty,
      `taker qty ${message.qty} != filled ${takerFilled} + resting ${takerResting} + cancelled ${takerCancelled}`,
    );
  }

  return events;
}
