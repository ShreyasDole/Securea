// Trained growth and contact models (ML-11, ML-12, ML-13, ML-16) on the ML engine, plus registry entries for the
// deterministic formula models (ML-14, ML-15, ML-17, ML-18) so every model shows on the Models page with a card.
// Panels are point-in-time: features come from data <= asOf (growth-data.ts snapshotsAt), labels from the window after.
import { config } from "../../config.js";
import {
  activeModel, evaluate, qini, registerModel, tLearner, timeSplit, upliftAtK, writePredictions, monthEnds,
  type PanelRow, type TargetSpec,
} from "../ml/index.js";
import { bandOf, type Driver, type ModelMetrics, type Prediction, type ProductCategory } from "../types.js";
import {
  BASE_FEATURES, LUMPSUM_CATEGORIES, LUMPSUM_MIN_INR, PMS_MIN_TICKET_INR, addDays, cfScore, coHoldingSimilarity, featureLabel,
  indexByInvestor, loadGrowthData, snapshotsAt, type GrowthData, type InvestorSnapshot,
} from "./growth-data.js";
import { categoryRules, lumpsumScore, pmsUpgradeScore, type GrowthFacts } from "./growth.js";
import { segmentOf } from "./contact.js";

const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
const MAX_PANEL_ROWS = 250_000;

function factsOf(s: InvestorSnapshot): GrowthFacts {
  return {
    heldCategories: s.held, mfWalletInr: s.mfValue, totalProductsInr: s.wallet, bonus90Inr: s.bonus90, maturityProceeds90Inr: 0,
    maturingNext90Inr: s.maturityWindow, idleCashInr: 0, activeSips: s.sipMonthly > 0 ? 1 : 0, goalsActive: s.nGoals, riskCategory: s.riskCategory, netWorthInr: null,
  };
}
// raw carries the facts a rules fallback needs (rows are plain records).
const rawOf = (s: InvestorSnapshot): Record<string, number | string | null> => ({
  held: [...s.held].join(","), mf: s.mfValue, wallet: s.wallet, bonus: s.bonus90, maturity: s.maturityWindow, sips: s.sipMonthly > 0 ? 1 : 0,
  goals: s.nGoals, risk: s.riskCategory, likely: likelyAmount(s),
});
const factsOfRaw = (r: Record<string, number | string | null>): GrowthFacts => ({
  heldCategories: new Set(String(r.held ?? "").split(",").filter(Boolean)), mfWalletInr: Number(r.mf ?? 0), totalProductsInr: Number(r.wallet ?? 0),
  bonus90Inr: Number(r.bonus ?? 0), maturityProceeds90Inr: 0, maturingNext90Inr: Number(r.maturity ?? 0), idleCashInr: 0, activeSips: Number(r.sips ?? 0),
  goalsActive: Number(r.goals ?? 0), riskCategory: r.risk == null ? null : String(r.risk), netWorthInr: null,
});

/** Likely lump-sum amount: median of the client's own past tickets, else a share of fresh money. */
function likelyAmount(s: InvestorSnapshot): number {
  if (s.pastLumpsums.length) {
    const a = [...s.pastLumpsums].sort((x, y) => x - y);
    return Math.round(a[Math.floor(a.length / 2)]);
  }
  return Math.round(0.5 * s.bonus90 + 0.6 * s.maturityWindow);
}

// Label helpers over the indexed data ---------------------------------------------------------------------------------
function purchasesIn(d: GrowthData, from: string, to: string) {
  const out: { investorId: string; category: ProductCategory; amount: number }[] = [];
  for (const p of d.products) if (p.startDate && p.startDate > from && p.startDate <= to) out.push({ investorId: p.investorId, category: p.category, amount: p.amount });
  return out;
}

function driverLabel(names: string[]) {
  return (name: string, v: number) => featureLabel(name, v);
}

