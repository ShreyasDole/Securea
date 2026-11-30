-- Investment decisions: a proposal moving from the portfolio manager to a reconciled trade, with its full trail.
CREATE SEQUENCE IF NOT EXISTS app.decision_seq START 1;
CREATE TABLE IF NOT EXISTS app.decisions (
  id text PRIMARY KEY, type text NOT NULL, title text NOT NULL, portfolio_id text NOT NULL, stage text NOT NULL,
  created_by text NOT NULL, created_at text NOT NULL, updated_at text NOT NULL, rationale text NOT NULL DEFAULT '',
  body jsonb NOT NULL, consents jsonb NOT NULL DEFAULT '{}'::jsonb, outcome text
);
CREATE INDEX IF NOT EXISTS decisions_stage ON app.decisions (stage);
CREATE TABLE IF NOT EXISTS app.decision_events (
  id serial PRIMARY KEY, decision_id text NOT NULL, at text NOT NULL, actor_id text, actor_role text, action text NOT NULL,
  from_stage text, to_stage text, note text
);
CREATE INDEX IF NOT EXISTS decision_events_decision ON app.decision_events (decision_id);
