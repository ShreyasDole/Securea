-- The write layer for document-driven Twin edits: change sets, field lineage, approval requests and their decisions, and the audit log.
CREATE TABLE IF NOT EXISTS app.local_change_sets (
  id text PRIMARY KEY, title text, source_type text, source_ref text, status text NOT NULL, approval_request_id text,
  created_by text, created_at text, applied_at text
);
CREATE TABLE IF NOT EXISTS app.local_changes (
  id serial PRIMARY KEY, change_set_id text NOT NULL, op text NOT NULL, table_name text NOT NULL, key jsonb NOT NULL,
  field text, old_value jsonb, new_value jsonb, row jsonb
);
CREATE INDEX IF NOT EXISTS local_changes_set ON app.local_changes (change_set_id);
CREATE TABLE IF NOT EXISTS app.local_lineage (
  id serial PRIMARY KEY, table_name text, key jsonb, field text, value jsonb, source_type text, source_ref text, change_set_id text, recorded_at text
);
CREATE TABLE IF NOT EXISTS app.local_approvals (
  id text PRIMARY KEY, policy_id text, action_type text, subject_type text, subject_id text, requested_by text, requester_role text,
  requested_at text, approvals_required int, approver_roles text, status text NOT NULL, decided_at text, decision_note text,
  sla_hours int, linked_doc_id text, payload jsonb, change_set_id text
);
CREATE INDEX IF NOT EXISTS local_approvals_status ON app.local_approvals (status);
CREATE TABLE IF NOT EXISTS app.local_approval_decisions (
  id serial PRIMARY KEY, request_id text NOT NULL, decider text NOT NULL, decider_role text, decision text NOT NULL, note text, decided_at text
);
CREATE TABLE IF NOT EXISTS app.local_audit (
  id serial PRIMARY KEY, ts text, user_id text, role_id text, action text, entity_type text, entity_id text, outcome text, reason text
);
