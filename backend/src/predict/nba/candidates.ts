// NB-01: load one investor's context and derive candidate actions from predictions, signals, SIPs and products.
import { q } from "../../db/client.js";
import type { Candidate, CatalogItem, NbaContext } from "./gates.js";
import { inr } from "./gates.js";

/** Runs a query that may hit a CSV-backed table that is not loaded yet; returns [] instead of failing. */
async function safe<T = any>(sql: string, params: unknown[]): Promise<T[]> {
  try { return await q<T>(sql, params); } catch { return []; }
}

export interface Loaded { ctx: NbaContext; preds: Map<string, any[]>; catalog: CatalogItem[]; sips: any[]; products: any[]; signals: any[]; annualIncomeInr: number | null }

const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);

export async function loadCatalog(): Promise<CatalogItem[]> {
  const rows = await q<any>("SELECT * FROM app.product_catalog WHERE active ORDER BY product_id");
  return rows.map((r) => ({ productId: r.product_id, name: r.name, category: r.category, riskClass: r.risk_class, minTicketInr: Number(r.min_ticket_inr), licence: r.licence, partner: r.partner, suitability: r.suitability ?? {}, active: r.active }));
}

export async function loadInvestor(investorId: string, asOf: string, catalog: CatalogItem[]): Promise<Loaded> {
  const [inv] = await safe<any>("SELECT investor_name, kyc_status FROM investor_master WHERE investor_id = $1", [investorId]);
  const [risk] = await safe<any>("SELECT risk_category, valid_until::text AS valid_until FROM investor_risk_profile WHERE investor_id = $1 ORDER BY (is_current = 'Y') DESC, assessment_date DESC LIMIT 1", [investorId]);
  const prefs = await safe<any>("SELECT restriction_type, value FROM investor_preferences WHERE investor_id = $1 AND restriction_type LIKE 'EXCLUDE%'", [investorId]);
  const [fin] = await safe<any>("SELECT net_worth_inr FROM investor_financial_profile WHERE investor_id = $1 ORDER BY as_of_date DESC LIMIT 1", [investorId]);
  const [pol] = await q<any>("SELECT * FROM app.contact_policy WHERE investor_id = $1", [investorId]);
  const [off] = await q<any>("SELECT COUNT(*)::int AS n FROM app.offers WHERE investor_id = $1 AND created_at >= $2::date - 30 AND status <> 'DRAFTED'", [investorId, asOf]);
  const [cf] = await q<any>(
    `SELECT COUNT(*)::int AS n, SUM(CASE WHEN kind IN ('SALARY','BONUS','DIVIDEND','LARGE_CREDIT','MATURITY_PROCEEDS') THEN amount_inr ELSE -amount_inr END) AS net
     FROM app.cashflow_events WHERE investor_id = $1 AND event_date > $2::date - 183 AND event_date <= $2::date`, [investorId, asOf]);
  const [cmp] = await q<any>("SELECT COUNT(*)::int AS n FROM app.interactions WHERE investor_id = $1 AND kind = 'COMPLAINT' AND resolved IS NOT TRUE AND ts <= $2::date + 1", [investorId, asOf]);
  const predRows = await q<any>(
    `SELECT DISTINCT ON (target, subject_id) * FROM app.predictions WHERE investor_id = $1 AND as_of <= $2 ORDER BY target, subject_id, as_of DESC, version DESC`, [investorId, asOf]);
  const preds = new Map<string, any[]>();
  for (const r of predRows) preds.set(r.target, [...(preds.get(r.target) ?? []), r]);
  const sips = await q<any>("SELECT * FROM app.sip_registry WHERE investor_id = $1 AND status = 'ACTIVE' ORDER BY sip_id", [investorId]);
  const products = await q<any>("SELECT * FROM app.client_products WHERE investor_id = $1 AND status = 'ACTIVE' ORDER BY id", [investorId]);
  const signals = await q<any>("SELECT * FROM app.opportunity_signals WHERE investor_id = $1 AND (expires_at IS NULL OR expires_at >= $2::date) ORDER BY id", [investorId, asOf]);
  // Annual income: the stated profile when present, otherwise 12 x the latest salary credit (cash flows dated <= asOf).
  const [inc] = await safe<any>("SELECT annual_income_inr FROM investor_financial_profile WHERE investor_id = $1 ORDER BY as_of_date DESC LIMIT 1", [investorId]);
  const [sal] = await safe<any>("SELECT amount_inr FROM app.cashflow_events WHERE investor_id = $1 AND kind = 'SALARY' AND event_date <= $2::date ORDER BY event_date DESC LIMIT 1", [investorId, asOf]);
  const annualIncomeInr = inc?.annual_income_inr != null ? Number(inc.annual_income_inr) : sal?.amount_inr != null ? Number(sal.amount_inr) * 12 : null;
  const saveDesk = (preds.get("ATTRITION_90D") ?? []).some((p) => p.label === "SAVE_DESK");
  const maturing = products.filter((p) => p.maturity_date && p.maturity_date >= asOf && p.maturity_date <= addDays(asOf, 45)).reduce((s, p) => s + Number(p.value_inr ?? 0), 0);
  const idle = signals.filter((s) => s.signal_type === "IDLE_CASH").reduce((s, x) => s + Number(x.amount_inr ?? 0), 0);
  const ctx: NbaContext = {
    investorId, asOf, investorName: inv?.investor_name ?? investorId, kycStatus: inv?.kyc_status ?? null,
    riskCategory: risk?.risk_category ?? null, riskValidUntil: risk?.valid_until ?? null,
    exclusions: prefs.map((p) => String(p.value)),
    policy: pol ? { consentMarketing: pol.consent_marketing, consentProfiling: pol.consent_profiling, quietHours: pol.quiet_hours, maxOffersPerMonth: pol.max_offers_per_month, doNotContactUntil: pol.do_not_contact_until } : null,
    offersLast30d: off?.n ?? 0,
    monthlySurplusInr: cf?.n ? Number(cf.net) / 6 : null,
    investableInr: maturing + idle + Math.max(0, cf?.n ? Number(cf.net) : 0),
    netWorthInr: fin?.net_worth_inr != null ? Number(fin.net_worth_inr) : null,
    openComplaint: (cmp?.n ?? 0) > 0, saveDesk,
    firmLicences: ["SEBI_PMS", "AMFI_ARN"],
  };
  return { ctx, preds, catalog, sips, products, signals, annualIncomeInr };
}

