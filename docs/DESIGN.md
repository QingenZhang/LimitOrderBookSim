# Limit Order Book Sim: Design Doc

## Overview

A browser-based agent simulation of a single-instrument limit order book. Agents with simple strategies trade through a price-time-priority matching engine, and the UI shows spread, depth and price impact as they emerge.

This doc is the build spec for development in Claude Code. Each phase in Milestones has acceptance criteria that can be checked by running tests or a seeded simulation.

**Goals**

- A correct, deterministic matching engine that runs headless.
- Every run reproducible from a single integer seed.
- A live view that makes the microstructure watchable, including single-stepping.
- A small agent interface, so a new strategy is one file.
- Metrics good enough to state a hypothesis, change one parameter and read the answer off a chart.

**Non-goals**

- Real market data, multiple instruments, or any backend or networking.
- Latency modelling, fees, or exchange-specific order types (iceberg, pegged, auctions).
- Performance tuning beyond smooth playback. Correctness and clarity come first.

## Tech stack and repo layout

TypeScript in the browser with no backend. The engine and simulation are plain modules that also run under Node for tests and batch runs.

| Concern | Choice |
| --- | --- |
| Language | TypeScript, `strict` on |
| Build and dev server | Vite |
| Tests | Vitest, with fast-check for property tests |
| Rendering | Canvas 2D, no chart library |
| UI framework | None. Plain DOM for controls |
| Headless runner | Node script run with `tsx` |

```
lob-sim/
  CLAUDE.md
  docs/DESIGN.md          this doc
  src/
    engine/               matching engine, zero dependencies
      types.ts
      book.ts
      engine.ts
    sim/                  clock, RNG, scheduler, run loop
      rng.ts
      scheduler.ts
      simulation.ts
    agents/               one file per agent
      agent.ts            interface
      noise.ts
      marketMaker.ts
      momentum.ts
      informed.ts
      shock.ts            shock account (phase 6)
    metrics/              collectors that consume the event stream
    ui/                   canvas panels and controls
    main.ts               browser entry
  scripts/run.ts          headless entry
  test/
```

## Architecture

Dependencies point one way: `ui` and `metrics` depend on `sim`, `sim` and `agents` depend on `engine`, and `engine` depends on nothing. The engine never imports the DOM, a clock or a random number generator.

```
ui ──────┐
metrics ─┼──> sim ──> engine
agents ──┘     │
               └──> agents (via the Agent interface)
```

One tick of the simulation runs in this order:

1. The scheduler pops the next wake-up, ordered by `(time, sequence)`.
2. The simulation calls that agent's `onWake` with a read-only book view.
3. The agent returns zero or more messages (limit, market, cancel) and its next wake-up time.
4. The simulation submits each message to the engine.
5. The engine returns a list of events (`accepted`, `trade`, `cancelled`, `rejected`).
6. The simulation appends the events to the log, routes fills to the agents involved, and passes them to the metric collectors.
7. The UI reads state once per animation frame. It never drives the simulation directly.

The event log is the single source of truth. Metrics, the trade tape and replay are all derived from it.

## Data model

Prices are integer ticks and sizes are integer lots. No floats enter the book. Time is a float in abstract seconds and is only used for ordering and metrics.

```ts
type Side = 'buy' | 'sell';
type OrderId = number;   // assigned by the engine, monotonically increasing
type AgentId = number;

type Message =
  | { kind: 'limit';  agent: AgentId; side: Side; price: number; qty: number }
  | { kind: 'market'; agent: AgentId; side: Side; qty: number }
  | { kind: 'cancel'; agent: AgentId; orderId: OrderId };

interface RestingOrder {
  id: OrderId;
  agent: AgentId;
  side: Side;
  price: number;
  remaining: number;
  seq: number;           // arrival sequence, defines time priority
}

type EngineEvent =
  | { kind: 'accepted';  orderId: OrderId; agent: AgentId; side: Side; price: number; qty: number }
  | { kind: 'trade';     price: number; qty: number; aggressor: Side;
      takerAgent: AgentId; takerOrderId: OrderId; makerAgent: AgentId; makerOrderId: OrderId }
  | { kind: 'cancelled'; orderId: OrderId; agent: AgentId; remaining: number }
  | { kind: 'rejected';  agent: AgentId; reason: string };

interface BookView {
  bestBid(): number | null;
  bestAsk(): number | null;
  mid(): number | null;
  depth(side: Side, levels: number): Array<{ price: number; qty: number }>;
}
```

Book structure: each side keeps a map from price to a FIFO queue of resting orders, plus a sorted list of live prices. A separate `Map<OrderId, RestingOrder>` gives O(1) cancel lookup. Start with the simplest structure that passes the tests. Optimise only if playback stutters.

## Matching engine spec

The engine exposes one method, `submit(message): EngineEvent[]`, plus a read-only `BookView`. It is synchronous and deterministic.

**Rules**

- Price-time priority: best price first, then earliest `seq` within a level.
- A limit order that crosses the spread matches against the opposite side until it is filled or no longer crosses. Any remainder rests at its limit price.
- A market order matches until it is filled or the opposite side is empty. Any unfilled remainder is cancelled, never rested.
- Trades execute at the resting order's price.
- Partial fills keep the resting order's time priority.
- Cancel removes the remaining quantity. An agent can only cancel its own orders.

**Invariants** (checked by property tests after every message)

- The book is never crossed or locked: `bestBid < bestAsk` whenever both exist.
- Quantity is conserved: submitted quantity equals filled plus resting plus cancelled.
- No resting order has `remaining <= 0`, and no price level is empty.
- Within a level, orders are in ascending `seq`.
- Every trade has equal quantity on the taker and maker side.

