// Predictive one-stop shop: frontend types and fetch helpers.
// Types mirror backend/src/predict/types.ts (the shared contract). Change by adding, never by renaming.
// Reads go through api() (lib/api.ts); writes through send() (lib/api-write.ts), both send the Bearer token (Authorization header).
import { api } from "./api";
import { send } from "./api-write";

// ── Products ───────────────────────────────────────────────────────────────────────────────────────────────────────
export type ProductCategory =
  | "MF_SIP" | "MF_LUMPSUM" | "STP" | "SWP" | "PMS" | "AIF" | "BOND" | "NCD" | "GSEC" | "SGB" | "FD"
  | "TERM_INSURANCE" | "HEALTH_INSURANCE" | "NPS" | "LAS" | "TAX_SERVICE" | "ETF" | "INTERNATIONAL" | "ESTATE";

export type Licence = "SEBI_PMS" | "AMFI_ARN" | "IRDAI" | "PFRDA" | "SEBI_IA" | "NONE";

export interface SuitabilityRules {
  allowedRiskCategories?: string[];
  minNetWorthInr?: number;
  minInvestableInr?: number;
  minHorizonYears?: number;
  requiresLockInTolerance?: boolean;
  complianceReview?: boolean;
  notes?: string;
}

export interface Product {
  productId: string;
  name: string;
  category: ProductCategory;
  riskClass: 1 | 2 | 3 | 4 | 5;
  minTicketInr: number;
  lockInDays: number;
  feeNote?: string;
  annualFeePct?: number;
  licence: Licence;
  partner?: string;
  suitability: SuitabilityRules;
  description?: string;
  active: boolean;
}

// ── Predictions ────────────────────────────────────────────────────────────────────────────────────────────────────
export type PredictionTarget =
  | "SIP_NEXT_INSTALMENT" | "SIP_STOP_90D" | "SIP_BOUNCE_NEXT" | "SIP_STEP_UP" | "SIP_RENEWAL"
  | "ATTRITION_90D" | "MONEY_AT_RISK" | "TRANSFER_OUT_90D" | "COMPLAINT_90D" | "RELATIONSHIP_HEALTH"
  | "PRODUCT_PROPENSITY" | "LUMPSUM_90D" | "PMS_UPGRADE_180D" | "GOAL_GAP" | "LTV_3Y"
  | "UPLIFT_CONTACT" | "BEST_CHANNEL" | "CONTACT_FATIGUE";

export type Band = "HIGH" | "MEDIUM" | "LOW";
export type SubjectType = "INVESTOR" | "SIP" | "PRODUCT" | "ACCOUNT";

export interface Driver {
  feature: string;
  label: string;
  value: number | string | null;
  contribution: number;
}

export interface Prediction {
  id?: number;
  investorId: string;
  subjectType: SubjectType;
  subjectId: string;
  target: PredictionTarget;
  modelId: string;
  version: number;
  asOf: string;
  horizonDays: number | null;
  probability: number | null;
  value: number | null;
  label: string | null;
  band: Band | null;
  drivers: Driver[];
  method: "model" | "rules";
  controlGroup: boolean;
}

/** A prediction as returned by /api/predictions: the contract fields plus display helpers added by the API. */
export interface PredictionRow extends Prediction {
  id: number;
  investorName: string;
  targetLabel: string;
  /** Top three plain-language reasons (from drivers, largest absolute contribution first). */
  reasons: string[];
  modelVersion: string;
  modelStatus: string | null;
  expiresAt: string | null;
}

export interface ClientPredictionGroup {
  group: "SIP" | "RETENTION" | "GROWTH" | "CONTACT";
  title: string;
  items: PredictionRow[];
}

export interface ClientPredictionSummary {
  investorId: string;
  investorName: string;
  asOf: string | null;
  groups: ClientPredictionGroup[];
  headline: { attrition: number | null; moneyAtRiskInr: number | null; health: number | null; topProduct: string | null };
  count: number;
}

export const bandOf = (p: number): Band => (p >= 0.6 ? "HIGH" : p >= 0.3 ? "MEDIUM" : "LOW");

