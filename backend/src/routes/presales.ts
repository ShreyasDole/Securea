// Pre-sales desk and Client 360 prediction read routes (UI-01..UI-08). Read-only aggregations over migration 008 tables,
// so the desk works whatever state the model code is in. Every route: principalOf -> VIEW_PORTFOLIO_DATA -> investor scope.
//   GET /api/desk/summary                      counts and INR totals for the three desk sections
//   GET /api/desk/opportunities?actionType=&productCategory=&minValue=&band=&limit=
//   GET /api/desk/at-risk?limit=               MONEY_AT_RISK + ATTRITION_90D, ranked by money at risk, with the main reason
//   GET /api/desk/money-moving?days=           maturities, idle cash signals and dividends in the next N days (default 45)
//   GET /api/clients/:id/health                RELATIONSHIP_HEALTH score, trend and components (drivers)
//   GET /api/clients/:id/sip-outlook?sipId=    latest SIP_* predictions per SIP
import type { FastifyInstance } from "fastify";
import { q } from "../db/client.js";
import { config } from "../config.js";
import { accessibleInvestors, assertInvestor, requireCap, type Principal } from "../auth/principal.js";
import { principalOf } from "../auth/request.js";
import { bandOf, type Band, type Driver, type NbaActionType, type ProductCategory } from "../predict/types.js";

const ACTION_TYPES: NbaActionType[] = ["SIP_STEP_UP", "SIP_DATE_CHANGE", "SIP_RENEWAL", "RETENTION_CALL", "PRODUCT_PROPOSAL", "REINVESTMENT", "TAX_ACTION", "PROTECTION_REVIEW", "NOMINATION_UPDATE", "KYC_OR_RISK_REFRESH", "LAS_INSTEAD_OF_REDEMPTION"];
const CATEGORIES: ProductCategory[] = ["MF_SIP", "MF_LUMPSUM", "STP", "SWP", "PMS", "AIF", "BOND", "NCD", "GSEC", "SGB", "FD", "TERM_INSURANCE", "HEALTH_INSURANCE", "NPS", "LAS", "TAX_SERVICE", "ETF", "INTERNATIONAL", "ESTATE"];
const BANDS: Band[] = ["HIGH", "MEDIUM", "LOW"];
const SIP_TARGETS = ["SIP_NEXT_INSTALMENT", "SIP_STOP_90D", "SIP_BOUNCE_NEXT", "SIP_STEP_UP", "SIP_RENEWAL"] as const;

/** Error carrying a 4xx status; server.ts turns it into { error } with that code. */
export class BadRequest extends Error {
  statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = "BadRequest";
  }
}

function oneOf<T extends string>(name: string, v: unknown, allowed: readonly T[]): T | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const s = String(v).toUpperCase();
  if (!(allowed as readonly string[]).includes(s)) throw new BadRequest(`${name} must be one of ${allowed.join(", ")}.`);
  return s as T;
}

function num(name: string, v: unknown, min: number, max: number, dflt?: number): number | undefined {
  if (v === undefined || v === null || v === "") return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new BadRequest(`${name} must be a number between ${min} and ${max}.`);
  return n;
}

function investorIdParam(v: unknown): string {
  const s = String(v ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9_-]{1,40}$/.test(s)) throw new BadRequest("Investor id is not valid.");
  return s;
}

/** Investors the caller may see on the desk. Throws AccessDenied without VIEW_PORTFOLIO_DATA. */
async function scopeOf(p: Principal): Promise<string[]> {
  requireCap(p, "VIEW_PORTFOLIO_DATA");
  return accessibleInvestors(p);
}

const addDays = (iso: string, days: number) => new Date(Date.parse(iso + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);
const drivers = (d: unknown): Driver[] => (Array.isArray(d) ? (d as Driver[]) : []);
const topReasons = (d: unknown, n = 3) => drivers(d).slice().sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution)).slice(0, n);

/** Latest prediction per (target, subject) for a set of investors and targets. */
async function latestPredictions(investors: string[], targets: readonly string[], extra = "", params: unknown[] = []) {
  return q<any>(
    `SELECT DISTINCT ON (p.target, p.subject_type, p.subject_id) p.*
       FROM app.predictions p
      WHERE p.investor_id = ANY($1::text[]) AND p.target = ANY($2::text[]) AND p.control_group = false ${extra}
      ORDER BY p.target, p.subject_type, p.subject_id, p.as_of DESC, p.version DESC, p.id DESC`,
    [investors, targets, ...params],
  );
}

