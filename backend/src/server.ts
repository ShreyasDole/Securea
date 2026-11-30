import Fastify from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { config } from "./config.js";
import { q } from "./db/client.js";
import { AccessDenied, accessibleInvestors, loadPrincipal, can, type Principal } from "./auth/principal.js";
import { runAgent } from "./agent/agent.js";
import { dataConfidence, scopedFindings } from "./domain/quality.js";
import { accessibleAccounts } from "./auth/principal.js";
import { investorProfile } from "./domain/investor.js";
import { overview } from "./domain/portfolio.js";
import { latestDate } from "./domain/scope.js";
import type { ChatTurn } from "./agent/types.js";
import { registerDocumentRoutes } from "./routes/documents.js";
import { migrateDocuments } from "./documents/store.js";
import { migrateWriteLayer } from "./documents/write-layer.js";
import { registerApprovalRoutes } from "./routes/local-approvals.js";
import { registerTwinCreateRoutes } from "./routes/twin-create.js";
import { migrateTwinDrafts } from "./twins/create.js";
import { MAX_BYTES } from "./routes/documents.js";

const app = Fastify({ logger: { level: "info" } });
await app.register(cors, { origin: true });
await app.register(multipart, { limits: { fileSize: MAX_BYTES, files: 10 } });

// Demo authentication: the caller names a user. Real auth (SSO + MFA) replaces this later;
// everything downstream already works from the Principal.
async function principalOf(req: any): Promise<Principal> {
  const id = (req.headers["x-user-id"] as string) || (req.query?.user as string) || "U003";
  return loadPrincipal(id);
}

app.setErrorHandler((err: any, _req, reply) => {
  if (err instanceof AccessDenied) return reply.code(403).send({ error: err.message, ...((err as any).reason ? { reason: (err as any).reason } : {}) });
  app.log.error(err);
  reply.code(500).send({ error: err.message });
});

app.get("/health", async () => ({ ok: true, engine: config.geminiKey ? "gemini" : "offline", model: config.geminiModel, today: config.today }));

app.get("/api/users", async () =>
  q("SELECT u.user_id, u.full_name, u.role_id, r.role_name FROM users u JOIN roles r ON r.role_id = u.role_id WHERE u.status = 'ACTIVE' ORDER BY 1"),
);

app.get("/api/me", async (req) => {
  const p = await principalOf(req);
  const investors = await accessibleInvestors(p);
  const rows = investors.length
    ? await q("SELECT investor_id, investor_name, investor_classification, kyc_status FROM investor_master WHERE investor_id = ANY($1::text[]) ORDER BY 1", [investors])
    : [];
  return { userId: p.userId, name: p.name, role: p.role, roleName: p.roleName, capabilities: [...p.caps], pii: p.pii, investors: rows };
});

// ── Chat: server-sent events ────────────────────────────────────────────────
app.post("/api/chat", async (req, reply) => {
  const p = await principalOf(req);
  const body = (req.body ?? {}) as { message?: string; history?: ChatTurn[]; investorId?: string; documentIds?: string[] };
  if (!body.message?.trim()) return reply.code(400).send({ error: "message is required" });
  reply.raw.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "Access-Control-Allow-Origin": (req.headers.origin as string) ?? "*",
  });
  const send = (e: unknown) => reply.raw.write(`data: ${JSON.stringify(e)}\n\n`);
  try {
    await runAgent({ principal: p, message: body.message, history: body.history, investorId: body.investorId, documentIds: Array.isArray(body.documentIds) ? body.documentIds.map(String).slice(0, 5) : undefined }, send);
  } catch (e: any) {
    send({ type: "error", message: e.message });
    send({ type: "done", toolsUsed: [], engine: config.geminiKey ? "gemini" : "offline" });
  }
  reply.raw.end();
  return reply;
});

// ── Workbench ───────────────────────────────────────────────────────────────
app.get("/api/workbench/summary", async (req) => {
  const p = await principalOf(req);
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
  return { asOf, counts, aum: o?.nav ?? 0, positions: o?.positions ?? 0, findings: bySeverity, dataConfidence: dataConfidence(findings) };
});

app.get("/api/workbench/investors", async (req) => {
  const p = await principalOf(req);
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
  const id = (req.params as any).id as string;
  const ok = await accessibleInvestors(p);
  if (!ok.includes(id)) throw new AccessDenied(`Not authorised to access investor ${id}.`);
  return investorProfile(p, id);
});

