// Hard gates NB-03..NB-10 and consent (GV-22). Pure functions over a loaded context, so they are unit-testable
// and deterministic. Every gate is recorded with its detail, passed or not.
import type { GateResult, NbaActionType, ProposalDecisionType } from "../types.js";

export interface CatalogItem {
  productId: string; name: string; category: string; riskClass: number; minTicketInr: number; licence: string;
  partner: string | null; suitability: { allowedRiskCategories?: string[]; minNetWorthInr?: number; minInvestableInr?: number }; active: boolean;
}

export interface ContactPolicy {
  consentMarketing: boolean; consentProfiling: boolean; quietHours: string; maxOffersPerMonth: number; doNotContactUntil: string | null;
}

export interface NbaContext {
  investorId: string;
  asOf: string;
  investorName: string;
  kycStatus: string | null;
  riskCategory: string | null;
  riskValidUntil: string | null;
  /** EXCLUDE_* preference values (sector, industry, security, product category). */
  exclusions: string[];
  policy: ContactPolicy | null;
  offersLast30d: number;
  /** Average monthly surplus over the last 6 months from cashflow_events (credits minus EMIs/debits), INR. */
  monthlySurplusInr: number | null;
  investableInr: number;
  netWorthInr: number | null;
  openComplaint: boolean;
  saveDesk: boolean;
  /** Licences the firm holds itself; others need a partner. */
  firmLicences: string[];
}

export interface Candidate {
  actionType: NbaActionType;
  productId?: string;
  subjectId?: string;
  product?: CatalogItem;
  propensity: number;
  valueInr: number;
  confidence: number;
  /** Monthly or one-off INR commitment the client takes on (for affordability). */
  commitmentInr?: number;
  commitmentMonthly?: boolean;
  ticketInr?: number;
  reasons: string[];
  decisionType: ProposalDecisionType;
  payload: Record<string, unknown>;
  modelVersions: string[];
  source: string;
}

const RETENTION: NbaActionType[] = ["RETENTION_CALL", "LAS_INSTEAD_OF_REDEMPTION", "KYC_OR_RISK_REFRESH"];
/** Service actions that are not a sale; marketing consent and suitability do not apply to them. */
const SERVICE: NbaActionType[] = ["RETENTION_CALL", "KYC_OR_RISK_REFRESH", "NOMINATION_UPDATE", "SIP_DATE_CHANGE"];

export const PMS_MIN_INR = 50_00_000;
export const AIF_MIN_INR = 1_00_00_000;

export interface GateOutcome { gates: GateResult[]; passed: boolean; convertTo?: "KYC_OR_RISK_REFRESH" }

