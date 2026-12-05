# lob-sim

A browser-based agent simulation of a single-instrument limit order book. Agents trade through a deterministic price-time-priority matching engine, and a live view shows spread, depth and price impact as they emerge. Every run is reproducible from one integer seed.

The full spec, including the milestone plan and the conventions settled so far, is [docs/DESIGN.md](docs/DESIGN.md).

## Status

| Phase | | State |
| --- | --- | --- |
| 1 | Matching engine | Done |
| 2 | Simulation loop, seeded RNG, noise agent, headless runner | Done |
| 3 | Live visualisation with per-event single-step | Done |
| 4 | Strategic agents (market maker, momentum, informed) | Done |
| 5 | Metrics and experiments | Done |
| 6 | Stretch: liquidity shocks (6a) | 6a done. Circuit breaker (6b), parameter sweeps and replay not started |

Agents: a zero-intelligence noise trader (always on), a market maker, a momentum trader and an informed trader who sees a hidden fundamental value.

## Getting started

Requires Node.js (developed on Node 22).

```bash
npm install
```

```bash
npm run dev
```

Then open the URL Vite prints. Other commands:

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the Vite dev server |
| `npm test` | Run the Vitest suite once (`npm run test:watch` to watch) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run build` | Typecheck, then build the browser bundle |
| `npm run sim` | Headless run (`scripts/run.ts`) |
| `npm run agents` | Phase 4 check: each agent's effect on the market over several seeds (`scripts/agents.ts`) |
| `npm run experiments` | Phase 5: the three starter experiments, a comparison table and `out/experiments.csv` (`scripts/experiments.ts`) |
| `npm run shocks` | Phase 6a: three liquidity-shock experiments, `out/shocks.csv` and `out/shock_curves.csv` (`scripts/shocks.ts`) |

## Headless runs

```bash
npm run sim -- --seeds 1,2,3 --events 100000
```

Options: `--seed N` or `--seeds a,b,c` (default `1`), `--events N`, the number of event-log entries to run (default 100,000), and `--agents mm,momentum,informed` to add strategic agents (the default is noise only). It prints one row per seed with trade count, mean, median and max spread, minimum depth, final mid and the event-log hash, plus realised volatility and tracking error when agents are on, and exits non-zero if the book was ever one-sided or crossed.

```bash
npm run agents
```

Runs each strategic agent against the population it was added to, over seeds 1, 2 and 3, and prints the metric it should move: the market maker narrows the quoted spread, momentum raises realised volatility, and the informed trader pulls mid toward the fundamental value.

```bash
npm run experiments
```

Runs the three starter experiments (market maker on, informed wake rate 1 to 3, momentum on), each as a base and a variant arm over seeds 1, 2 and 3 for 3,000 simulated seconds. Prints one row per experiment, seed and metric with the expected and observed direction, and writes every metric for every run to `out/experiments.csv`: quoted and effective spread, depth within 5 ticks, realised volatility and excess kurtosis, tracking error, the price impact curve by order size, and the market maker's PnL split into spread capture, adverse selection and inventory drift. Options: `--seeds a,b,c`, `--seconds N`, `--out path`. An unexpected direction is reported, not treated as a failure.

## Liquidity shocks

Shocks are off by default. A shock is either a sweep (one market order from a shock account, agent 5) or a scheduled parameter change; a drought is the maker withdrawing and the noise trader's limit-order rate dropping to 1 per second for 30 s.

```bash
npm run shocks
```

Runs three experiments over seeds 1, 2 and 3 with the shock at 600 s: the market maker as shock absorber (the acceptance check: it must lower the peak spread after a 100-lot sell sweep on every seed), a drought against a sweep, and sweeps of 25 to 200 lots. Prints a comparison table and a sweep-size summary, and writes `out/shocks.csv` and seed-averaged before-and-after curves to `out/shock_curves.csv`. Options: `--seeds`, `--time`, `--qty`, `--drought-length`, `--sizes`. It exits non-zero only if the acceptance check fails.

```bash
npm run sim -- --agents mm --shock 600:sweep:sell:100 --drought 1200
```

`--shock time:sweep:side:qty` and `--shock time:param:agent:name:value` (agents `noise`, `mm`, `momentum`, `informed`) can be repeated, and `--drought time[:length]` adds a drought. Any shock switches to the market preset. With shocks the run lasts until the last shock plus 180 s unless `--seconds N` or `--events N` is given, and a table of shock-response metrics is printed per seed and shock time: peak spread, spread excess, one-sided time, depth trough, recovery half-lives, impact and the maker's PnL over the 60 s after the shock.

## The browser view

Four panels: a depth ladder, a mid-price chart with the spread shaded, a trade tape and an agent table. The view replays the event log with a cursor, so a single step is one log entry and a market order can be watched walking the ladder one maker fill at a time.

| Key | Action |
| --- | --- |
| Space | Play / pause |
| → | Step one event |
| M | Run to the next market order |
| R | Reset with the current seed |

Speed is set in events per frame. The same seed always replays the same run, and the view never changes what the simulation does.

The agents panel has a toggle per strategic agent, applied at reset, and sliders for each agent's key parameters. A slider on a running agent changes it at once and the change is logged, so the run stays replayable. The price chart overlays the hidden fundamental value as a dashed line.

The Shock box has a "Sweep now" button, which fires a sweep at once (logged, but not repeated by reset), and a list of scheduled shocks: sweeps, parameter changes and a drought shortcut. The list applies at reset, so the same seed, settings and list replay the same run. Each row shows whether it is pending, has fired, or will apply at the next reset. The chart marks sweeps with a solid violet line and scheduled parameter shocks with a dashed one.

## Layout

```
src/
  engine/   matching engine: types, book, engine. Imports nothing outside src/engine
  sim/      scheduler, seeded RNG, simulation loop, presets, log hash, display book
  agents/   agent interface and one file per agent
  metrics/  collectors that read the event log, the phase 5 experiments and the phase 6a shock experiments
  ui/       canvas panels and the playback player
  main.ts   browser entry
