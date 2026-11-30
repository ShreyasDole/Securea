-- Core mutable state for the Financial Twin. Lives in schema `app`, which load.ts never drops.
-- Every file in src/db/schema runs on every start, in filename order, so each must be idempotent.

CREATE TABLE IF NOT EXISTS app.change_sets (
  id                  text PRIMARY KEY,
  title               text NOT NULL,
  source_type         text NOT NULL CHECK (source_type IN ('DOCUMENT','MANUAL','SYNC','AGENT','TWIN_CREATE')),
  source_ref          text,
  status              text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','REJECTED','APPLIED')),
  approval_request_id text,
  created_by          text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  applied_at          timestamptz
);

CREATE TABLE IF NOT EXISTS app.changes (
  id            serial PRIMARY KEY,
  change_set_id text NOT NULL REFERENCES app.change_sets(id) ON DELETE CASCADE,
  op            text NOT NULL CHECK (op IN ('UPDATE','INSERT','DELETE')),
  table_name    text NOT NULL,
  key           jsonb NOT NULL,
  field         text,
  old_value     jsonb,
  new_value     jsonb,
  row           jsonb
);
CREATE INDEX IF NOT EXISTS changes_set_idx ON app.changes (change_set_id);

CREATE TABLE IF NOT EXISTS app.field_lineage (
  id            serial PRIMARY KEY,
  table_name    text NOT NULL,
  key           jsonb NOT NULL,
  field         text NOT NULL,
  value         jsonb,
  source_type   text NOT NULL,
  source_ref    text,
  change_set_id text,
  recorded_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lineage_lookup_idx ON app.field_lineage (table_name, field);

CREATE SEQUENCE IF NOT EXISTS app.audit_seq;
CREATE TABLE IF NOT EXISTS app.audit_events (
  audit_id    text PRIMARY KEY DEFAULT ('AE' || lpad(nextval('app.audit_seq')::text, 7, '0')),
  ts          timestamptz NOT NULL DEFAULT now(),
  user_id     text,
  role_id     text,
  action      text NOT NULL,
  entity_type text,
  entity_id   text,
  outcome     text NOT NULL CHECK (outcome IN ('ALLOWED','DENIED','BLOCKED')),
  reason      text
);

CREATE SEQUENCE IF NOT EXISTS app.activity_seq;
CREATE TABLE IF NOT EXISTS app.activity_events (
  activity_id   text PRIMARY KEY DEFAULT ('AC' || lpad(nextval('app.activity_seq')::text, 7, '0')),
  ts            timestamptz NOT NULL DEFAULT now(),
  actor_type    text NOT NULL CHECK (actor_type IN ('USER','SYSTEM','AGENT')),
  actor_user_id text,
  activity_type text NOT NULL,
  entity_type   text,
  entity_id     text,
  summary       text NOT NULL
);

CREATE TABLE IF NOT EXISTS app.llm_usage (
  id            serial PRIMARY KEY,
  ts            timestamptz NOT NULL DEFAULT now(),
  model         text NOT NULL,
  purpose       text NOT NULL,
  input_tokens  integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  cost_usd      double precision NOT NULL DEFAULT 0
);
