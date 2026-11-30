// Alert engine (UI-25): runs every rule, upserts into app.alerts on dedupe_key and mirrors NEW alerts into the
// monitor's app.client_events so they show on the client timeline. A rule whose source table is missing is skipped
// and reported, so one absent dataset never blocks the rest.
import { q } from "../db/client.js";
import { config } from "../config.js";
import { accessibleInvestors, type Principal } from "../auth/principal.js";
import { RULES, type AlertCandidate } from "./rules.js";

export interface RunResult {
  asOf: string;
  evaluated: number;
  inserted: number;
  updated: number;
  byRule: Record<string, number>;
  skipped: { rule: string; reason: string }[];
}

/** Upserts one candidate. Returns true when it was new. Dismissed/acknowledged alerts keep their status. */
export async function upsertAlert(c: AlertCandidate): Promise<boolean> {
  const [r] = await q<{ inserted: boolean }>(
    `INSERT INTO app.alerts (rule, severity, investor_id, account_id, title, detail, evidence, dedupe_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
     ON CONFLICT (dedupe_key) DO UPDATE SET severity = EXCLUDED.severity, title = EXCLUDED.title, detail = EXCLUDED.detail,
       evidence = EXCLUDED.evidence, updated_at = now()
     RETURNING (xmax = 0) AS inserted`,
    [c.rule, c.severity, c.investorId, c.accountId, c.title, c.detail, JSON.stringify(c.evidence), c.dedupeKey],
  );
  return !!r?.inserted;
}

async function mirrorToClientEvents(c: AlertCandidate) {
  if (!c.investorId) return;
  try {
    await q("INSERT INTO app.client_events (investor_id, kind, severity, title, detail, evidence) VALUES ($1,$2,$3,$4,$5,$6::jsonb)", [
      c.investorId, "PREDICTIVE_ALERT", c.severity.toLowerCase(), c.title, c.detail, JSON.stringify({ rule: c.rule, dedupeKey: c.dedupeKey, ...c.evidence }),
    ]);
  } catch {
    // client_events is created by migration 004; if it is absent the alert itself is still stored
  }
}

export async function runAlerts(today = config.today): Promise<RunResult> {
  const res: RunResult = { asOf: today, evaluated: 0, inserted: 0, updated: 0, byRule: {}, skipped: [] };
  for (const rule of RULES) {
    let found: AlertCandidate[];
    try {
      found = await rule.run(today);
    } catch (e: any) {
      res.skipped.push({ rule: rule.name, reason: String(e?.message ?? e).slice(0, 200) });
      continue;
    }
    res.byRule[rule.name] = found.length;
    for (const c of found) {
      res.evaluated++;
      if (await upsertAlert(c)) {
        res.inserted++;
        await mirrorToClientEvents(c);
      } else res.updated++;
    }
  }
  return res;
}

export interface AlertRow {
  alertId: string;
  rule: string;
  severity: "HIGH" | "MEDIUM" | "LOW";
  investorId: string | null;
  accountId: string | null;
  title: string;
  detail: string | null;
  evidence: Record<string, unknown>;
  status: "OPEN" | "ACK" | "DISMISSED" | "RESOLVED";
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
}

const toRow = (r: any): AlertRow => ({
  alertId: r.alert_id, rule: r.rule, severity: r.severity, investorId: r.investor_id, accountId: r.account_id, title: r.title, detail: r.detail,
  evidence: r.evidence ?? {}, status: r.status, createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString(), updatedBy: r.updated_by,
});

/** Firm-level alerts (no investor, e.g. model drift) are visible to Ops, Admin and CIO only. */
export const seesFirmAlerts = (p: Principal) => ["ROLE_OPS", "ROLE_ADMIN", "ROLE_CIO", "ADMIN", "OPS"].includes(p.role);

export const SEVERITIES = ["HIGH", "MEDIUM", "LOW"] as const;
export const STATUSES = ["OPEN", "ACK", "DISMISSED", "RESOLVED"] as const;

export async function listAlertsFor(p: Principal, opts: { status?: string; severity?: string; limit?: number; investors?: string[] } = {}): Promise<AlertRow[]> {
  const investors = opts.investors ?? (await accessibleInvestors(p));
  const rows = await q<any>(
    `SELECT * FROM app.alerts
     WHERE (investor_id = ANY($1::text[]) OR (investor_id IS NULL AND $2::boolean))
       AND ($3::text IS NULL OR status = $3) AND ($4::text IS NULL OR severity = $4)
     ORDER BY CASE severity WHEN 'HIGH' THEN 0 WHEN 'MEDIUM' THEN 1 ELSE 2 END, created_at DESC, alert_id DESC
     LIMIT $5`,
    [investors, seesFirmAlerts(p), opts.status ?? null, opts.severity ?? null, Math.min(Math.max(opts.limit ?? 50, 1), 500)],
  );
  return rows.map(toRow);
}

/** Acknowledge or dismiss one alert the caller can see. Returns null when it is not visible (treated as not found). */
export async function setAlertStatus(p: Principal, alertId: string, status: "ACK" | "DISMISSED", investors?: string[]): Promise<AlertRow | null> {
  const scope = investors ?? (await accessibleInvestors(p));
  const [r] = await q<any>(
    `UPDATE app.alerts SET status = $2, updated_at = now(), updated_by = $3
     WHERE alert_id = $1 AND (investor_id = ANY($4::text[]) OR (investor_id IS NULL AND $5::boolean)) RETURNING *`,
    [alertId, status, p.userId, scope, seesFirmAlerts(p)],
  );
  return r ? toRow(r) : null;
}
