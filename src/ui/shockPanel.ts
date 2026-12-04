// The Shock box: "Sweep now", and a list of scheduled shocks that applies at reset. See
// docs/DESIGN.md, "Liquidity shocks (phase 6)", UI.
import type { Side } from '../engine/types';
import type { MarketConfig } from '../sim/presets';
import type { Shock, ShockNow } from '../sim/simulation';
import { KINDS } from './params';
import { SWEEP_QTY, droughtRows, kindInfo, rowsToShocks, type AgentKindKey, type ShockRow } from './shockList';

export interface ShockPanelHooks {
  /** The toggles and slider values the next reset will use. */
  config(): MarketConfig;
  /** Fire a shock in the running simulation now. */
  shockNow(shock: ShockNow): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> = {}, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

function numberInput(value: number, opts: { min?: number; max?: number; step?: number; width?: string } = {}): HTMLInputElement {
  const input = el('input', { type: 'number', value: String(value) });
  if (opts.min !== undefined) input.min = String(opts.min);
  if (opts.max !== undefined) input.max = String(opts.max);
  input.step = String(opts.step ?? 'any');
  input.style.width = opts.width ?? '72px';
  return input;
}

function sideSelect(side: Side, onChange: (s: Side) => void): HTMLSelectElement {
  const sel = el('select');
  for (const s of ['sell', 'buy'] as const) sel.add(new Option(s, s, s === side, s === side));
  sel.onchange = () => onChange(sel.value as Side);
  return sel;
}

export class ShockPanel {
  private rows: ShockRow[] = [];
  /** Rows as they were at the last reset, by id: the ones in the current run. */
  private inRun = new Map<number, string>();
  private nextId = 1;
  private readonly list: HTMLTableElement;
  private readonly message: HTMLDivElement;
  private readonly statuses = new Map<number, HTMLElement>();

  constructor(
    root: HTMLElement,
    private readonly hooks: ShockPanelHooks,
  ) {
    const box = el('fieldset', { className: 'shocks' });
    box.append(el('legend', {}, 'Shocks'));

    // Sweep now: a spontaneous shock in the running simulation, logged but not repeated by reset.
    let side: Side = 'sell';
    const qty = numberInput(100, { min: SWEEP_QTY.min, max: SWEEP_QTY.max, step: 1 });
    const fire = el('button', { type: 'button', textContent: 'Sweep now', title: 'Logged in this run; reset does not repeat it' });
    fire.onclick = () => {
      const q = Number(qty.value);
      if (!Number.isInteger(q) || q < SWEEP_QTY.min || q > SWEEP_QTY.max) {
        this.say(`Sweep size must be a whole number from ${SWEEP_QTY.min} to ${SWEEP_QTY.max}.`, true);
        return;
      }
      this.hooks.shockNow({ kind: 'sweep', side, qty: q });
      this.say('');
    };
    box.append(el('div', { className: 'row' }, sideSelect(side, (s) => (side = s)), qty, ' lots ', fire));

    box.append(el('div', { className: 'hint' }, 'Scheduled shocks apply at reset and replay with the seed:'));
    this.list = el('table', { className: 'shock-list' });
    box.append(this.list);

    const addSweep = el('button', { type: 'button', textContent: '+ sweep' });
    addSweep.onclick = () => this.add({ id: this.nextId++, time: this.nextTime(), kind: 'sweep', side: 'sell', qty: 100 });
    const addParam = el('button', { type: 'button', textContent: '+ param' });
    addParam.onclick = () => {
      const k = kindInfo('marketMaker');
      this.add({ id: this.nextId++, time: this.nextTime(), kind: 'param', agent: k.kind, name: 'active', value: 0 });
    };
    const dTime = numberInput(600, { min: 0 });
    const dLen = numberInput(30, { min: 1, width: '52px' });
    const addDrought = el('button', { type: 'button', textContent: '+ drought' });
    addDrought.title = 'Maker active 0 (if toggled on) and noise limitRate 1, restored after the length';
    addDrought.onclick = () => {
      const t = Number(dTime.value);
      const len = Number(dLen.value);
      if (!Number.isFinite(t) || t < 0 || !(len > 0)) {
        this.say('Drought time must be >= 0 and length > 0.', true);
        return;
      }
      for (const r of droughtRows(t, len, this.hooks.config(), () => this.nextId++)) this.rows.push(r);
      this.renderRows();
    };
    box.append(el('div', { className: 'row' }, addSweep, addParam, ' drought at ', dTime, ' s for ', dLen, ' s ', addDrought));

    this.message = el('div', { className: 'message' });
    box.append(this.message);
    root.append(box);
    this.renderRows();
  }