const mv = (p: any) => `${p.model_id}@v${p.version}`;
const top3 = (p: any): string[] => (Array.isArray(p?.drivers) ? p.drivers : []).slice(0, 3).map((d: any) => String(d.label));
const conf = (p: any) => (p?.method === "rules" ? 0.6 : p?.band === "HIGH" ? 0.9 : p?.band === "MEDIUM" ? 0.75 : 0.6);

export function buildCandidates(L: Loaded): Candidate[] {
  const { ctx, preds, catalog, sips, products, signals } = L;
  const out: Candidate[] = [];
  const byId = new Map(catalog.map((c) => [c.productId, c]));
  const base = { investorId: ctx.investorId, investorName: ctx.investorName, asOf: ctx.asOf };
  const P = (t: string) => preds.get(t) ?? [];

  // SIP actions from SIP-level predictions
  for (const s of sips) {
    const up = P("SIP_STEP_UP").find((p) => p.subject_id === s.sip_id);
    if (up && (up.probability ?? 0) >= 0.3) { // below MEDIUM it is not worth a conversation
      const amt = Math.max(500, Math.round(Number(up.value ?? Number(s.amount_inr) * 0.1) / 100) * 100);
      out.push({ actionType: "SIP_STEP_UP", productId: s.product_id, subjectId: s.sip_id, propensity: up.probability, valueInr: amt * 12 * 3, confidence: conf(up),
        commitmentInr: amt, commitmentMonthly: true, ticketInr: Number(s.amount_inr) + amt,
        reasons: [`Step-up of ${inr(amt)}/month on ${s.scheme_name} (now ${inr(Number(s.amount_inr))}).`, ...top3(up)],
        decisionType: "SIP_STEP_UP", payload: { ...base, sipId: s.sip_id, productId: s.product_id, current: { amountInr: Number(s.amount_inr) }, proposed: { amountInr: Number(s.amount_inr) + amt } },
        modelVersions: [mv(up)], source: "prediction:SIP_STEP_UP" });
    }
    const bounce = P("SIP_BOUNCE_NEXT").find((p) => p.subject_id === s.sip_id);
    if (bounce && (bounce.probability ?? 0) >= 0.3) {
      const day = Number(bounce.label) || null;
      out.push({ actionType: "SIP_DATE_CHANGE", productId: s.product_id, subjectId: s.sip_id, propensity: bounce.probability, valueInr: Number(s.amount_inr) * 12, confidence: conf(bounce),
        reasons: [`Next debit on day ${s.debit_day} likely to bounce (${Math.round(bounce.probability * 100)}%).`, ...(day ? [`Move debit to day ${day}, after salary credit.`] : []), ...top3(bounce)],
        decisionType: "SIP_DATE_CHANGE", payload: { ...base, sipId: s.sip_id, current: { debitDay: s.debit_day }, proposed: { debitDay: day } }, modelVersions: [mv(bounce)], source: "prediction:SIP_BOUNCE_NEXT" });
    }
    const stop = P("SIP_STOP_90D").find((p) => p.subject_id === s.sip_id);
    if (stop && (stop.probability ?? 0) >= 0.3) {
      out.push({ actionType: "RETENTION_CALL", subjectId: s.sip_id, propensity: stop.probability, valueInr: Number(s.amount_inr) * 12 * 3, confidence: conf(stop),
        reasons: [`SIP ${s.scheme_name} likely to stop within 90 days (${Math.round(stop.probability * 100)}%).`, ...top3(stop)],
        decisionType: "RETENTION_CALL", payload: { ...base, sipId: s.sip_id, reason: "SIP_STOP_RISK" }, modelVersions: [mv(stop)], source: "prediction:SIP_STOP_90D" });
    }
    if (s.end_date && s.end_date >= ctx.asOf && s.end_date <= addDays(ctx.asOf, 60)) {
      const ren = P("SIP_RENEWAL").find((p) => p.subject_id === s.sip_id);
      out.push({ actionType: "SIP_RENEWAL", productId: s.product_id, subjectId: s.sip_id, propensity: ren?.probability ?? 0.5, valueInr: Number(s.amount_inr) * 12 * 3, confidence: ren ? conf(ren) : 0.6,
        commitmentInr: Number(s.amount_inr), commitmentMonthly: true, reasons: [`SIP tenure ends ${s.end_date}.`, ...top3(ren)],
        decisionType: "SIP_RENEWAL", payload: { ...base, sipId: s.sip_id, current: { endDate: s.end_date, amountInr: Number(s.amount_inr) } }, modelVersions: ren ? [mv(ren)] : [], source: "sip_registry.end_date" });
    }
  }

  // Investor-level retention
  const att = P("ATTRITION_90D")[0];
  if (att && (att.probability ?? 0) >= 0.3) {
    const mar = P("MONEY_AT_RISK")[0];
    out.push({ actionType: "RETENTION_CALL", subjectId: ctx.investorId, propensity: att.probability, valueInr: Number(mar?.value ?? 0) || 1_00_000, confidence: conf(att),
      reasons: [`Attrition risk ${Math.round(att.probability * 100)}% within 90 days${mar?.value ? `, ${inr(mar.value)} at risk` : ""}.`, ...top3(att)],
      decisionType: "RETENTION_CALL", payload: { ...base, moneyAtRiskInr: mar?.value ?? null }, modelVersions: [mv(att), ...(mar ? [mv(mar)] : [])], source: "prediction:ATTRITION_90D" });
  }

  // Product propensity (subject_id = category), choose the first suitable catalog product of that category
  for (const p of P("PRODUCT_PROPENSITY")) {
    const prod = catalog.find((c) => c.category === p.subject_id);
    if (!prod || (p.probability ?? 0) < 0.15) continue;
    if (products.some((h) => byId.get(h.product_id)?.category === prod.category)) continue; // already held
    const ticket = Math.max(prod.minTicketInr, prod.category === "PMS" ? 50_00_000 : 0);
    const monthly = prod.category === "MF_SIP";
    const amount = monthly ? Math.max(prod.minTicketInr, 5000) : ticket;
    out.push({ actionType: "PRODUCT_PROPOSAL", productId: prod.productId, product: prod, propensity: p.probability, valueInr: (monthly ? amount * 36 : amount) * 0.02 * 3 + amount * 0.05, confidence: conf(p),
      commitmentInr: amount, commitmentMonthly: monthly, ticketInr: amount,
      reasons: [`${Math.round(p.probability * 100)}% likely to take ${prod.category.replace(/_/g, " ").toLowerCase()} within 180 days.`, ...top3(p)],
      decisionType: "PRODUCT_PROPOSAL", payload: { ...base, productId: prod.productId, productName: prod.name, proposed: { amountInr: amount, monthly } }, modelVersions: [mv(p)], source: "prediction:PRODUCT_PROPENSITY" });
  }

  // Existing-holding actions (SIP step-up/renewal, reinvestment of maturing proceeds) carry no `product`, so NB-03/07/08 treat them as\n  // "no new product; existing holding" (suitability and licence were established when the holding was onboarded).\n  // Maturities within 45 days -> reinvestment (derived directly from client_products)
  for (const h of products) {
    if (!h.maturity_date || h.maturity_date < ctx.asOf || h.maturity_date > addDays(ctx.asOf, 45)) continue;
    const amt = Number(h.value_inr ?? 0);
    out.push({ actionType: "REINVESTMENT", productId: h.product_id, subjectId: `CP${h.id}`, propensity: 0.6, valueInr: amt * 0.01, confidence: 0.8, ticketInr: amt,
      reasons: [`${byId.get(h.product_id)?.name ?? h.product_id} of ${inr(amt)} matures on ${h.maturity_date}.`],
      decisionType: "REINVESTMENT", payload: { ...base, holdingId: h.id, productId: h.product_id, maturityDate: h.maturity_date, amountInr: amt }, modelVersions: [], source: "client_products.maturity_date" });
  }


  // Derived service candidates straight from client_products when Shreyas's detectors have not written signals (general rules, no ids).
  const hasSig = (t: string) => signals.some((s) => s.signal_type === t);
  const income = L.annualIncomeInr;
  if (!hasSig("PROTECTION_GAP") && income && income > 0) {
    for (const h of products.filter((x) => x.product_id.startsWith("INS-TERM") || byId.get(x.product_id)?.category === "TERM_INSURANCE")) {
      const sa = Number(h.sum_assured_inr ?? 0);
      if (sa <= 0 || sa >= income * 10) continue;
      const gap = income * 10 - sa;
      out.push({ actionType: "PROTECTION_REVIEW", productId: h.product_id, subjectId: `CP${h.id}`, propensity: 0.5, valueInr: Math.round(gap * 0.002), confidence: 0.7,
        reasons: [`Term cover ${inr(sa)} is ${(sa / income).toFixed(1)}x annual income of ${inr(income)}; the usual guide is at least 10x (gap ${inr(gap)}).`],
        decisionType: "PROTECTION_REVIEW" as any, payload: { ...base, holdingId: h.id, sumAssuredInr: sa, annualIncomeInr: income, cover: `${(sa / income).toFixed(2)}x` }, modelVersions: [], source: "client_products.sum_assured_inr (rule)" });
    }
  }
  if (!hasSig("NOMINATION_GAP")) {
    const missing = products.filter((x) => x.nominee_status === "MISSING");
    if (missing.length)
      out.push({ actionType: "NOMINATION_UPDATE", subjectId: `CPN${missing[0].id}`, propensity: 0.6, valueInr: 5000 * missing.length, confidence: 0.8,
        reasons: [`Nominee is missing on ${missing.length} holding(s): ${missing.map((m) => byId.get(m.product_id)?.name ?? m.product_id).join(", ")}.`],
        decisionType: "NOMINATION_UPDATE" as any, payload: { ...base, holdingIds: missing.map((m) => m.id) }, modelVersions: [], source: "client_products.nominee_status (rule)" });
  }
  // Signals from Shreyas's detectors
  const sigMap: Record<string, Candidate["actionType"]> = { TAX_LOSS_HARVEST: "TAX_ACTION", LTCG_HARVEST: "TAX_ACTION", TAX_SAVING_HEADROOM: "TAX_ACTION", PROTECTION_GAP: "PROTECTION_REVIEW", NOMINATION_GAP: "NOMINATION_UPDATE", RISK_PROFILE_DUE: "KYC_OR_RISK_REFRESH", MATURITY: "REINVESTMENT", REINVESTMENT: "REINVESTMENT" };
  for (const s of signals) {
    const at = sigMap[s.signal_type];
    if (!at || out.some((c) => c.actionType === at && c.subjectId === `SIG${s.id}`)) continue;
    const amt = Number(s.amount_inr ?? 0);
    const dt = at === "KYC_OR_RISK_REFRESH" ? "TASK" : (at as any);
    out.push({ actionType: at, productId: s.product_id ?? undefined, subjectId: `SIG${s.id}`, product: s.product_id ? byId.get(s.product_id) : undefined, propensity: 0.5, valueInr: amt > 0 ? amt * 0.01 : 5000, confidence: 0.7,
      reasons: [`Signal ${s.signal_type.replace(/_/g, " ").toLowerCase()}${amt ? ` (${inr(amt)})` : ""}${s.due_date ? `, due ${s.due_date}` : ""}.`],
      decisionType: dt, payload: { ...base, signalId: s.id, signalType: s.signal_type, amountInr: amt || null, evidence: s.evidence }, modelVersions: [], source: `signal:${s.signal_type}` });
  }

  // Risk profile / KYC due (derived)
  const due = (ctx.riskCategory != null && ctx.riskValidUntil != null && ctx.riskValidUntil <= addDays(ctx.asOf, 30)) || ctx.kycStatus !== "VERIFIED";
  if (due && !out.some((c) => c.actionType === "KYC_OR_RISK_REFRESH")) out.push(refreshCandidate(ctx, "derived"));
  return out;
}

export function refreshCandidate(ctx: NbaContext, why: string): Candidate {
  return { actionType: "KYC_OR_RISK_REFRESH", subjectId: ctx.investorId, propensity: 0.9, valueInr: 10_000, confidence: 0.9,
    reasons: [ctx.kycStatus !== "VERIFIED" ? `KYC is ${ctx.kycStatus ?? "unknown"}.` : `Risk profile ${ctx.riskCategory ? `valid until ${ctx.riskValidUntil}` : "missing"}.`, "Refresh is required before any product proposal."],
    decisionType: "TASK", payload: { investorId: ctx.investorId, investorName: ctx.investorName, asOf: ctx.asOf, task: "KYC_OR_RISK_REFRESH", kycStatus: ctx.kycStatus, riskValidUntil: ctx.riskValidUntil, trigger: why },
    modelVersions: [], source: `rules:${why}` };
}
