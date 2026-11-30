// SIP models ML-01..ML-05 (docs/SECUREA_PREDICTIVE_ONE_STOP_SHOP.md). subject_type SIP, subject_id sip_id.
// Numbers come only from this deterministic code. The current version scores with transparent, points-based rules
// (method "rules") because the shared ML engine (predict/ml) and the behaviour data were not available when this was
// built; the feature builder below is the same one a trained logistic/hazard model will consume.
// Features never include PROTECTED_FEATURES (age, gender, location, ...): only SIP history, cash flows and interactions.
import { q } from "../../db/client.js";
import { config } from "../../config.js";
import { assertInvestor, requireCap, type Principal } from "../../auth/principal.js";
import { assertNoProtected } from "../ml/fairness.js";
import { activeModel, registerModel } from "../ml/registry.js";
import { bandOf, PROTECTED_FEATURES, type Driver, type Prediction, type PredictionTarget } from "../types.js";

export const SIP_MODEL_VERSION = 1;

export interface SipFeatures {
  sipId: string;
  investorId: string;
  schemeName: string;
  amountInr: number;
  debitDay: number;
  status: string;
  endDate: string | null;
  /** Consecutive PAID instalments ending at the latest due instalment. */
  streak: number;
  instalmentsSeen: number;
  bounces12m: number;
  skips12m: number;
  /** PAID instalments in the last 12 months settled after their due date. */
  late12m?: number;
  /** Bounces among the last 3 instalments (recency of trouble). */
  recentBounces3?: number;
  /** Typical day of month the salary is credited (median of the last 3), or null if no salary seen. */
  salaryDay: number | null;
  /** Days between salary credit and debit (positive = salary arrives first). null when unknown. */
  salaryToDebitGap: number | null;
  monthlySalaryInr: number;
  monthlyEmiInr: number;
  /** All active SIPs of the investor, monthly INR. */
  existingSipsInr: number;
  bonus90d: number;
  negInteractions90d: number;
  daysToTenureEnd: number | null;
  last12: { dueDate: string; status: string; amountInr: number }[];
}

export const FEATURE_NAMES = ["streak", "bounces12m", "skips12m", "salaryToDebitGap", "bonus90d", "negInteractions90d", "surplusRatio"];
// Guard: the feature list must never contain a protected attribute.
for (const f of FEATURE_NAMES) if (PROTECTED_FEATURES.includes(f)) throw new Error(`Protected feature ${f} used in SIP models`);
assertNoProtected(FEATURE_NAMES);

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));
const round3 = (x: number) => Math.round(x * 1000) / 1000;

function addDays(iso: string, d: number) {
  const t = new Date(iso + "T00:00:00Z");
  t.setUTCDate(t.getUTCDate() + d);
  return t.toISOString().slice(0, 10);
}
function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
}

