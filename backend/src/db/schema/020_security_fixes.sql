-- Security fixes: NBA dismissal feedback (not an offer), and id sequences for Create Twin / documents.
CREATE TABLE IF NOT EXISTS app.nba_feedback (
  id          bigserial PRIMARY KEY,
  nba_id      text NOT NULL,
  investor_id text NOT NULL,
  action_type text NOT NULL,
  outcome     text NOT NULL CHECK (outcome IN ('DECLINED','IGNORED')),
  reason      text,
  actor       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);