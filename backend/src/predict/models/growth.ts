// Growth models ML-11..ML-15 (docs/SECUREA_PREDICTIVE_ONE_STOP_SHOP.md). Deterministic, explainable scores:
// product propensity (rules blended with item-item collaborative filtering on app.client_products co-holding),
// lump-sum propensity and likely amount, PMS upgrade, goal gap (formula) and 3-year lifetime value.
// Pure functions are exported for tests; getGrowthView reads the database for one investor and never writes.
import { q } from "../../db/client.js";
import { config } from "../../config.js";
import { assertInvestor, type Principal } from "../../auth/principal.js";
import { bandOf, type Band, type Driver, type Prediction, type ProductCategory } from "../types.js";
import { contactView, type ContactView } from "./contact.js";

export const PMS_MIN_INR = 5_000_000; // SEBI minimum PMS ticket, Rs 50 lakh
export const GOAL_RETURN_PCT = 10; // assumed expected annual return for goal-gap SIP maths (stated in every result)

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));
const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
const lakh = (x: number) => (x >= 1e7 ? `Rs ${(x / 1e7).toFixed(2)} crore` : `Rs ${(x / 1e5).toFixed(1)} lakh`);

/** Item-item cosine similarity over category co-holding; score(c) = mean similarity of c to what the client holds. */
export function coHoldingScores(book: Map<string, Set<string>>, held: Set<string>): Map<string, number> {
  const count = new Map<string, number>();
  const pair = new Map<string, number>();
  for (const cats of book.values()) {
    const arr = [...cats];
    for (const a of arr) {
      count.set(a, (count.get(a) ?? 0) + 1);
      for (const b of arr) if (a !== b) pair.set(`${a}|${b}`, (pair.get(`${a}|${b}`) ?? 0) + 1);
    }
  }
  const out = new Map<string, number>();
  if (!held.size) return out;
  for (const c of count.keys()) {
    if (held.has(c)) continue;
    let s = 0;
    for (const h of held) s += (pair.get(`${c}|${h}`) ?? 0) / Math.sqrt((count.get(c) ?? 1) * (count.get(h) ?? 1));
    out.set(c, s / held.size);
  }
  return out;
}

export interface GrowthFacts {
  heldCategories: Set<string>;
  mfWalletInr: number; // MF_SIP + MF_LUMPSUM + ETF value held
  totalProductsInr: number;
  bonus90Inr: number; // bonus credits in the last 90 days
  maturityProceeds90Inr: number; // maturity proceeds received in the last 90 days
  maturingNext90Inr: number; // products maturing in the next 90 days
  idleCashInr: number;
  activeSips: number;
  goalsActive: number;
  riskCategory: string | null;
  netWorthInr: number | null;
}

/** ML-12: lump-sum within 90 days. Bonus and maturity money dominate, so bonus top-up stories rank high. */
export function lumpsumScore(f: GrowthFacts) {
  const pts: Driver[] = [];
  const add = (feature: string, label: string, value: number, contribution: number) => { if (contribution) pts.push({ feature, label, value, contribution }); };
  add("bonus_90d", `Bonus of ${lakh(f.bonus90Inr)} credited in the last 90 days`, f.bonus90Inr, f.bonus90Inr > 0 ? 2.6 : 0);
  add("maturity_proceeds_90d", `Maturity proceeds of ${lakh(f.maturityProceeds90Inr)} received in the last 90 days`, f.maturityProceeds90Inr, f.maturityProceeds90Inr > 0 ? 1.8 : 0);
  add("maturing_next_90d", `${lakh(f.maturingNext90Inr)} maturing in the next 90 days`, f.maturingNext90Inr, f.maturingNext90Inr > 0 ? 1.4 : 0);
  add("idle_cash", `Idle cash of ${lakh(f.idleCashInr)}`, f.idleCashInr, f.idleCashInr >= 500_000 ? 0.9 : 0);
  add("active_sips", `${f.activeSips} active SIP(s): an engaged investor`, f.activeSips, f.activeSips > 0 ? 0.4 : 0);
  const p = sigmoid(-2.4 + pts.reduce((s, d) => s + d.contribution, 0));
  // Likely amount: a share of the fresh money, not all of it.
  const amount = 0.5 * f.bonus90Inr + 0.6 * (f.maturityProceeds90Inr + f.maturingNext90Inr) + 0.3 * f.idleCashInr;
  return { probability: round(p), value: Math.round(amount), drivers: pts.sort((a, b) => b.contribution - a.contribution).slice(0, 3) };
}