/** Point-in-time features for SIPs as of `asOf` (only data dated on or before asOf). */
export async function loadSipFeatures(asOf: string = config.today, filter: { investorId?: string; sipId?: string; activeAt?: boolean } = {}): Promise<SipFeatures[]> {
  const sips = await q<any>(
    `SELECT sip_id, investor_id, scheme_name, amount_inr, debit_day, status, end_date FROM app.sip_registry
     WHERE start_date <= $1 AND ($2::text IS NULL OR investor_id = $2) AND ($3::text IS NULL OR sip_id = $3)
       AND (NOT $4::boolean OR ((stopped_on IS NULL OR stopped_on > $1) AND (end_date IS NULL OR end_date > $1))) ORDER BY sip_id`,
    [asOf, filter.investorId ?? null, filter.sipId ?? null, filter.activeAt ?? false],
  );
  if (!sips.length) return [];
  const ids = sips.map((s) => s.sip_id);
  const investors = [...new Set(sips.map((s) => s.investor_id as string))];
  const inst = await q<any>(
    `SELECT sip_id, due_date, paid_date, status, amount_inr FROM app.sip_instalments WHERE sip_id = ANY($1::text[]) AND due_date <= $2 ORDER BY sip_id, due_date`,
    [ids, asOf],
  );
  const cf = await q<any>(
    `SELECT investor_id, event_date, kind, amount_inr FROM app.cashflow_events
     WHERE investor_id = ANY($1::text[]) AND event_date <= $2 AND event_date > $3 AND kind IN ('SALARY','BONUS','EMI') ORDER BY event_date`,
    [investors, asOf, addDays(asOf, -120)],
  );
  const neg = await q<any>(
    `SELECT investor_id, count(*)::int AS n FROM app.interactions
     WHERE investor_id = ANY($1::text[]) AND ts::date <= $2 AND ts::date > $3 AND (kind = 'COMPLAINT' OR sentiment < -0.2) GROUP BY investor_id`,
    [investors, asOf, addDays(asOf, -90)],
  );
  const activeSips = await q<any>(
    `SELECT investor_id, sum(CASE frequency WHEN 'WEEKLY' THEN amount_inr * 4.33 WHEN 'QUARTERLY' THEN amount_inr / 3 ELSE amount_inr END) AS m
     FROM app.sip_registry WHERE investor_id = ANY($1::text[]) AND start_date <= $2 AND (stopped_on IS NULL OR stopped_on > $2) GROUP BY investor_id`,
    [investors, asOf],
  );
  const negBy = new Map(neg.map((r) => [r.investor_id, r.n as number]));
  const sipBy = new Map(activeSips.map((r) => [r.investor_id, Number(r.m)]));
  const yearAgo = addDays(asOf, -365);
  const instBy = new Map<string, any[]>();
  for (const i of inst) (instBy.get(i.sip_id) ?? instBy.set(i.sip_id, []).get(i.sip_id)!).push(i);
  const cfBy = new Map<string, any[]>();
  for (const c of cf) (cfBy.get(c.investor_id) ?? cfBy.set(c.investor_id, []).get(c.investor_id)!).push(c);

  return sips.map((s) => {
    const rows = instBy.get(s.sip_id) ?? [];
    let streak = 0;
    for (let i = rows.length - 1; i >= 0 && rows[i].status === "PAID"; i--) streak++;
    const recent = rows.filter((r) => r.due_date > yearAgo);
    const mine = cfBy.get(s.investor_id) ?? [];
    const salaries = mine.filter((c) => c.kind === "SALARY");
    const lastSal = salaries.slice(-3).map((c) => Number(String(c.event_date).slice(8, 10))).sort((a, b) => a - b);
    const salaryDay = lastSal.length ? lastSal[Math.floor(lastSal.length / 2)] : null;
    const months = 4; // the cash-flow window above is ~120 days
    const monthlySalaryInr = salaries.length ? salaries.slice(-3).reduce((a, c) => a + Number(c.amount_inr), 0) / Math.min(3, salaries.length) : 0;
    const emis = mine.filter((c) => c.kind === "EMI");
    const monthlyEmiInr = emis.reduce((a, c) => a + Number(c.amount_inr), 0) / months;
    const bonus90d = mine.some((c) => c.kind === "BONUS" && c.event_date > addDays(asOf, -90)) ? 1 : 0;
    return {
      sipId: s.sip_id,
      investorId: s.investor_id,
      schemeName: s.scheme_name,
      amountInr: Number(s.amount_inr),
      debitDay: Number(s.debit_day),
      status: s.status,
      endDate: s.end_date,
      streak,
      instalmentsSeen: rows.length,
      bounces12m: recent.filter((r) => r.status === "BOUNCED").length,
      skips12m: recent.filter((r) => r.status === "SKIPPED").length,
      late12m: recent.filter((r) => r.status === "PAID" && r.paid_date && String(r.paid_date).slice(0, 10) > String(r.due_date).slice(0, 10)).length,
      recentBounces3: rows.slice(-3).filter((r) => r.status === "BOUNCED").length,
      salaryDay,
      salaryToDebitGap: salaryDay == null ? null : Number(s.debit_day) - salaryDay,
      monthlySalaryInr,
      monthlyEmiInr,
      existingSipsInr: sipBy.get(s.investor_id) ?? 0,
      bonus90d,
      negInteractions90d: negBy.get(s.investor_id) ?? 0,
      daysToTenureEnd: s.end_date ? daysBetween(asOf, s.end_date) : null,
      last12: rows.slice(-12).map((r) => ({ dueDate: r.due_date, status: r.status, amountInr: Number(r.amount_inr) })),
    };
  });
}