// ML-12 LUMPSUM_90D ----------------------------------------------------------------------------------------------------
const LUMP_FEATURES = [...BASE_FEATURES, "cf_score"];
async function lumpsumPanel(dates: string[] | null, asOfScore?: string): Promise<PanelRow[]> {
  const d = await loadGrowthData();
  const index = indexByInvestor(d);
  const out: PanelRow[] = [];
  for (const asOf of dates ?? [asOfScore!]) {
    const snaps = snapshotsAt(d, asOf, index);
    const sim = coHoldingSimilarity(snaps);
    const bought = dates ? purchasesIn(d, asOf, addDays(asOf, 90)).filter((b) => LUMPSUM_CATEGORIES.includes(b.category) && b.amount >= LUMPSUM_MIN_INR) : [];
    const yes = new Set(bought.map((b) => b.investorId));
    for (const s of snaps.values()) {
      if (dates && !s.held.size && !s.wallet && !s.bonus90) continue; // never-seen investors add nothing at this date
      const cf = cfScore(s, "MF_LUMPSUM", sim).score;
      out.push({ investorId: s.investorId, subjectId: s.investorId, asOf, x: [...s.x, cf], y: dates ? (yes.has(s.investorId) ? 1 : 0) : undefined, raw: rawOf(s) });
    }
  }
  return out;
}
export const LUMPSUM_SPEC: TargetSpec = {
  modelId: "ML-12", target: "LUMPSUM_90D", horizonDays: 90, method: "logistic", subjectType: "INVESTOR", featureNames: LUMP_FEATURES, featureLabels: driverLabel(LUMP_FEATURES),
  buildPanel: (dates) => lumpsumPanel(dates), scoreRows: (asOf) => lumpsumPanel(null, asOf),
  rulesFallback: (row) => { const r = lumpsumScore(factsOfRaw(row.raw)); return { probability: r.probability, drivers: r.drivers }; },
  value: (row) => Number(row.raw.likely ?? 0),
  purpose: "Estimate whether a client will make a lump-sum investment (new non-SIP product of Rs 1 lakh or more) within 90 days, and the likely amount.",
  dataNote: "Monthly point-in-time panel of every investor: cashflow (bonus, maturity), holdings, SIPs, risk, goals and past offers as of each month-end; label = a new lump-sum product purchase in the next 90 days.",
  limitations: ["Trained on synthetic demo behaviour data", "Product start dates stand in for purchase dates", "Likely amount is the client's median past ticket, not modelled"],
};

// ML-13 PMS_UPGRADE_180D ----------------------------------------------------------------------------------------------
const PMS_FEATURES = [...BASE_FEATURES, "eligible_pms", "mf_share", "cf_score"];
async function pmsPanel(dates: string[] | null, asOfScore?: string): Promise<PanelRow[]> {
  const d = await loadGrowthData();
  const index = indexByInvestor(d);
  const out: PanelRow[] = [];
  for (const asOf of dates ?? [asOfScore!]) {
    const snaps = snapshotsAt(d, asOf, index);
    const sim = coHoldingSimilarity(snaps);
    const yes = new Set(dates ? purchasesIn(d, asOf, addDays(asOf, 180)).filter((b) => b.category === "PMS").map((b) => b.investorId) : []);
    for (const s of snaps.values()) {
      if (s.held.has("PMS") || s.wallet <= 0) continue; // already a PMS client, or no relationship yet
      const x = [...s.x, s.mfValue >= PMS_MIN_TICKET_INR ? 1 : 0, s.wallet > 0 ? s.mfValue / s.wallet : 0, cfScore(s, "PMS", sim).score];
      out.push({ investorId: s.investorId, subjectId: s.investorId, asOf, x, y: dates ? (yes.has(s.investorId) ? 1 : 0) : undefined, raw: rawOf(s) });
    }
  }
  return out;
}
export const PMS_SPEC: TargetSpec = {
  modelId: "ML-13", target: "PMS_UPGRADE_180D", horizonDays: 180, method: "logistic", subjectType: "INVESTOR", featureNames: PMS_FEATURES, featureLabels: driverLabel(PMS_FEATURES),
  buildPanel: (dates) => pmsPanel(dates), scoreRows: (asOf) => pmsPanel(null, asOf), minPositives: 10,
  rulesFallback: (row) => { const r = pmsUpgradeScore(factsOfRaw(row.raw)); return { probability: r.probability, drivers: r.drivers }; },
  purpose: "Estimate whether a client without a PMS will start one within 180 days.",
  dataNote: "Monthly point-in-time panel of investors with holdings and no PMS; label = a PMS product starts in the next 180 days.",
  limitations: ["Trained on synthetic demo behaviour data", "PMS adoption is rare, so metrics have wide error bars", "Eligibility (Rs 50 lakh) must still be checked by suitability gates"],
};

