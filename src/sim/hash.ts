// Event-log hash for determinism and golden-run tests. Not cryptographic.
import type { LogEntry } from './simulation';

/**
 * Hash a log as 64 bits (two independent 32-bit FNV-1a lanes), hex encoded.
 * Each entry is serialised with a fixed field order, so equal logs give equal hashes.
 */
export function hashLog(log: readonly LogEntry[]): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (const { time, event: e } of log) {
    let s: string;
    switch (e.kind) {
      case 'accepted':
        s = `A|${e.orderId}|${e.agent}|${e.side}|${e.price}|${e.qty}`;
        break;
      case 'trade':
        s = `T|${e.price}|${e.qty}|${e.aggressor}|${e.takerAgent}|${e.takerOrderId}|${e.makerAgent}|${e.makerOrderId}`;
        break;
      case 'cancelled':
        s = `C|${e.orderId}|${e.agent}|${e.remaining}`;
        break;
      case 'rejected':
        s = `R|${e.agent}|${e.reason}`;
        break;
      case 'param':
        s = `P|${e.agent}|${e.name}|${e.value}`;
        break;
      case 'fundamental':
        s = `F|${e.value}`;
        break;
    }
    s = `${time}|${s};`;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      a = Math.imul(a ^ c, 0x01000193);
      b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 15);
    }
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}