  /**
   * The shocks for a reset with this config, or null (with the reason shown) if a row stops it.
   * On success the rows are marked as being in the new run.
   */
  shocksForReset(config: MarketConfig): Shock[] | null {
    const out = rowsToShocks(this.rows, config);
    if ('error' in out) {
      this.say(`Reset refused. ${out.error}.`, true);
      return null;
    }
    this.inRun = new Map(this.rows.map((r) => [r.id, JSON.stringify(r)]));
    this.say('');
    this.update(0);
    return out.shocks;
  }

  /** Show whether each row in the current run is pending or has fired, as of the display time. */
  update(now: number): void {
    for (const r of this.rows) {
      const span = this.statuses.get(r.id);
      if (!span) continue;
      const text = this.inRun.get(r.id) !== JSON.stringify(r) ? 'next reset' : now >= r.time ? 'fired' : 'pending';
      if (span.textContent !== text) {
        span.textContent = text;
        span.className = `status ${text.replace(' ', '-')}`;
      }
    }
  }

  private say(text: string, error = false): void {
    this.message.textContent = text;
    this.message.classList.toggle('error', error);
  }

  private nextTime(): number {
    return this.rows.length === 0 ? 600 : Math.max(...this.rows.map((r) => r.time)) + 60;
  }

  private add(row: ShockRow): void {
    this.rows.push(row);
    this.renderRows();
  }

  private renderRows(): void {
    this.list.innerHTML = '';
    this.statuses.clear();
    if (this.rows.length === 0) {
      this.list.append(el('tr', {}, el('td', { className: 'empty' }, 'none: this run has no scheduled shocks')));
      return;
    }
    for (const row of this.rows) {
      const changed = () => this.update(-Infinity);
      const time = numberInput(row.time, { min: 0 });
      time.onchange = () => {
        row.time = Number(time.value);
        changed();
      };
      const cells: Array<Node | string> = [time, ' s '];
      if (row.kind === 'sweep') {
        const qty = numberInput(row.qty, { min: SWEEP_QTY.min, max: SWEEP_QTY.max, step: 1, width: '60px' });
        qty.onchange = () => {
          row.qty = Number(qty.value);
          changed();
        };
        cells.push(
          'sweep ',
          sideSelect(row.side, (s) => {
            row.side = s;
            changed();
          }),
          qty,
          ' lots',
        );
      } else {
        const agent = el('select');
        for (const k of KINDS) agent.add(new Option(k.label, k.kind, k.kind === row.agent, k.kind === row.agent));
        const param = el('select');
        const value = numberInput(row.value, { width: '60px' });
        const fillParams = () => {
          const specs = kindInfo(row.agent).specs;
          param.innerHTML = '';
          for (const s of specs) param.add(new Option(s.label, s.name, s.name === row.name, s.name === row.name));
          const spec = specs.find((s) => s.name === row.name) ?? specs[0]!;
          row.name = spec.name;
          value.min = String(spec.min);
          value.max = String(spec.max);
          value.step = String(spec.step);
        };
        fillParams();
        agent.onchange = () => {
          row.agent = agent.value as AgentKindKey;
          const spec = kindInfo(row.agent).specs[0]!;
          row.name = spec.name;
          row.value = kindInfo(row.agent).defaults[spec.name]!;
          value.value = String(row.value);
          fillParams();
          changed();
        };
        param.onchange = () => {
          row.name = param.value;
          row.value = kindInfo(row.agent).defaults[row.name]!;
          value.value = String(row.value);
          fillParams();
          changed();
        };
        value.onchange = () => {
          row.value = Number(value.value);
          changed();
        };
        cells.push(agent, ' ', param, ' = ', value);
      }
      const remove = el('button', { type: 'button', textContent: '×', title: 'Remove (applies at reset)' });
      remove.onclick = () => {
        this.rows = this.rows.filter((r) => r !== row);
        this.renderRows();
      };
      const status = el('span', { className: 'status' });
      this.statuses.set(row.id, status);
      this.list.append(el('tr', {}, el('td', {}, ...cells), el('td', {}, status), el('td', {}, remove)));
    }
    this.update(-Infinity);
  }
}
