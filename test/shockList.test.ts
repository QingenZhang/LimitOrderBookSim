// The UI shock list. See docs/DESIGN.md, "Liquidity shocks (phase 6)", UI.
import { describe, expect, it } from 'vitest';
import { droughtRows, rowsToShocks, type ShockRow } from '../src/ui/shockList';

describe('UI shock list', () => {
  const sweep: ShockRow & { kind: 'sweep' } = { id: 1, time: 600, kind: 'sweep', side: 'sell', qty: 100 };
  const param: ShockRow & { kind: 'param' } = { id: 2, time: 650, kind: 'param', agent: 'marketMaker', name: 'active', value: 0 };
  const rows: ShockRow[] = [sweep, param];

  it('turns rows into shocks with agent ids', () => {
    expect(rowsToShocks(rows, { marketMaker: true })).toEqual({
      shocks: [
        { time: 600, kind: 'sweep', side: 'sell', qty: 100 },
        { time: 650, kind: 'param', agent: 2, name: 'active', value: 0 },
      ],
    });
    expect(rowsToShocks([], {})).toEqual({ shocks: [] });
  });

  it('refuses a reset, naming the row, for a toggled-off agent or a bad value', () => {
    expect(rowsToShocks(rows, {})).toEqual({ error: expect.stringMatching(/row 2 .*Market maker is toggled off/) });
    expect(rowsToShocks([{ ...sweep, qty: 501 }], {})).toEqual({ error: expect.stringMatching(/row 1 .*quantity/) });
    expect(rowsToShocks([{ ...sweep, time: -1 }], {})).toEqual({ error: expect.stringMatching(/time/) });
    expect(rowsToShocks([{ ...param, value: 3 }], { marketMaker: true })).toEqual({ error: expect.stringMatching(/outside/) });
  });

  it('adds a drought as rows, with maker rows only when the maker is on, restoring the noise slider value', () => {
    let id = 10;
    const next = () => id++;
    expect(droughtRows(300, 30, { marketMaker: true }, next).map((r) => [r.time, r.kind === 'param' && r.agent, r.kind === 'param' && r.value])).toEqual([
      [300, 'marketMaker', 0],
      [300, 'noise', 1],
      [330, 'marketMaker', 1],
      [330, 'noise', 10],
    ]);
    const noMaker = droughtRows(100, 20, { noiseParams: { limitRate: 15 } }, next);
    expect(noMaker.map((r) => [r.id, r.time, r.kind === 'param' && r.value])).toEqual([
      [14, 100, 1],
      [15, 120, 15],
    ]);
  });
});
