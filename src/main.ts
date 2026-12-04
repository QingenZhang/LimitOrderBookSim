// Browser entry: four panels and a control bar. See docs/DESIGN.md, "Visualisation".
// The render loop reads state once per animation frame; when playing it advances the
// simulation by `speed` log entries first. The UI never changes what the simulation does.
import type { AgentId } from './engine/types';
import { markToMid } from './sim/ledger';
import { ChartPanel } from './ui/chart';
import { describeEvent, describeIncoming, fmtInt, fmtTime, type AgentNames } from './ui/format';
import { LadderPanel } from './ui/ladder';
import { ParamPanel } from './ui/params';
import { ShockPanel } from './ui/shockPanel';
import { AGENT_IDS } from './sim/presets';
import type { ChartMarker } from './ui/chart';
import { Player } from './ui/player';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const SPEEDS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 5000];
const TAPE_ROWS = 60;

const playBtn = $<HTMLButtonElement>('play');
const speedSel = $<HTMLSelectElement>('speed');
const seedInput = $<HTMLInputElement>('seed');
const status = $<HTMLDivElement>('status');
const tape = $<HTMLTableElement>('tape');
const agentsTable = $<HTMLTableElement>('agents');

for (const s of SPEEDS) speedSel.add(new Option(String(s), String(s), s === 20, s === 20));

const ladder = new LadderPanel($<HTMLCanvasElement>('ladder'));
const chart = new ChartPanel($<HTMLCanvasElement>('chart'));
let player = new Player(1);
const params = new ParamPanel($<HTMLDivElement>('params'), {
  isRunning: (id) => player.sim.agentList().some((a) => a.id === id),
  setParam: (id, name, value) => {
    player.setParam(id, name, value);
    dirty = true;
  },
});
const shocks = new ShockPanel($<HTMLDivElement>('params'), {
  config: () => params.config(),
  shockNow: (shock) => {
    player.shockNow(shock);
    dirty = true;
  },
});
let playing = false;
let dirty = true;

let names: AgentNames = () => '';
/** Start a new run from the toggles, sliders and shock list. Refused (returns false) if a shock row is invalid. */
function reset(): boolean {
  const config = params.config();
  const scheduled = shocks.shocksForReset(config);
  if (scheduled === null) return false;
  const seed = Math.trunc(Number(seedInput.value));
  seedInput.value = String(Number.isFinite(seed) ? seed : 1);
  player = new Player(Number(seedInput.value), { ...config, shocks: scheduled });
  params.refresh();
  // Show the seed ladder at once; stepping starts at the first wake-up.
  player.advance(player.view.pending);
  player.touched = [];
  const known = new Map<AgentId, string>(player.sim.agentList().map((a) => [a.id, a.name]));
  known.set(AGENT_IDS.shock, 'shock');
  names = (id) => `${known.get(id) ?? 'agent'}#${id}`;
  ladder.reset();
  dirty = true;
  return true;
}

/** Sweep markers from the log, and dashed markers for this run's scheduled param shocks. */
function markers(): ChartMarker[] {
  const out: ChartMarker[] = player.sweeps.map((time) => ({ time, kind: 'sweep' }));
  for (const s of player.config.shocks ?? []) if (s.kind === 'param') out.push({ time: s.time, kind: 'param' });
  return out;
}

function setPlaying(on: boolean): void {
  playing = on;
  playBtn.textContent = on ? 'Pause' : 'Play';
}

playBtn.onclick = () => setPlaying(!playing);
$<HTMLButtonElement>('step').onclick = () => {
  setPlaying(false);
  player.step();
  dirty = true;
};
$<HTMLButtonElement>('next-market').onclick = () => {
  setPlaying(false);
  player.toNextMarket();
  dirty = true;
};
$<HTMLButtonElement>('reset').onclick = () => {
  setPlaying(false);
  reset();
};
seedInput.onkeydown = (e) => {
  if (e.key === 'Enter') {
    setPlaying(false);
    reset();
  }
};
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) {
    if (e.target.type !== 'range' && e.target.type !== 'checkbox') return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') return; // arrow keys move the slider
  }
  if (e.key === ' ') playBtn.click();
  else if (e.key === 'ArrowRight') $<HTMLButtonElement>('step').click();
  else if (e.key === 'm' || e.key === 'M') $<HTMLButtonElement>('next-market').click();
  else if (e.key === 'r' || e.key === 'R') $<HTMLButtonElement>('reset').click();
  else return;
  e.preventDefault();
});
window.addEventListener('resize', () => (dirty = true));

function renderStatus(): void {
  const v = player.view;
  const lastEntry = player.sim.log[v.cursor - 1];
  const lines = [
    `seed ${player.seed}   t = ${fmtTime(v.now)} s   event ${fmtInt(v.cursor)} of ${fmtInt(player.sim.log.length)} logged   ` +
      `bid ${v.bestBid() ?? '-'}  ask ${v.bestAsk() ?? '-'}  spread ${spread()}`,
    `last event: ${lastEntry ? describeEvent(lastEntry.event, names) : '(none)'}` +
      (v.fundamental === null ? '' : `   fundamental ${v.fundamental.toFixed(2)}`),
  ];
  const taker = v.lastTaker;
  status.innerHTML = '';
  status.append(lines.join('\n'));
  if (taker) {
    const span = document.createElement('span');
    span.className = v.incoming ? 'incoming' : '';
    span.textContent = '\n' + describeIncoming(taker, names, !v.incoming);
    status.append(span);
  }
}

function spread(): string {
  const b = player.view.bestBid();
  const a = player.view.bestAsk();
  return b === null || a === null ? '-' : String(a - b);
}

function renderTape(): void {
  const rows = player.view.recentTrades.slice(-TAPE_ROWS).reverse();
  const html = ['<tr><th>time</th><th>price</th><th>qty</th><th class="l">aggressor</th><th class="l">taker</th><th class="l">maker</th></tr>'];
  for (const t of rows) {
    html.push(
      `<tr><td>${fmtTime(t.time)}</td><td>${t.price}</td><td>${t.qty}</td><td class="l ${t.aggressor}">${t.aggressor}</td>` +
        `<td class="l">${names(t.takerAgent)}</td><td class="l">${names(t.makerAgent)}</td></tr>`,
    );
  }
  tape.innerHTML = html.join('');
}

function renderAgents(): void {
  const v = player.view;
  const mid = v.mid();
  const ids = new Set<AgentId>([...player.sim.agentList().map((a) => a.id), ...v.agents()]);
  const html = ['<tr><th class="l">agent</th><th>inventory</th><th>cash</th><th>PnL (mid)</th><th>orders</th><th>resting</th></tr>'];
  for (const id of [...ids].sort((a, b) => a - b)) {
    const a = v.account(id);
    const pnl = mid === null ? '-' : fmtInt(markToMid(a, mid));
    html.push(
      `<tr><td class="l">${names(id)}</td><td>${fmtInt(a.inventory)}</td><td>${fmtInt(a.cash)}</td><td>${pnl}</td>` +
        `<td>${fmtInt(a.orders)}</td><td>${fmtInt(a.open)}</td></tr>`,
    );
  }
  agentsTable.innerHTML = html.join('');
}

function frame(): void {
  if (playing) {
    player.advance(Number(speedSel.value));
    dirty = true;
  }
  if (dirty) {
    ladder.render(player.view, player.touched);
    chart.render(player.series, player.view.now, markers());
    shocks.update(player.view.now);
    renderStatus();
    renderTape();
    renderAgents();
    dirty = false;
  }
  requestAnimationFrame(frame);
}

reset();
requestAnimationFrame(frame);
