// Text for the status line, tape and agent table.
import type { AgentId } from '../engine/types';
import type { IncomingOrder } from '../sim/logBook';
import type { LogEvent } from '../sim/simulation';

export type AgentNames = (id: AgentId) => string;

export function describeEvent(e: LogEvent, name: AgentNames): string {
  switch (e.kind) {
    case 'accepted':
      return `accepted #${e.orderId}: ${name(e.agent)} limit ${e.side} ${e.qty} @ ${e.price}`;
    case 'trade':
      return `trade ${e.qty} @ ${e.price}: ${name(e.takerAgent)} ${e.aggressor}s #${e.takerOrderId} against ${name(e.makerAgent)} #${e.makerOrderId}`;
    case 'cancelled':
      return `cancelled #${e.orderId}: ${name(e.agent)}, ${e.remaining} lots`;
    case 'rejected':
      return `rejected: ${name(e.agent)}, ${e.reason}`;
    case 'param':
      return `parameter: ${name(e.agent)} ${e.name} = ${e.value}`;
    case 'fundamental':
      return `fundamental value: ${e.value.toFixed(2)}`;
  }
}

export function describeIncoming(o: Readonly<IncomingOrder>, name: AgentNames, done: boolean): string {
  const what = o.kind === 'market' ? `market ${o.side}` : `limit ${o.side} @ ${o.price}`;
  const size = o.qty === null ? '' : ` ${o.qty}`;
  const levels = `${o.levels} level${o.levels === 1 ? '' : 's'}`;
  let s = `${done ? 'Last order' : 'Incoming'}: ${name(o.agent)} ${what}${size} (#${o.orderId}), filled ${o.filled} over ${levels}`;
  if (o.cancelled > 0) s += `, ${o.cancelled} cancelled unfilled`;
  return s;
}

export const fmtTime = (t: number): string => t.toFixed(3);
export const fmtInt = (n: number): string => n.toLocaleString('en-US');
