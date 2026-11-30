// Next-best-action routes (owner: Yash, NBA engine). GET /api/nba, snooze, dismiss, explain, refresh.
import type { FastifyInstance } from "fastify";
import { AccessDenied, assertInvestor } from "../auth/principal.js";
import { principalOf } from "../auth/request.js";
import { getDb, q } from "../db/client.js";
import { config } from "../config.js";
import { safeAudit } from "../audit/index.js";
import { explainNba, nextBestActions, refreshAll, rowToNba } from "../predict/nba.js";

const bad = (m: string) => Object.assign(new Error(m), { statusCode: 400 });
const ISO = /^\d{4}-\d{2}-\d{2}$/;

async function load(req: any) {
  const p = await principalOf(req);
  if (p.role === "CLIENT") throw new AccessDenied(`${p.roleName} cannot see next-best actions.`);
  const id = String(req.params.id ?? "").toUpperCase();
  if (!/^NBA\d+$/.test(id)) throw bad("Invalid NBA id.");
  const [r] = await q<any>("SELECT * FROM app.nba_actions WHERE nba_id = $1", [id]);
  if (!r) throw Object.assign(new Error("No such NBA."), { statusCode: 404 });
  await assertInvestor(p, r.investor_id);
  return { p, n: rowToNba(r) };
}

export async function register(app: FastifyInstance) {
  app.get("/api/nba", async (req) => {
    const p = await principalOf(req);
    const qs = (req.query ?? {}) as any;
    const limit = qs.limit == null ? undefined : Number(qs.limit);
    if (limit != null && (!Number.isInteger(limit) || limit < 1 || limit > 500)) throw bad("limit must be 1..500.");
    if (qs.investorId != null && !/^[A-Za-z0-9_-]{1,40}$/.test(String(qs.investorId))) throw bad("Invalid investorId.");
    if (qs.actionType != null && !/^[A-Z_]{3,40}$/.test(String(qs.actionType))) throw bad("Invalid actionType.");
    return nextBestActions(p, { investorId: qs.investorId, limit, actionType: qs.actionType });
  });

  app.get("/api/nba/:id", async (req) => (await load(req)).n);

  app.get("/api/nba/:id/explain", async (req) => {
    const { p, n } = await load(req);
    await safeAudit(p, { action: "NBA:EXPLAIN", entityType: "NBA", entityId: n.nbaId, outcome: "ALLOWED" });
    return explainNba(n);
  });

  app.post("/api/nba/:id/snooze", async (req) => {
    const { p, n } = await load(req);
    const until = String((req.body as any)?.until ?? "");
    if (!ISO.test(until) || until <= config.today) throw bad("until must be a future ISO date (YYYY-MM-DD).");
    const upd = await q("UPDATE app.nba_actions SET status = 'SNOOZED', snooze_until = $2 WHERE nba_id = $1 AND status IN ('ACTIVE','SNOOZED') RETURNING nba_id", [n.nbaId, until]);
    if (!upd.length) throw Object.assign(new Error("This action is no longer active."), { statusCode: 409 });
    await safeAudit(p, { action: "NBA:SNOOZE", entityType: "NBA", entityId: n.nbaId, outcome: "ALLOWED", reason: until });
    return { nbaId: n.nbaId, status: "SNOOZED", snoozeUntil: until };
  });

  app.post("/api/nba/:id/dismiss", async (req) => {
    const { p, n } = await load(req);
    const reason = String((req.body as any)?.reason ?? "").trim();
    if (!reason || reason.length > 500) throw bad("reason is required (max 500 characters).");
    const outcome = (req.body as any)?.outcome;
    if (outcome != null && outcome !== "DECLINED" && outcome !== "IGNORED") throw bad("outcome must be DECLINED or IGNORED when given.");
    const upd = await q("UPDATE app.nba_actions SET status = 'DISMISSED', dismiss_reason = $2, acted_by = $3 WHERE nba_id = $1 AND status IN ('ACTIVE','SNOOZED') RETURNING nba_id", [n.nbaId, reason, p.userId]);
    if (!upd.length) throw Object.assign(new Error("This action is no longer active."), { statusCode: 409 });
    // A dismissal is not an offer (nothing was made to the client). Only when the RM states the client's answer do we log a learning signal.
    if (outcome) await q("INSERT INTO app.nba_feedback (nba_id, investor_id, action_type, outcome, reason, actor) VALUES ($1,$2,$3,$4,$5,$6)", [n.nbaId, n.investorId, n.actionType, outcome, reason, p.userId]);
    await safeAudit(p, { action: "NBA:DISMISS", entityType: "NBA", entityId: n.nbaId, outcome: "ALLOWED", reason });
    return { nbaId: n.nbaId, status: "DISMISSED", outcome: outcome ?? null };
  });

  app.post("/api/nba/refresh", async (req) => {
    const p = await principalOf(req);
    if (!["ROLE_OPS", "ROLE_ADMIN"].includes(p.role)) {
      await safeAudit(p, { action: "NBA:REFRESH_ALL", outcome: "DENIED", reason: "role" });
      throw new AccessDenied(`${p.roleName} cannot run the NBA refresh (Operations or Admin only).`);
    }
    const qs = (req.query ?? {}) as any;
    const asOf = qs.asOf ? String(qs.asOf) : config.today;
    if (!ISO.test(asOf)) throw bad("asOf must be YYYY-MM-DD.");
    let trained: unknown = null;
    if (qs.train === "1") {
      const mod: any = await import("../predict/run.js" as string).catch(() => null);
      if (!mod?.trainAll) throw Object.assign(new Error("Model training (predict/run.ts trainAll) is not available."), { statusCode: 409 });
      trained = await mod.trainAll();
    }
    // One refresh at a time: a session-level advisory lock held on a dedicated connection serialises concurrent refreshes.
    const db = await getDb();
    return db.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["nba:refresh"]);
      return { ...(await refreshAll(asOf, p)), trained };
    });
  });
}
