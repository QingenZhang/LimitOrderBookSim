# lob-sim

Limit order book simulation. The spec is docs/DESIGN.md. Read it before changing anything.

## Commands
- npm run dev        start the Vite dev server
- npm test           run Vitest once
- npm run typecheck  tsc --noEmit
- npm run sim        headless run (scripts/run.ts)
- npm run agents     phase 4 agent-effect check (scripts/agents.ts)
- npm run experiments  phase 5 starter experiments (scripts/experiments.ts)
- npm run shocks     phase 6a liquidity-shock experiments (scripts/shocks.ts)

## Rules
- Work on one milestone phase at a time. Do not start the next phase until the current one's acceptance criteria pass.
- src/engine imports nothing outside src/engine. No DOM, no clock, no randomness.
- Prices and quantities are integers. Never use floats in the book.
- Never call Math.random in src/. Use the seeded Rng.
- Engine changes need a test first. Run npm test and npm run typecheck before saying a task is done.
- If the spec is ambiguous or wrong, stop and ask. Then update docs/DESIGN.md in the same change.