// ML-11 PRODUCT_PROPENSITY --------------------------------------------------------------------------------------------
const PROP_FEATURES = [...BASE_FEATURES, "cf_score", "cat_penetration", "ticket_fit"];
async function propensityPanel(dates: string[] | null, asOfScore?: string): Promise<PanelRow[]> {
  const d = await loadGrowthData();
  const index = indexByInvestor(d);
  const cats = d.categories;
  const minTicket = new Map<string, number>();
  for (const c of d.catalog.values()) minTicket.set(c.category, Math.min(minTicket.get(c.category) ?? Infinity, c.minTicket));
  let out: PanelRow[] = [];
  for (const asOf of dates ?? [asOfScore!]) {
    const snaps = snapshotsAt(d, asOf, index);
    const sim = coHoldingSimilarity(snaps);
    const n = Math.max(1, [...snaps.values()].filter((s) => s.held.size).length);
    const pen = new Map<string, number>();
    for (const s of snaps.values()) for (const c of s.held) pen.set(c, (pen.get(c) ?? 0) + 1);
    const yes = new Set(dates ? purchasesIn(d, asOf, addDays(asOf, 180)).map((b) => `${b.investorId}|${b.category}`) : []);
    for (const s of snaps.values()) {
      if (!s.held.size && !s.wallet) continue;
      for (const c of cats) {
        if (s.held.has(c)) continue;
        const x = [...s.x, cfScore(s, c, sim).score, (pen.get(c) ?? 0) / n, s.wallet >= (minTicket.get(c) ?? 0) ? 1 : 0];
        out.push({ investorId: s.investorId, subjectId: c, asOf, x, y: dates ? (yes.has(`${s.investorId}|${c}`) ? 1 : 0) : undefined, raw: rawOf(s) });
      }
    }
  }
  if (dates && out.length > MAX_PANEL_ROWS) { // deterministic thinning of negatives keeps training fast; positives are all kept
    const keep = Math.ceil(out.length / MAX_PANEL_ROWS);
    let i = 0;
    out = out.filter((r) => r.y === 1 || i++ % keep === 0);
  }
  return out;
}
export const PROPENSITY_SPEC: TargetSpec = {
  modelId: "ML-11", target: "PRODUCT_PROPENSITY", horizonDays: 180, method: "logistic", subjectType: "PRODUCT", featureNames: PROP_FEATURES, featureLabels: driverLabel(PROP_FEATURES),
  buildPanel: (dates) => propensityPanel(dates), scoreRows: (asOf) => propensityPanel(null, asOf),
  rulesFallback: (row) => {
    const f = factsOfRaw(row.raw);
    const r = categoryRules(row.subjectId, f);
    const p = 1 / (1 + Math.exp(-(-2.5 + r.z + 2.5 * Number(row.x[BASE_FEATURES.length] ?? 0))));
    return { probability: round(p), drivers: r.why ? [{ feature: `rule_${row.subjectId}`, label: r.why, value: null, contribution: round(r.z) }] : [] };
  },
  label: (row) => row.subjectId,
  purpose: "Estimate, for each client and product category not yet held, the chance the client takes that category within 180 days (one model, one row per client x category).",
  dataNote: "Monthly point-in-time panel of investor x category pairs not yet held; label = a product of that category started in the next 180 days. Features include co-holding similarity (item-item collaborative filtering) and category penetration.",
  limitations: ["Trained on synthetic demo behaviour data", "One shared model across categories, so category-specific effects enter through penetration and ticket-fit only", "Suitability and licence gates still apply before any proposal"],
};

export const GROWTH_SPECS: TargetSpec[] = [LUMPSUM_SPEC, PMS_SPEC, PROPENSITY_SPEC];

// ML-16 UPLIFT_CONTACT (T-learner on historical offers with a 10% holdout) ----------------------------------------------
const monthEndBefore = (iso: string) => addDays(`${iso.slice(0, 7)}-01`, -1);
const UPLIFT_FEATURES = [...BASE_FEATURES];

export interface UpliftReport { modelId: string; version: number; method: "tlearner" | "rules"; metrics: ModelMetrics; scored: number; qini: number | null; upliftAt30: number | null; nTreated: number; nControl: number; persuadableShare: number | null }

