-- PF-01/02/03: one write layer, one approvals system, one lineage, one audit trail.
--
-- Before this migration there were two write layers: the Twin write layer (app.change_sets, app.changes,
-- app.field_lineage, app.audit_events from 001) and a stand-in used by document proposals and Create Twin
-- (app.local_* from 003). From here on everything writes to the 001 tables plus the unified approval tables below.
-- The app.local_* tables are kept (read-only history) and their rows are copied across, idempotently, by
-- app.sync_local_write_layer(). The function is also called by a seeder on every start, so rows written by an
-- older build after this migration ran are still picked up. Nothing writes to app.local_* any more.

-- ── sequences: ids are never "highest id + 1" ──────────────────────────────────
CREATE SEQUENCE IF NOT EXISTS app.change_set_seq;
CREATE SEQUENCE IF NOT EXISTS app.approval_request_seq;
CREATE SEQUENCE IF NOT EXISTS app.change_set_apply_seq;

-- ── unified approval requests and their decision log ─────────────────────────────
CREATE TABLE IF NOT EXISTS app.approval_requests (
  id                 text PRIMARY KEY,
  policy_id          text,
  action_type        text NOT NULL,
  subject_type       text NOT NULL,
  subject_id         text NOT NULL,
  requested_by       text NOT NULL,
  requester_role     text,
  requested_at       timestamptz NOT NULL DEFAULT now(),
  approvals_required integer NOT NULL DEFAULT 1 CHECK (approvals_required >= 1),
  approver_roles     text[] NOT NULL,
  status             text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  sla_hours          integer NOT NULL DEFAULT 24,
  sla_due_at         timestamptz NOT NULL,
  decided_at         timestamptz,
  decided_by         text,
  decision_note      text,
  linked_doc_id      text,
  change_set_id      text,
  payload            jsonb NOT NULL DEFAULT '{}'::jsonb,
  migrated_from      text
);
CREATE INDEX IF NOT EXISTS approval_requests_status_idx ON app.approval_requests (status, requested_at);
CREATE INDEX IF NOT EXISTS approval_requests_doc_idx ON app.approval_requests (linked_doc_id);
CREATE INDEX IF NOT EXISTS approval_requests_subject_idx ON app.approval_requests (subject_type, subject_id);

CREATE TABLE IF NOT EXISTS app.approval_decisions (
  id           bigserial PRIMARY KEY,
  request_id   text NOT NULL REFERENCES app.approval_requests(id) ON DELETE CASCADE,
  decider      text NOT NULL,
  decider_role text,
  decision     text NOT NULL CHECK (decision IN ('APPROVE','REJECT')),
  note         text,
  decided_at   timestamptz NOT NULL DEFAULT now(),
  legacy_ref   text,
  UNIQUE (request_id, decider)
);
CREATE UNIQUE INDEX IF NOT EXISTS approval_decisions_legacy_idx ON app.approval_decisions (legacy_ref) WHERE legacy_ref IS NOT NULL;

-- ── write-layer extensions ─────────────────────────────────────────────────────
-- applied_seq gives replay a strict order even when two sets share an applied_at timestamp.
ALTER TABLE app.change_sets ADD COLUMN IF NOT EXISTS applied_seq bigint;
ALTER TABLE app.changes ADD COLUMN IF NOT EXISTS legacy_ref text;
ALTER TABLE app.field_lineage ADD COLUMN IF NOT EXISTS legacy_ref text;
ALTER TABLE app.audit_events ADD COLUMN IF NOT EXISTS legacy_ref text;
CREATE UNIQUE INDEX IF NOT EXISTS changes_legacy_idx ON app.changes (legacy_ref) WHERE legacy_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS field_lineage_legacy_idx ON app.field_lineage (legacy_ref) WHERE legacy_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS audit_events_legacy_idx ON app.audit_events (legacy_ref) WHERE legacy_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS lineage_source_idx ON app.field_lineage (source_type, source_ref);
CREATE INDEX IF NOT EXISTS change_sets_replay_idx ON app.change_sets (status, applied_at, applied_seq);