// ── Section builders (exported for the Ask tools and tests) ──────────────────────────────────────────────────────
export interface OpportunityFilter { actionType?: NbaActionType; productCategory?: ProductCategory; minValue?: number; band?: Band; limit?: number }

export async function opportunities(investors: string[], f: OpportunityFilter = {}) {
  const today = config.today;
  const rows = await q<any>(
    `SELECT n.*, i.investor_name, c.name AS product_name, c.category AS product_category
       FROM app.nba_actions n
       LEFT JOIN public.investor_master i ON i.investor_id = n.investor_id
       LEFT JOIN app.product_catalog c ON c.product_id = n.product_id
      WHERE n.investor_id = ANY($1::text[])
        AND n.control_group = false
        AND (n.status = 'ACTIVE' OR (n.status = 'SNOOZED' AND n.snooze_until IS NOT NULL AND n.snooze_until <= $2::date))
        AND (n.expires_at IS NULL OR n.expires_at >= $2::date)
        AND ($3::text IS NULL OR n.action_type = $3)
        AND ($4::text IS NULL OR c.category = $4)
        AND ($5::double precision IS NULL OR COALESCE(n.value_inr, 0) >= $5)
      ORDER BY n.score DESC, n.nba_id`,
    [investors, today, f.actionType ?? null, f.productCategory ?? null, f.minValue ?? null],
  );
  const out = rows
    .map((r) => {
      const gates = Array.isArray(r.gates) ? r.gates : [];
      const confidence = r.confidence == null ? null : Number(r.confidence);
      return {
        nbaId: r.nba_id, investorId: r.investor_id, investorName: r.investor_name ?? r.investor_id,
        actionType: r.action_type, productId: r.product_id, productName: r.product_name ?? null, productCategory: r.product_category ?? null,
        subjectId: r.subject_id, score: Number(r.score), propensity: r.propensity, valueInr: r.value_inr, uplift: r.uplift, confidence,
        band: confidence == null ? null : bandOf(confidence),
        reasons: (Array.isArray(r.reasons) ? r.reasons : []).slice(0, 3),
        gates, gatesPassed: gates.filter((g: any) => g.passed).length, gatesTotal: gates.length,
        blocked: gates.some((g: any) => g.passed === false),
        proposal: r.proposal, modelVersion: r.model_version, status: r.status, asOf: r.as_of, expiresAt: r.expires_at,
      };
    })
    .filter((o) => !f.band || o.band === f.band);
  return f.limit ? out.slice(0, f.limit) : out;
}

export async function atRisk(investors: string[], limit = 50) {
  const preds = await latestPredictions(investors, ["MONEY_AT_RISK", "ATTRITION_90D"], "AND p.subject_type = 'INVESTOR'");
  const names = new Map((await q<any>("SELECT investor_id, investor_name FROM public.investor_master WHERE investor_id = ANY($1::text[])", [investors])).map((r) => [r.investor_id, r.investor_name]));
  const by = new Map<string, any>();
  for (const p of preds) {
    const e = by.get(p.investor_id) ?? { investorId: p.investor_id, investorName: names.get(p.investor_id) ?? p.investor_id, moneyAtRiskInr: null, probability: null, band: null, mainReason: null, reasons: [], modelVersion: null, asOf: null, horizonDays: null };
    if (p.target === "MONEY_AT_RISK") e.moneyAtRiskInr = p.value;
    if (p.target === "ATTRITION_90D") {
      e.probability = p.probability;
      e.band = p.band ?? (p.probability != null ? bandOf(p.probability) : null);
      e.reasons = topReasons(p.drivers);
      e.mainReason = e.reasons[0]?.label ?? null;
      e.modelVersion = `${p.model_id} v${p.version}`;
      e.asOf = p.as_of;
      e.horizonDays = p.horizon_days;
    } else if (!e.asOf) {
      e.asOf = p.as_of;
      if (!e.reasons.length) { e.reasons = topReasons(p.drivers); e.mainReason = e.reasons[0]?.label ?? null; }
    }
    by.set(p.investor_id, e);
  }
  return [...by.values()]
    .sort((a, b) => (b.moneyAtRiskInr ?? -1) - (a.moneyAtRiskInr ?? -1) || (b.probability ?? 0) - (a.probability ?? 0))
    .slice(0, limit);
}