**Edge cases**

- `qty <= 0`, non-integer price or quantity, or `price <= 0`: reject.
- Cancel of an unknown, already filled or foreign order: reject.
- Market order against an empty side: emit one `cancelled` event for the full quantity.
- Self-trade: allowed in v1. See Open questions.

**Conventions** (settled in phase 1, where the rules above left a choice)

- Every valid limit or market order gets a new `OrderId`, and `seq` equals that id. Rejected messages consume no id.
- A limit order emits `accepted` first, then its trades. A remainder rests silently.
- A market order emits no `accepted` event, since it has no price. It emits its trades, then one `cancelled` event for any remainder.
- `trade` carries `takerOrderId` as well as `makerOrderId`, so the simulation can route `onFill` to the taker by order id.
- Reject reasons are fixed strings (`invalid qty`, `invalid price`, `unknown order`, `not owner`), so two engines can be compared event for event. Quantity is checked before price. A filled, cancelled or market order id counts as unknown.
- For tests and debugging, the engine also exposes `levels(side)` (every level with its queue, best first) and `getOrder(id)`. Both return copies.

## Simulation loop

A discrete-event loop: time jumps from one wake-up to the next, with no fixed timestep.

- **Scheduler:** a min-heap of `(time, seq, agentId)`. The `seq` tie-break makes ordering deterministic when two wake-ups share a time.
- **RNG:** a small seeded generator (mulberry32 or similar). `Math.random` is banned in `src/`. Each agent gets its own stream derived from the master seed and its id, so adding an agent does not change the other agents' draws.
- **Run control:** `step()` processes one wake-up, `runUntil(time)` and `runEvents(n)` build on it.

**Zero-intelligence noise flow**

The baseline population is a noise trader that places random orders with no view of value. It keeps the book populated and gives the strategic agents something to trade against.

| Parameter | Meaning | Starting value |
| --- | --- | --- |
| `limitRate` | Limit order arrivals per second | 10 |
| `marketRate` | Market order arrivals per second | 1 |
| `cancelRate` | Cancel probability per resting order per second | 0.1 |
| `maxOffset` | Limit price drawn uniformly within this many ticks of the opposite best | 20 |
| `qty` | Order size in lots, uniform | 1 to 10 |
| `initialMid` | Starting mid price in ticks | 10,000 |

The starting values are guesses to tune in phase 2, not calibrated figures. The target is a book that stays two-sided with a spread of a few ticks.

Seed the book before the first event with a ladder of resting orders on both sides, so early market orders have something to hit.

**Conventions** (settled in phase 2, where the text above left a choice)

- `runEvents(n)` counts event-log entries: it processes whole wake-ups until the log has grown by at least `n`. The phase 2 criterion "a 100,000-event run" means 100,000 log entries.
- Every agent first wakes at time 0, in the order agents are listed. A `nextWake` of `Infinity` means never wake again; a `nextWake` before `now` is an error.
- Agents learn their own order ids through `AgentContext.openOrders`, which the simulation fills from the engine on each wake. Agents keep no order bookkeeping.
- Each log entry is `{ time, event }`, with `time` the wake-up that caused it. Determinism is checked with a 64-bit FNV-1a hash of the log (`src/sim/hash.ts`).
- RNG streams come from `deriveSeed(seed, stream, ...keys)`: stream 0 is per agent (keyed by agent id), stream 1 is set-up (the seed ladder).
- The noise flow is one agent. Each wake is one arrival, market with probability `marketRate / (limitRate + marketRate)`, side 50/50, and the next wake is an exponential gap at rate `limitRate + marketRate`. Before the arrival, each of its resting orders is cancelled with probability `1 - exp(-cancelRate * dt)`, where `dt` is the time since its last wake.
- A noise limit price is `k` ticks behind the opposite best, `k` uniform in 1..`maxOffset`, so a limit order never crosses when it is priced. If the opposite side is empty, the reference is one tick beyond the agent's own side's best; if both are empty, the last trade price, else `initialMid`.
- The seed ladder is one order per tick from 1 to `maxOffset` ticks either side of `initialMid`, sizes uniform, owned by the noise agent so it decays by cancellation like other noise orders.
- Tuning result: the starting values above keep the book two-sided with a mean time-weighted spread of about 1.9 ticks over 100,000 events (seeds 1, 2, 3, 7, 2026), so they are kept as the defaults.

## Agents

Every agent implements one interface. An agent sees the book and its own fills, and returns messages plus the time it wants to wake next.

```ts
interface AgentContext {
  now: number;
  book: BookView;
  rng: Rng;
  recentTrades: ReadonlyArray<{ time: number; price: number; qty: number }>;
  openOrders: ReadonlyArray<RestingOrder>;  // this agent's resting orders, ascending id
  fundamental?: number;   // only populated for agents flagged as informed
}

interface Agent {
  id: AgentId;
  name: string;
  onWake(ctx: AgentContext): { messages: Message[]; nextWake: number };
  onFill(fill: { orderId: OrderId; side: Side; price: number; qty: number; time: number }): void;
}
```

The simulation tracks cash and inventory per agent from the event log. Agents do not report their own PnL. `src/sim/ledger.ts` is the only code that turns trades into cash and inventory, and `markToMid` there is the only definition of PnL. The simulation, the display book and metric collectors each keep a `Ledger` fed with the entries they have applied, rather than doing their own accounting.