/** ML-13: PMS upgrade within 180 days. Eligibility (MF wallet or net worth over Rs 50 lakh) is a hard requirement. */
export function pmsUpgradeScore(f: GrowthFacts) {
  if (f.heldCategories.has("PMS")) return { probability: 0, drivers: [{ feature: "holds_pms", label: "Already holds a PMS", value: 1, contribution: -5 }] as Driver[] };
  const eligible = f.mfWalletInr >= PMS_MIN_INR || (f.netWorthInr ?? 0) >= 4 * PMS_MIN_INR;
  if (!eligible) return { probability: 0.02, drivers: [{ feature: "pms_eligibility", label: `MF wallet ${lakh(f.mfWalletInr)} is below the Rs 50 lakh PMS minimum`, value: f.mfWalletInr, contribution: -3 }] as Driver[] };
  const d: Driver[] = [
    { feature: "mf_wallet", label: `Mutual fund wallet of ${lakh(f.mfWalletInr)} (PMS minimum Rs 50 lakh)`, value: f.mfWalletInr, contribution: Math.min(2, f.mfWalletInr / PMS_MIN_INR - 0.5) },
    { feature: "aggressive_risk", label: `Risk profile ${f.riskCategory ?? "unknown"}`, value: f.riskCategory, contribution: /aggress|high/i.test(f.riskCategory ?? "") ? 0.8 : /moderate|balanced/i.test(f.riskCategory ?? "") ? 0.3 : -0.5 },
    { feature: "fresh_money", label: `Fresh money of ${lakh(f.bonus90Inr + f.maturityProceeds90Inr)} in the last 90 days`, value: f.bonus90Inr + f.maturityProceeds90Inr, contribution: f.bonus90Inr + f.maturityProceeds90Inr > 0 ? 0.6 : 0 },
  ];
  return { probability: round(sigmoid(-2 + d.reduce((s, x) => s + x.contribution, 0))), drivers: d.sort((a, b) => b.contribution - a.contribution) };
}

/** Rules part of ML-11 per category: life-stage-free signals only (no PROTECTED_FEATURES). */
export function categoryRules(cat: string, f: GrowthFacts): { z: number; why: string | null } {
  const conservative = /conserv|low/i.test(f.riskCategory ?? "");
  switch (cat) {
    case "MF_SIP": return { z: f.activeSips === 0 && f.goalsActive > 0 ? 1.2 : 0, why: f.goalsActive > 0 ? `${f.goalsActive} active goal(s) to fund` : null };
    case "MF_LUMPSUM": return { z: f.bonus90Inr + f.maturityProceeds90Inr > 0 ? 1.5 : 0, why: f.bonus90Inr > 0 ? `Recent bonus of ${lakh(f.bonus90Inr)}` : f.maturityProceeds90Inr > 0 ? "Recent maturity proceeds" : null };
    case "PMS": return { z: f.mfWalletInr >= PMS_MIN_INR ? 1.2 : -3, why: f.mfWalletInr >= PMS_MIN_INR ? `MF wallet ${lakh(f.mfWalletInr)} meets the PMS minimum` : null };
    case "FD": case "BOND": case "GSEC": case "NCD": return { z: (conservative ? 0.8 : 0) + (f.maturingNext90Inr > 0 ? 0.6 : 0), why: f.maturingNext90Inr > 0 ? "Fixed-income money maturing soon" : conservative ? "Conservative risk profile" : null };
    case "TERM_INSURANCE": case "HEALTH_INSURANCE": return { z: f.goalsActive > 0 ? 0.5 : 0, why: f.goalsActive > 0 ? "Goals depend on protection being in place" : null };
    default: return { z: 0, why: null };
  }
}

export interface Propensity { category: string; probability: number; band: Band; drivers: Driver[] }