export async function trainUplift(): Promise<UpliftReport> {
  const d = await loadGrowthData();
  const index = indexByInvestor(d);
  const today = config.today;
  const done = d.offers.filter((o) => o.status !== "DRAFTED" && o.createdAt <= today && o.createdAt < addDays(today, -30)); // 30 days for a response to land
  const cache = new Map<string, Map<string, InvestorSnapshot>>();
  const snapAt = (asOf: string) => { let m = cache.get(asOf); if (!m) cache.set(asOf, (m = snapshotsAt(d, asOf, index))); return m; };
  const rows = done.map((o) => ({ o, x: snapAt(monthEndBefore(o.createdAt)).get(o.investorId)?.x, y: o.status === "ACCEPTED" ? 1 : 0, treated: !o.holdout })).filter((r): r is typeof r & { x: number[] } => !!r.x);
  rows.sort((a, b) => (a.o.createdAt < b.o.createdAt ? -1 : 1));
  const { train, test } = timeSplit(rows.map((r) => ({ ...r, asOf: r.o.createdAt })), 0.7);
  const tr = train.filter((r) => r.treated), cr = train.filter((r) => !r.treated);
  const nT = rows.filter((r) => r.treated).length, nC = rows.length - nT;
  const enough = tr.length >= 40 && cr.length >= 15 && test.length >= 20 && tr.some((r) => r.y) && cr.some((r) => r.y) && tr.some((r) => !r.y) && cr.some((r) => !r.y);
  let metrics: ModelMetrics = { n: test.length, positives: test.filter((r) => r.y).length };
  let qn: number | null = null, uk: number | null = null;
  let model: ReturnType<typeof tLearner> | null = null;
  if (enough) {
    model = tLearner(tr.map((r) => r.x), tr.map((r) => r.y), cr.map((r) => r.x), cr.map((r) => r.y), { l2: 0.1 });
    const sc = test.map((r) => model!.uplift(r.x)), y = test.map((r) => r.y), tt = test.map((r) => r.treated);
    qn = round(qini(sc, y, tt).coefficient, 4);
    uk = round(upliftAtK(sc, y, tt, 0.3), 4);
    const resp = test.map((r) => model!.treated.predict(r.x));
    metrics = { ...evaluate(resp, y), notes: `T-learner (treated vs 10% holdout). Out-of-time test: Qini coefficient ${qn}, uplift@30% ${uk} (observed treated minus control response in the top 30% by predicted uplift), ${tr.length}+${cr.length} train / ${test.length} test offers. AUC and Brier are for the treated-response model only.` };
  } else metrics.notes = `Too few treated/holdout offers to fit a T-learner (${nT} treated, ${nC} holdout); smoothed-rate uplift used.`;
  const trainDates = train.map((r) => r.asOf);
  const method = model ? "tlearner" : "rules";
  const reg = await registerModel({
    modelId: "ML-16", target: "UPLIFT_CONTACT", method, horizonDays: 90, features: UPLIFT_FEATURES,
    params: model ? { treated: model.treated.toJSON(), control: model.control.toJSON() } : { rules: true },
    trainedFrom: trainDates[0] ?? null, trainedTo: trainDates[trainDates.length - 1] ?? null, testFrom: test[0]?.asOf ?? null, metrics,
    card: {
      purpose: "Estimate the extra chance a client acts because we contacted them (treated response minus holdout response), and segment clients as persuadable, sure thing, lost cause or do-not-disturb.",
      target: "UPLIFT_CONTACT", horizonDays: 90,
      data: `${nT} contacted and ${nC} holdout offers up to ${today}; features as of the month-end before each offer.`,
      features: UPLIFT_FEATURES.map((n) => ({ name: n, label: n })), method: model ? "T-learner: two L2 logistic models (treated, holdout), uplift = difference" : "Smoothed response-rate difference (too few offers to train)",
      metrics, limitations: ["Relies on a randomised 10% holdout", "Synthetic demo offers", "Uplift is an estimate; RMs decide whom to contact"],
      fairness: "No protected attributes are used.", owner: "Securea predictive (Yash)",
    },
    activate: true,
  });
  if (!reg.activated) return { modelId: "ML-16", version: reg.version, method, metrics, scored: 0, qini: qn, upliftAt30: uk, nTreated: nT, nControl: nC, persuadableShare: null }; // M4: draft version never stamps predictions
  // Score today.
  const now = snapAt(monthEndBefore(addDays(today, 1) > today ? `${today.slice(0, 7)}-15` : today));
  void now;
  const snaps = snapshotsAt(d, today, index);
  const preds: Prediction[] = [];
  let persuadable = 0;
  const book = { t: nT ? done.filter((o) => !o.holdout && o.status === "ACCEPTED").length / Math.max(1, nT) : 0.2, c: nC ? done.filter((o) => o.holdout && o.status === "ACCEPTED").length / Math.max(1, nC) : 0.1 };
  for (const s of snaps.values()) {
    let pt = book.t, pc = book.c;
    let drivers: Driver[] = [];
    if (model) { pt = model.treated.predict(s.x); pc = model.control.predict(s.x); drivers = model.treated.contributions(s.x).map((c, i) => ({ feature: UPLIFT_FEATURES[i], label: featureLabel(UPLIFT_FEATURES[i], s.x[i]), value: s.x[i], contribution: round(c) })).sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution)).slice(0, 3); }
    const seg = segmentOf(pt, pc);
    if (seg === "PERSUADABLE") persuadable++;
    preds.push({ investorId: s.investorId, subjectType: "INVESTOR", subjectId: s.investorId, target: "UPLIFT_CONTACT", modelId: "ML-16", version: reg.version, asOf: today, horizonDays: 90, probability: pt, value: round(pt - pc), label: seg, band: bandOf(pt), drivers, method: model ? "model" : "rules", controlGroup: false });
  }
  const scored = await writePredictions(preds);
  return { modelId: "ML-16", version: reg.version, method, metrics, scored, qini: qn, upliftAt30: uk, nTreated: nT, nControl: nC, persuadableShare: snaps.size ? round(persuadable / snaps.size) : null };
}