-- Sets applied before this migration get an order from their applied_at.
UPDATE app.change_sets s SET applied_seq = o.n
  FROM (SELECT id, row_number() OVER (ORDER BY applied_at, id) AS n FROM app.change_sets WHERE status = 'APPLIED' AND applied_seq IS NULL) o
 WHERE s.id = o.id;

-- ── idempotent copy of the stand-in write layer ──────────────────────────────────
CREATE OR REPLACE FUNCTION app.sync_local_write_layer() RETURNS integer LANGUAGE plpgsql AS $fn$
DECLARE
  copied integer := 0;
  n integer;
  hi bigint;
BEGIN
  IF to_regclass('app.local_change_sets') IS NULL THEN
    RETURN 0;
  END IF;

  INSERT INTO app.change_sets (id, title, source_type, source_ref, status, approval_request_id, created_by, created_at, applied_at)
  SELECT l.id, COALESCE(l.title, l.id),
         CASE WHEN l.source_type IN ('DOCUMENT','MANUAL','SYNC','AGENT','TWIN_CREATE') THEN l.source_type ELSE 'MANUAL' END,
         l.source_ref,
         CASE WHEN l.status IN ('PROPOSED','APPROVED','REJECTED','APPLIED') THEN l.status ELSE 'PROPOSED' END,
         l.approval_request_id, COALESCE(l.created_by, 'SYSTEM'),
         COALESCE(NULLIF(l.created_at, '')::timestamptz, now()), NULLIF(l.applied_at, '')::timestamptz
    FROM app.local_change_sets l
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; copied := copied + n;

  INSERT INTO app.changes (change_set_id, op, table_name, key, field, old_value, new_value, row, legacy_ref)
  SELECT l.change_set_id, l.op, l.table_name, l.key, l.field, l.old_value, l.new_value, l.row, 'local_changes:' || l.id
    FROM app.local_changes l
    JOIN app.change_sets s ON s.id = l.change_set_id
   ORDER BY l.id
  ON CONFLICT (legacy_ref) WHERE legacy_ref IS NOT NULL DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; copied := copied + n;

  INSERT INTO app.field_lineage (table_name, key, field, value, source_type, source_ref, change_set_id, recorded_at, legacy_ref)
  SELECT l.table_name, COALESCE(l.key, '{}'::jsonb), l.field, l.value, COALESCE(l.source_type, 'MANUAL'), l.source_ref, l.change_set_id,
         COALESCE(NULLIF(l.recorded_at, '')::timestamptz, now()), 'local_lineage:' || l.id
    FROM app.local_lineage l
   WHERE l.table_name IS NOT NULL AND l.field IS NOT NULL
   ORDER BY l.id
  ON CONFLICT (legacy_ref) WHERE legacy_ref IS NOT NULL DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; copied := copied + n;

  INSERT INTO app.approval_requests (id, policy_id, action_type, subject_type, subject_id, requested_by, requester_role, requested_at,
                                     approvals_required, approver_roles, status, sla_hours, sla_due_at, decided_at, decision_note,
                                     linked_doc_id, change_set_id, payload, migrated_from)
  SELECT l.id, l.policy_id, COALESCE(l.action_type, 'UNKNOWN'), COALESCE(l.subject_type, 'CHANGE_SET'), COALESCE(l.subject_id, l.change_set_id, l.id),
         COALESCE(l.requested_by, 'SYSTEM'), l.requester_role, COALESCE(NULLIF(l.requested_at, '')::timestamptz, now()),
         GREATEST(COALESCE(l.approvals_required, 1), 1), string_to_array(COALESCE(l.approver_roles, ''), ';'),
         CASE WHEN l.status IN ('PENDING','APPROVED','REJECTED') THEN l.status ELSE 'PENDING' END,
         COALESCE(l.sla_hours, 24),
         COALESCE(NULLIF(l.requested_at, '')::timestamptz, now()) + make_interval(hours => COALESCE(l.sla_hours, 24)),
         NULLIF(l.decided_at, '')::timestamptz, l.decision_note, l.linked_doc_id, l.change_set_id, COALESCE(l.payload, '{}'::jsonb), 'local_approvals'
    FROM app.local_approvals l
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; copied := copied + n;

  INSERT INTO app.approval_decisions (request_id, decider, decider_role, decision, note, decided_at, legacy_ref)
  SELECT l.request_id, l.decider, l.decider_role, l.decision, l.note, COALESCE(NULLIF(l.decided_at, '')::timestamptz, now()), 'local_approval_decisions:' || l.id
    FROM app.local_approval_decisions l
    JOIN app.approval_requests r ON r.id = l.request_id
   WHERE l.decision IN ('APPROVE','REJECT')
   ORDER BY l.id
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; copied := copied + n;

  -- the decider of a migrated final decision, for the unified decided_by column
  UPDATE app.approval_requests r SET decided_by = d.decider
    FROM (SELECT DISTINCT ON (request_id) request_id, decider FROM app.approval_decisions ORDER BY request_id, decided_at DESC, id DESC) d
   WHERE r.id = d.request_id AND r.migrated_from = 'local_approvals' AND r.status <> 'PENDING' AND r.decided_by IS NULL;

  INSERT INTO app.audit_events (ts, user_id, role_id, action, entity_type, entity_id, outcome, reason, legacy_ref)
  SELECT COALESCE(NULLIF(l.ts, '')::timestamptz, now()), l.user_id, l.role_id, COALESCE(l.action, 'UNKNOWN'), l.entity_type, l.entity_id,
         CASE WHEN l.outcome IN ('ALLOWED','DENIED','BLOCKED') THEN l.outcome ELSE 'ALLOWED' END, l.reason, 'local_audit:' || l.id
    FROM app.local_audit l
   ORDER BY l.id
  ON CONFLICT (legacy_ref) WHERE legacy_ref IS NOT NULL DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; copied := copied + n;

  -- migrated APPLIED sets join the replay order after anything already ordered
  SELECT COALESCE(MAX(applied_seq), 0) INTO hi FROM app.change_sets;
  UPDATE app.change_sets s SET applied_seq = hi + o.n
    FROM (SELECT id, row_number() OVER (ORDER BY applied_at, id) AS n FROM app.change_sets WHERE status = 'APPLIED' AND applied_seq IS NULL) o
   WHERE s.id = o.id;

  -- sequences continue after the migrated ids (CS001 / AR001 style), so a new id can never collide with an old one
  SELECT COALESCE(MAX(NULLIF(regexp_replace(id, '\D', '', 'g'), '')::bigint), 0) INTO hi FROM app.change_sets WHERE id ~ '^CS\d+$';
  IF hi > 0 THEN PERFORM setval('app.change_set_seq', GREATEST(hi, (SELECT last_value FROM app.change_set_seq))); END IF;
  SELECT COALESCE(MAX(NULLIF(regexp_replace(id, '\D', '', 'g'), '')::bigint), 0) INTO hi FROM app.approval_requests WHERE id ~ '^AR\d+$';
  IF hi > 0 THEN PERFORM setval('app.approval_request_seq', GREATEST(hi, (SELECT last_value FROM app.approval_request_seq))); END IF;
  -- the dataset's own requests (public.approval_requests, read-only history) also use AR ids
  IF to_regclass('public.approval_requests') IS NOT NULL THEN
    EXECUTE $q$SELECT COALESCE(MAX(NULLIF(regexp_replace(request_id::text, '\D', '', 'g'), '')::bigint), 0) FROM public.approval_requests WHERE request_id::text ~ '^AR\d+$'$q$ INTO hi;
    IF hi > 0 THEN PERFORM setval('app.approval_request_seq', GREATEST(hi, (SELECT last_value FROM app.approval_request_seq))); END IF;
  END IF;
  SELECT COALESCE(MAX(applied_seq), 0) INTO hi FROM app.change_sets;
  IF hi > 0 THEN PERFORM setval('app.change_set_apply_seq', GREATEST(hi, (SELECT last_value FROM app.change_set_apply_seq))); END IF;

  RETURN copied;
END
$fn$;

SELECT app.sync_local_write_layer();
