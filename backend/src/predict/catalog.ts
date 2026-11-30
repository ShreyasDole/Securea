// Product catalog (PR-00 .. PR-16): every product the firm can propose, with risk class, minimum ticket, lock-in, fees,
// the licence it is distributed under and machine-readable suitability rules (read by NB-03 / NB-07 gates).
//
// Risk categories in the suitability rules are the exact values of public.investor_risk_profile.risk_category:
// CONSERVATIVE < MODERATELY_CONSERVATIVE < MODERATE < MODERATELY_AGGRESSIVE < AGGRESSIVE.
// Thresholds quoted from regulation: PMS minimum Rs 50 lakh (SEBI PMS Regulations 2020), AIF minimum Rs 1 crore
// (SEBI AIF Regulations 2012), LRS limit USD 250,000 per year (RBI). The firm itself holds a SEBI PMS licence and an
// AMFI ARN; insurance, NPS and LAS are distributed through named partners.
import { q } from "../db/client.js";
import type { Licence, Product, ProductCategory, SuitabilityRules } from "./types.js";

/** Ordered risk categories, least to most risk tolerant. */
export const RISK_CATEGORIES = ["CONSERVATIVE", "MODERATELY_CONSERVATIVE", "MODERATE", "MODERATELY_AGGRESSIVE", "AGGRESSIVE"] as const;
export type RiskCategory = (typeof RISK_CATEGORIES)[number];

/** Risk categories at or above `min` (a product of risk class N suits investors whose tolerance reaches it). */
export const atLeast = (min: RiskCategory): string[] => RISK_CATEGORIES.slice(RISK_CATEGORIES.indexOf(min));

const ALL = [...RISK_CATEGORIES];
const LAKH = 1e5;
const CRORE = 1e7;

export const ALL_CATEGORIES: ProductCategory[] = [
  "MF_SIP", "MF_LUMPSUM", "STP", "SWP", "PMS", "AIF", "BOND", "NCD", "GSEC", "SGB", "FD",
  "TERM_INSURANCE", "HEALTH_INSURANCE", "NPS", "LAS", "TAX_SERVICE", "ETF", "INTERNATIONAL", "ESTATE",
];

const p = (
  productId: string, name: string, category: ProductCategory, riskClass: Product["riskClass"], minTicketInr: number, lockInDays: number,
  licence: Licence, suitability: SuitabilityRules, extra: { feeNote?: string; annualFeePct?: number; partner?: string; description?: string } = {},
): Product => ({ productId, name, category, riskClass, minTicketInr, lockInDays, licence, suitability, active: true, ...extra });

