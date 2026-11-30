-- The live Financial Twin monitor: per-client snapshots, change events, market intelligence and its refresh state.
CREATE TABLE IF NOT EXISTS app.client_snapshots (
  snapshot_id bigserial PRIMARY KEY, investor_id text NOT NULL, state_hash text NOT NULL,
  state jsonb NOT NULL, series jsonb NOT NULL DEFAULT '[]'::jsonb, brief jsonb,
  health int NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), last_checked timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS client_snapshots_inv ON app.client_snapshots (investor_id, snapshot_id DESC);
CREATE TABLE IF NOT EXISTS app.client_events (
  event_id bigserial PRIMARY KEY, investor_id text NOT NULL, kind text NOT NULL, severity text NOT NULL,
  title text NOT NULL, detail text NOT NULL, evidence jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS client_events_inv ON app.client_events (investor_id, event_id DESC);
CREATE TABLE IF NOT EXISTS app.market_intel (
  intel_id bigserial PRIMARY KEY, portfolio_id text, headline text NOT NULL, summary text NOT NULL,
  sentiment text NOT NULL, impact text NOT NULL, affects jsonb NOT NULL DEFAULT '[]'::jsonb, source text,
  sources jsonb NOT NULL DEFAULT '[]'::jsonb, source_match text, dedupe_key text NOT NULL, fetched_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dedupe_key)
);
CREATE TABLE IF NOT EXISTS app.market_refresh (
  portfolio_id text PRIMARY KEY, last_attempt timestamptz NOT NULL DEFAULT now(), last_ok timestamptz, status text, detail text
);