// â”€â”€ Scoring (rules: each driver adds log-odds points; probability = sigmoid(sum)) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
type Pt = { feature: string; label: string; value: number | string | null; points: number };
function score(base: number, pts: Pt[]): { probability: number; drivers: Driver[] } {
  const z = pts.reduce((a, p) => a + p.points, base);
  const drivers = pts
    .filter((p) => p.points !== 0)
    .sort((a, b) => Math.abs(b.points) - Math.abs(a.points))
    .slice(0, 3)
    .map((p) => ({ feature: p.feature, label: p.label, value: p.value, contribution: round3(p.points) }));
  return { probability: round3(sigmoid(z)), drivers };
}

const gapLabel = (g: number | null) =>
  g == null ? "No salary credit seen in the last 4 months" : g >= 0 ? `Salary arrives ${g} day(s) before the debit` : `Debit falls ${-g} day(s) before salary`;

/** ML-01 P(next instalment clears). */
export function scoreNextInstalment(f: SipFeatures) {
  return score(1.2, [
    { feature: "streak", label: `${f.streak} of ${f.instalmentsSeen} instalments paid in a row`, value: f.streak, points: Math.min(f.streak, 12) * 0.18 },
    { feature: "bounces12m", label: `${f.bounces12m} bounce(s) in the last 12 months`, value: f.bounces12m, points: -0.9 * f.bounces12m },
    { feature: "skips12m", label: `${f.skips12m} skipped instalment(s) in 12 months`, value: f.skips12m, points: -0.5 * f.skips12m },
    { feature: "salaryToDebitGap", label: gapLabel(f.salaryToDebitGap), value: f.salaryToDebitGap, points: f.salaryToDebitGap == null ? -0.3 : f.salaryToDebitGap >= 1 ? 0.4 : -0.8 },
    { feature: "negInteractions90d", label: `${f.negInteractions90d} complaint/negative interaction(s) in 90 days`, value: f.negInteractions90d, points: -0.6 * f.negInteractions90d },
  ]);
}

/** ML-02 P(stopped/paused within 90 days); label = expected drop-off instalment. */
export function scoreStop90d(f: SipFeatures) {
  const r = score(-2.4, [
    { feature: "bounces12m", label: `${f.bounces12m} bounce(s) in the last 12 months`, value: f.bounces12m, points: 1.3 * f.bounces12m },
    { feature: "skips12m", label: `${f.skips12m} skipped instalment(s) in 12 months`, value: f.skips12m, points: 0.6 * f.skips12m },
    { feature: "streak", label: `${f.streak} consecutive clean instalments`, value: f.streak, points: -0.12 * Math.min(f.streak, 12) },
    { feature: "negInteractions90d", label: `${f.negInteractions90d} complaint/negative interaction(s) in 90 days`, value: f.negInteractions90d, points: 0.35 * Math.min(f.negInteractions90d, 2) },
    { feature: "salaryToDebitGap", label: gapLabel(f.salaryToDebitGap), value: f.salaryToDebitGap, points: f.salaryToDebitGap != null && f.salaryToDebitGap < 0 ? 0.5 : 0 },
    // Near-bounces: instalments that only cleared after their due date show the account is running out of runway.
    { feature: "late12m", label: `${f.late12m ?? 0} instalment(s) paid late in the last 12 months`, value: f.late12m ?? 0, points: 0.1 * Math.min(f.late12m ?? 0, 3) },
  ]);
  // Expected drop-off instalment: with a monthly per-instalment stop hazard h, median survival ~ ln(2)/h instalments.
  const h = 1 - Math.pow(1 - r.probability, 1 / 3);
  const n = h > 0 ? Math.max(1, Math.ceil(Math.log(2) / h)) : null;
  return { ...r, label: n == null ? null : `Expected drop-off around instalment ${f.instalmentsSeen + n}` };
}