export async function moneyMoving(investors: string[], days = 45) {
  const from = config.today;
  const to = addDays(from, days);
  const names = new Map((await q<any>("SELECT investor_id, investor_name FROM public.investor_master WHERE investor_id = ANY($1::text[])", [investors])).map((r) => [r.investor_id, r.investor_name]));
  const maturities = await q<any>(
    `SELECT cp.id, cp.investor_id, cp.product_id, c.name AS product_name, c.category, cp.provider, cp.value_inr, cp.maturity_date, cp.held_away
       FROM app.client_products cp JOIN app.product_catalog c ON c.product_id = cp.product_id
      WHERE cp.investor_id = ANY($1::text[]) AND cp.status = 'ACTIVE' AND cp.maturity_date BETWEEN $2::date AND $3::date
      ORDER BY cp.maturity_date, cp.value_inr DESC NULLS LAST`,
    [investors, from, to],
  );
  const idle = await q<any>(
    `SELECT id, investor_id, amount_inr, due_date, evidence, detected_at FROM app.opportunity_signals
      WHERE investor_id = ANY($1::text[]) AND signal_type = 'IDLE_CASH' AND (expires_at IS NULL OR expires_at >= $2::date)
      ORDER BY amount_inr DESC NULLS LAST`,
    [investors, from],
  );
  const dividends = await q<any>(
    `SELECT id, investor_id, event_date, amount_inr, counterparty FROM app.cashflow_events
      WHERE investor_id = ANY($1::text[]) AND kind IN ('DIVIDEND','MATURITY_PROCEEDS') AND event_date BETWEEN $2::date AND $3::date
      ORDER BY event_date`,
    [investors, from, to],
  );
  const items = [
    ...maturities.map((m) => ({ kind: "MATURITY" as const, id: `CP${m.id}`, investorId: m.investor_id, investorName: names.get(m.investor_id) ?? m.investor_id, date: m.maturity_date, amountInr: m.value_inr, detail: `${m.product_name}${m.provider ? ` (${m.provider})` : ""}${m.held_away ? ", held away" : ""}`, productCategory: m.category })),
    ...idle.map((s) => ({ kind: "IDLE_CASH" as const, id: `SG${s.id}`, investorId: s.investor_id, investorName: names.get(s.investor_id) ?? s.investor_id, date: s.due_date ?? String(s.detected_at instanceof Date ? s.detected_at.toISOString() : s.detected_at).slice(0, 10), amountInr: s.amount_inr, detail: (s.evidence && (s.evidence.note || s.evidence.detail)) || "Idle cash above the client's usual balance", productCategory: null })),
    ...dividends.map((d) => ({ kind: "DIVIDEND" as const, id: `CF${d.id}`, investorId: d.investor_id, investorName: names.get(d.investor_id) ?? d.investor_id, date: d.event_date, amountInr: d.amount_inr, detail: d.counterparty ? `Expected from ${d.counterparty}` : "Expected credit", productCategory: null })),
  ];
  return { from, to, days, items };
}

export async function deskSummary(investors: string[]) {
  const opp = await opportunities(investors);
  const risk = await atRisk(investors, 100000);
  const moving = await moneyMoving(investors, 45);
  const sum = (xs: (number | null | undefined)[]) => xs.reduce<number>((a, b) => a + (Number(b) || 0), 0);
  return {
    asOf: config.today,
    clientsInScope: investors.length,
    opportunities: { count: opp.length, valueInr: sum(opp.map((o) => o.valueInr)), highConfidence: opp.filter((o) => o.band === "HIGH").length },
    atRisk: { count: risk.length, moneyAtRiskInr: sum(risk.map((r) => r.moneyAtRiskInr)), high: risk.filter((r) => r.band === "HIGH").length },
    moneyMoving: { count: moving.items.length, amountInr: sum(moving.items.map((i) => i.amountInr)), windowDays: moving.days, from: moving.from, to: moving.to },
    method: "Counts and totals over active next-best actions, the latest retention predictions and dated cash events. Control-group rows are excluded.",
  };
}