// Formula models: registered so they appear in the registry with a card (there is no label to train on). ------------------
const FORMULAS: { modelId: string; target: Prediction["target"]; horizonDays: number | null; features: string[]; purpose: string; how: string }[] = [
  { modelId: "ML-14", target: "GOAL_GAP", horizonDays: null, features: ["target_amount", "years_left", "current_corpus"], purpose: "Additional monthly SIP needed to reach each active goal.", how: "Future value of the current corpus plus an annuity-due SIP at an assumed 10% a year; the corpus is split equally across active goals." },
  { modelId: "ML-15", target: "LTV_3Y", horizonDays: 1095, features: ["annual_fee_revenue", "attrition_90d"], purpose: "Expected 3-year revenue from the client.", how: "Annual fee revenue summed over 3 years, each year weighted by the survival probability implied by the latest ATTRITION_90D prediction (10% assumed when absent)." },
  { modelId: "ML-17", target: "BEST_CHANNEL", horizonDays: 90, features: ["channel_response_rate", "consented_channels"], purpose: "Channel with the highest response rate among those the client consented to.", how: "Laplace-smoothed acceptance rate per channel from the client's own contacted offers." },
  { modelId: "ML-18", target: "CONTACT_FATIGUE", horizonDays: 30, features: ["offers_30d", "offers_90d", "max_offers_per_month"], purpose: "How close the client is to their agreed contact cap (0 to 1).", how: "max(30-day load / monthly cap, 90-day load / three months of cap); 1 when at or over the cap." },
];
/** Registers each formula model once (reuses the ACTIVE version when present) and returns its version. */
export async function ensureFormulaModels(): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const f of FORMULAS) {
    const cur = await activeModel(f.modelId);
    if (cur && cur.method === "formula") { out.set(f.modelId, cur.version); continue; }
    const metrics: ModelMetrics = { n: 0, positives: 0, notes: `Deterministic formula, not trained: no outcome label exists to fit it. ${f.how}` };
    const r = await registerModel({
      modelId: f.modelId, target: f.target, method: "formula", horizonDays: f.horizonDays, features: f.features, params: { formula: f.how }, trainedFrom: null, trainedTo: null, testFrom: null, metrics,
      card: { purpose: f.purpose, target: f.target, horizonDays: f.horizonDays, data: "Current holdings, goals, offers and contact policy as of today.", features: f.features.map((n) => ({ name: n, label: n })), method: `Formula. ${f.how}`, metrics, limitations: ["Assumptions are stated, not learned", "Inputs are synthetic demo data"], fairness: "No protected attributes are used.", owner: "Securea predictive (Yash)" },
      activate: true,
    });
    out.set(f.modelId, r.activated ? r.version : ((await activeModel(f.modelId))?.version ?? r.version));
  }
  return out;
}