/** Recommended debit day: the day after the latest observed salary credit day (1-day buffer), capped to 28. */
export function recommendedDebitDay(salaryDay: number | null, currentDay: number): number {
  if (salaryDay == null) return currentDay;
  return Math.min(28, Math.max(1, salaryDay + 1));
}

/** ML-03 P(next debit bounces); label = recommended debit day. */
export function scoreBounce(f: SipFeatures) {
  const r = score(-3, [
    { feature: "bounces12m", label: `${f.bounces12m} bounce(s) in the last 12 months`, value: f.bounces12m, points: 1.2 * f.bounces12m },
    { feature: "salaryToDebitGap", label: gapLabel(f.salaryToDebitGap), value: f.salaryToDebitGap, points: f.salaryToDebitGap == null ? 0.3 : f.salaryToDebitGap < 0 ? 1.2 : f.salaryToDebitGap < 2 ? 0.4 : -0.3 },
    { feature: "streak", label: `${f.streak} consecutive clean instalments`, value: f.streak, points: -0.1 * Math.min(f.streak, 12) },
    { feature: "surplusRatio", label: "Monthly EMIs and SIPs exceed 70% of salary", value: f.monthlySalaryInr ? round3((f.monthlyEmiInr + f.existingSipsInr) / f.monthlySalaryInr) : null, points: f.monthlySalaryInr && (f.monthlyEmiInr + f.existingSipsInr) / f.monthlySalaryInr > 0.7 ? 0.8 : 0 },
  ]);
  return { ...r, label: String(recommendedDebitDay(f.salaryDay, f.debitDay)) };
}

/** Affordable step-up: (salary - EMIs - existing SIPs) x 20% prudent share, rounded down to Rs 500, capped at +50% of the SIP. */
export function affordableStepUp(f: Pick<SipFeatures, "monthlySalaryInr" | "monthlyEmiInr" | "existingSipsInr" | "amountInr">, share = 0.2): number {
  const surplus = f.monthlySalaryInr - f.monthlyEmiInr - f.existingSipsInr;
  if (surplus <= 0) return 0;
  const raw = Math.min(surplus * share, f.amountInr * 0.5);
  return Math.floor(raw / 500) * 500;
}

/**
 * ML-04 P(accepts a step-up); value = affordable step-up INR. Transparent rule (method "rules"), blended with the trained model in
 * sip-specs.ts as final = max(model, rule): a client with a clean paid streak (>= 11), a bonus in the last 90 days and affordable
 * surplus cash flow, with no bounces/skips and no negative interactions, is a strong candidate whatever the thin training history says.
 * Without a bonus the same client lands in the MEDIUM band; any bounce, skip or negative interaction removes the rule's lift entirely.
 */