/** The catalog. Product ids are stable: behaviour data, predictions and offers refer to them. */
export const CATALOG: Product[] = [
  // PR-01 mutual fund SIPs
  p("MF-SIP-FLEXI", "Parag Parikh Flexi Cap Fund - Direct SIP", "MF_SIP", 4, 1000, 0, "AMFI_ARN",
    { allowedRiskCategories: atLeast("MODERATE"), minHorizonYears: 5 },
    { feeNote: "TER 0.63% (direct); trail 0.40% on regular plan", annualFeePct: 0.4, description: "Diversified equity SIP across Indian and global stocks." }),
  p("MF-SIP-INDEX", "UTI Nifty 50 Index Fund - SIP", "MF_SIP", 4, 500, 0, "AMFI_ARN",
    { allowedRiskCategories: atLeast("MODERATE"), minHorizonYears: 5 },
    { feeNote: "TER 0.18%; trail 0.10%", annualFeePct: 0.1, description: "Low-cost large-cap index SIP." }),
  p("MF-SIP-ELSS", "Mirae Asset ELSS Tax Saver Fund - SIP", "MF_SIP", 4, 500, 1095, "AMFI_ARN",
    { allowedRiskCategories: atLeast("MODERATE"), minHorizonYears: 3, requiresLockInTolerance: true, notes: "Section 80C deduction up to Rs 1.5 lakh (old regime)" },
    { feeNote: "TER 0.58%; trail 0.50%; 3-year lock-in per instalment", annualFeePct: 0.5, description: "Tax-saving equity SIP." }),
  p("MF-SIP-HYBRID", "ICICI Prudential Balanced Advantage Fund - SIP", "MF_SIP", 3, 1000, 0, "AMFI_ARN",
    { allowedRiskCategories: atLeast("MODERATELY_CONSERVATIVE"), minHorizonYears: 3 },
    { feeNote: "TER 0.85%; trail 0.55%", annualFeePct: 0.55, description: "Dynamic asset allocation SIP for moderate investors." }),
  // PR-02 lump sum
  p("MF-LS-DEBT", "HDFC Corporate Bond Fund - Lump sum", "MF_LUMPSUM", 2, 5000, 0, "AMFI_ARN",
    { allowedRiskCategories: ALL, minHorizonYears: 1 },
    { feeNote: "TER 0.35%; trail 0.25%", annualFeePct: 0.25, description: "High-quality corporate bond fund for surplus cash." }),
  p("MF-LS-EQUITY", "SBI Bluechip Fund - Lump sum", "MF_LUMPSUM", 4, 5000, 0, "AMFI_ARN",
    { allowedRiskCategories: atLeast("MODERATE"), minHorizonYears: 5 },
    { feeNote: "TER 0.80%; trail 0.60%", annualFeePct: 0.6, description: "Large-cap equity lump-sum investment." }),
  // PR-03 STP / SWP
  p("MF-STP-LIQ-EQ", "Liquid-to-Equity STP (ICICI Liquid to ICICI Bluechip)", "STP", 3, 1 * LAKH, 0, "AMFI_ARN",
    { allowedRiskCategories: atLeast("MODERATE"), minHorizonYears: 3, notes: "For a large inflow deployed into equity over 6-12 months" },
    { feeNote: "Exit load nil on liquid leg after 7 days; trail 0.50% on equity leg", annualFeePct: 0.5, description: "Staggers a lump sum into equity." }),
  p("MF-SWP-BAF", "SWP from Balanced Advantage Fund", "SWP", 3, 10 * LAKH, 0, "AMFI_ARN",
    { allowedRiskCategories: atLeast("MODERATELY_CONSERVATIVE"), minHorizonYears: 3, notes: "Income for retirees; withdrawals taxed as capital gains" },
    { feeNote: "Trail 0.55%", annualFeePct: 0.55, description: "Regular monthly income from a hybrid fund." }),
  // PR-04 PMS (the firm's own licence)
  p("PMS-LARGECAP", "Securea Large Cap Core PMS", "PMS", 4, 50 * LAKH, 0, "SEBI_PMS",
    { allowedRiskCategories: atLeast("MODERATE"), minInvestableInr: 50 * LAKH, minHorizonYears: 3, complianceReview: true, notes: "SEBI minimum Rs 50 lakh" },
    { feeNote: "Fixed fee 1.50% p.a. or 1.00% + 15% profit share over 10% hurdle", annualFeePct: 1.5, description: "Concentrated large-cap discretionary portfolio." }),
  p("PMS-MIDSMALL", "Securea Emerging Leaders (Mid & Small Cap) PMS", "PMS", 5, 50 * LAKH, 0, "SEBI_PMS",
    { allowedRiskCategories: atLeast("MODERATELY_AGGRESSIVE"), minInvestableInr: 50 * LAKH, minHorizonYears: 5, complianceReview: true, notes: "SEBI minimum Rs 50 lakh" },
    { feeNote: "Fixed fee 2.00% p.a.", annualFeePct: 2.0, description: "Mid and small-cap discretionary portfolio." }),
  // PR-05 AIF
  p("AIF-CAT2-CREDIT", "Kotak Performing Credit AIF (Category II)", "AIF", 4, 1 * CRORE, 1460, "SEBI_PMS",
    { allowedRiskCategories: atLeast("MODERATELY_AGGRESSIVE"), minInvestableInr: 1 * CRORE, minNetWorthInr: 5 * CRORE, minHorizonYears: 4, requiresLockInTolerance: true, complianceReview: true, notes: "SEBI AIF minimum Rs 1 crore; accredited-investor route not used" },
    { feeNote: "Management fee 1.75% p.a. + 15% carry over 10% hurdle", annualFeePct: 1.75, partner: "Kotak Alternate Asset Managers (distributed under placement agreement)", description: "Closed-ended private credit fund." }),
  p("AIF-CAT3-LS", "Avendus Absolute Return Fund (Category III long-short)", "AIF", 5, 1 * CRORE, 365, "SEBI_PMS",
    { allowedRiskCategories: ["AGGRESSIVE"], minInvestableInr: 1 * CRORE, minNetWorthInr: 5 * CRORE, minHorizonYears: 3, requiresLockInTolerance: true, complianceReview: true },
    { feeNote: "Management fee 1.50% + 20% performance fee", annualFeePct: 1.5, partner: "Avendus Capital (distributed under placement agreement)", description: "Long-short equity hedge strategy." }),
  // PR-06 bonds / NCDs
  p("BOND-PSU-AAA", "REC Ltd 7.55% AAA PSU Bond 2031", "BOND", 2, 1 * LAKH, 0, "NONE",
    { allowedRiskCategories: ALL, minHorizonYears: 2 },
    { feeNote: "Distribution spread 0.25% one-time", annualFeePct: 0.05, description: "AAA public-sector bond for a reinvestment ladder." }),
  p("NCD-AA-CORP", "Shriram Finance 9.10% AA+ Secured NCD 2029", "NCD", 3, 10000, 0, "NONE",
    { allowedRiskCategories: atLeast("MODERATELY_CONSERVATIVE"), minHorizonYears: 2, notes: "Credit risk: AA+ rated NBFC" },
    { feeNote: "Distribution spread 0.50% one-time", annualFeePct: 0.1, description: "Higher-yield secured NCD." }),
  // PR-07 G-secs / SGB
  p("GSEC-2033", "GOI 7.18% Government Security 2033 (RBI Retail Direct)", "GSEC", 1, 10000, 0, "NONE",
    { allowedRiskCategories: ALL, minHorizonYears: 1 },
    { feeNote: "No distribution fee; advisory only", annualFeePct: 0, description: "Sovereign bond, zero credit risk." }),
  p("SGB-2026-27", "Sovereign Gold Bond 2026-27 Series", "SGB", 3, 5000, 1825, "NONE",
    { allowedRiskCategories: atLeast("MODERATELY_CONSERVATIVE"), minHorizonYears: 5, requiresLockInTolerance: true, notes: "Exit allowed after year 5 on interest dates; 2.5% interest" },
    { feeNote: "No fee", annualFeePct: 0, description: "Gold exposure with 2.5% sovereign interest." }),
  // PR-08 FD
  p("FD-BANK-1Y", "HDFC Bank Fixed Deposit 12 months", "FD", 1, 10000, 365, "NONE",
    { allowedRiskCategories: ALL, notes: "DICGC insured up to Rs 5 lakh per bank" },
    { feeNote: "No fee (held-away reference product)", annualFeePct: 0, description: "Bank fixed deposit; seen held away for maturity signals." }),
  p("FD-CORP-3Y", "Bajaj Finance Corporate FD 36 months (AAA)", "FD", 2, 15000, 365, "NONE",
    { allowedRiskCategories: ALL, minHorizonYears: 3 },
    { feeNote: "Distribution commission 0.50% one-time", annualFeePct: 0.17, description: "AAA-rated corporate deposit." }),
  // PR-09 / PR-10 insurance (IRDAI, through a corporate agent partner)
  p("INS-TERM", "HDFC Life Click 2 Protect Super (term plan)", "TERM_INSURANCE", 1, 0, 0, "IRDAI",
    { allowedRiskCategories: ALL, notes: "Cover guideline: at least 10x annual income; medical underwriting by insurer" },
    { feeNote: "Commission up to 30% of first-year premium (IRDAI EoM limits)", annualFeePct: 0, partner: "Securea Insurance Broking (IRDAI corporate agent partner)", description: "Pure protection term cover." }),
  p("INS-HEALTH", "Niva Bupa ReAssure 2.0 Family Floater", "HEALTH_INSURANCE", 1, 0, 0, "IRDAI",
    { allowedRiskCategories: ALL, notes: "Add new dependants within 90 days of the life event" },
    { feeNote: "Commission up to 15% of premium", annualFeePct: 0, partner: "Securea Insurance Broking (IRDAI corporate agent partner)", description: "Family floater health cover with top-up." }),
  // PR-11 NPS
  p("NPS-TIER1", "NPS Tier I (Active choice, PoP)", "NPS", 3, 1000, 0, "PFRDA",
    { allowedRiskCategories: atLeast("MODERATELY_CONSERVATIVE"), minHorizonYears: 10, requiresLockInTolerance: true, notes: "Locked till 60; extra Rs 50,000 deduction under 80CCD(1B) (old regime)" },
    { feeNote: "PoP charge 0.50% of contribution (max Rs 25,000)", annualFeePct: 0.1, partner: "Point of Presence partner (PFRDA registered)", description: "Retirement account with tax deduction." }),
  // PR-12 LAS
  p("LAS-MF-EQ", "Loan Against Securities (Bajaj Finance) at 10.5%", "LAS", 3, 1 * LAKH, 0, "NONE",
    { allowedRiskCategories: ALL, minInvestableInr: 10 * LAKH, complianceReview: true, notes: "Up to 50% LTV on equity, 80% on debt funds; use instead of redemption for short liquidity needs" },
    { feeNote: "Interest 10.5% p.a. charged by lender; referral fee 0.25%", annualFeePct: 0.25, partner: "Bajaj Finance Ltd (NBFC lending partner)", description: "Liquidity without selling investments." }),
  // PR-13 tax services
  p("TAX-HARVEST", "Tax-loss and LTCG harvesting review", "TAX_SERVICE", 1, 0, 0, "SEBI_IA",
    { allowedRiskCategories: ALL, notes: "LTCG exemption Rs 1.25 lakh per FY on listed equity; act before 31 March" },
    { feeNote: "Flat advisory fee Rs 5,000 per review", annualFeePct: 0, description: "Year-end harvesting of losses and exempt gains." }),
  // PR-14 ETFs
  p("ETF-NIFTY", "Nippon India ETF Nifty BeES", "ETF", 4, 500, 0, "NONE",
    { allowedRiskCategories: atLeast("MODERATE"), minHorizonYears: 5 },
    { feeNote: "TER 0.04%; brokerage per trade", annualFeePct: 0.02, description: "Low-cost diversification out of concentrated stocks." }),
  p("ETF-GOLD", "SBI Gold ETF", "ETF", 3, 500, 0, "NONE",
    { allowedRiskCategories: atLeast("MODERATELY_CONSERVATIVE"), minHorizonYears: 3 },
    { feeNote: "TER 0.65%", annualFeePct: 0.02, description: "Gold diversifier." }),
  // PR-15 international
  p("INTL-US-FOF", "Motilal Oswal Nasdaq 100 FOF / LRS US portfolio", "INTERNATIONAL", 5, 1 * LAKH, 0, "AMFI_ARN",
    { allowedRiskCategories: atLeast("MODERATELY_AGGRESSIVE"), minHorizonYears: 5, notes: "LRS limit USD 250,000 per FY; TCS 20% above Rs 10 lakh" },
    { feeNote: "TER 0.20% + underlying; trail 0.30%", annualFeePct: 0.3, description: "Global diversification away from home-market concentration." }),
  // PR-16 estate
  p("ESTATE-PLAN", "Will drafting, nomination and estate review", "ESTATE", 1, 0, 0, "SEBI_IA",
    { allowedRiskCategories: ALL, notes: "Nomination for every folio and demat (SEBI nomination circulars); will registered optional" },
    { feeNote: "Flat fee Rs 15,000 (will drafting through legal partner)", annualFeePct: 0, partner: "Empanelled estate-law firm", description: "Nominee update, will and succession review." }),
];