| Agent | Behaviour | Key parameters |
| --- | --- | --- |
| Noise | Zero-intelligence flow from the previous section | Rates, offset, size |
| Market maker | Quotes a bid and an ask around mid, cancels and re-quotes each wake. Shifts both quotes against its inventory to mean-revert it | Half-spread, quote size, skew per lot, inventory limit |
| Momentum | Computes the return over the last N trades. Sends a market order in that direction when it exceeds a threshold | Lookback N, threshold, order size |
| Informed | Sees a hidden fundamental value that follows a random walk. Trades toward it when it differs from mid by more than a threshold | Threshold, order size, wake rate |

Add them in that order, one at a time, and check each one's effect on the market before adding the next.

**Conventions** (settled before phase 4, where the text above left a choice)

- **Log entries.** `LogEntry.event` is an `EngineEvent` or a simulation event: `{ kind: 'param'; agent; name; value }` for a parameter change, and `{ kind: 'fundamental'; value }` for a step of the hidden value. Both kinds are in the log hash and count toward `runEvents(n)`. The display book ignores `param` entries and records `fundamental` values for the chart overlay. A noise-only run emits neither, so its golden hash is unchanged.
- **Parameters.** An agent exposes `params` (a flat object of numbers) and `paramSpecs` (`name`, `label`, `min`, `max`, `step`, `integer`). `Simulation.setParam(agent, name, value)` checks the value against the spec, applies it, and logs a `param` entry at the current time. It takes effect from the agent's next wake. The UI changes parameters only through `setParam`, and sliders are built from `paramSpecs`, so a new agent needs no UI code.
- **Fundamental value.** The simulation owns it, not an agent. It is a Gaussian random walk in ticks, starting at `initialMid`, that steps by `N(0, sigma²)` at every whole second (default `sigma` 1 tick), drawn from RNG stream 2. It is a float and never enters the book. Its starting value is logged at time 0. Steps are taken lazily: before a wake-up at time `t`, every step at a whole second up to `t` is taken and logged at that second. The market preset always runs it, so turning the informed trader on or off does not change the fundamental path. `AgentContext.fundamental` is set only for agents with `informed: true`.
- **Toggles and presets.** Agent toggles apply at reset. `marketSimulation(seed, config)` builds the noise trader plus whichever strategic agents are enabled, with optional parameter overrides. Agent ids are fixed per type (noise 1, market maker 2, momentum 3, informed 4), so enabling one agent never changes another's RNG stream. The noise trader is always on. Sliders are live. `noiseSimulation` stays as it was and keeps the phase 2 golden hash; the market preset gets its own.
- **Market maker.** Wakes every `requoteInterval` seconds, cancels all its resting orders and quotes again. Its reference price is the mid of the book with its own orders excluded, or the last trade price if that book is not two-sided; with neither it does not quote. It quotes `bid = floor(ref - halfSpread - skew * inventory)` and `ask = ceil(ref + halfSpread - skew * inventory)`, each clamped one tick inside the opposite best of the book without its own orders, so it never takes liquidity. At `|inventory| >= inventoryLimit` it quotes only the side that reduces inventory. It tracks inventory from its own fills.
- **Momentum.** Its return is the change in ticks from the oldest to the newest of the last `lookback` trades (`lookback` is at most 100, the length of `recentTrades`). If the absolute return is at least `threshold`, it sends a market order of `orderSize` in that direction. It wakes every `wakeInterval` seconds.
- **Informed.** Wakes at exponential gaps with rate `wakeRate`. If `fundamental - mid >= threshold` it sends a market buy of `orderSize`, if `<= -threshold` a market sell, and nothing while mid is null.
- **Starting values.** Like the noise rates, these are guesses, not calibrated figures.

| Agent | Parameter | Starting value |
| --- | --- | --- |
| Market maker | `halfSpread`, `quoteSize`, `skew` (ticks per lot), `inventoryLimit`, `requoteInterval` | 1, 5, 0.05, 50, 0.5 s |
| Momentum | `lookback` (trades), `threshold` (ticks), `orderSize`, `wakeInterval` | 20, 3, 5, 1 s |
| Informed | `threshold` (ticks), `orderSize`, `wakeRate` (per second) | 2, 5, 1 |
| Fundamental | `sigma` (ticks per step) | 1 |

- **Phase 4 acceptance check.** Each agent is compared with the population it was added to: the maker against noise only, momentum against noise plus maker, informed against noise, maker and momentum. Each comparison runs headless over seeds 1, 2 and 3, both arms for 3,000 simulated seconds (equal time rather than equal log length, since an agent adds log entries), and every seed must move the metric in the expected direction. `npm run agents` prints the table, and `test/determinism.test.ts` asserts it:

| Agent | Metric | Expected |
| --- | --- | --- |
| Market maker | Quoted spread, time-weighted | Falls |
| Momentum | Realised volatility | Rises |
| Informed | Tracking error: time-weighted mean of `abs(mid - fundamental)` | Falls |

## Visualisation

One page, four panels and a control bar. The render loop reads simulation state once per animation frame and advances the simulation by a number of events set by the speed control.

| Panel | Shows |
| --- | --- |
| Depth ladder | Bid and ask quantity per price level around mid, as horizontal bars. Levels touched in the last frame flash |
| Price chart | Mid price over time with the bid-ask spread shaded. Optional overlay of the hidden fundamental value |
| Trade tape | Scrolling list of recent trades: time, price, size, aggressor side, taker and maker agent |
| Agent table | Per agent: inventory, cash, mark-to-mid PnL, order count |

**Controls**

- Play, pause, single-step, and speed in events per frame.
- Seed input and reset. The same seed must replay the same run.
- A toggle per agent type, and sliders for its key parameters.

Single-step is the main debugging tool for phase 4, so build it in phase 3 and keep it working.

**Conventions** (settled in phase 3, where the text above left a choice)

