import { describe, expect, it } from 'vitest';
import { Scheduler } from '../src/sim/scheduler';

describe('scheduler', () => {
  it('pops wake-ups in time order', () => {
    const s = new Scheduler();
    s.push(3, 1);
    s.push(1, 2);
    s.push(2, 3);
    expect([s.pop()?.agentId, s.pop()?.agentId, s.pop()?.agentId]).toEqual([2, 3, 1]);
    expect(s.pop()).toBeUndefined();
  });

  it('breaks time ties by insertion sequence', () => {
    const s = new Scheduler();
    s.push(5, 9);
    s.push(5, 4);
    s.push(5, 7);
    s.push(1, 1);
    expect([1, 2, 3, 4].map(() => s.pop()!.agentId)).toEqual([1, 9, 4, 7]);
  });

  it('stays ordered over many random pushes and pops', () => {
    const s = new Scheduler();
    let x = 12345;
    const next = () => (x = (x * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let i = 0; i < 500; i++) s.push(Math.floor(next() * 50), i);
    let prev = { time: -1, seq: -1 };
    while (s.size > 0) {
      const w = s.pop()!;
      expect(w.time > prev.time || (w.time === prev.time && w.seq > prev.seq)).toBe(true);
      prev = w;
    }
  });
});
