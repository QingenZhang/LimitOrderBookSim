// Wake-up queue. See docs/DESIGN.md, "Simulation loop": a min-heap of (time, seq, agentId).
import type { AgentId } from '../engine/types';

export interface Wake {
  time: number;
  seq: number; // insertion order, breaks ties between equal times
  agentId: AgentId;
}

const before = (a: Wake, b: Wake): boolean => a.time < b.time || (a.time === b.time && a.seq < b.seq);

export class Scheduler {
  private readonly heap: Wake[] = [];
  private nextSeq = 0;

  get size(): number {
    return this.heap.length;
  }

  push(time: number, agentId: AgentId): void {
    const heap = this.heap;
    heap.push({ time, seq: this.nextSeq++, agentId });
    let i = heap.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!before(heap[i]!, heap[parent]!)) break;
      [heap[i], heap[parent]] = [heap[parent]!, heap[i]!];
      i = parent;
    }
  }

  peek(): Wake | undefined {
    return this.heap[0];
  }

  pop(): Wake | undefined {
    const heap = this.heap;
    const top = heap[0];
    const last = heap.pop();
    if (top === undefined || last === undefined || heap.length === 0) return top;
    heap[0] = last;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < heap.length && before(heap[l]!, heap[m]!)) m = l;
      if (r < heap.length && before(heap[r]!, heap[m]!)) m = r;
      if (m === i) break;
      [heap[i], heap[m]] = [heap[m]!, heap[i]!];
      i = m;
    }
    return top;
  }
}
