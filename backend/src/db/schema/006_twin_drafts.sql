-- Financial Twins being created (before activation).
CREATE TABLE IF NOT EXISTS app.twin_drafts (
  id text PRIMARY KEY, investor_id text NOT NULL, name text, status text NOT NULL, change_set_id text, approval_request_id text,
  input jsonb NOT NULL, document_ids jsonb NOT NULL DEFAULT '[]'::jsonb, created_by text, created_at text, updated_at text
);