- The engine fills a whole message in one `submit`, so a wake-up is too coarse to watch a market order walk the book. The UI therefore shows a display book rebuilt from the event log (`src/sim/logBook.ts`) with a cursor, and single-step advances one log entry: one `trade` is one maker fill. When the cursor catches up with the log, the UI runs the next wake-up. `Simulation.step()` is still one wake-up, and the UI never changes what the simulation does: the log matches a headless run with the same seed.
- In the display book, a limit order that crosses is held as the incoming order while its trades replay, and its remainder rests after its last trade, so the view is never crossed. A market order appears with its first trade and ends with its last trade or its `cancelled` remainder. Whether the next entry still belongs to the incoming order is read from the log itself.
- Panels, the trade tape and the agent table all read the display book, so they agree with the cursor rather than the engine. Mid is the engine's `(bid + ask) / 2`, which can be a half tick.
- Extra controls for stepping: "Next market order" runs to just before the first fill of the next market order, and the last entry's levels stay highlighted while paused. Keys: space play/pause, right arrow step, M next market order, R reset.
- Agent toggles and parameter sliders are phase 4, as in Milestones.

**Conventions** (settled in phase 4)

- A panel above the status line has one box per agent type, built from its `paramSpecs`. A checkbox toggles a strategic agent and applies at reset. A slider on a running agent calls `setParam` when it is released, so one drag logs one change. A slider on an agent that is not running only sets its starting value.
- Reset starts the new run from the current toggles and slider values. The same seed with the same settings replays the same run; changes made mid-run are in that run's log, not in the next run's starting settings.
- The price chart overlays the fundamental value as a dashed line, and the status line shows its current value. Fundamental and `param` entries are log entries, so single-step lands on them too.
- `npm run sim -- --agents mm,momentum,informed` runs the market preset headless and adds realised volatility and tracking error to the summary. Without `--agents` it is the phase 2 noise-only run, with the same hashes as before.

## Metrics and experiments

Metric collectors subscribe to the event log and never touch the engine. Each one is a small class with `onEvent` and a `snapshot` method.

| Metric | Definition |
| --- | --- |
| Quoted spread | `bestAsk - bestBid`, time-weighted |
| Effective spread | `2 * abs(tradePrice - midBeforeTrade)`, volume-weighted |
| Depth | Total resting quantity within k ticks of mid, per side |
| Price impact curve | Mean mid move after a market order, bucketed by order size |
| Realised volatility | Standard deviation of mid returns sampled at a fixed interval |
| Agent PnL | Cash plus inventory marked to mid |
| Maker spread capture | Sum over maker fills of the distance between fill price and mid at fill time |
| Maker adverse selection | Sum over maker fills of the mid move against the fill over a horizon h |

Phase 4 needs a few of these to check its agents, so it builds a minimal `src/metrics` early: quoted spread, realised volatility (standard deviation of mid changes in ticks, sampled every second) and tracking error against the fundamental. Collectors read the display book rebuilt from the log (`src/sim/logBook.ts`), never the engine. Phase 5 adds the rest.

Maker PnL should be close to spread capture minus adverse selection, plus inventory drift. If the two components do not roughly reconcile, the accounting has a bug.

**Starter experiments**

- Turn the market maker on and off. Expect a tighter quoted spread with it on.
- Raise the informed trader's wake rate. Expect the maker's adverse selection to rise and its PnL to fall.
- Add the momentum trader. Expect higher realised volatility and fatter return tails.

Each experiment should run headless across several seeds, since one seed proves nothing.

**Conventions** (settled before phase 5, where the text above left a choice)

- **Arrival mid.** A taker order is a market order or a limit order that trades on arrival. Its arrival mid is the mid of the display book just before its first log entry (`accepted` for a limit order, its first `trade` for a market order). Effective spread, price impact, spread capture and adverse selection all measure from the arrival mid, so every fill of one order uses the same reference, however many levels it walks.
- **Mark.** Where a metric needs the mid at some time and the book is one-sided then, it uses the last defined mid instead. Before any mid exists, a fill is marked at its own price. The final mark (the mark after the last entry) values open inventory.
- **Horizon times.** The mid at time `g` is the state after every entry with time `<= g`, as for volatility sampling. A horizon that runs past the end of the log is measured at the final mark.
- **Effective spread.** `2 * abs(price - arrivalMid)` per trade, weighted by trade quantity, over every taker order. Trades with no arrival mid are skipped.
- **Depth.** Within `k = 5` ticks of mid: bid quantity at prices `>= mid - k`, ask quantity at prices `<= mid + k`. Time-weighted per side, with one-sided stretches carrying no weight.
- **Price impact curve.** Market orders only. An order's size is filled plus cancelled quantity. Its impact is `sign * (mark(t + 1) - arrivalMid)`, where `t` is the time of its last fill, `sign` is +1 for a buy and -1 for a sell, and the horizon is 1 second. Buckets by size: 1–2, 3–5, 6–10 and more than 10 lots. Each bucket reports its order count and mean impact. Orders with no arrival mid (the opposite side was empty) are skipped.
- **Return tails.** Excess kurtosis of the same one-second mid changes that realised volatility uses: `m4 / m2² - 3` with central moments divided by `n`. Null with fewer than 4 samples or zero variance.
- **Maker PnL decomposition.** "Maker" is the market-maker agent (id 2). For each of its fills with `s` = +1 if it bought and -1 if it sold, quantity `q`, price `p`, arrival mid `m0` of the taker (or `p` if there is none), and `mh` the mark at the fill time plus `h = 5` seconds:
  - spread capture `= Σ s * q * (m0 - p)`
  - adverse selection `= Σ s * q * (m0 - mh)`
  - inventory drift `= Σ s * q * (mT - mh)`, with `mT` the final mark
  - PnL is `markToMid` of the maker's ledger account at `mT`.
  With these definitions, PnL equals spread capture minus adverse selection plus inventory drift exactly. The experiments record the residual, and a test requires it to be zero to rounding error.