app.get("/api/workbench/findings", async (req) => {
  const p = await principalOf(req);
  if (!can(p, "VIEW_PORTFOLIO_DATA")) throw new AccessDenied("Not authorised to view Twin health.");
  const cat = (req.query as any).category as string | undefined;
  const all = await scopedFindings(await accessibleAccounts(p), await accessibleInvestors(p));
  return cat ? all.filter((f) => f.category === cat) : all;
});

app.get("/api/workbench/connections", async () =>
  q(
    `SELECT s.source_id, s.source_name, s.source_type, s.data_provided, s.sync_frequency, s.delivery_format, s.status,
            (SELECT COUNT(*) FROM source_priority sp WHERE sp.source_id = s.source_id) AS priority_slots
     FROM source_systems s ORDER BY 1`,
  ),
);

app.get("/api/workbench/source-priority", async () => q("SELECT * FROM source_priority ORDER BY data_domain, priority_rank"));

app.get("/api/workbench/field-mappings", async () => q("SELECT * FROM field_mappings ORDER BY mapping_id"));

app.get("/api/workbench/sync", async () => {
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

app.get("/api/workbench/activity", async (req) => {
  const p = await principalOf(req);
  if (!can(p, "VIEW_PORTFOLIO_DATA") && !can(p, "VIEW_AUDIT_TRAIL")) throw new AccessDenied("Not authorised to view activity.");
  const type = (req.query as any).type as string | undefined;
  return q(
    `SELECT a.activity_id, a.ts, a.actor_type, COALESCE(u.full_name, 'SECUREA system') AS actor, a.activity_type, a.entity_type, a.entity_id, a.summary
     FROM activity_log a LEFT JOIN users u ON u.user_id = a.actor_user_id
     WHERE ($1::text IS NULL OR a.activity_type LIKE $1 || '%') ORDER BY a.ts DESC LIMIT 60`,
    [type ?? null],
  );
});

app.get("/api/workbench/approvals", async (req) => {
  const p = await principalOf(req);
  if (!can(p, "VIEW_PORTFOLIO_DATA") && !can(p, "VIEW_AUDIT_TRAIL")) throw new AccessDenied("Not authorised to view approvals.");
  const rows = await q(
    `SELECT r.request_id, r.action_type, r.subject_type, r.subject_id, r.status, r.requested_at, r.decided_at, r.decision_note, r.sla_hours, r.sla_breached, r.maker_checker_ok,
            COALESCE(u.full_name, r.requested_by) AS requested_by
     FROM approval_requests r LEFT JOIN users u ON u.user_id = r.requested_by ORDER BY r.requested_at DESC`,
  );
  const counts = await q("SELECT status, COUNT(*) AS n FROM approval_requests GROUP BY 1");
  return { counts, rows };
});

app.get("/api/workbench/audit", async (req) => {
  const p = await principalOf(req);
  if (!can(p, "VIEW_AUDIT_TRAIL")) throw new AccessDenied("The audit trail is visible to Compliance, Operations and Admin only.");
  return q(
    `SELECT a.audit_id, a.ts, COALESCE(u.full_name, a.user_id) AS user_name, a.role_id, a.action, a.entity_type, a.entity_id, a.outcome, a.reason
     FROM audit_trail a LEFT JOIN users u ON u.user_id = a.user_id ORDER BY a.ts DESC LIMIT 60`,
  );
});

app.get("/api/workbench/investors/:id/portfolio", async (req) => {
  const p = await principalOf(req);
  const id = (req.params as any).id as string;
  const { resolveScope } = await import("./domain/scope.js");
  const s = await resolveScope(p, { kind: "investor", id });
  const o = await overview(s.accountIds);
  return { label: s.label, ...o };
});

app.get("/api/workbench/investors/:id/timeline", async (req) => {
  const p = await principalOf(req);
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

registerDocumentRoutes(app, principalOf);
registerApprovalRoutes(app, principalOf);
registerTwinCreateRoutes(app, principalOf);
await migrateDocuments();
await migrateWriteLayer();
await migrateTwinDrafts();

await app.listen({ port: config.port, host: "0.0.0.0" });