const byId = new Map(CATALOG.map((x) => [x.productId, x]));
export const productById = (id: string): Product | undefined => byId.get(id);

/** Problems with one catalog entry (empty list = valid). Used by tests and before the seeder writes. */
export function validateProduct(x: Product): string[] {
  const errs: string[] = [];
  if (!/^[A-Z0-9-]+$/.test(x.productId)) errs.push(`${x.productId}: product id must be upper-case letters, digits and dashes`);
  if (!ALL_CATEGORIES.includes(x.category)) errs.push(`${x.productId}: unknown category ${x.category}`);
  if (!(x.riskClass >= 1 && x.riskClass <= 5)) errs.push(`${x.productId}: risk class out of range`);
  if (x.minTicketInr < 0 || x.lockInDays < 0) errs.push(`${x.productId}: negative ticket or lock-in`);
  if (x.category === "PMS" && x.minTicketInr < 50 * LAKH) errs.push(`${x.productId}: PMS minimum ticket must be at least Rs 50 lakh`);
  if (x.category === "AIF" && x.minTicketInr < 1 * CRORE) errs.push(`${x.productId}: AIF minimum ticket must be at least Rs 1 crore`);
  if (x.licence === "NONE" && x.category !== "BOND" && x.category !== "NCD" && x.category !== "GSEC" && x.category !== "SGB" && x.category !== "FD" && x.category !== "ETF" && x.category !== "LAS" && !x.partner)
    errs.push(`${x.productId}: unlicensed product needs a partner`);
  if ((x.licence === "IRDAI" || x.licence === "PFRDA") && !x.partner) errs.push(`${x.productId}: ${x.licence} products are distributed through a partner`);
  const cats = x.suitability.allowedRiskCategories ?? [];
  if (!cats.length) errs.push(`${x.productId}: suitability must list allowed risk categories`);
  for (const c of cats) if (!(RISK_CATEGORIES as readonly string[]).includes(c)) errs.push(`${x.productId}: unknown risk category ${c}`);
  return errs;
}