- **Experiments.** `npm run experiments` (`scripts/experiments.ts`) runs each experiment's base and variant arms over seeds 1, 2 and 3, 3,000 simulated seconds per arm. It prints one row per experiment, seed and metric with the expected and observed direction, plus a count per experiment of the seeds that moved as expected. It does not fail when a direction is wrong: the phase 5 criterion is that the experiments run and print, and an unexpected result is a finding. It writes every metric for every arm and seed to `out/experiments.csv`.

| Experiment | Base | Variant | Metrics and expected direction |
| --- | --- | --- | --- |
| Market maker | Noise only | Plus market maker | Quoted spread falls |
| Informed wake rate | All agents | Informed `wakeRate` 1 → 3 | Maker adverse selection rises, maker PnL falls |
| Momentum | Noise and market maker | Plus momentum | Realised volatility rises, excess kurtosis rises |

- **CSV.** One row per experiment, arm (`base` or `variant`) and seed, one column per metric, empty where a metric is null. Columns are fixed in `src/metrics/experiments.ts`.
- **Headless only.** Phase 5 adds no UI. Its metrics are read from the table and the CSV.
- **Phase 5 result.** Over seeds 1, 2 and 3 the maker narrows the quoted spread, a faster informed trader raises the maker's adverse selection and lowers its PnL, and momentum raises realised volatility, on every seed. Momentum *lowers* excess kurtosis on every seed (about 3.8 to 2.6 on average). In absolute terms the tails do get fatter: one-second moves of 3 ticks or more are about twice as common (0.3% to 0.7% of samples). But the share of zero changes falls from about 52% to 46%, so the variance grows faster than the tails, and the share of moves beyond 4 standard deviations stays flat or falls. Excess kurtosis measures tails relative to the variance, so it falls. "Fatter return tails" holds in ticks but not relative to volatility. That is recorded as a finding, not tuned away. The maker PnL residual is exactly zero on every run.

## Liquidity shocks (phase 6)

Phase 6 is optional. This section specifies the liquidity-shock option. Parameter sweeps and event-log replay are not specified yet.

A liquidity shock either asks the book to absorb a burst of flow or removes its supply of liquidity. The questions are how far the book breaks and how it heals: how wide the spread gets, how much depth is lost, how long both take to come back, how much of the mid move is permanent, and what the shock costs the maker.

Phase 6a builds two shocks, a sweep and a withdrawal, plus a shock-response collector and three experiments. Phase 6b adds a maker circuit breaker to study shocks that the market amplifies. 6b is sketched at the end and must be settled here before it is built.

**Shock schedule**

```ts
type Shock =
  | { time: number; kind: 'sweep'; side: Side; qty: number }
  | { time: number; kind: 'param'; agent: AgentId; name: string; value: number };
```

- A sweep is one market order of `qty` lots sent by the shock account (below). A param shock is a parameter change, made through the same path as `setParam` and logged as an ordinary `param` entry.
- `SimulationOptions.shocks` takes a list of shocks. The constructor checks each one and throws on a bad one: `time` finite and `>= 0`, `qty` a positive integer, the agent and parameter exist and the value passes its spec. Shocks are applied in time order. Shocks with the same time are applied in list order.
- Shocks are applied lazily, like fundamental steps. Before a wake-up at time `t`, every pending fundamental step and shock with time `<= t` is applied in time order, with a fundamental step first when the two share a time. A shock is applied with the simulation time set to the shock's time, so its log entries carry that time. The wake-up then runs at `t` and sees the book after the shock. A shock after the last wake-up never fires. In the market preset the noise trader always wakes again, so this does not happen in practice.
- `Simulation.shockNow(shock)` takes a shock without `time`. It applies the shock immediately at `now`, through the same code as a scheduled shock. The UI uses it.
- **Off by default.** With no shock list and no "Sweep now" click, a run has no shocks and is the same as before phase 6, down to its golden hash. The shock settings below (script flags, the `npm run sim` flag and the UI shock list) all default to no shocks, except `npm run shocks`, whose experiments are made of shocks.
- RNG stream 3 is reserved for shock randomness, such as randomly timed shocks. Phase 6a uses none.

**Shock account**

- Agent id 5 (`AGENT_IDS.shock`) is a `ShockAccount` named `shock`. It sends no messages and returns `nextWake: Infinity` at its first wake. Sweeps are sent in its name, so their fills go through the ledger and appear in the agent table like any other agent's.
- The market preset always includes it, listed last, the same way the fundamental always runs. It adds no log entries and its first wake-up comes after all the others at time 0, so the market preset's golden hash must not change. A test asserts this. `noiseSimulation` does not include it.
- It is not a strategic agent: it has no toggle and no parameters.
- `MarketConfig.shocks` passes a shock list through to the simulation.

**Withdrawal**

- The market maker gains a parameter `active` (integer, 0 to 1, default 1). While it is 0, the maker still wakes every `requoteInterval`, cancels its resting quotes and sends no new ones. With the default of 1 nothing changes, so no golden hash moves.
- A withdrawal is a pair of param shocks: one at `T` that removes liquidity, and one at `T + D` that restores it. The standard withdrawal ("drought") sets maker `active` to 0 and noise `limitRate` to 1 at `T`, and sets them back to 1 and 10 at `T + 30`.
- A change to `limitRate` takes effect from the noise trader's next wake. The gap to that wake was already drawn at the old rate, so the change takes hold after one gap. That is accepted.

