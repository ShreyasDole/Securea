// Shared contract for the predictive one-stop shop (docs/SECUREA_PREDICTIVE_ONE_STOP_SHOP.md).
// Tables: src/db/schema/008_predictive.sql. Every module in src/predict and every consumer (routes, tools, frontend
// lib/predict.ts, Shreyas's signals/decisions) uses these names. Change by adding, never by renaming.

export type ProductCategory =
  | "MF_SIP" | "MF_LUMPSUM" | "STP" | "SWP" | "PMS" | "AIF" | "BOND" | "NCD" | "GSEC" | "SGB" | "FD"
  | "TERM_INSURANCE" | "HEALTH_INSURANCE" | "NPS" | "LAS" | "TAX_SERVICE" | "ETF" | "INTERNATIONAL" | "ESTATE";

export type Licence = "SEBI_PMS" | "AMFI_ARN" | "IRDAI" | "PFRDA" | "SEBI_IA" | "NONE";

/** Machine-readable suitability rules for a catalog product (NB-03, NB-07). */
export interface SuitabilityRules {
  /** Risk categories (as in investor_risk_profile.risk_category) allowed to hold this product. */
  allowedRiskCategories?: string[];
  /** Minimum net worth / investable assets in INR (e.g. PMS Rs 50L, AIF threshold). */
  minNetWorthInr?: number;
  minInvestableInr?: number;
  /** Minimum investment horizon in years (expressed as horizon, never as an age feature). */
  minHorizonYears?: number;
  /** Product needs liquidity tolerance (lock-in). */
  requiresLockInTolerance?: boolean;
  /** Compliance approval required before a proposal reaches the client. */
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

// ── Predictions ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** Every prediction target. Probability targets carry `probability`; value targets carry `value`; label targets `label`. */
export type PredictionTarget =
  // SIP (ML-01..ML-05), subject_type SIP
  | "SIP_NEXT_INSTALMENT"   // P(next instalment clears)
  | "SIP_STOP_90D"          // P(SIP stopped/paused within 90 days)
  | "SIP_BOUNCE_NEXT"       // P(next debit bounces); label = recommended debit day
  | "SIP_STEP_UP"           // P(accepts a step-up); value = affordable step-up amount INR
  | "SIP_RENEWAL"           // P(renews at tenure end)
  // Retention (ML-06..ML-10), subject_type INVESTOR
  | "ATTRITION_90D"         // P(redemption/attrition within 90 days)
  | "MONEY_AT_RISK"         // value = P(attrition) x AUM, INR
  | "TRANSFER_OUT_90D"      // P(transfers assets out within 90 days)
  | "COMPLAINT_90D"         // P(complaint within 90 days)
  | "RELATIONSHIP_HEALTH"   // value = 0..100 score; label = trend UP/FLAT/DOWN
  // Growth (ML-11..ML-15)
  | "PRODUCT_PROPENSITY"    // subject_type PRODUCT, subject_id = ProductCategory; P(takes product within 180 days)
  | "LUMPSUM_90D"           // P(lump-sum investment within 90 days); value = likely amount INR
  | "PMS_UPGRADE_180D"      // P(moves MF money into PMS within 180 days)
  | "GOAL_GAP"              // value = additional monthly SIP needed INR (deterministic)
  | "LTV_3Y"                // value = expected 3-year revenue INR x retention probability
  // Contact (ML-16..ML-18)
  | "UPLIFT_CONTACT"        // value = uplift (treated minus control probability), segment in label
  | "BEST_CHANNEL"          // label = best channel; probability = its response rate
  | "CONTACT_FATIGUE";      // value = fatigue penalty 0..1

export type Band = "HIGH" | "MEDIUM" | "LOW";
export type SubjectType = "INVESTOR" | "SIP" | "PRODUCT" | "ACCOUNT";

export interface Driver {
  feature: string;
  /** Plain-language reason, e.g. "11 of 11 instalments paid on time". */
  label: string;
  value: number | string | null;
  /** Signed contribution to the score (coefficient x standardised value, or rule points). */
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

// ── Next-best actions (NB-11, NB-12) ──────────────────────────────────────────────────────────────────────────────
export type NbaActionType =
  | "SIP_STEP_UP" | "SIP_DATE_CHANGE" | "SIP_RENEWAL" | "RETENTION_CALL" | "PRODUCT_PROPOSAL" | "REINVESTMENT"
  | "TAX_ACTION" | "PROTECTION_REVIEW" | "NOMINATION_UPDATE" | "KYC_OR_RISK_REFRESH" | "LAS_INSTEAD_OF_REDEMPTION";

/** Decision types the proposal workflow (Shreyas, decisions/engine.ts) creates from an NBA. */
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
  /** propensity x value x uplift x confidence - fatigue penalty (units: expected INR value). */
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

// ── Signals and offers (Shreyas writes signals; both write offers) ───────────────────────────────────────────────────
export type SignalType =
  | "MATURITY" | "REINVESTMENT" | "IDLE_CASH" | "TAX_LOSS_HARVEST" | "LTCG_HARVEST" | "TAX_SAVING_HEADROOM"
  | "PROTECTION_GAP" | "NOMINATION_GAP" | "PMS_ELIGIBLE" | "AIF_ELIGIBLE" | "LIFE_EVENT" | "SIP_TENURE_END"
  | "MANDATE_EXPIRY" | "RISK_PROFILE_DUE" | "CONCENTRATION";

export interface SignalInput {
  investorId: string;
  signalType: SignalType;
  productId?: string;
  amountInr?: number;
  dueDate?: string;
  evidence: Record<string, unknown>;
  source: string;
  expiresAt?: string;
  dedupeKey: string;
}

export type OfferStatus = "DRAFTED" | "SENT" | "ACCEPTED" | "DECLINED" | "IGNORED" | "EXPIRED";
export type OfferChannel = "RM" | "EMAIL" | "WHATSAPP" | "PORTAL" | "CALL" | "BRANCH";

export interface OfferInput {
  investorId: string;
  actionType: string;
  productId?: string;
  nbaId?: string;
  decisionId?: string;
  campaignId?: string;
  channel?: OfferChannel;
  holdout?: boolean;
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

/** Features that must never be used by any model (GV-24 / ME-10). */
export const PROTECTED_FEATURES = ["gender", "sex", "religion", "caste", "community", "location", "city", "state", "pincode", "address_pincode", "age", "date_of_birth", "date_of_birth_or_incorporation", "marital_status", "nationality"];
