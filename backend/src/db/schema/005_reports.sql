-- Generated reports and their schedules.
CREATE SEQUENCE IF NOT EXISTS app.report_seq;
CREATE TABLE IF NOT EXISTS app.reports (
  report_id text PRIMARY KEY DEFAULT ('RPT' || lpad(nextval('app.report_seq')::text, 5, '0')),
  report_type text NOT NULL, title text NOT NULL, scope_label text NOT NULL, owner_id text NOT NULL,
  spec jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE SEQUENCE IF NOT EXISTS app.report_schedule_seq;
CREATE TABLE IF NOT EXISTS app.report_schedules (
  schedule_id text PRIMARY KEY DEFAULT ('SCH' || lpad(nextval('app.report_schedule_seq')::text, 4, '0')),
  cron text NOT NULL, report_type text NOT NULL, scope jsonb NOT NULL DEFAULT '{}'::jsonb, period text,
  owner_id text NOT NULL, active boolean NOT NULL DEFAULT true, last_run timestamptz, last_report_id text, last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