/** Inserts or refreshes every catalog row (idempotent). Products dropped from CATALOG are marked inactive, never deleted. */
export async function seedCatalog(): Promise<number> {
  const errs = CATALOG.flatMap(validateProduct);
  if (errs.length) throw new Error(`Invalid product catalog: ${errs.join("; ")}`);
  for (const x of CATALOG) {
    await q(
      `INSERT INTO app.product_catalog (product_id, name, category, risk_class, min_ticket_inr, lock_in_days, fee_note, annual_fee_pct, licence, partner, suitability, description, active, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,true,now())
       ON CONFLICT (product_id) DO UPDATE SET name = EXCLUDED.name, category = EXCLUDED.category, risk_class = EXCLUDED.risk_class,
         min_ticket_inr = EXCLUDED.min_ticket_inr, lock_in_days = EXCLUDED.lock_in_days, fee_note = EXCLUDED.fee_note,
         annual_fee_pct = EXCLUDED.annual_fee_pct, licence = EXCLUDED.licence, partner = EXCLUDED.partner, suitability = EXCLUDED.suitability,
         description = EXCLUDED.description, active = true, updated_at = now()
       WHERE (app.product_catalog.name, app.product_catalog.suitability, app.product_catalog.min_ticket_inr, app.product_catalog.annual_fee_pct, app.product_catalog.active)
             IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.suitability, EXCLUDED.min_ticket_inr, EXCLUDED.annual_fee_pct, true)`,
      [x.productId, x.name, x.category, x.riskClass, x.minTicketInr, x.lockInDays, x.feeNote ?? null, x.annualFeePct ?? null, x.licence, x.partner ?? null, JSON.stringify(x.suitability), x.description ?? null],
    );
  }
  await q("UPDATE app.product_catalog SET active = false, updated_at = now() WHERE active AND NOT (product_id = ANY($1::text[]))", [CATALOG.map((x) => x.productId)]);
  return CATALOG.length;
}