/** ML-11: blend of category rules and co-holding CF; held categories are excluded. */
export function productPropensities(f: GrowthFacts, cf: Map<string, number>, categories: string[]): Propensity[] {
  return categories
    .filter((c) => !f.heldCategories.has(c))
    .map((c) => {
      const r = categoryRules(c, f);
      const s = cf.get(c) ?? 0;
      const drivers: Driver[] = [];
      if (r.why) drivers.push({ feature: `rule_${c}`, label: r.why, value: null, contribution: round(r.z) });
      if (s > 0) drivers.push({ feature: "co_holding", label: `Clients holding similar products also hold ${c} (similarity ${s.toFixed(2)})`, value: round(s), contribution: round(2.5 * s) });
      const p = round(sigmoid(-2.5 + r.z + 2.5 * s));
      return { category: c, probability: p, band: bandOf(p), drivers: drivers.sort((a, b) => b.contribution - a.contribution).slice(0, 3) };
    })
    .sort((a, b) => b.probability - a.probability);
}

/** ML-14: additional monthly SIP (INR) to close the gap at GOAL_RETURN_PCT; 0 when on track. */
export function goalGapMonthlySip(targetInr: number, currentInr: number, years: number, annualReturnPct = GOAL_RETURN_PCT) {
  if (!(years > 0) || !(targetInr > 0)) return null;
  const r = annualReturnPct / 100;
  const fvCurrent = currentInr * Math.pow(1 + r, years);
  const gap = targetInr - fvCurrent;
  if (gap <= 0) return 0;
  const i = Math.pow(1 + r, 1 / 12) - 1;
  const m = Math.round(years * 12);
  if (m <= 0) return Math.round(gap);
  return Math.round((gap * i) / ((Math.pow(1 + i, m) - 1) * (1 + i))); // SIP paid at the start of each month
}

/** ML-15: expected 3-year revenue = sum over years of annual fee x surviving probability. */
export function ltv3y(annualRevenueInr: number, attrition90d: number | null) {
  const p90 = attrition90d ?? 0.1;
  const annualRetention = Math.pow(1 - Math.min(0.99, Math.max(0, p90)), 4);
  let v = 0;
  for (let y = 1; y <= 3; y++) v += annualRevenueInr * Math.pow(annualRetention, y);
  return { value: Math.round(v), annualRetention: round(annualRetention), attrition90d: p90, assumedAttrition: attrition90d == null };
}

// â”€â”€ Database loading â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const dateShift = (iso: string, d: number) => new Date(Date.parse(iso) + d * 86_400_000).toISOString().slice(0, 10);

async function safe<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try { return await fn(); } catch { return fallback; } // public tables may be absent while the dataset reloads
}

