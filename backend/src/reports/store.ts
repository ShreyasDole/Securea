// Stored reports and report schedules (schema app).
import { q } from "../db/client.js";
import type { ReportSpec, ReportType, StoredReport } from "./types.js";

let ready: Promise<void> | null = null;

export function migrateReports(): Promise<void> {
  ready ??= (async () => {
    await q("CREATE SCHEMA IF NOT EXISTS app");
    await q("CREATE SEQUENCE IF NOT EXISTS app.report_seq");
    await q(`CREATE TABLE IF NOT EXISTS app.reports (
      report_id text PRIMARY KEY DEFAULT ('RPT' || lpad(nextval('app.report_seq')::text, 5, '0')),
      report_type text NOT NULL, title text NOT NULL, scope_label text NOT NULL, owner_id text NOT NULL,
      spec jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`);
    await q("CREATE SEQUENCE IF NOT EXISTS app.report_schedule_seq");
    await q(`CREATE TABLE IF NOT EXISTS app.report_schedules (
      schedule_id text PRIMARY KEY DEFAULT ('SCH' || lpad(nextval('app.report_schedule_seq')::text, 4, '0')),
      cron text NOT NULL, report_type text NOT NULL, scope jsonb NOT NULL DEFAULT '{}'::jsonb, period text,
      owner_id text NOT NULL, active boolean NOT NULL DEFAULT true, last_run timestamptz, last_report_id text, last_error text,
      created_at timestamptz NOT NULL DEFAULT now())`);
  })().catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}

const rowToReport = (r: any): StoredReport => ({ id: r.report_id, type: r.report_type, title: r.title, scopeLabel: r.scope_label, ownerId: r.owner_id, createdAt: new Date(r.created_at).toISOString(), spec: r.spec });

export async function saveReport(spec: ReportSpec, ownerId: string): Promise<StoredReport> {
  await migrateReports();
  const [r] = await q("INSERT INTO app.reports (report_type, title, scope_label, owner_id, spec) VALUES ($1,$2,$3,$4,$5::jsonb) RETURNING *", [spec.type, spec.title, spec.scopeLabel, ownerId, JSON.stringify(spec)]);
  return rowToReport(r);
}

export async function getReport(id: string): Promise<StoredReport | null> {
  await migrateReports();
  const [r] = await q("SELECT * FROM app.reports WHERE report_id = $1", [id.toUpperCase()]);
  return r ? rowToReport(r) : null;
}

export async function listReports(ownerId: string, limit = 50): Promise<Omit<StoredReport, "spec">[]> {
  await migrateReports();
  const rows = await q("SELECT report_id, report_type, title, scope_label, owner_id, created_at FROM app.reports WHERE owner_id = $1 ORDER BY created_at DESC LIMIT $2", [ownerId, limit]);
  return rows.map((r: any) => ({ id: r.report_id, type: r.report_type as ReportType, title: r.title, scopeLabel: r.scope_label, ownerId: r.owner_id, createdAt: new Date(r.created_at).toISOString() }));
}

export interface Schedule {
  id: string;
  cron: string;
  type: ReportType;
  scope: { kind?: string; id?: string };
  period: string | null;
  ownerId: string;
  active: boolean;
  lastRun: string | null;
  lastReportId: string | null;
  lastError: string | null;
}

const rowToSchedule = (r: any): Schedule => ({ id: r.schedule_id, cron: r.cron, type: r.report_type, scope: r.scope ?? {}, period: r.period, ownerId: r.owner_id, active: r.active, lastRun: r.last_run ? new Date(r.last_run).toISOString() : null, lastReportId: r.last_report_id, lastError: r.last_error });

export async function createSchedule(s: { cron: string; type: ReportType; scope: Schedule["scope"]; period: string | null; ownerId: string }): Promise<Schedule> {
  await migrateReports();
  const [r] = await q("INSERT INTO app.report_schedules (cron, report_type, scope, period, owner_id) VALUES ($1,$2,$3::jsonb,$4,$5) RETURNING *", [s.cron, s.type, JSON.stringify(s.scope), s.period, s.ownerId]);
  return rowToSchedule(r);
}

export async function listSchedules(ownerId?: string): Promise<Schedule[]> {
  await migrateReports();
  const rows = ownerId ? await q("SELECT * FROM app.report_schedules WHERE owner_id = $1 ORDER BY schedule_id", [ownerId]) : await q("SELECT * FROM app.report_schedules WHERE active ORDER BY schedule_id");
  return rows.map(rowToSchedule);
}

export async function getSchedule(id: string): Promise<Schedule | null> {
  await migrateReports();
  const [r] = await q("SELECT * FROM app.report_schedules WHERE schedule_id = $1", [id.toUpperCase()]);
  return r ? rowToSchedule(r) : null;
}

export async function deleteSchedule(id: string): Promise<boolean> {
  await migrateReports();
  const r = await q("DELETE FROM app.report_schedules WHERE schedule_id = $1 RETURNING schedule_id", [id.toUpperCase()]);
  return r.length > 0;
}

export async function markScheduleRun(id: string, reportId: string | null, error: string | null, at: Date = new Date()) {
  await q("UPDATE app.report_schedules SET last_run = $4::timestamptz, last_report_id = $2, last_error = $3 WHERE schedule_id = $1", [id, reportId, error, at.toISOString()]);
}
