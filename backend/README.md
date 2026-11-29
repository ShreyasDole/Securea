# SECUREA backend

TypeScript service: embedded Postgres (PGlite), a deterministic calculation layer, a permission-checked tool
registry, and a conversation agent (Gemini function calling, with an offline planner when no key is set).

```
npm run load     # rebuild the Twin store from data/*.csv (about 7 s)
npm test         # answer-key + access-control regression tests
npm run dev      # API on :4000
```

Set `GEMINI_API_KEY` (and optionally `GEMINI_MODEL`, default `gemini-3.5-flash`) to use Gemini. Without a key the
offline planner answers through the same tools, so the product runs end to end.

## How a question is answered
1. `POST /api/chat` with header `x-user-id` (demo auth) and `{ message, investorId?, history? }`.
2. The agent loads the user's role and grants, then lets the model pick tools (`src/tools`).
3. Every tool checks access, runs deterministic SQL or calculation code, and returns data for the model plus
   UI blocks for the screen. The model writes the explanation; it never produces numbers.
4. Events stream back as server-sent events: `step`, `block`, `text`, `sources`, `followups`, `done`.

## Layout
- `src/db` loader (types from the data dictionary) and resolved views
- `src/domain` valuation, returns (monthly Modified Dietz), mandate engine, data-quality detectors, rebalance
- `src/auth` principal, access rules, PII masking
- `src/tools` the agent's tools; `src/agent` Gemini loop, prompt, offline planner
- `data/` the dataset (originals plus additions; see `data/CHANGELOG.md` once generated)
- `scripts/` probes: `ask.ts <user> "<question>" [investor]`, `probe.ts` (detectors vs answer key), `perf.ts`