export interface ModelMetrics {
  n: number;
  positives: number;
  auc?: number;
  brier?: number;
  logLoss?: number;
  precisionAt5?: number;
  precisionAt10?: number;
  lift?: { bin: number; n: number; rate: number; lift: number }[];
  calibration?: { bin: number; meanPred: number; observed: number; n: number }[];
  baseRate?: number;
  notes?: string;
}

export interface ModelCard {
  purpose: string;
  target: PredictionTarget;
  horizonDays: number | null;
  data: string;
  features: { name: string; label: string }[];
  method: string;
  metrics: ModelMetrics;
  limitations: string[];
  fairness: string;
  owner: string;
}

export interface ModelRegistryRow {
  modelId: string;
  version: number;
  target: PredictionTarget;
  method: "logistic" | "hazard" | "survival" | "rules" | "composite" | "tlearner" | "formula" | "cf_blend";
  horizonDays: number | null;
  features: string[];
  params: Record<string, unknown>;
  trainedFrom: string | null;
  trainedTo: string | null;
  testFrom: string | null;
  metrics: ModelMetrics;
  status: "DRAFT" | "ACTIVE" | "RETIRED";
  card: ModelCard | Record<string, never>;
  createdAt?: string;
  activatedAt?: string | null;
  activatedBy?: string | null;
}

// ── Next-best actions ──────────────────────────────────────────────────────────────────────────────────────────────
export type NbaActionType =
  | "SIP_STEP_UP" | "SIP_DATE_CHANGE" | "SIP_RENEWAL" | "RETENTION_CALL" | "PRODUCT_PROPOSAL" | "REINVESTMENT"
  | "TAX_ACTION" | "PROTECTION_REVIEW" | "NOMINATION_UPDATE" | "KYC_OR_RISK_REFRESH" | "LAS_INSTEAD_OF_REDEMPTION";

export type ProposalDecisionType =
  | "PRODUCT_PROPOSAL" | "SIP_STEP_UP" | "SIP_DATE_CHANGE" | "SIP_RENEWAL" | "REINVESTMENT" | "TAX_ACTION"
  | "PROTECTION_REVIEW" | "NOMINATION_UPDATE" | "RETENTION_CALL" | "LAS_PROPOSAL" | "TASK";

export interface GateResult {
  name: "SUITABILITY" | "KYC" | "MANDATE" | "AFFORDABILITY" | "ELIGIBILITY" | "LICENCE" | "CONSENT" | "CONFLICT";
  passed: boolean;
  detail: string;
}

export interface NBA {
  nbaId: string;
  investorId: string;
  actionType: NbaActionType;
  productId?: string;
  subjectId?: string;
  score: number;
  propensity: number;
  valueInr: number;
  uplift: number;
  confidence: number;
  reasons: string[];
  gates: GateResult[];
  proposal: { decisionType: ProposalDecisionType; payload: Record<string, unknown> };
  alternatives?: { actionType: NbaActionType; productId?: string; reason: string }[];
  modelVersion: string;
  controlGroup: boolean;
  status: "ACTIVE" | "SNOOZED" | "DISMISSED" | "ACTED" | "EXPIRED";
  asOf: string;
  expiresAt: string | null;
}

// ── Alerts ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface Alert {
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
}

// ── Display helpers ────────────────────────────────────────────────────────────────────────────────────────────────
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

/** Formats a probability 0..1 as a whole percent. */
export const pct = (p: number | null | undefined): string => (p == null ? "n/a" : `${Math.round(p * 100)}%`);

// ── Fetch helpers ──────────────────────────────────────────────────────────────────────────────────────────────────
function qs(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : "";
}

/** GET /api/predictions: latest prediction per target and subject, scoped to what the user may see. */
export function fetchPredictions(userId: string, opts: { investorId?: string; target?: PredictionTarget; limit?: number } = {}) {
  return api<{ asOf: string | null; items: PredictionRow[] }>(`/api/predictions${qs(opts)}`, userId);
}

/** GET /api/predictions/:id: one prediction with all its drivers and model details. */
export function fetchPrediction(userId: string, id: number) {
  return api<PredictionRow & { drivers: Driver[]; model: Pick<ModelRegistryRow, "modelId" | "version" | "method" | "status" | "metrics"> | null }>(
    `/api/predictions/${encodeURIComponent(String(id))}`,
    userId,
  );
}

