# SECUREA backend

TypeScript service: PostgreSQL, a deterministic calculation layer, a permission-checked tool
registry, and a conversation agent (Gemini function calling, with an offline planner when no key is set).

```
npm run db:init     # create the database if missing and apply migrations (connection from .env: PG_*)
npm run load        # (re)load the reference data from data/*.csv into schema public
npm run db:status   # which migrations have run
npm test            # answer-key + access-control regression tests (own test databases, never your real one)
npm run dev         # API on :4000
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

## Database
- Connection settings are `PG_USER`, `PG_PASSWORD`, `PG_HOST`, `PG_PORT`, `PG_DB_NAME` in `backend/.env`.
- Schema `app` holds everything the product writes (documents, change sets, audit, monitor snapshots, reports, twin drafts,
  investment decisions). It is created by versioned files in `src/db/schema/` (`001_...sql`, `002_...sql`), each applied once and
  recorded in `app.schema_migrations`. To change the schema add a new numbered file; editing one that has run is refused.
- Schema `public` holds the reference data, built from `data/*.csv` by `npm run load` in a single transaction (a failed load leaves
  the previous data in place). Approved Twin edits and document-driven changes are re-applied on top after every load.
- Tests use `<PG_DB_NAME>_test` and throwaway `securea_test_*` databases that they create and drop themselves. A test run refuses to
  touch a database whose name does not contain "test".