**Shock response collector**

`new ShockResponse(T, direction)` describes one shock at time `T`. `direction` is +1 for a buy sweep, -1 for a sell sweep, and null for a shock with no direction. It reads the display book like every other collector.

- **Samples.** The book is sampled every 0.1 s from `T - 60` to `T + 120`. A sample at time `g` is the state after every entry with time `<= g`, as for volatility sampling, so the sample at `T` includes the shock. A sample records the spread (null if the book is one-sided), depth (bid plus ask quantity within `k = 5` ticks of mid, as in the Depth metric, null if mid is null) and the mark.
- **Baselines.** The baseline spread and depth are the means of the non-null samples before `T`. `m0` is the mark after every entry with time `< T`.
- **Smoothing.** Recovery is measured on a 1 s rolling mean: the mean of the non-null values among the 10 samples ending at `g`, or null if all 10 are null.
- **Peak spread.** The maximum raw spread over samples in `[T, T + 5)`. If any of those samples is one-sided, the peak is reported as one-sided and compares as infinite.
- **Spread excess.** The sum over samples in `[T, T + 30)` of `0.1 * max(0, spread - baseline)`, in tick-seconds. One-sided samples are skipped.
- **One-sided time.** Seconds in `[T, T + 120]` with a one-sided book (0.1 per sample).
- **Depth trough.** The minimum smoothed depth over `[T, T + 5)`, divided by the baseline depth.
- **Recovery half-lives.**
  - Spread: let `gmax` be the first sample in `[T, T + 5)` where the smoothed spread reaches its maximum `smax`. The half-life is the first `g >= gmax` where the smoothed spread is `<= baseline + 0.5 * (smax - baseline)`, minus `T`.
  - Depth: the same, from the smoothed trough up to `trough + 0.5 * (baseline - trough)`.
  - A half-life is null if there is no gap (`smax <= baseline`, or a trough `>= baseline`) or if the threshold is not reached by `T + 120`. Null smoothed values never count as recovered.
- **Impact.**
  - `peakMoveAbs` is the maximum of `abs(mark(g) - m0)` over samples in `[T, T + 60]`.
  - With a direction, `peakImpact` is the maximum of `direction * (mark(g) - m0)` over the same samples, `permanentImpact` is `direction * (mark(T + 60) - m0)`, and `permanentShare` is `permanentImpact / peakImpact`. Without a direction these are null, and so is `permanentShare` when `peakImpact <= 0`.
- **Maker PnL in the window.** The phase 5 decomposition, restricted to maker fills with time in `[T, T + 60]`, with `mE = mark(T + 60)` in place of the final mark: spread capture and adverse selection are as in phase 5 (horizon `h = 5`), drift is `Σ s * q * (mE - mh)`, and window PnL is `Σ s * q * (mE - p)`. The identity window PnL = capture - adverse selection + drift is exact, and a test requires it. Separately, `carryRevaluation = inv(T-) * (mE - m0)` values the inventory the maker held going in.
- **Event-study curves.** For every sample offset the collector also returns the spread, depth and move (`mark - m0`, multiplied by `direction` when there is one), so a script can average them across seeds.

**Experiments**

`npm run shocks` (`scripts/shocks.ts`) runs each arm over seeds 1, 2 and 3 with the shock at `T = 600` s, which is long after the seed ladder has decayed. Each run lasts `T + 180` s (780 s by default), enough for the 120 s response window plus the 5 s adverse-selection horizon. All sweeps are sell sweeps. The script prints one row per experiment, arm and seed. It writes the scalar metrics to `out/shocks.csv` (one row per experiment, arm and seed) and the seed-averaged event-study curves to `out/shock_curves.csv` (one row per experiment, arm and offset).

| Experiment | Base | Variant | Expected |
| --- | --- | --- | --- |
| Maker as shock absorber | Noise only, 100-lot sweep | Plus market maker, same sweep | Peak spread falls (acceptance) |
| Drought vs sweep | Noise and maker, 100-lot sweep | Noise and maker, standard drought, no sweep | Spread excess rises, peak absolute move rises |
| Sweep size | Noise and maker, sweep of 25, 50, 100, 200 lots | — | Reported. Peak impact per lot is expected to fall as size grows |

- **Flags.** `npm run shocks -- [--seeds 1,2,3] [--time 600] [--qty 100] [--drought-length 30] [--sizes 25,50,100,200]`, parsed in the same way as `npm run agents`. The defaults are the values above.
  - `--time` sets `T` for every experiment and must be at least 60, so the baseline window fits. Values under 300 print a warning that the seed ladder may not have decayed.
  - `--qty` is the sweep size in the absorber and drought-vs-sweep experiments. `--sizes` is the list for the sweep-size experiment. `--drought-length` is `D`.
  - Every metric window stays as specified, relative to `T`.
  - The printed header and both CSVs record the settings used. The acceptance check runs with whatever flags are given, but phase 6a acceptance means the default run.
- **Acceptance.** Phase 6a is done when `npm run shocks` runs all three experiments, prints the table, writes both CSVs, and the maker lowers the peak spread on seeds 1, 2 and 3. The script exits non-zero only if that check fails. The other expectations are printed with a count of seeds that moved as expected and, as in phase 5, an unexpected result is a finding.
- **First look**, from throwaway scripts run while writing this spec. These are not acceptance results.
  - **Maker as absorber** (seeds 1 to 8). With the maker on, the peak spread fell on every seed at 100 and 200 lots and on 7 of 8 at 50 lots. The depth and spread half-lives showed no consistent direction. The maker caps how far the spread blows out, but its 5-lot quotes do not refill the book faster, so "faster recovery" is not an expectation.
  - **Drought vs sweep** (seeds 1 to 6, using maker `quoteSize` 1 in place of `active` 0). The drought gave about four times the spread excess of the sweep and a larger peak absolute move on every seed. A drought lets the mid wander through a thin book for 30 s, which moves it further than a single sweep does.
