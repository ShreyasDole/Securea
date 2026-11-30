// Model workspace routes (owner: Yash): registry, model cards, backtests, calibration, prediction outcomes, activation.
//   GET  /api/models                                  registry, one row per model version (UI-48)
//   GET  /api/models/:modelId                         all versions with card, metrics, lift and calibration (UI-49, UI-50)
//   GET  /api/models/:modelId/backtest?asOf=YYYY-MM-DD MS-03: stored predictions at a past date vs what happened next
//   GET  /api/models/:modelId/outcomes?limit=50       MS-04: prediction vs observed (UI-51)
//   POST /api/models/:modelId/versions/:v/activate    GV-26: ADMIN only, audited
//   POST /api/models/:modelId/versions/:v/retire      GV-26: ADMIN only, audited
// Numbers come straight from app.model_registry / app.predictions / app.prediction_outcomes; nothing is estimated here.
import type { FastifyInstance } from "fastify";
import { AccessDenied, can, type Principal } from "../auth/principal.js";
import { principalOf } from "../auth/request.js";
import { getDb, q, type Tx } from "../db/client.js";
import { recordAudit, safeAudit } from "../audit/index.js";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MODEL_ID = /^[A-Za-z0-9_:.-]{1,64}$/;

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { statusCode: 400 });
}
function notFound(message: string): Error {
  return Object.assign(new Error(message), { statusCode: 404 });
}

/** Model governance is for CIO, Compliance, Analyst and Admin: anyone with analysis or audit-trail rights. */
export function requireModelView(p: Principal) {
  if (!can(p, "RUN_ANALYSIS") && !can(p, "VIEW_AUDIT_TRAIL") && !isAdmin(p)) {
    throw new AccessDenied(`${p.roleName} cannot view the model workspace.`);
  }
}
export function isAdmin(p: Principal) {
  return /admin/i.test(`${p.role} ${p.roleName}`);
}

/** Target group shown as filter chips on the registry page. */
export function groupOf(target: string): "SIP" | "Retention" | "Growth" | "Contact" | "Other" {
  if (target.startsWith("SIP_")) return "SIP";
  if (["ATTRITION_90D", "MONEY_AT_RISK", "TRANSFER_OUT_90D", "COMPLAINT_90D", "RELATIONSHIP_HEALTH"].includes(target)) return "Retention";
  if (["PRODUCT_PROPENSITY", "LUMPSUM_90D", "PMS_UPGRADE_180D", "GOAL_GAP", "LTV_3Y"].includes(target)) return "Growth";
  if (["UPLIFT_CONTACT", "BEST_CHANNEL", "CONTACT_FATIGUE"].includes(target)) return "Contact";
  return "Other";
}

const d = (v: any) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

function registryRow(r: any) {
  const m = r.metrics ?? {};
  return {
    modelId: r.model_id, version: Number(r.version), target: r.target, group: groupOf(r.target), method: r.method,
    horizonDays: r.horizon_days, status: r.status, trainedFrom: d(r.trained_from), trainedTo: d(r.trained_to), testFrom: d(r.test_from),
    metrics: { n: m.n ?? null, positives: m.positives ?? null, auc: m.auc ?? null, brier: m.brier ?? null, precisionAt5: m.precisionAt5 ?? null, baseRate: m.baseRate ?? null },
    activatedAt: r.activated_at, activatedBy: r.activated_by, createdAt: r.created_at,
  };
}

function modelIdOf(req: any): string {
  const id = String(req.params?.modelId ?? "");
  if (!MODEL_ID.test(id)) throw badRequest("Invalid model id.");
  return id;
}

/** Backtest (MS-03): predictions stored for asOf, compared with outcomes observed after it. */
export async function backtest(modelId: string, asOf: string) {
  const rows = await q<any>(
    `SELECT p.id, p.investor_id, p.subject_id, p.probability, p.band, p.version, p.as_of, o.observed, o.observed_at
       FROM app.predictions p LEFT JOIN app.prediction_outcomes o ON o.prediction_id = p.id
      WHERE p.model_id = $1 AND p.as_of = $2 AND p.control_group = false`,
    [modelId, asOf],
  );
  const labelled = rows.filter((r) => r.observed != null);
  const positives = labelled.filter((r) => r.observed === true);
  const flagged = labelled.filter((r) => r.band === "HIGH" || (r.band == null && Number(r.probability) >= 0.6));
  const caught = positives.filter((r) => flagged.includes(r));
  const leadDays = caught
    .filter((r) => r.observed_at)
    .map((r) => (Date.parse(d(r.observed_at)!) - Date.parse(asOf)) / 86400000)
    .filter((x) => x >= 0);
  const medianLeadDays = leadDays.length ? leadDays.sort((a, b) => a - b)[Math.floor(leadDays.length / 2)] : null;
  const medianLeadWeeks = medianLeadDays == null ? null : Math.round(medianLeadDays / 7);
  const precision = flagged.length ? caught.length / flagged.length : null;
  const recall = positives.length ? caught.length / positives.length : null;
  return {
    modelId, asOf, scored: rows.length, labelled: labelled.length, positives: positives.length, flagged: flagged.length, caught: caught.length,
    precision, recall, medianLeadWeeks,
    summary: !rows.length
      ? `No stored predictions for ${modelId} as of ${asOf}.`
      : `Would have flagged ${caught.length} of ${positives.length} clients who went on to the event` +
        (medianLeadWeeks != null ? `, a median ${medianLeadWeeks} weeks early` : "") + ` (${flagged.length} flagged HIGH).`,
    method: "Predictions stored for the as-of date (HIGH band, or probability >= 0.6) compared with outcomes recorded in app.prediction_outcomes after that date.",
  };
}