export async function clientHealth(investorId: string) {
  const rows = await q<any>(
    `SELECT * FROM app.predictions WHERE investor_id = $1 AND target = 'RELATIONSHIP_HEALTH' AND subject_type = 'INVESTOR'
      ORDER BY as_of DESC, version DESC, id DESC LIMIT 12`,
    [investorId],
  );
  if (!rows.length) return { investorId, available: false as const, score: null, trend: null, components: [], history: [], asOf: null, modelVersion: null };
  const latest = rows[0];
  const prev = rows.find((r) => r.as_of < latest.as_of);
  const delta = prev && prev.value != null && latest.value != null ? Number(latest.value) - Number(prev.value) : null;
  const trend = latest.label && ["UP", "FLAT", "DOWN"].includes(latest.label) ? latest.label : delta == null ? "FLAT" : delta > 2 ? "UP" : delta < -2 ? "DOWN" : "FLAT";
  return {
    investorId, available: true as const,
    score: latest.value == null ? null : Math.round(Number(latest.value)),
    trend, delta: delta == null ? null : Math.round(delta * 10) / 10,
    components: drivers(latest.drivers),
    history: rows.slice().reverse().map((r) => ({ asOf: r.as_of, score: r.value == null ? null : Math.round(Number(r.value)) })),
    asOf: latest.as_of, modelVersion: `${latest.model_id} v${latest.version}`, method: latest.method,
  };
}

export async function sipOutlook(investorId: string, sipId?: string) {
  const sips = await q<any>(
    `SELECT sip_id, scheme_name, amount_inr, frequency, debit_day, status, mandate_status, mandate_expiry, step_up_pct
       FROM app.sip_registry WHERE investor_id = $1 AND ($2::text IS NULL OR sip_id = $2) ORDER BY sip_id`,
    [investorId, sipId ?? null],
  );
  const preds = await latestPredictions([investorId], SIP_TARGETS, "AND p.subject_type = 'SIP' AND ($3::text IS NULL OR p.subject_id = $3)", [sipId ?? null]);
  const bySip = new Map<string, Record<string, any>>();
  for (const p of preds) {
    const m = bySip.get(p.subject_id) ?? {};
    m[p.target] = { probability: p.probability, value: p.value, label: p.label, band: p.band ?? (p.probability != null ? bandOf(p.probability) : null), reasons: topReasons(p.drivers), modelVersion: `${p.model_id} v${p.version}`, asOf: p.as_of, horizonDays: p.horizon_days };
    bySip.set(p.subject_id, m);
  }
  const ids = new Set([...sips.map((s) => s.sip_id), ...bySip.keys()]);
  return {
    investorId,
    sips: [...ids].sort().map((id) => {
      const s = sips.find((x) => x.sip_id === id);
      const m = bySip.get(id) ?? {};
      const bounce = m.SIP_BOUNCE_NEXT;
      const step = m.SIP_STEP_UP;
      return {
        sipId: id, schemeName: s?.scheme_name ?? id, amountInr: s?.amount_inr ?? null, frequency: s?.frequency ?? null, debitDay: s?.debit_day ?? null,
        status: s?.status ?? null, mandateStatus: s?.mandate_status ?? null, mandateExpiry: s?.mandate_expiry ?? null,
        nextDebit: m.SIP_NEXT_INSTALMENT ?? null,
        stopRisk: m.SIP_STOP_90D ?? null,
        bounceRisk: bounce ?? null,
        recommendedDebitDay: bounce?.label && /^\d+$/.test(bounce.label) ? Number(bounce.label) : null,
        stepUp: step ? { probability: step.probability, affordableAmountInr: step.value, band: step.band, reasons: step.reasons, modelVersion: step.modelVersion } : null,
        renewal: m.SIP_RENEWAL ?? null,
        hasPredictions: Object.keys(m).length > 0,
      };
    }),
  };
}