export function scoreStepUp(f: SipFeatures) {
  const value = affordableStepUp(f);
  const clean = f.bounces12m === 0 && f.skips12m === 0 && f.negInteractions90d === 0;
  const tiny = f.monthlySalaryInr > 0 && f.amountInr / f.monthlySalaryInr < 0.05;
  const r = score(-2.2, [
    { feature: "streak", label: f.streak >= 11 ? `${f.streak} instalments paid in a row (clean streak)` : `${f.streak} consecutive clean instalments`, value: f.streak, points: clean ? (f.streak >= 11 ? 1.4 : Math.min(f.streak, 10) * 0.08) : 0 },
    { feature: "bonus90d", label: f.bonus90d ? "Bonus received in the last 90 days" : "No recent bonus", value: f.bonus90d, points: f.bonus90d && clean ? 1.3 : 0 },
    { feature: "surplusRatio", label: value > 0 ? `Surplus cash flow supports a Rs ${value.toLocaleString("en-IN")} step-up` : "No surplus cash flow after EMIs and SIPs", value, points: value > 0 ? 0.6 : -1.5 },
    { feature: "sipToSalary", label: "This SIP is a small share of monthly salary", value: f.monthlySalaryInr ? round3(f.amountInr / f.monthlySalaryInr) : null, points: tiny ? 0.3 : 0 },
    { feature: "bounces12m", label: `${f.bounces12m} bounce(s) in the last 12 months`, value: f.bounces12m, points: -0.8 * f.bounces12m },
    { feature: "negInteractions90d", label: `${f.negInteractions90d} complaint/negative interaction(s) in the last 90 days`, value: f.negInteractions90d, points: -0.5 * f.negInteractions90d },
  ]);
  return { ...r, value };
}
/** ML-05 P(renews at tenure end); only scored when tenure ends within 180 days. */
export function scoreRenewal(f: SipFeatures) {
  if (f.daysToTenureEnd == null || f.daysToTenureEnd < 0 || f.daysToTenureEnd > 180) return null;
  return score(0.2, [
    { feature: "streak", label: `${f.streak} consecutive clean instalments`, value: f.streak, points: Math.min(f.streak, 12) * 0.12 },
    { feature: "bounces12m", label: `${f.bounces12m} bounce(s) in the last 12 months`, value: f.bounces12m, points: -0.7 * f.bounces12m },
    { feature: "negInteractions90d", label: `${f.negInteractions90d} complaint/negative interaction(s) in 90 days`, value: f.negInteractions90d, points: -0.6 * f.negInteractions90d },
    { feature: "daysToTenureEnd", label: `Tenure ends in ${f.daysToTenureEnd} days`, value: f.daysToTenureEnd, points: 0 },
  ]);
}

export const SIP_SPECS: { modelId: string; target: PredictionTarget; horizonDays: number; purpose: string }[] = [
  { modelId: "ML-01", target: "SIP_NEXT_INSTALMENT", horizonDays: 35, purpose: "Probability the next SIP instalment clears" },
  { modelId: "ML-02", target: "SIP_STOP_90D", horizonDays: 90, purpose: "Probability the SIP is stopped or paused within 90 days" },
  { modelId: "ML-03", target: "SIP_BOUNCE_NEXT", horizonDays: 35, purpose: "Probability the next debit bounces, with a recommended debit day" },
  { modelId: "ML-04", target: "SIP_STEP_UP", horizonDays: 180, purpose: "Propensity to accept a step-up, with an affordable amount" },
  { modelId: "ML-05", target: "SIP_RENEWAL", horizonDays: 180, purpose: "Probability the SIP is renewed at tenure end" },
];

/** All five predictions for one SIP (pure; used by the batch scorer and the outlook). */
export function predictSip(f: SipFeatures, asOf: string): Prediction[] {
  const mk = (i: number, r: { probability: number; drivers: Driver[] }, extra: { value?: number | null; label?: string | null } = {}): Prediction => ({
    investorId: f.investorId, subjectType: "SIP", subjectId: f.sipId, target: SIP_SPECS[i].target, modelId: SIP_SPECS[i].modelId,
    version: SIP_MODEL_VERSION, asOf, horizonDays: SIP_SPECS[i].horizonDays, probability: r.probability, value: extra.value ?? null,
    label: extra.label ?? null, band: bandOf(r.probability), drivers: r.drivers, method: "rules", controlGroup: false,
  });
  const out: Prediction[] = [];
  out.push(mk(0, scoreNextInstalment(f)));
  const st = scoreStop90d(f);
  out.push(mk(1, st, { label: st.label }));
  const b = scoreBounce(f);
  out.push(mk(2, b, { label: b.label }));
  const su = scoreStepUp(f);
  out.push(mk(3, su, { value: su.value }));
  const rn = scoreRenewal(f);
  if (rn) out.push(mk(4, rn));
  return out;
}