export async function loadFacts(investorId: string, asOf = config.today): Promise<{ facts: GrowthFacts; annualRevenueInr: number }> {
  const prods = await q<any>(
    `SELECT DISTINCT ON (cp.product_id, COALESCE(cp.folio_or_policy_no,'')) pc.category, cp.value_inr, cp.maturity_date, cp.status, pc.annual_fee_pct
     FROM app.client_products cp JOIN app.product_catalog pc ON pc.product_id = cp.product_id
     WHERE cp.investor_id = $1 AND cp.as_of <= $2::date ORDER BY cp.product_id, COALESCE(cp.folio_or_policy_no,''), cp.as_of DESC`,
    [investorId, asOf],
  );
  const active = prods.filter((p) => p.status === "ACTIVE");
  const cash = await q<any>(
    `SELECT kind, COALESCE(SUM(amount_inr),0) AS amt FROM app.cashflow_events WHERE investor_id = $1 AND event_date > $2::date AND event_date <= $3::date GROUP BY kind`,
    [investorId, dateShift(asOf, -90), asOf],
  );
  const amt = (k: string) => Number(cash.find((c) => c.kind === k)?.amt ?? 0);
  const [sips] = await q<any>("SELECT COUNT(*) AS n FROM app.sip_registry WHERE investor_id = $1 AND status = 'ACTIVE'", [investorId]);
  const goals = await safe(() => q<any>("SELECT COUNT(*) AS n FROM investor_goals WHERE investor_id = $1 AND status = 'ACTIVE'", [investorId]), [{ n: 0 }]);
  const risk = await safe(() => q<any>("SELECT risk_category FROM v_current_risk WHERE investor_id = $1", [investorId]), []);
  const fin = await safe(() => q<any>("SELECT net_worth_inr, liquid_assets_inr FROM investor_financial_profile WHERE investor_id = $1 ORDER BY as_of_date DESC LIMIT 1", [investorId]), []);
  const sum = (rows: any[]) => rows.reduce((s, r) => s + Number(r.value_inr ?? 0), 0);
  const facts: GrowthFacts = {
    heldCategories: new Set(active.map((p) => p.category)),
    mfWalletInr: sum(active.filter((p) => ["MF_SIP", "MF_LUMPSUM", "ETF"].includes(p.category))),
    totalProductsInr: sum(active),
    bonus90Inr: amt("BONUS"),
    maturityProceeds90Inr: amt("MATURITY_PROCEEDS"),
    maturingNext90Inr: sum(active.filter((p) => p.maturity_date && p.maturity_date > asOf && p.maturity_date <= dateShift(asOf, 90))),
    idleCashInr: Number(fin[0]?.liquid_assets_inr ?? 0) * 0.1, // assumption: 10% of reported liquid assets sits idle
    activeSips: Number(sips?.n ?? 0),
    goalsActive: Number(goals[0]?.n ?? 0),
    riskCategory: risk[0]?.risk_category ?? null,
    netWorthInr: fin[0]?.net_worth_inr == null ? null : Number(fin[0].net_worth_inr),
  };
  const annualRevenueInr = active.reduce((s, p) => s + Number(p.value_inr ?? 0) * Number(p.annual_fee_pct ?? 0) / 100, 0);
  return { facts, annualRevenueInr };
}

async function loadBook(): Promise<Map<string, Set<string>>> {
  const rows = await q<any>(
    `SELECT DISTINCT cp.investor_id, pc.category FROM app.client_products cp JOIN app.product_catalog pc ON pc.product_id = cp.product_id
     WHERE cp.status = 'ACTIVE' AND cp.as_of <= $1::date`,
    [config.today],
  );
  const m = new Map<string, Set<string>>();
  for (const r of rows) { if (!m.has(r.investor_id)) m.set(r.investor_id, new Set()); m.get(r.investor_id)!.add(r.category); }
  return m;
}

export interface GoalGap { goalId: string; name: string; targetInr: number; targetDate: string | null; yearsLeft: number | null; currentInr: number; additionalMonthlySipInr: number | null; note: string }

async function goalGaps(investorId: string, f: GrowthFacts): Promise<GoalGap[]> {
  const goals = await safe(() => q<any>("SELECT goal_id, goal_name, target_amount_inr, target_date FROM investor_goals WHERE investor_id = $1 AND status = 'ACTIVE' ORDER BY priority", [investorId]), []);
  // Current corpus is split equally across active goals (goal-level allocation is not on file), as goalProgress notes.
  const share = goals.length ? f.totalProductsInr / goals.length : 0;
  return goals.map((g) => {
    const years = g.target_date ? (Date.parse(g.target_date) - Date.parse(config.today)) / (365.25 * 86_400_000) : null;
    return {
      goalId: g.goal_id, name: g.goal_name, targetInr: Number(g.target_amount_inr), targetDate: g.target_date, yearsLeft: years == null ? null : round(years, 1), currentInr: Math.round(share),
      additionalMonthlySipInr: years == null ? null : goalGapMonthlySip(Number(g.target_amount_inr), share, years),
      note: years == null ? "No target date on file, so the SIP needed cannot be computed." : `Assumes ${GOAL_RETURN_PCT}% a year and an equal share of current holdings per goal.`,
    };
  });
}

export interface GrowthView {
  investorId: string;
  asOf: string;
  propensities: Propensity[];
  lumpsum: { probability: number; band: Band; likelyAmountInr: number; drivers: Driver[] };
  pmsUpgrade: { probability: number; band: Band; drivers: Driver[] };
  goalGaps: GoalGap[];
  ltv: { value3yInr: number; annualRevenueInr: number; annualRetention: number; note: string };
  contact: ContactView;
  method: string;
}

