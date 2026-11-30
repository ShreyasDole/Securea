// Read layer for stored predictions (UI-14..UI-17, UI-21). Reads app.predictions + app.model_registry directly so the
// API and Ask tools never depend on model code. All functions take an explicit investor allow-list (already
// permission-scoped by the caller); nothing here writes.
import { q } from "../db/client.js";
import { inr } from "../format.js";
import type { Band, Driver, PredictionTarget, SubjectType } from "./types.js";

export const TARGETS: PredictionTarget[] = [
  "SIP_NEXT_INSTALMENT", "SIP_STOP_90D", "SIP_BOUNCE_NEXT", "SIP_STEP_UP", "SIP_RENEWAL",
  "ATTRITION_90D", "MONEY_AT_RISK", "TRANSFER_OUT_90D", "COMPLAINT_90D", "RELATIONSHIP_HEALTH",
  "PRODUCT_PROPENSITY", "LUMPSUM_90D", "PMS_UPGRADE_180D", "GOAL_GAP", "LTV_3Y",
  "UPLIFT_CONTACT", "BEST_CHANNEL", "CONTACT_FATIGUE",
];

export const TARGET_LABELS: Record<PredictionTarget, string> = {
  SIP_NEXT_INSTALMENT: "Next SIP instalment clears",
  SIP_STOP_90D: "SIP stops within 90 days",
  SIP_BOUNCE_NEXT: "Next SIP debit bounces",
  SIP_STEP_UP: "Accepts a SIP step-up",
  SIP_RENEWAL: "Renews SIP at tenure end",
  ATTRITION_90D: "Leaves or redeems within 90 days",
  MONEY_AT_RISK: "Money at risk",
  TRANSFER_OUT_90D: "Transfers assets out within 90 days",
  COMPLAINT_90D: "Raises a complaint within 90 days",
  RELATIONSHIP_HEALTH: "Relationship health",
  PRODUCT_PROPENSITY: "Takes up a product within 180 days",
  LUMPSUM_90D: "Invests a lump sum within 90 days",
  PMS_UPGRADE_180D: "Moves MF money into PMS within 180 days",
  GOAL_GAP: "Extra monthly SIP needed for goals",
  LTV_3Y: "Expected 3-year revenue",
  UPLIFT_CONTACT: "Uplift from an RM contact",
  BEST_CHANNEL: "Best contact channel",
  CONTACT_FATIGUE: "Contact fatigue",
};

/** Targets whose `value` is money (formatted as INR lakh/crore). */
const MONEY_TARGETS = new Set<PredictionTarget>(["MONEY_AT_RISK", "LUMPSUM_90D", "GOAL_GAP", "LTV_3Y", "SIP_STEP_UP"]);

export const isTarget = (t: unknown): t is PredictionTarget => typeof t === "string" && (TARGETS as string[]).includes(t);

export interface PredictionRow {
  id: number;
  investorId: string;
  investorName: string;
  subjectType: SubjectType;
  subjectId: string;
  target: PredictionTarget;
  targetLabel: string;
  modelId: string;
  version: number;
  modelVersion: string;
  modelStatus: string | null;
  asOf: string;
  horizonDays: number | null;
  probability: number | null;
  value: number | null;
  label: string | null;
  band: Band | null;
  drivers: Driver[];
  reasons: string[];
  method: "model" | "rules";
  controlGroup: boolean;
  expiresAt: string | null;
}

/** Top-3 plain-language reasons: drivers ordered by absolute contribution. */
export function topReasons(drivers: Driver[], n = 3): string[] {
  return [...(drivers ?? [])]
    .sort((a, b) => Math.abs(Number(b.contribution) || 0) - Math.abs(Number(a.contribution) || 0))
    .slice(0, n)
    .map((d) => d.label || d.feature);
}

