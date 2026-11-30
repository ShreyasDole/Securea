-- Sharing generated reports: with colleagues (internal), and the record of a release outside the firm.
-- External release approval itself lives in app.local_approvals (policy AP06, EXTERNAL_REPORT_SHARE); this table holds who it is for and whether it was sent.
CREATE TABLE IF NOT EXISTS app.report_shares (
  id serial PRIMARY KEY,
  report_id text NOT NULL,
  shared_by text NOT NULL,
  shared_with text NOT NULL,
  note text,
  shared_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (report_id, shared_with)
);
CREATE INDEX IF NOT EXISTS report_shares_with ON app.report_shares (shared_with);

CREATE TABLE IF NOT EXISTS app.report_releases (
  id serial PRIMARY KEY,
  report_id text NOT NULL,
  approval_id text NOT NULL,
  requested_by text NOT NULL,
  recipient_name text NOT NULL,
  recipient_org text,
  recipient_email text NOT NULL,
  formats text NOT NULL,
  message text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  sent_by text,
  sent_note text
);
CREATE INDEX IF NOT EXISTS report_releases_report ON app.report_releases (report_id);
