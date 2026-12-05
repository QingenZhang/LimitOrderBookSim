// Agent toggles and parameter sliders. See docs/DESIGN.md, "Visualisation" and "Agents" (phase 4 conventions).
// Toggles apply at reset. A slider changes a running agent at once, through Simulation.setParam,
// which logs the change. Reset starts the new run with the current toggles and slider values.
import type { ParamSpec, Params } from '../agents/agent';
import { INFORMED_DEFAULTS, INFORMED_PARAM_SPECS } from '../agents/informed';
import { MARKET_MAKER_DEFAULTS, MARKET_MAKER_PARAM_SPECS } from '../agents/marketMaker';
import { MOMENTUM_DEFAULTS, MOMENTUM_PARAM_SPECS } from '../agents/momentum';
import { NOISE_DEFAULTS, NOISE_PARAM_SPECS } from '../agents/noise';
import { AGENT_IDS, type AgentKind, type MarketConfig } from '../sim/presets';

export interface KindInfo {
  kind: 'noise' | AgentKind;
  label: string;
  id: number;
  specs: readonly ParamSpec[];
  defaults: Readonly<Params>;
  paramsKey: 'noiseParams' | 'marketMakerParams' | 'momentumParams' | 'informedParams';
}

export const KINDS: readonly KindInfo[] = [
  { kind: 'noise', label: 'Noise', id: AGENT_IDS.noise, specs: NOISE_PARAM_SPECS, defaults: NOISE_DEFAULTS, paramsKey: 'noiseParams' },
  {
    kind: 'marketMaker',
    label: 'Market maker',
    id: AGENT_IDS.marketMaker,
    specs: MARKET_MAKER_PARAM_SPECS,
    defaults: MARKET_MAKER_DEFAULTS,
    paramsKey: 'marketMakerParams',
  },
  { kind: 'momentum', label: 'Momentum', id: AGENT_IDS.momentum, specs: MOMENTUM_PARAM_SPECS, defaults: MOMENTUM_DEFAULTS, paramsKey: 'momentumParams' },
  { kind: 'informed', label: 'Informed', id: AGENT_IDS.informed, specs: INFORMED_PARAM_SPECS, defaults: INFORMED_DEFAULTS, paramsKey: 'informedParams' },
];

export interface ParamPanelHooks {
  /** Whether the agent is in the current run. */
  isRunning(id: number): boolean;
  /** Change a running agent's parameter now. */
  setParam(id: number, name: string, value: number): void;
}

export class ParamPanel {
  private readonly enabled: Record<AgentKind, boolean> = { marketMaker: false, momentum: false, informed: false };
  private readonly values = new Map<string, Params>(KINDS.map((k) => [k.kind, { ...k.defaults }]));
  private readonly sections = new Map<string, HTMLElement>();

  constructor(
    private readonly root: HTMLElement,
    private readonly hooks: ParamPanelHooks,
  ) {
    for (const k of KINDS) root.append(this.build(k));
  }

  /** The starting configuration for the next reset. */
  config(): MarketConfig {
    const config: MarketConfig = { ...this.enabled };
    for (const k of KINDS) {
      const specs = new Set(k.specs.map((s) => s.name));
      const params = Object.fromEntries(Object.entries(this.values.get(k.kind)!).filter(([n]) => specs.has(n)));
      (config as Record<string, unknown>)[k.paramsKey] = params;
    }
    return config;
  }

  /** Mark each section as running or not, after a reset. */
  refresh(): void {
    for (const k of KINDS) {
      const on = this.hooks.isRunning(k.id);
      this.sections.get(k.kind)!.classList.toggle('off', !on);
      this.sections.get(k.kind)!.title = on ? 'Running: sliders change it now' : 'Not running: settings apply at reset';
    }
  }

  private build(k: KindInfo): HTMLElement {
    const box = document.createElement('fieldset');
    const legend = document.createElement('legend');
    if (k.kind === 'noise') {
      legend.textContent = `${k.label} (always on)`;
    } else {
      const kind = k.kind;
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = this.enabled[kind];
      check.onchange = () => (this.enabled[kind] = check.checked);
      const label = document.createElement('label');
      label.append(check, ` ${k.label}`);
      label.title = 'Applies at reset';
      legend.append(label);
    }
    box.append(legend);

    for (const spec of k.specs) {
      const row = document.createElement('label');
      row.className = 'param';
      const name = document.createElement('span');
      name.textContent = spec.label;
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = String(spec.min);
      slider.max = String(spec.max);
      slider.step = String(spec.step);
      slider.value = String(this.values.get(k.kind)![spec.name]);
      const out = document.createElement('output');
      out.textContent = slider.value;
      slider.oninput = () => (out.textContent = slider.value);
      // Log a change once the slider is released, not on every pixel of a drag.
      slider.onchange = () => {
        const value = Number(slider.value);
        this.values.get(k.kind)![spec.name] = value;
        if (this.hooks.isRunning(k.id)) this.hooks.setParam(k.id, spec.name, value);
      };
      row.append(name, slider, out);
      box.append(row);
    }
    this.sections.set(k.kind, box);
    return box;
  }
}