/** Plain-language action a "likely next" prediction suggests (UI-08). The RM decides; nothing is sent automatically. */
const NEXT_ACTION: Record<string, { label: string; title: string }> = {
  ATTRITION_90D: { title: "May reduce or leave", label: "Plan a retention call" },
  TRANSFER_OUT_90D: { title: "May transfer assets out", label: "Review service and fees" },
  COMPLAINT_90D: { title: "May raise a complaint", label: "Check open service requests" },
  LUMPSUM_90D: { title: "Likely to invest a lump sum", label: "Prepare a deployment proposal" },
  PMS_UPGRADE_180D: { title: "Likely to move MF money into PMS", label: "Prepare a PMS suitability review" },
  PRODUCT_PROPENSITY: { title: "Likely to take a new product", label: "Review product fit" },
};

export async function likelyNext(investorId: string, n = 3) {
  const preds = await latestPredictions([investorId], Object.keys(NEXT_ACTION), "AND p.probability IS NOT NULL");
  return {
    investorId,
    items: preds
      .sort((a, b) => b.probability - a.probability)
      .slice(0, n)
      .map((p) => ({
        id: p.id, target: p.target, subjectId: p.subject_id,
        title: p.target === "PRODUCT_PROPENSITY" ? `Likely to take ${String(p.subject_id).replace(/_/g, " ")}` : NEXT_ACTION[p.target].title,
        action: NEXT_ACTION[p.target].label,
        probability: p.probability, band: p.band ?? bandOf(p.probability), valueInr: p.value, horizonDays: p.horizon_days,
        reasons: topReasons(p.drivers), modelVersion: `${p.model_id} v${p.version}`, method: p.method, asOf: p.as_of,
      })),
  };
}

export async function register(app: FastifyInstance) {
  app.get("/api/clients/:id/likely-next", async (req) => {
    const p = await principalOf(req);
    requireCap(p, "VIEW_PORTFOLIO_DATA");
    const id = investorIdParam((req.params as any).id);
    await assertInvestor(p, id);
    return likelyNext(id);
  });

  app.get("/api/desk/summary", async (req) => deskSummary(await scopeOf(await principalOf(req))));

  app.get("/api/desk/opportunities", async (req) => {
    const investors = await scopeOf(await principalOf(req));
    const qs = (req.query ?? {}) as Record<string, unknown>;
    const f: OpportunityFilter = {
      actionType: oneOf("actionType", qs.actionType, ACTION_TYPES),
      productCategory: oneOf("productCategory", qs.productCategory, CATEGORIES),
      minValue: num("minValue", qs.minValue, 0, 1e12),
      band: oneOf("band", qs.band, BANDS),
      limit: num("limit", qs.limit, 1, 500, 100),
    };
    return { asOf: config.today, filters: f, items: await opportunities(investors, f) };
  });

  app.get("/api/desk/at-risk", async (req) => {
    const investors = await scopeOf(await principalOf(req));
    const limit = num("limit", (req.query as any)?.limit, 1, 500, 50)!;
    return { asOf: config.today, method: "Latest ATTRITION_90D probability and MONEY_AT_RISK (probability x AUM) per client, ranked by money at risk.", items: await atRisk(investors, limit) };
  });

  app.get("/api/desk/money-moving", async (req) => {
    const investors = await scopeOf(await principalOf(req));
    const days = num("days", (req.query as any)?.days, 1, 180, 45)!;
    return moneyMoving(investors, days);
  });

  app.get("/api/clients/:id/health", async (req) => {
    const p = await principalOf(req);
    requireCap(p, "VIEW_PORTFOLIO_DATA");
    const id = investorIdParam((req.params as any).id);
    await assertInvestor(p, id);
    return clientHealth(id);
  });

  app.get("/api/clients/:id/sip-outlook", async (req) => {
    const p = await principalOf(req);
    requireCap(p, "VIEW_PORTFOLIO_DATA");
    const id = investorIdParam((req.params as any).id);
    await assertInvestor(p, id);
    const sipRaw = (req.query as any)?.sipId;
    if (sipRaw != null && sipRaw !== "" && !/^[A-Za-z0-9_-]{1,60}$/.test(String(sipRaw))) throw new BadRequest("sipId is not valid.");
    return sipOutlook(id, sipRaw ? String(sipRaw) : undefined);
  });
}