/** Human-readable value for a prediction (money, score, or label). */
export function displayValue(r: Pick<PredictionRow, "target" | "value" | "label">): string | null {
  if (r.value != null) {
    if (MONEY_TARGETS.has(r.target)) return inr(r.value);
    if (r.target === "RELATIONSHIP_HEALTH") return `${Math.round(r.value)}/100${r.label ? ` (${r.label})` : ""}`;
    if (r.target === "UPLIFT_CONTACT") return `${(r.value * 100).toFixed(1)} pts uplift`;
    return String(Math.round(r.value * 100) / 100);
  }
  return r.label;
}

function toRow(r: any): PredictionRow {
  const drivers: Driver[] = Array.isArray(r.drivers) ? r.drivers : [];
  return {
    id: Number(r.id),
    investorId: r.investor_id,
    investorName: r.investor_name ?? r.investor_id,
    subjectType: r.subject_type,
    subjectId: r.subject_id,
    target: r.target,
    targetLabel: TARGET_LABELS[r.target as PredictionTarget] ?? r.target,
    modelId: r.model_id,
    version: Number(r.version),
    modelVersion: `${r.model_id} v${r.version}`,
    modelStatus: r.model_status ?? null,
    asOf: r.as_of,
    horizonDays: r.horizon_days,
    probability: r.probability,
    value: r.value,
    label: r.label,
    band: r.band,
    drivers,
    reasons: topReasons(drivers),
    method: r.method,
    controlGroup: r.control_group,
    expiresAt: r.expires_at ?? null,
  };
}

const SELECT = `
  SELECT p.*, im.investor_name, mr.status AS model_status
  FROM app.predictions p
  LEFT JOIN investor_master im ON im.investor_id = p.investor_id
  LEFT JOIN app.model_registry mr ON mr.model_id = p.model_id AND mr.version = p.version`;

export interface LatestOpts {
  investorIds: string[];
  targets?: PredictionTarget[];
  subjectId?: string;
  limit?: number;
  /** Order by: probability (default, highest first) or value. */
  orderBy?: "probability" | "value";
}

/**
 * Latest prediction per (target, subject) for the allowed investors. "Latest" = newest as_of, then newest created_at,
 * so a re-run model supersedes the previous one. Control-group rows are kept (they are needed for evaluation)
 * but flagged.
 */
export async function latestPredictions(o: LatestOpts): Promise<PredictionRow[]> {
  if (!o.investorIds.length) return [];
  const limit = Math.max(1, Math.min(500, Math.floor(o.limit ?? 100)));
  const order = o.orderBy === "value" ? "value DESC NULLS LAST" : "probability DESC NULLS LAST, value DESC NULLS LAST";
  const rows = await q(
    `WITH latest AS (
       SELECT DISTINCT ON (p.target, p.subject_type, p.subject_id, p.investor_id) p.id
       FROM app.predictions p
       WHERE p.investor_id = ANY($1::text[])
         AND ($2::text[] IS NULL OR p.target = ANY($2::text[]))
         AND ($3::text IS NULL OR p.subject_id = $3)
       ORDER BY p.target, p.subject_type, p.subject_id, p.investor_id, p.as_of DESC, p.created_at DESC, p.id DESC
     )
     SELECT * FROM (${SELECT} WHERE p.id IN (SELECT id FROM latest)) x
     ORDER BY ${order}, id
     LIMIT ${limit}`,
    [o.investorIds, o.targets?.length ? o.targets : null, o.subjectId ?? null],
  );
  return rows.map(toRow);
}

export async function predictionById(id: number): Promise<(PredictionRow & { model: any }) | null> {
  const rows = await q(`${SELECT} WHERE p.id = $1`, [id]);
  if (!rows.length) return null;
  const row = toRow(rows[0]);
  const m = await q(
    "SELECT model_id, version, method, status, metrics, horizon_days FROM app.model_registry WHERE model_id = $1 AND version = $2",
    [row.modelId, row.version],
  );
  const model = m[0]
    ? { modelId: m[0].model_id, version: Number(m[0].version), method: m[0].method, status: m[0].status, metrics: m[0].metrics, horizonDays: m[0].horizon_days }
    : null;
  return { ...row, model };
}