/** Scores every active SIP as of `asOf`, registers the rules models and upserts app.predictions. Returns rows written. */
export async function scoreAllSipsRules(asOf: string = config.today): Promise<number> {
  // Register through the registry (never insert ACTIVE directly). Rules predictions are only written under an ACTIVE rules version:
  // when a trained model is already ACTIVE for that id, its own scoring path owns the predictions and the rules ones are skipped.
  const rulesVersion = new Map<string, number>();
  for (const s of SIP_SPECS) {
    const cur = await activeModel(s.modelId);
    if (cur) { if (cur.method === "rules") rulesVersion.set(s.modelId, cur.version); continue; }
    const card = { purpose: s.purpose, target: s.target, horizonDays: s.horizonDays, data: "SIP history, cash flows and interactions", features: FEATURE_NAMES.map((n) => ({ name: n, label: n })), method: "points-based rules (log-odds)", metrics: { n: 0, positives: 0 }, limitations: ["Rules scorer; not yet trained"], fairness: "No protected attributes used", owner: "Yash" };
    const reg = await registerModel({
      modelId: s.modelId, target: s.target, method: "rules", horizonDays: s.horizonDays, features: FEATURE_NAMES, params: {}, trainedFrom: null, trainedTo: null, testFrom: null,
      metrics: { n: 0, positives: 0, notes: "Rules scorer; not yet trained" }, card, activate: true, activatedBy: "system",
    } as any);
    if (reg.activated) rulesVersion.set(s.modelId, reg.version);
  }  const feats = (await loadSipFeatures(asOf)).filter((f) => f.status === "ACTIVE");
  let n = 0;
  for (const f of feats) {
    for (const p0 of predictSip(f, asOf)) {
      const rv = rulesVersion.get(p0.modelId);
      if (rv == null) continue;
      const p = { ...p0, version: rv };
      await q(
        `INSERT INTO app.predictions (investor_id, subject_type, subject_id, target, model_id, version, as_of, horizon_days, probability, value, label, band, drivers, method, control_group)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15)
         ON CONFLICT (investor_id, target, subject_type, subject_id, as_of, model_id, version) DO UPDATE SET probability = EXCLUDED.probability,
           value = EXCLUDED.value, label = EXCLUDED.label, band = EXCLUDED.band, drivers = EXCLUDED.drivers, method = EXCLUDED.method`,
        [p.investorId, p.subjectType, p.subjectId, p.target, p.modelId, p.version, p.asOf, p.horizonDays, p.probability, p.value, p.label, p.band, JSON.stringify(p.drivers), p.method, p.controlGroup],
      );
      n++;
    }
  }
  return n;
}

/**
 * Trains ML-01..ML-05 on the point-in-time SIP panel (predict/ml trainAndScore) and writes predictions as of config.today.
 * Any spec that fails to train falls back to the transparent rules scorer for that target. For a non-today asOf the
 * trained path is skipped (the engine always scores "today") and the rules path is used.
 */
export async function scoreAllSips(asOf: string = config.today): Promise<number> {
  if (asOf !== config.today) return scoreAllSipsRules(asOf);
  const { SIP_TARGET_SPECS } = await import("./sip-specs.js");
  const { trainAndScore } = await import("../ml/index.js");
  let n = 0;
  let failed = false;
  for (const spec of SIP_TARGET_SPECS) {
    try {
      n += (await trainAndScore(spec)).scored;
    } catch (e) {
      console.error(`[sip] ${spec.modelId} training failed, using rules: ${(e as Error).message}`);
      failed = true;
    }
  }
  return failed ? Math.max(n, await scoreAllSipsRules(asOf)) : n;
}

