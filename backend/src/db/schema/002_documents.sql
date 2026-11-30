-- Uploaded documents (statements, KYC forms, profile workbooks), their extraction and the comparison against the Twin.
CREATE TABLE IF NOT EXISTS app.documents (
  id text PRIMARY KEY, file_name text NOT NULL, sha256 text NOT NULL UNIQUE, mime text, size integer,
  uploaded_by text, investor_id text, account_id text, doc_type text NOT NULL, period_start text, period_end text,
  status text NOT NULL, source_id text, notes text, uploaded_at text, created_at text NOT NULL,
  extraction jsonb, compare jsonb
);
CREATE INDEX IF NOT EXISTS documents_investor ON app.documents (investor_id);