export function evaluateGates(ctx: NbaContext, c: Candidate): GateOutcome {
  const g: GateResult[] = [];
  const service = SERVICE.includes(c.actionType);
  const riskExpired = !ctx.riskCategory || (ctx.riskValidUntil != null && ctx.riskValidUntil < ctx.asOf);
  let convertTo: GateOutcome["convertTo"];

  // NB-03 suitability
  if (service || !c.product) g.push({ name: "SUITABILITY", passed: true, detail: service ? "Service action; no product risk involved." : "No new product; existing holding." });
  else if (riskExpired) {
    g.push({ name: "SUITABILITY", passed: false, detail: ctx.riskCategory ? `Risk profile expired on ${ctx.riskValidUntil}; refresh it before any proposal.` : "No risk profile on file." });
    convertTo = "KYC_OR_RISK_REFRESH";
  } else {
    const allowed = c.product.suitability.allowedRiskCategories;
    const ok = !allowed || allowed.length === 0 || allowed.map((s) => s.toUpperCase()).includes(String(ctx.riskCategory).toUpperCase());
    g.push({ name: "SUITABILITY", passed: ok, detail: ok ? `${ctx.riskCategory} profile may hold risk class ${c.product.riskClass} (${c.product.name}).` : `${c.product.name} allows ${allowed!.join(", ")}; client is ${ctx.riskCategory}.` });
  }

  // NB-04 KYC
  const kycOk = ctx.kycStatus === "VERIFIED";
  if (c.actionType === "KYC_OR_RISK_REFRESH") g.push({ name: "KYC", passed: true, detail: "This action is the refresh itself." });
  else if (service) g.push({ name: "KYC", passed: true, detail: kycOk ? "KYC verified." : `KYC ${ctx.kycStatus ?? "unknown"}; service contact still allowed.` });
  else {
    g.push({ name: "KYC", passed: kycOk, detail: kycOk ? "KYC verified." : `KYC is ${ctx.kycStatus ?? "unknown"}; no transaction proposal until it is verified.` });
    if (!kycOk) convertTo = "KYC_OR_RISK_REFRESH";
  }

  // NB-05 mandate and restrictions
  const excluded = c.product && ctx.exclusions.some((e) => [c.product!.productId, c.product!.category, c.product!.name].map((x) => x.toUpperCase()).includes(e.toUpperCase()));
  g.push({ name: "MANDATE", passed: !excluded, detail: excluded ? `Client preferences exclude ${c.product!.category} / ${c.product!.productId}.` : "No mandate restriction or exclusion applies." });

  // NB-06 affordability
  if (c.commitmentInr && c.commitmentInr > 0) {
    if (c.commitmentMonthly) {
      const s = ctx.monthlySurplusInr;
      const ok = s == null ? true : c.commitmentInr <= s * 0.5;
      g.push({ name: "AFFORDABILITY", passed: ok, detail: s == null ? "No cash-flow history; affordability to be confirmed by the RM." : ok ? `Additional ${inr(c.commitmentInr)}/month is within half the ${inr(s)} monthly surplus.` : `Additional ${inr(c.commitmentInr)}/month exceeds half the ${inr(s)} monthly surplus.` });
    } else {
      const ok = c.commitmentInr <= ctx.investableInr;
      g.push({ name: "AFFORDABILITY", passed: ok, detail: ok ? `${inr(c.commitmentInr)} is covered by ${inr(ctx.investableInr)} of investable or maturing cash.` : `${inr(c.commitmentInr)} exceeds ${inr(ctx.investableInr)} available.` });
    }
  } else g.push({ name: "AFFORDABILITY", passed: true, detail: "No new money required." });

  // NB-07 eligibility
  if (c.product) {
    const ticket = c.ticketInr ?? c.commitmentInr ?? 0;
    const fails: string[] = [];
    if (c.product.minTicketInr > 0 && ticket > 0 && ticket < c.product.minTicketInr) fails.push(`ticket ${inr(ticket)} below minimum ${inr(c.product.minTicketInr)}`);
    if (c.product.category === "PMS" && Math.max(ticket, ctx.investableInr) < PMS_MIN_INR) fails.push("PMS needs Rs 50 lakh");
    if (c.product.category === "AIF" && Math.max(ticket, ctx.investableInr) < AIF_MIN_INR) fails.push("AIF needs Rs 1 crore");
    const nw = c.product.suitability.minNetWorthInr;
    if (nw && (ctx.netWorthInr ?? 0) < nw) fails.push(`net worth below ${inr(nw)}`);
    g.push({ name: "ELIGIBILITY", passed: fails.length === 0, detail: fails.length ? `Not eligible: ${fails.join("; ")}.` : "Meets minimum ticket and regulatory thresholds." });
  } else g.push({ name: "ELIGIBILITY", passed: true, detail: "No product threshold applies." });

  // NB-08 licence
  if (c.product && c.product.licence !== "NONE") {
    const ok = ctx.firmLicences.includes(c.product.licence) || !!c.product.partner;
    g.push({ name: "LICENCE", passed: ok, detail: ok ? (ctx.firmLicences.includes(c.product.licence) ? `Firm holds ${c.product.licence}.` : `Distributed via partner ${c.product.partner}.`) : `Firm lacks ${c.product.licence} and no partner is set.` });
  } else g.push({ name: "LICENCE", passed: true, detail: "No licence needed." });

  // NB-09 consent and contact (GV-22). Profiling opt-out is handled upstream: the client gets no NBAs at all.
  const pol = ctx.policy;
  const consentFails: string[] = [];
  if (pol?.doNotContactUntil && pol.doNotContactUntil >= ctx.asOf) consentFails.push(`do not contact until ${pol.doNotContactUntil}`);
  if (!service && pol && !pol.consentMarketing) consentFails.push("no marketing consent");
  if (!service && pol && ctx.offersLast30d >= pol.maxOffersPerMonth) consentFails.push(`offer cap reached (${ctx.offersLast30d}/${pol.maxOffersPerMonth} this month)`);
  g.push({ name: "CONSENT", passed: consentFails.length === 0, detail: consentFails.length ? `Contact blocked: ${consentFails.join("; ")}.` : `Contact allowed${pol ? ` outside quiet hours ${pol.quietHours}` : " (no policy on file, default consent)"}.` });

  // NB-10 conflict
  const conflict = (ctx.openComplaint || ctx.saveDesk) && !RETENTION.includes(c.actionType);
  g.push({ name: "CONFLICT", passed: !conflict, detail: conflict ? `${ctx.openComplaint ? "Open complaint" : "Client is with the save desk"}: only retention actions.` : "No open complaint or save-desk case." });

  const passed = g.every((x) => x.passed);
  return { gates: g, passed, convertTo: passed ? undefined : convertTo };
}

export function inr(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e7) return `Rs ${(v / 1e7).toFixed(2)} crore`;
  if (a >= 1e5) return `Rs ${(v / 1e5).toFixed(2)} lakh`;
  return `Rs ${Math.round(v).toLocaleString("en-IN")}`;
}