export interface SipOutlook {
  sipId: string;
  schemeName: string;
  amountInr: number;
  debitDay: number;
  status: string;
  streak: number;
  nextInstalment: { probability: number; band: string; drivers: Driver[] };
  stopRisk: { probability: number; band: string; drivers: Driver[]; expectedDropOff: string | null };
  bounceRisk: { probability: number; band: string; drivers: Driver[]; recommendedDebitDay: number };
  stepUp: { probability: number; band: string; drivers: Driver[]; affordableInr: number; surplusInr: number };
  renewal: { probability: number; band: string; drivers: Driver[] } | null;
  last12: SipFeatures["last12"];
  asOf: string;
  method: "rules" | "model";
  modelVersion: number;
}

/** Per-SIP outlook for the UI and chat tools. Permission-checked: VIEW_PORTFOLIO_DATA and investor scope. */
export async function getSipOutlook(p: Principal, investorId: string, sipId?: string, asOf: string = config.today): Promise<SipOutlook[]> {
  if (!investorId || typeof investorId !== "string") throw Object.assign(new Error("investorId is required"), { statusCode: 400 });
  requireCap(p, "VIEW_PORTFOLIO_DATA");
  await assertInvestor(p, investorId);
  const feats = await loadSipFeatures(asOf, { investorId, sipId });
  if (sipId && !feats.length) throw Object.assign(new Error(`SIP ${sipId} not found for investor ${investorId}`), { statusCode: 404 });
  const stored = await q<any>(
    `SELECT DISTINCT ON (subject_id, target) subject_id, target, probability, band, drivers, label, value, method, version FROM app.predictions
     WHERE investor_id = $1 AND subject_type = 'SIP' AND as_of <= $2 AND ($3::text IS NULL OR subject_id = $3) ORDER BY subject_id, target, as_of DESC, version DESC`,
    [investorId, asOf, sipId ?? null],
  );
  const st0 = new Map(stored.map((r) => [`${r.subject_id}|${r.target}`, r]));
  return feats.map((f) => {
    const sv = (t: string) => st0.get(`${f.sipId}|${t}`);
    const ov = <T extends { probability: number; drivers: Driver[] }>(t: string, r: T): T => {
      const s = sv(t);
      return s && s.method === "model" ? { ...r, probability: Number(s.probability), drivers: s.drivers ?? r.drivers } : r;
    };
    const nx = ov("SIP_NEXT_INSTALMENT", scoreNextInstalment(f)), st = ov("SIP_STOP_90D", scoreStop90d(f)), b = ov("SIP_BOUNCE_NEXT", scoreBounce(f)), su = ov("SIP_STEP_UP", scoreStepUp(f)), rn0 = scoreRenewal(f), rn = rn0 && ov("SIP_RENEWAL", rn0);
    const method = stored.some((r) => r.subject_id === f.sipId && r.method === "model") ? "model" : "rules";
    const w = (r: { probability: number; drivers: Driver[] }) => ({ probability: r.probability, band: bandOf(r.probability), drivers: r.drivers });
    return {
      sipId: f.sipId, schemeName: f.schemeName, amountInr: f.amountInr, debitDay: f.debitDay, status: f.status, streak: f.streak,
      nextInstalment: w(nx),
      stopRisk: { ...w(st), expectedDropOff: st.label },
      bounceRisk: { ...w(b), recommendedDebitDay: Number(b.label) },
      stepUp: { ...w(su), affordableInr: su.value, surplusInr: Math.max(0, Math.round(f.monthlySalaryInr - f.monthlyEmiInr - f.existingSipsInr)) },
      renewal: rn ? w(rn) : null,
      last12: f.last12, asOf, method, modelVersion: SIP_MODEL_VERSION,
    };
  });
}
