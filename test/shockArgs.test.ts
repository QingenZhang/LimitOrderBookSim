// Shock flags for npm run sim. See docs/DESIGN.md, "Liquidity shocks (phase 6)", one-off headless runs.
import { describe, expect, it } from 'vitest';
import { parseDroughtFlag, parseShockFlag, shockTimes } from '../src/sim/shockArgs';

describe('shock flags', () => {
  it('parses sweeps and param shocks', () => {
    expect(parseShockFlag('600:sweep:sell:100', {})).toEqual({ time: 600, kind: 'sweep', side: 'sell', qty: 100 });
    expect(parseShockFlag('12.5:param:mm:active:0', { marketMaker: true })).toEqual({ time: 12.5, kind: 'param', agent: 2, name: 'active', value: 0 });
    expect(parseShockFlag('5:param:noise:limitRate:2', {})).toMatchObject({ agent: 1, name: 'limitRate', value: 2 });
  });

  it('rejects malformed flags, disabled agents and bad values', () => {
    expect(() => parseShockFlag('x:sweep:sell:1', {})).toThrow(/time/);
    expect(() => parseShockFlag('1:sweep:up:1', {})).toThrow(/side/);
    expect(() => parseShockFlag('1:sweep:sell:0', {})).toThrow(/qty/);
    expect(() => parseShockFlag('1:sweep:sell', {})).toThrow(/expected/);
    expect(() => parseShockFlag('1:param:mm:active:0', {})).toThrow(/not enabled/);
    expect(() => parseShockFlag('1:param:whale:x:0', {})).toThrow(/unknown agent/);
    expect(() => parseShockFlag('1:param:mm:nope:0', { marketMaker: true })).toThrow(/no parameter/);
    expect(() => parseShockFlag('1:param:mm:active:2', { marketMaker: true })).toThrow(/outside/);
    expect(() => parseShockFlag('1:param:mm:active:', { marketMaker: true })).toThrow(/not a number/);
  });

  it('parses droughts, with maker rows only when the maker is enabled', () => {
    expect(parseDroughtFlag('600', { marketMaker: true })).toHaveLength(4);
    const noMaker = parseDroughtFlag('100:45', { noiseParams: { limitRate: 12 } });
    expect(noMaker).toEqual([
      { time: 100, kind: 'param', agent: 1, name: 'limitRate', value: 1 },
      { time: 145, kind: 'param', agent: 1, name: 'limitRate', value: 12 },
    ]);
    expect(() => parseDroughtFlag('100:0', {})).toThrow(/length/);
    expect(() => parseDroughtFlag('a', {})).toThrow(/expected/);
  });

  it('measures each distinct shock time, with a direction only when its sweeps agree', () => {
    expect(
      shockTimes([
        { time: 600, kind: 'sweep', side: 'sell', qty: 10 },
        { time: 300, kind: 'sweep', side: 'buy', qty: 10 },
        { time: 600, kind: 'param', agent: 2, name: 'active', value: 0 },
        { time: 900, kind: 'sweep', side: 'buy', qty: 1 },
        { time: 900, kind: 'sweep', side: 'sell', qty: 1 },
        { time: 1200, kind: 'param', agent: 1, name: 'limitRate', value: 1 },
      ]),
    ).toEqual([
      { time: 300, direction: 1 },
      { time: 600, direction: -1 },
      { time: 900, direction: null },
      { time: 1200, direction: null },
    ]);
  });
});