const rowToProduct = (r: any): Product => ({
  productId: r.product_id, name: r.name, category: r.category, riskClass: r.risk_class, minTicketInr: Number(r.min_ticket_inr),
  lockInDays: r.lock_in_days, feeNote: r.fee_note ?? undefined, annualFeePct: r.annual_fee_pct == null ? undefined : Number(r.annual_fee_pct),
  licence: r.licence, partner: r.partner ?? undefined, suitability: r.suitability ?? {}, description: r.description ?? undefined, active: r.active,
});

/** Catalog rows from the database (what the seeder wrote plus any manual edits). */
export async function listProducts(opts: { category?: ProductCategory; includeInactive?: boolean } = {}): Promise<Product[]> {
  const rows = await q<any>(
    `SELECT * FROM app.product_catalog WHERE ($1::text IS NULL OR category = $1) AND ($2::boolean OR active) ORDER BY category, product_id`,
    [opts.category ?? null, !!opts.includeInactive],
  );
  return rows.map(rowToProduct);
}

/** Deterministic suitability check of one product against an investor's risk category and investable assets. */
export function checkSuitability(x: Product, investor: { riskCategory?: string | null; investableInr?: number | null; horizonYears?: number | null }): { passed: boolean; reasons: string[] } {
  const s = x.suitability;
  const reasons: string[] = [];
  if (s.allowedRiskCategories?.length) {
    if (!investor.riskCategory) reasons.push("No current risk profile on file");
    else if (!s.allowedRiskCategories.includes(investor.riskCategory)) reasons.push(`Risk profile ${investor.riskCategory} is not in the allowed set for ${x.name}`);
  }
  const floor = Math.max(s.minInvestableInr ?? 0, x.minTicketInr);
  if (floor > 0 && investor.investableInr != null && investor.investableInr < floor) reasons.push(`Investable assets below the minimum of Rs ${floor.toLocaleString("en-IN")}`);
  if (s.minHorizonYears && investor.horizonYears != null && investor.horizonYears < s.minHorizonYears) reasons.push(`Horizon ${investor.horizonYears} years is shorter than the ${s.minHorizonYears} years this product needs`);
  return { passed: reasons.length === 0, reasons };
}