const CATEGORIES: ProductCategory[] = ["MF_SIP", "MF_LUMPSUM", "STP", "SWP", "PMS", "AIF", "BOND", "NCD", "GSEC", "SGB", "FD", "TERM_INSURANCE", "HEALTH_INSURANCE", "NPS", "LAS", "TAX_SERVICE", "ETF", "INTERNATIONAL", "ESTATE"];

/**
 * Batch scoring for the whole book as of config.today. ML-11 (product propensity), ML-12 (lump sum), ML-13 (PMS upgrade)
 * and ML-16 (uplift) are trained on history through the ML engine (rules fallback when there are too few outcomes);
 * ML-14, ML-15, ML-17 and ML-18 are deterministic formulas registered in the model registry. PRODUCT_PROPENSITY rows
 * carry the plain category as subject_id under the single model_id ML-11 (the natural key includes investor_id).
 */
export async function scoreGrowthBook(): Promise<number> {
  const asOf = config.today;
  const { GROWTH_SPECS, trainUplift, ensureFormulaModels } = await import("./growth-specs.js");
  const { trainAndScore } = await import("../ml/index.js");
  const { writePredictions } = await import("../ml/index.js");
  let written = 0;
  const tm = (label: string, t0: number) => { if (process.env.GROWTH_TIMING) console.error(`[growth] ${label} ${Date.now() - t0} ms`); };
  for (const spec of GROWTH_SPECS) { const t0 = Date.now(); written += (await trainAndScore(spec)).scored; tm(spec.modelId, t0); }
  { const t0 = Date.now(); written += (await trainUplift()).scored; tm("ML-16", t0); }
  const versions = await ensureFormulaModels();
  // Bulk-loaded: one pass over the in-memory behaviour data instead of ~10 queries per investor.
  const { loadGrowthData, snapshotsAt, heldAt } = await import("./growth-data.js");
  const { bestChannel, fatigue } = await import("./contact.js");
  const data = await loadGrowthData();
  const snaps = snapshotsAt(data, asOf);
  const ids = [...new Set([...data.products.map((p) => p.investorId), ...data.offers.map((o) => o.investorId)])].sort();
  const revenue = new Map<string, number>();
  for (const p of data.products) if (heldAt(p, asOf)) revenue.set(p.investorId, (revenue.get(p.investorId) ?? 0) + (p.value * p.feePct) / 100);
  const attr = new Map<string, number>((await q<any>("SELECT DISTINCT ON (investor_id) investor_id, probability FROM app.predictions WHERE target = 'ATTRITION_90D' AND as_of <= $1::date ORDER BY investor_id, as_of DESC, version DESC", [asOf])).map((r) => [r.investor_id, Number(r.probability)]));
  const goalsBy = new Map<string, any[]>();
  for (const g of await safe(() => q<any>("SELECT investor_id, goal_id, goal_name, target_amount_inr, target_date FROM investor_goals WHERE status = 'ACTIVE' ORDER BY investor_id, priority"), [])) (goalsBy.get(g.investor_id) ?? goalsBy.set(g.investor_id, []).get(g.investor_id)!).push(g);
  const offersBy = new Map<string, typeof data.offers>();
  for (const o of data.offers) if (o.createdAt <= asOf) (offersBy.get(o.investorId) ?? offersBy.set(o.investorId, []).get(o.investorId)!).push(o);
  const preds: Prediction[] = [];
  const push = (inv: string, target: Prediction["target"], model: string, h: number | null, prob: number | null, value: number | null, label: string | null, drivers: Driver[]) =>
    preds.push({ investorId: inv, subjectType: "INVESTOR", subjectId: inv, target, modelId: model, version: versions.get(model) ?? 1, asOf, horizonDays: h, probability: prob, value, label, band: prob == null ? null : bandOf(prob), drivers: drivers.slice(0, 3), method: "rules", controlGroup: false } as Prediction);
  for (const inv of ids) {
    const goals = goalsBy.get(inv) ?? [];
    const share = goals.length ? (snaps.get(inv)?.wallet ?? 0) / goals.length : 0; // equal split of holdings across goals, as getGrowthView does
    const gaps = goals.map((g) => {
      const years = g.target_date ? (Date.parse(g.target_date) - Date.parse(asOf)) / (365.25 * 86_400_000) : null;
      return { name: String(g.goal_name), id: String(g.goal_id), sip: years == null ? null : goalGapMonthlySip(Number(g.target_amount_inr), share, years) };
    });
    push(inv, "GOAL_GAP", "ML-14", null, null, gaps.reduce((s, g) => s + (g.sip ?? 0), 0), null, gaps.filter((g) => g.sip).map((g) => ({ feature: g.id, label: `${g.name}: Rs ${g.sip} a month more`, value: g.sip, contribution: g.sip ?? 0 })));
    const annual = revenue.get(inv) ?? 0;
    const l = ltv3y(annual, attr.get(inv) ?? null);
    push(inv, "LTV_3Y", "ML-15", 1095, null, l.value, null, [{ feature: "annual_revenue", label: `Annual fee revenue Rs ${Math.round(annual)}`, value: Math.round(annual), contribution: 1 }, { feature: "annual_retention", label: `Annual retention ${Math.round(l.annualRetention * 100)}%`, value: l.annualRetention, contribution: 1 }]);
    const own = offersBy.get(inv) ?? [];
    const pol = data.policies.get(inv);
    const ch = bestChannel(own, pol?.channels ?? ["RM", "EMAIL"]);
    push(inv, "BEST_CHANNEL", "ML-17", 90, Math.round(ch.best.rate * 1000) / 1000, null, ch.best.channel, [{ feature: "channel_offers", label: `${ch.best.n} past offers on ${ch.best.channel}`, value: ch.best.n, contribution: ch.best.rate }]);
    const f = fatigue(own, pol?.maxPerMonth ?? 2, asOf);
    push(inv, "CONTACT_FATIGUE", "ML-18", 30, null, f.value, null, [{ feature: "offers_30d", label: `${f.n30} offers in 30 days vs cap ${pol?.maxPerMonth ?? 2} a month`, value: f.n30, contribution: f.value }]);
  }  written += await writePredictions(preds);
  return written;
}