scripts/run.ts      headless entry
scripts/agents.ts   phase 4 agent-effect check
scripts/experiments.ts  phase 5 starter experiments
scripts/shocks.ts       phase 6a liquidity-shock experiments
test/            unit, property, reference-model and determinism tests
docs/DESIGN.md   the spec
```

Dependencies point one way: `ui` and `metrics` depend on `sim`, `sim` and `agents` depend on `engine`, and `engine` depends on nothing.

## Design rules

- Prices are integer ticks and quantities integer lots. No floats in the book.
- The engine has no DOM, clock or randomness. All randomness comes from the seeded `Rng` in `src/sim/rng.ts`; `Math.random` is never used in `src/`.
- The event log is the single source of truth. The UI, trade tape and replay are derived from it.

## Testing

- Unit tests for every engine rule and edge case.
- fast-check property tests that check the book invariants (never crossed, quantity conserved, FIFO within a level) after every message.
- A naive reference engine in `test/referenceEngine.ts`. Both engines get the same random message sequences and must emit identical event streams.
- Determinism tests: the same seed gives the same event-log hash, a different seed a different one, and committed golden hashes (noise only, and all agents) catch unintended behaviour changes.
- Agents and metrics in small scripted scenarios with hand-computed values, the phase 4 agent-effect check, and an exact reconciliation of maker PnL against its decomposition.

## Contributing

Read [docs/DESIGN.md](docs/DESIGN.md) and [CLAUDE.md](CLAUDE.md) first. Work one milestone phase at a time, write engine tests before engine changes, and run `npm test` and `npm run typecheck` before calling something done. If the spec is ambiguous or wrong, raise it and update the design doc in the same change.