const GROUPS: { group: "SIP" | "RETENTION" | "GROWTH" | "CONTACT"; title: string; targets: PredictionTarget[] }[] = [
  { group: "RETENTION", title: "Retention", targets: ["ATTRITION_90D", "MONEY_AT_RISK", "TRANSFER_OUT_90D", "COMPLAINT_90D", "RELATIONSHIP_HEALTH"] },
  { group: "SIP", title: "SIPs", targets: ["SIP_NEXT_INSTALMENT", "SIP_STOP_90D", "SIP_BOUNCE_NEXT", "SIP_STEP_UP", "SIP_RENEWAL"] },
  { group: "GROWTH", title: "Growth", targets: ["PRODUCT_PROPENSITY", "LUMPSUM_90D", "PMS_UPGRADE_180D", "GOAL_GAP", "LTV_3Y"] },
  { group: "CONTACT", title: "Contact", targets: ["UPLIFT_CONTACT", "BEST_CHANNEL", "CONTACT_FATIGUE"] },
];

/** Grouped summary for one client (used by the client page and predict_next_actions). */
export async function clientSummary(investorId: string) {
  const rows = await latestPredictions({ investorIds: [investorId], limit: 500 });
  const nameRow = await q<{ investor_name: string }>("SELECT investor_name FROM investor_master WHERE investor_id = $1", [investorId]).catch(() => []);
  const one = (t: PredictionTarget) => rows.find((r) => r.target === t && r.subjectType === "INVESTOR");
  const topProduct = rows.filter((r) => r.target === "PRODUCT_PROPENSITY").sort((a, b) => (b.probability ?? 0) - (a.probability ?? 0))[0];
  return {
    investorId,
    investorName: nameRow[0]?.investor_name ?? rows[0]?.investorName ?? investorId,
    asOf: rows.reduce<string | null>((m, r) => (!m || r.asOf > m ? r.asOf : m), null),
    groups: GROUPS.map((g) => ({ group: g.group, title: g.title, items: rows.filter((r) => g.targets.includes(r.target)) })).filter((g) => g.items.length),
    headline: {
      attrition: one("ATTRITION_90D")?.probability ?? null,
      moneyAtRiskInr: one("MONEY_AT_RISK")?.value ?? null,
      health: one("RELATIONSHIP_HEALTH")?.value ?? null,
      topProduct: topProduct ? topProduct.subjectId : null,
    },
    count: rows.length,
  };
}

/** Active next-best actions from app.nba_actions (read-only; the NBA engine writes them). */
export async function activeNba(investorIds: string[], limit = 10) {
  if (!investorIds.length) return [];
  const rows = await q(
    `SELECT n.*, pc.name AS product_name FROM app.nba_actions n
     LEFT JOIN app.product_catalog pc ON pc.product_id = n.product_id
     WHERE n.investor_id = ANY($1::text[]) AND n.status = 'ACTIVE' AND (n.expires_at IS NULL OR n.expires_at >= n.as_of)
     ORDER BY n.score DESC LIMIT $2`,
    [investorIds, Math.max(1, Math.min(100, limit))],
  );
  return rows.map((r: any) => ({
    nbaId: r.nba_id as string,
    investorId: r.investor_id as string,
    actionType: r.action_type as string,
    productId: r.product_id as string | null,
    productName: r.product_name as string | null,
    score: r.score as number,
    propensity: r.propensity as number | null,
    valueInr: r.value_inr as number | null,
    reasons: (Array.isArray(r.reasons) ? r.reasons : []) as string[],
    gates: (Array.isArray(r.gates) ? r.gates : []) as { name: string; passed: boolean; detail: string }[],
    modelVersion: r.model_version as string | null,
    asOf: r.as_of as string,
  }));
}