/** GET /api/clients/:id/predictions: grouped summary for the client page. */
export function fetchClientPredictions(userId: string, investorId: string) {
  return api<ClientPredictionSummary>(`/api/clients/${encodeURIComponent(investorId)}/predictions`, userId);
}

/** GET /api/nba: ranked next-best actions (optionally for one client). */
export function fetchNba(userId: string, opts: { investorId?: string; status?: NBA["status"]; limit?: number } = {}) {
  return api<{ asOf?: string; items: NBA[] }>(`/api/nba${qs(opts)}`, userId);
}

export function snoozeNba(userId: string, nbaId: string, until?: string, reason?: string) {
  return send<NBA>("POST", `/api/nba/${encodeURIComponent(nbaId)}/snooze`, userId, { until, reason });
}

export function dismissNba(userId: string, nbaId: string, reason: string) {
  return send<NBA>("POST", `/api/nba/${encodeURIComponent(nbaId)}/dismiss`, userId, { reason });
}

export function explainNba(userId: string, nbaId: string) {
  return api<{ nba: NBA; explanation: string; drivers?: Driver[] }>(`/api/nba/${encodeURIComponent(nbaId)}/explain`, userId);
}

/** GET /api/products: the product catalog. */
export function fetchProducts(userId: string, opts: { category?: ProductCategory; active?: boolean } = {}) {
  return api<{ items: Product[] }>(`/api/products${qs({ category: opts.category, active: opts.active === undefined ? undefined : String(opts.active) })}`, userId);
}

export interface WalletLine {
  productId: string;
  name: string;
  category: ProductCategory;
  provider: string | null;
  heldAway: boolean;
  valueInr: number | null;
  maturityDate: string | null;
  status: string;
}

/** GET /api/clients/:id/wallet: every product the client holds, in-house and held away. */
export function fetchWallet(userId: string, investorId: string) {
  return api<{ investorId: string; asOf: string | null; items: WalletLine[]; totals?: Record<string, number> }>(
    `/api/clients/${encodeURIComponent(investorId)}/wallet`,
    userId,
  );
}

export interface SipRow {
  sipId: string;
  investorId: string;
  productId: string;
  schemeName: string;
  amountInr: number;
  frequency: "MONTHLY" | "QUARTERLY" | "WEEKLY";
  debitDay: number;
  startDate: string;
  endDate: string | null;
  mandateStatus: string;
  status: "ACTIVE" | "PAUSED" | "STOPPED" | "COMPLETED";
  stepUpPct: number;
  instalments?: { dueDate: string; paidDate: string | null; amountInr: number; status: string }[];
  predictions?: PredictionRow[];
}

/** GET /api/clients/:id/sips: the client's SIPs with their instalment history and SIP predictions. */
export function fetchSips(userId: string, investorId: string) {
  return api<{ investorId: string; items: SipRow[] }>(`/api/clients/${encodeURIComponent(investorId)}/sips`, userId);
}

/** Targets where a HIGH probability is GOOD (likelihood of a positive event). All others are risk targets. */
const POSITIVE_TARGETS = new Set(["SIP_NEXT_INSTALMENT", "SIP_RENEWAL", "SIP_STEP_UP", "PRODUCT_PROPENSITY", "LUMPSUM_90D", "PMS_UPGRADE_180D"]);
export const isPositiveTarget = (target: string | null | undefined) => !!target && (POSITIVE_TARGETS.has(target) || /^(LUMPSUM|PMS_UPGRADE)/.test(target));
export type BandTone = "red" | "amber" | "green";
/** Honest band presentation: positive targets read "Likely" (green when high); risk targets read "High risk" (red when high). */
export function bandView(target: string | null | undefined, band: Band | null | undefined): { label: string; tone: BandTone } {
  const b = band ?? "LOW";
  if (isPositiveTarget(target)) {
    return { label: b === "HIGH" ? "Likely" : b === "MEDIUM" ? "Possible" : "Unlikely", tone: b === "HIGH" ? "green" : b === "MEDIUM" ? "amber" : "red" };
  }
  return { label: b === "HIGH" ? "High risk" : b === "MEDIUM" ? "Medium risk" : "Low risk", tone: b === "HIGH" ? "red" : b === "MEDIUM" ? "amber" : "green" };
}
