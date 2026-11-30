// Alerts, daily briefing and suggested questions (owner: Yash; UI-24..UI-27).
//   GET  /api/alerts?status=&severity=&limit=   alerts in the caller's investor scope
//   POST /api/alerts/:id/ack | /dismiss         change status of one visible alert
//   POST /api/alerts/run                        evaluate every rule now (Ops/Admin only)
//   GET  /api/briefing                          daily briefing for the signed-in user
//   GET  /api/ask/suggestions                   3-5 suggested questions built from open alerts and NBAs
import type { FastifyInstance } from "fastify";
import { AccessDenied, maskPii, requireCap, type Principal } from "../auth/principal.js";
import { principalOf } from "../auth/request.js";
import { recordAudit } from "../audit/index.js";
import { listAlertsFor, runAlerts, setAlertStatus, SEVERITIES, STATUSES } from "../alerts/engine.js";
import { buildBriefing, buildSuggestions } from "../alerts/briefing.js";

const bad = (message: string) => Object.assign(new Error(message), { statusCode: 400 });
const notFound = (message: string) => Object.assign(new Error(message), { statusCode: 404 });

function pickEnum<T extends readonly string[]>(v: unknown, allowed: T, name: string): T[number] | undefined {
  if (v == null || v === "") return undefined;
  const s = String(v).toUpperCase();
  if (!(allowed as readonly string[]).includes(s)) throw bad(`${name} must be one of ${allowed.join(", ")}`);
  return s as T[number];
}

function parseLimit(v: unknown): number {
  if (v == null || v === "") return 50;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 500) throw bad("limit must be an integer between 1 and 500");
  return n;
}

const ALERT_ID = /^AL\d{1,12}$/;

async function viewer(req: any): Promise<Principal> {
  const p = await principalOf(req);
  requireCap(p, "VIEW_PORTFOLIO_DATA");
  return p;
}

export async function register(app: FastifyInstance) {
  app.get("/api/alerts", async (req) => {
    const p = await viewer(req);
    const qs = (req.query ?? {}) as Record<string, unknown>;
    const alerts = await listAlertsFor(p, { status: pickEnum(qs.status, STATUSES, "status"), severity: pickEnum(qs.severity, SEVERITIES, "severity"), limit: parseLimit(qs.limit) });
    const open = alerts.filter((a) => a.status === "OPEN").length;
    return { alerts: alerts.map((a) => maskPii(p, a)), counts: { total: alerts.length, open } };
  });

  for (const [path, status] of [["ack", "ACK"], ["dismiss", "DISMISSED"]] as const) {
    app.post(`/api/alerts/:id/${path}`, async (req) => {
      const p = await viewer(req);
      const id = String((req.params as any).id ?? "");
      if (!ALERT_ID.test(id)) throw bad("Invalid alert id");
      const row = await setAlertStatus(p, id, status);
      if (!row) throw notFound(`Alert ${id} not found`);
      await recordAudit(p, { action: `ALERT_${status}`, outcome: "ALLOWED", reason: id }).catch(() => {});
      return { alert: maskPii(p, row) };
    });
  }

  app.post("/api/alerts/run", async (req) => {
    const p = await principalOf(req);
    if (!["ROLE_OPS", "ROLE_ADMIN"].includes(p.role)) throw new AccessDenied(`${p.roleName} cannot run the alert engine; Ops or Admin only.`);
    const result = await runAlerts();
    await recordAudit(p, { action: "ALERTS_RUN", outcome: "ALLOWED", reason: `${result.inserted} new, ${result.updated} refreshed` }).catch(() => {});
    return result;
  });

  app.get("/api/briefing", async (req) => {
    const p = await viewer(req);
    return buildBriefing(p);
  });

  app.get("/api/ask/suggestions", async (req) => {
    const p = await principalOf(req);
    // Users without portfolio access still get generic prompts rather than an error.
    if (!p.caps.has("VIEW_PORTFOLIO_DATA")) return { suggestions: ["What can you help me with?", "What's new today?", "Show the latest reports"] };
    return { suggestions: await buildSuggestions(p) };
  });
}
