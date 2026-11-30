// Workbench read endpoints: Twin overview, investor explorer, connections, activity and audit.
import type { FastifyInstance } from "fastify";
import { q } from "../db/client.js";
import { AccessDenied, accessibleAccounts, accessibleInvestors, can } from "../auth/principal.js";
import { principalOf, requireStaff } from "../auth/request.js";
import { scopedFindings } from "../domain/quality.js";
import { investorProfile } from "../domain/investor.js";
import { overview } from "../domain/portfolio.js";
import { latestDate, resolveScope } from "../domain/scope.js";
import { BadInput, intParam, textParam } from "./validate.js";

/** ?limit (default 60, max 500) and ?before (ISO timestamp) for paged feeds. */
function paging(query: any): { limit: number; before: string | null } {
  const limit = intParam(query?.limit, "limit", { def: 60, min: 1, max: 500 });
  const before = textParam(query?.before, "before", 40) ?? null;
  if (before && Number.isNaN(Date.parse(before))) throw new BadInput("before must be an ISO date or timestamp.");
  return { limit, before };
}

export async function register(app: FastifyInstance) {
  app.get("/api/workbench/summary", async (req) => {
    const p = await principalOf(req);
    requireStaff(p);
    const asOf = await latestDate();
    const accounts = await accessibleAccounts(p);
    const investors = await accessibleInvestors(p);
    const [counts] = await q<any>(
      `SELECT $1::int AS investors,
              (SELECT COUNT(*) FROM account_master WHERE investor_id = ANY($2::text[])) AS accounts,
              (SELECT COUNT(DISTINCT portfolio_id) FROM account_master WHERE account_id = ANY($3::text[])) AS portfolios,
              (SELECT COUNT(*) FROM instrument_master) AS instruments`,
      [investors.length, investors, accounts],
    );
    const o = accounts.length ? await overview(accounts, asOf) : null;
    const findings = await scopedFindings(accounts, investors);
    const bySeverity = { high: 0, medium: 0, low: 0 };
    findings.forEach((f) => bySeverity[f.severity]++);
    return { asOf, counts, aum: o?.nav ?? 0, positions: o?.positions ?? 0, findings: bySeverity };
  });

  app.get("/api/workbench/investors", async (req) => {
    const p = await principalOf(req);
    requireStaff(p);
    const ids = await accessibleInvestors(p);
    return q(
      `SELECT i.investor_id, i.investor_name, i.investor_classification, i.kyc_status, i.rm_user_id,
              (SELECT COALESCE(SUM(n.nav),0) FROM v_nav n WHERE n.investor_id = i.investor_id AND n.as_of_date = (SELECT MAX(as_of_date) FROM v_nav)) AS nav
       FROM investor_master i WHERE i.investor_id = ANY($1::text[]) ORDER BY 1`,
      [ids],
    );
  });

  app.get("/api/workbench/investors/:id", async (req) => {
    const p = await principalOf(req);
    requireStaff(p);
    const id = (req.params as any).id as string;
    const ok = await accessibleInvestors(p);
    if (!ok.includes(id)) throw new AccessDenied(`Not authorised to access investor ${id}.`);
    return investorProfile(p, id);
  });

  app.get("/api/workbench/findings", async (req) => {
    const p = await principalOf(req);
    requireStaff(p);
    if (!can(p, "VIEW_PORTFOLIO_DATA")) throw new AccessDenied("Not authorised to view Twin health.");
    const cat = (req.query as any).category as string | undefined;
    const all = await scopedFindings(await accessibleAccounts(p), await accessibleInvestors(p));
    return cat ? all.filter((f) => f.category === cat) : all;
  });

  const staffRead = async (req: any) => {
    const p = await principalOf(req);
    requireStaff(p);
    if (!can(p, "VIEW_PORTFOLIO_DATA") && !can(p, "UPLOAD_DATA")) throw new AccessDenied("Not authorised.");
    return p;
  };

  app.get("/api/workbench/connections", async (req) => {
    await staffRead(req);
    return q(
      `SELECT s.source_id, s.source_name, s.source_type, s.data_provided, s.sync_frequency, s.delivery_format, s.status,
              (SELECT COUNT(*) FROM source_priority sp WHERE sp.source_id = s.source_id) AS priority_slots
       FROM source_systems s ORDER BY 1`,
    );
  });

  app.get("/api/workbench/source-priority", async (req) => {
    await staffRead(req);
    return q("SELECT * FROM source_priority ORDER BY data_domain, priority_rank");
  });

  app.get("/api/workbench/field-mappings", async (req) => {
    await staffRead(req);
    return q("SELECT * FROM field_mappings ORDER BY mapping_id");
  });

  app.get("/api/workbench/sync", async (req) => {
    await staffRead(req);
    const latest = await q(
      `SELECT DISTINCT ON (source_id) source_id, run_id, status, started_at, ended_at, file_name, rows_received, rows_loaded, rows_rejected, error_message
       FROM sync_runs ORDER BY source_id, started_at DESC`,
    );
    const lastOk = await q("SELECT source_id, MAX(ended_at) AS last_success FROM sync_runs WHERE status = 'SUCCESS' GROUP BY 1");
    const problems = await q(
      `SELECT run_id, source_id, status, started_at, file_name, rows_received, rows_loaded, rows_rejected, error_message
       FROM sync_runs WHERE status <> 'SUCCESS' ORDER BY started_at DESC LIMIT 12`,
    );
    return { latest, lastSuccess: lastOk, problems };
  });

  // Seeded CSV rows plus everything SECUREA has recorded since (schema app).
  app.get("/api/workbench/activity", async (req) => {
    const p = await principalOf(req);
    requireStaff(p);
    if (!can(p, "VIEW_PORTFOLIO_DATA") && !can(p, "VIEW_AUDIT_TRAIL")) throw new AccessDenied("Not authorised to view activity.");
    const type = (req.query as any).type as string | undefined;
    const { limit, before } = paging(req.query);
    // Firm-wide feed needs VIEW_AUDIT_TRAIL; everyone else sees their own actions and events on investors they can access.
    const wide = can(p, "VIEW_AUDIT_TRAIL");
    const mine = wide ? [] : await accessibleInvestors(p);
    return q(
      `SELECT a.activity_id, a.ts::text AS ts, a.actor_type, COALESCE(u.full_name, 'SECUREA system') AS actor, a.activity_type, a.entity_type, a.entity_id, a.summary
       FROM (
         SELECT activity_id, ts::timestamptz AS ts, actor_type, actor_user_id, activity_type, entity_type, entity_id, summary FROM activity_log
         UNION ALL
         SELECT activity_id, ts, actor_type, actor_user_id, activity_type, entity_type, entity_id, summary FROM app.activity_events
       ) a LEFT JOIN users u ON u.user_id = a.actor_user_id
       WHERE ($1::text IS NULL OR a.activity_type LIKE $1 || '%') AND ($2::timestamptz IS NULL OR a.ts < $2::timestamptz)
         AND ($4::boolean OR a.actor_user_id = $5 OR (a.entity_type = 'INVESTOR' AND a.entity_id = ANY($6::text[])))
       ORDER BY a.ts DESC LIMIT $3`,
      [type ?? null, before, limit, wide, p.userId, mine],
    );
  });

  app.get("/api/workbench/approvals", async (req) => {
    const p = await principalOf(req);
    requireStaff(p);
    if (!can(p, "VIEW_PORTFOLIO_DATA") && !can(p, "VIEW_AUDIT_TRAIL")) throw new AccessDenied("Not authorised to view approvals.");
    requireStaff(p);
    const wide = can(p, "VIEW_AUDIT_TRAIL") || can(p, "APPROVE_REQUESTS");
    const rows = (await q(
      `SELECT r.request_id, r.action_type, r.subject_type, r.subject_id, r.status, r.requested_at, r.decided_at, r.decision_note, r.sla_hours, r.sla_breached, r.maker_checker_ok,
              COALESCE(u.full_name, r.requested_by) AS requested_by
       FROM approval_requests r LEFT JOIN users u ON u.user_id = r.requested_by ORDER BY r.requested_at DESC`,
    )).filter((r: any) => wide || r.requested_by === p.userId || r.requested_by === p.name);
    const tally = new Map<string, number>();
    for (const r of rows as any[]) tally.set(r.status, (tally.get(r.status) ?? 0) + 1);
    const counts = [...tally].map(([status, n]) => ({ status, n }));
    return { counts, rows };
  });

  app.get("/api/workbench/audit", async (req) => {
    const p = await principalOf(req);
    requireStaff(p);
    if (!can(p, "VIEW_AUDIT_TRAIL")) throw new AccessDenied("The audit trail is visible to Compliance, Operations and Admin only.");
    const { limit, before } = paging(req.query);
    return q(
      `SELECT a.audit_id, a.ts::text AS ts, COALESCE(u.full_name, a.user_id) AS user_name, a.role_id, a.action, a.entity_type, a.entity_id, a.outcome, a.reason
       FROM (
         SELECT audit_id, ts::timestamptz AS ts, user_id, role_id, action, entity_type, entity_id, outcome, reason FROM audit_trail
         UNION ALL
         SELECT audit_id, ts, user_id, role_id, action, entity_type, entity_id, outcome, reason FROM app.audit_events
       ) a LEFT JOIN users u ON u.user_id = a.user_id
       WHERE ($1::timestamptz IS NULL OR a.ts < $1::timestamptz)
       ORDER BY a.ts DESC LIMIT $2`,
      [before, limit],
    );
  });

  app.get("/api/workbench/investors/:id/portfolio", async (req) => {
    const p = await principalOf(req);
    requireStaff(p);
    const id = (req.params as any).id as string;
    const s = await resolveScope(p, { kind: "investor", id });
    const o = await overview(s.accountIds);
    return { label: s.label, ...o };
  });

  app.get("/api/workbench/investors/:id/timeline", async (req) => {
    const p = await principalOf(req);
    requireStaff(p);
    const id = (req.params as any).id as string;
    const ok = await accessibleInvestors(p);
    if (!ok.includes(id)) throw new AccessDenied(`Not authorised to access investor ${id}.`);
    return q(
      `SELECT * FROM (
         SELECT trade_date::text AS date, txn_type AS kind,
                COALESCE(NULLIF(narration, ''), txn_type || ' ' || COALESCE(symbol, '')) AS what, net_amount AS amount
         FROM transactions WHERE investor_id = $1 AND txn_type IN ('BUY','SELL','CAPITAL_INFLOW','CAPITAL_OUTFLOW','REDEMPTION')
         UNION ALL
         SELECT assessment_date::text, 'RISK_ASSESSMENT', 'Risk assessment: ' || risk_category || ' (max equity ' || COALESCE(max_equity_allocation_pct::text, 'n/a') || '%)', NULL
         FROM investor_risk_profile WHERE investor_id = $1
         UNION ALL
         SELECT kyc_verified_date::text, 'KYC', 'KYC verified', NULL FROM investor_master WHERE investor_id = $1 AND kyc_verified_date IS NOT NULL
       ) t WHERE date IS NOT NULL ORDER BY date DESC LIMIT 14`,
      [id],
    );
  });

  app.get("/api/workbench/investors/:id/graph", async (req) => {
    const p = await principalOf(req);
    requireStaff(p);
    const id = (req.params as any).id as string;
    const ok = await accessibleInvestors(p);
    if (!ok.includes(id)) throw new AccessDenied(`Not authorised to access investor ${id}.`);
    const [inv] = await q<any>("SELECT investor_name FROM investor_master WHERE investor_id = $1", [id]);
    const accounts = await q<any>(
      `SELECT DISTINCT a.account_id, a.account_name, a.portfolio_id FROM account_master a LEFT JOIN account_holders h ON h.account_id = a.account_id
       WHERE a.account_type = 'PMS_DISCRETIONARY' AND (a.investor_id = $1 OR h.investor_id = $1) ORDER BY 1`,
      [id],
    );
    const rels = await q<any>("SELECT related_party_name, relationship_type FROM investor_relationships WHERE investor_id = $1", [id]);
    const held = await q<any>(
      `SELECT account_id, symbol, instrument_name, SUM(total_value) AS v FROM v_holdings
       WHERE as_of_date = (SELECT MAX(as_of_date) FROM holdings_pms) AND account_id = ANY($1::text[]) GROUP BY 1, 2, 3 ORDER BY v DESC`,
      [accounts.map((a: any) => a.account_id)],
    );
    const top: any[] = [];
    for (const a of accounts) top.push(...held.filter((h: any) => h.account_id === a.account_id).slice(0, 3));
    return { investor: { id, name: inv?.investor_name }, accounts, relationships: rels, topHoldings: top };
  });
}