async function changeStatus(p: Principal, modelId: string, version: number, to: "ACTIVE" | "RETIRED") {
  if (!isAdmin(p)) {
    await safeAudit(p, { action: `MODEL_${to === "ACTIVE" ? "ACTIVATE" : "RETIRE"}`, entityType: "MODEL", entityId: `${modelId}@v${version}`, outcome: "DENIED", reason: "Admin only" });
    throw new AccessDenied(`Only an Admin can ${to === "ACTIVE" ? "activate" : "retire"} a model version.`);
  }
  const db = await getDb();
  return db.transaction(async (c: Tx) => {
    const { rows } = await c.query<{ status: string }>("SELECT status FROM app.model_registry WHERE model_id = $1 AND version = $2 FOR UPDATE", [modelId, version]);
    if (!rows.length) throw notFound(`No version ${version} of ${modelId}.`);
    if (to === "ACTIVE") {
      if (rows[0].status === "ACTIVE") throw Object.assign(new Error("Already active."), { statusCode: 409 });
      // Only one ACTIVE version per model (unique partial index): retire the current one first.
      await c.query("UPDATE app.model_registry SET status = 'RETIRED' WHERE model_id = $1 AND status = 'ACTIVE'", [modelId]);
      await c.query("UPDATE app.model_registry SET status = 'ACTIVE', activated_at = now(), activated_by = $3 WHERE model_id = $1 AND version = $2", [modelId, version, p.userId]);
    } else {
      if (rows[0].status === "RETIRED") throw Object.assign(new Error("Already retired."), { statusCode: 409 });
      await c.query("UPDATE app.model_registry SET status = 'RETIRED' WHERE model_id = $1 AND version = $2", [modelId, version]);
    }
    return { modelId, version, status: to };
  }).then(async (r: any) => {
    await recordAudit(p, { action: `MODEL_${to === "ACTIVE" ? "ACTIVATE" : "RETIRE"}`, entityType: "MODEL", entityId: `${modelId}@v${version}`, outcome: "ALLOWED" });
    return r;
  });
}

export async function register(app: FastifyInstance) {
  app.get("/api/models", async (req) => {
    const p = await principalOf(req);
    requireModelView(p);
    const rows = await q<any>("SELECT * FROM app.model_registry ORDER BY model_id, version DESC");
    return { models: rows.map(registryRow) };
  });

  app.get("/api/models/:modelId", async (req) => {
    const p = await principalOf(req);
    requireModelView(p);
    const id = modelIdOf(req);
    const rows = await q<any>("SELECT * FROM app.model_registry WHERE model_id = $1 ORDER BY version DESC", [id]);
    if (!rows.length) throw notFound(`No model ${id}.`);
    const versions = rows.map((r) => ({ ...registryRow(r), features: r.features ?? [], fullMetrics: r.metrics ?? {}, card: r.card ?? {} }));
    const current = versions.find((v) => v.status === "ACTIVE") ?? versions[0];
    const asOfs = await q<any>("SELECT DISTINCT as_of FROM app.predictions WHERE model_id = $1 ORDER BY as_of DESC LIMIT 36", [id]);
    return { modelId: id, current, versions, predictionDates: asOfs.map((r) => d(r.as_of)) };
  });

  app.get("/api/models/:modelId/backtest", async (req) => {
    const p = await principalOf(req);
    requireModelView(p);
    const id = modelIdOf(req);
    const asOf = String((req.query as any)?.asOf ?? "");
    if (!ISO_DATE.test(asOf) || Number.isNaN(Date.parse(asOf))) throw badRequest("asOf must be a date YYYY-MM-DD.");
    return backtest(id, asOf);
  });

  app.get("/api/models/:modelId/outcomes", async (req) => {
    const p = await principalOf(req);
    requireModelView(p);
    const id = modelIdOf(req);
    const raw = (req.query as any)?.limit;
    const limit = raw == null ? 50 : Number(raw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw badRequest("limit must be an integer 1..500.");
    const rows = await q<any>(
      `SELECT p.id, p.investor_id, p.subject_type, p.subject_id, p.version, p.as_of, p.probability, p.value, p.band,
              o.observed, o.observed_value, o.observed_at
         FROM app.prediction_outcomes o JOIN app.predictions p ON p.id = o.prediction_id
        WHERE p.model_id = $1 ORDER BY p.as_of DESC, p.id DESC LIMIT $2`,
      [id, limit],
    );
    // Model governance users see investor ids only (no names or PII are selected here).
    const outcomes = rows.map((r) => ({
      predictionId: Number(r.id), investorId: r.investor_id, subjectType: r.subject_type, subjectId: r.subject_id, version: r.version,
      asOf: d(r.as_of), probability: r.probability, value: r.value, band: r.band, observed: r.observed, observedValue: r.observed_value, observedAt: d(r.observed_at),
      hit: r.observed == null || r.band == null ? null : (r.band === "HIGH") === r.observed,
    }));
    const scored = outcomes.filter((o) => o.hit != null);
    return { modelId: id, outcomes, hitRate: scored.length ? scored.filter((o) => o.hit).length / scored.length : null };
  });

  for (const [verb, to] of [["activate", "ACTIVE"], ["retire", "RETIRED"]] as const) {
    app.post(`/api/models/:modelId/versions/:v/${verb}`, async (req) => {
      const p = await principalOf(req);
      requireModelView(p);
      const id = modelIdOf(req);
      const v = Number((req.params as any).v);
      if (!Number.isInteger(v) || v < 1) throw badRequest("Version must be a positive integer.");
      return changeStatus(p, id, v, to);
    });
  }
}