- **Phase 6a result** (`npm run shocks` with default flags, seeds 1, 2 and 3).
  - **Maker as absorber.** The maker lowered the peak spread on every seed, from 10, 10 and 11 ticks to 3, 3 and 6. Acceptance passes.
  - **Drought vs sweep.** The spread excess rose on every seed, from 9 to 16 tick-seconds after the sweep to 129 to 279 after the drought, and the peak absolute move rose on every seed (from 4.5 to 13.5 ticks to 14.5 to 16). With `active` 0 the maker is gone entirely, so the drought is much harsher than the first look's 1-lot stand-in.
  - **Sweep size.** The mean peak impact grew from 3.3 ticks at 25 lots to 15 ticks at 200 lots, so impact per lot fell from 0.13 to 0.075, as expected. Recovery half-lives showed no clear trend with size.
  - The maker window decomposition residual is exactly zero on every run.

**One-off headless runs**

`npm run sim` takes a repeatable `--shock` flag:

- `--shock 600:sweep:sell:100` gives a sweep: time, `sweep`, side, quantity.
- `--shock 600:param:mm:active:0` gives a param shock: time, `param`, agent, parameter, value. The agent is named as in `--agents` (`noise`, `mm`, `momentum`, `informed`).
- `--drought 600` adds the four param shocks of a standard drought at that time. `--drought 600:45` sets its length to 45 s.
- Any `--shock` or `--drought` switches to the market preset, even without `--agents`, since the noise-only preset has no shock account. A noise-only run without these flags keeps its phase 2 hashes. A param shock for an agent that is not enabled, or one that fails the parameter's spec, is an error before the run starts.
- A new `--seconds N` flag runs to simulated time `N` instead of a log length. With shocks and neither `--seconds` nor `--events`, the run lasts until the last shock time plus 180 s. With `--events`, any shock that did not fire is reported as such.
- Besides the usual summary, the output has one row per seed and distinct shock time with the shock-response metrics. The direction comes from the sweeps at that time if they all share a side, and is null otherwise.

**UI**

- A Shock box sits next to the agent boxes, with a side selector, a quantity input (1 to 500) and a "Sweep now" button that calls `shockNow`. The sweep lands at the simulation's `now`, which can be slightly ahead of the display cursor. It appears when the cursor reaches it.
- A withdrawal from the UI uses the existing sliders: maker `active` and noise `limitRate`. These are ordinary logged `param` changes.
- The price chart draws a vertical marker at the time of each market order from the shock account.
- **Shock list.** The Shock box also holds a list of scheduled shocks. Each row has a time and a kind. A sweep row has a side and quantity. A param row has an agent (any agent type, enabled or not), a parameter picked from its `paramSpecs`, and a value checked against that spec. Rows can be added, edited and removed. "Add drought" adds the standard drought's rows at a chosen time and length; if the maker is toggled off, only the noise rows are added. The list starts empty.
- The list applies at reset, like toggles: reset passes it to `marketSimulation` as `MarketConfig.shocks`, and it is kept for the next reset like slider values. Editing it mid-run does not change the current run. If a row names an agent that is toggled off, reset is refused with a message naming the row. So the same seed, settings and list replay the same run.
- While a run plays, each row shows whether it is pending or has fired. The price chart draws a dashed marker at each scheduled param shock's time; sweeps get the solid marker above.
- "Sweep now" clicks and slider drags are not scheduled shocks. They are in that run's log, but reset does not repeat them, and a rerun of the seed will not contain them. To make a shock repeatable, add it to the list.

**Conventions** (settled in phase 6a, where the text above left a choice)

- **Shocks after the last wake-up.** `runUntil(t)` processes wake-ups only, so a shock at a time after the last wake-up up to `t` stays pending until the next `step`, as fundamental steps do. `Simulation.pendingShocks()` lists the shocks not yet applied.
- **Depth while one-sided.** Depth is null when mid is null, and smoothing skips nulls, so the depth trough and depth half-life only see two-sided samples. When a sweep empties a side, one-sided time is the measure of that, not the depth trough.
- **`npm run sim` with shocks.** `--seconds` wins over `--events` if both are given. A shock-response row is printed for every `--shock` time and for each `--drought` at its start only, since the restore is part of the drought rather than a shock of its own. A one-sided book after a wake-up is reported as a note, not a failure, when shocks are scheduled, because a sweep can empty a side on purpose. Without shock flags the runner and its hashes are as before.
- **Shock CSVs.** A one-sided peak spread is written as `inf`. `out/shocks.csv` also has the baselines and the maker window columns (`makerFills` to `makerCarryRevaluation`). `out/shock_curves.csv` has one row per experiment, arm and offset with the seed list, and mean spread, depth and move over the seeds where each is defined.
- **UI details.** The Shock box is built after the agent boxes in the same panel. A row edited after reset shows `next reset` until the following reset. Param shocks and Sweep now do not move the sliders: a slider shows the starting value for the next run, as before. The agent table names agent 5 `shock`.

**Phase 6b sketch: circuit breaker (settle before building)**

The question for 6b: does a maker that steps back under stress make a shock deeper, and can momentum turn a recoverable sweep into a cascade? A starting design, to be confirmed here before any code:

- Give the maker `breakerMove` (ticks, 0 means off), `breakerWindow` (s) and `breakerPause` (s). At each wake, if the reference price has moved by at least `breakerMove` within the last `breakerWindow`, the maker stops quoting (as with `active` 0) for `breakerPause` seconds. The maker never sets its own parameters, so this state is internal and is not logged.
- The experiment would compare noise, maker and momentum with a 100-lot sweep, breaker off against breaker on. It would report peak impact, spread excess, one-sided time and momentum volume after the shock. The direction is an open question, and the result is the finding.

## Testing strategy

The engine carries most of the testing weight, because every later phase trusts it.

- **Unit tests:** one per rule and edge case in the engine spec, written before the implementation.
- **Property tests:** fast-check generates random sequences of valid and invalid messages. After every message, assert all engine invariants.
- **Reference model:** a deliberately naive engine (one unsorted array, linear scans) in `test/`. Property tests feed both engines the same sequence and require identical event streams.
- **Determinism test:** run the simulation twice with the same seed and compare a hash of the event log. Run it once with a different seed and require a different hash.
- **Golden run:** commit the event-log hash for one fixed seed and configuration. An unintended behaviour change breaks it. Update it deliberately when behaviour is meant to change.
- **Agents and metrics:** small scripted scenarios with hand-computed expected values, such as one maker fill followed by a known mid move.

The UI is checked by eye. No UI tests in v1.

## Milestones

Six phases, built in order. A phase is finished only when its acceptance criteria pass.

| Phase | Build | Done when |
| --- | --- | --- |
| 1. Matching engine | `src/engine`, unit tests, property tests, reference model | All invariants hold over at least 1,000 random sequences, and the event stream matches the reference model |
| 2. Simulation loop | Scheduler, seeded RNG, noise agent, headless runner | A 100,000-event run keeps a two-sided, uncrossed book, and the same seed gives the same event-log hash |
| 3. Live visualisation | Four panels, play, pause, step, speed, seed and reset | A market order can be single-stepped and seen walking the ladder level by level |
| 4. Strategic agents | Market maker, then momentum, then informed, each with toggles and sliders | Each agent changes at least one metric in the expected direction when switched on (see the phase 4 acceptance check in Agents) |
| 5. Metrics and experiments | Collectors, impact curve, maker PnL decomposition, multi-seed headless runs | The three starter experiments run from one command and print a comparison table |
| 6. Stretch | Liquidity shocks, parameter sweeps, event-log replay | Optional. Pick by interest. Liquidity shocks: see the phase 6a acceptance in Liquidity shocks (6a done) |

Phases 1 and 2 have no UI. Resist drawing anything until the phase 2 criteria pass.

## Claude Code handoff

Save this doc as `docs/DESIGN.md` in an empty repo, add the `CLAUDE.md` below, and run one phase per session.

**CLAUDE.md** — see the repo root.

**First prompt**

```
Read docs/DESIGN.md. Scaffold the repo per the Tech stack section, then implement
Phase 1 only: types, book, engine, unit tests for every rule and edge case, the
naive reference engine in test/, and fast-check property tests for the invariants.
Write the tests before the implementation. Stop when the Phase 1 acceptance
criteria pass and show me the test output.
```

**Prompts for later phases**

Use the same pattern for each phase: name the phase, point at its sections, and restate its acceptance criteria as the stopping condition. Start a fresh session per phase so the context holds the spec and the current code, not the history of earlier phases.

For phases 3 and 4, review in the browser yourself. The acceptance criteria there are visual, and Claude Code cannot see the canvas unless you give it a screenshot.

## Open questions

Each question has a default, so development is not blocked. Change the default here before the phase that depends on it.

| Question | Default | Affects |
| --- | --- | --- |
| Self-trade prevention? | Off. An agent can trade with itself | Phase 1 |
| Do agents see the book with a delay? | No. Zero latency | Phase 2 |
| How does the fundamental value move? | Gaussian random walk in ticks, one step per second. Settled: see Agents, phase 4 conventions | Phase 4 |
| Is there an inventory or cash limit per agent? | Maker has an inventory limit, at which it quotes only the reducing side. Others are unconstrained | Phase 4 |
| Are agent parameters editable mid-run? | Yes, via sliders. A change is logged as a `param` entry so replays stay exact. Agent toggles apply at reset | Phase 4 |
| What horizon h for adverse selection? | 5 seconds of simulated time. Settled: see Metrics and experiments, phase 5 conventions | Phase 5 |
| Where do headless results go? | CSV in `out/`, one row per seed and configuration. Settled: `out/experiments.csv`, see phase 5 conventions | Phase 5 |
| How are shocks introduced? | Sweeps are market orders from a shock account (agent 5). Withdrawals are scheduled `param` changes. Runs without shocks keep their golden hashes. Settled: see Liquidity shocks | Phase 6 |
| Can the UI trigger a shock? | Yes, through `shockNow`, which logs it like a scheduled shock. Stream 3 is reserved for random shock timing | Phase 6 |
| What is the pre-shock baseline? | The 60 s before the shock, with the shock at 600 s | Phase 6 |
| What shock settings are there? | Off by default. `npm run shocks` takes flags with the spec values as defaults, `npm run sim` takes `--shock`, `--drought` and `--seconds`, and the UI has a shock list that applies at reset. Settled: see Liquidity shocks | Phase 6 |
| What is the phase 6a acceptance criterion? | The maker lowers the peak spread after a 100-lot sweep on seeds 1, 2 and 3. Recovery speed is reported, not required, because a first look showed no consistent effect | Phase 6 |