/** Growth + contact view for one investor, used by the NBA engine and the client page. Read-only. */
export async function getGrowthView(p: Principal, investorId: string): Promise<GrowthView> {
  if (typeof investorId !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(investorId)) throw Object.assign(new Error("Invalid investorId"), { statusCode: 400 });
  await assertInvestor(p, investorId);
  const { facts, annualRevenueInr } = await loadFacts(investorId);
  const book = await loadBook();
  const cf = coHoldingScores(book, facts.heldCategories);
  const ls = lumpsumScore(facts);
  const pms = pmsUpgradeScore(facts);
  const [att] = await q<any>(
    "SELECT probability FROM app.predictions WHERE investor_id = $1 AND target = 'ATTRITION_90D' AND as_of <= $2::date ORDER BY as_of DESC, version DESC LIMIT 1",
    [investorId, config.today],
  );
  const l = ltv3y(annualRevenueInr, att?.probability ?? null);
  return {
    investorId,
    asOf: config.today,
    propensities: productPropensities(facts, cf, CATEGORIES).slice(0, 5),
    lumpsum: { probability: ls.probability, band: bandOf(ls.probability), likelyAmountInr: ls.value, drivers: ls.drivers },
    pmsUpgrade: { probability: pms.probability, band: bandOf(pms.probability), drivers: pms.drivers.slice(0, 3) },
    goalGaps: await goalGaps(investorId, facts),
    ltv: { value3yInr: l.value, annualRevenueInr: Math.round(annualRevenueInr), annualRetention: l.annualRetention, note: l.assumedAttrition ? "No attrition prediction on file; assumed 10% 90-day attrition." : "Retention from the latest ATTRITION_90D prediction." },
    contact: await contactView(investorId),
    method: "rules + item-item co-holding CF (ML-11), rules (ML-12/13), formula (ML-14/15); no protected features",
  };
}
