// Retention models ML-06..ML-10 (docs/SECUREA_PREDICTIVE_ONE_STOP_SHOP.md):
//   ML-06 ATTRITION_90D, ML-07 MONEY_AT_RISK, ML-08 TRANSFER_OUT_90D, ML-09 COMPLAINT_90D, ML-10 RELATIONSHIP_HEALTH.
// Method in this version: transparent point-based rules (method "rules"), mapped to a probability with a logistic link.
// The ML engine (predict/ml) was not available when this was written; RETENTION_SPECS carries the feature builders so the
// engine can fit logistic models on the same point-in-time features once enough labelled positives exist.
// All features are point-in-time: every query only reads rows dated on or before asOf. No protected attributes are used.
import { q, getDb } from "../../db/client.js";
import { config } from "../../config.js";
import { accessibleInvestors, assertInvestor, maskPii, requireCap, type Principal } from "../../auth/principal.js";
import { bandOf, PROTECTED_FEATURES, type Driver, type Prediction, type PredictionTarget } from "../types.js";
import { assertNoProtected } from "../ml/fairness.js";
import { activeModel, addDays, registerModel, trainAndScore, writePredictions, type PanelRow, type TargetSpec } from "../ml/index.js";

export const RETENTION_VERSION = 1;
export const RETENTION_MODEL_IDS = {
  ATTRITION_90D: "ML-06",
  MONEY_AT_RISK: "ML-07",
  TRANSFER_OUT_90D: "ML-08",
  COMPLAINT_90D: "ML-09",
  RELATIONSHIP_HEALTH: "ML-10",
} as const satisfies Partial<Record<PredictionTarget, string>>;

/** Point-in-time retention features for one investor. */
export interface RetentionFeatures {
  investorId: string;
  asOf: string;
  aumInr: number;
  drawdownPct: number; // % below the 12-month NAV peak (>= 0)
  negativeMonths6: number; // of the last 6 month-ends, how many showed a NAV fall net of flows
  belowBenchmarkMonths6: number; // of the last 6 months, how many the client's flow-adjusted return trailed the portfolio benchmark
  return6mPct: number | null; // 6-month NAV change net of flows, %
  complaints90: number;
  unresolved90: number;
  avgSentiment90: number | null; // -1..1
  contacts90: number;
  contactsPrev90: number;
  statementRequests90: number;
  transferRequests90: number;
  competitorMentions90: number;
  daysSinceLogin: number | null;
  redemptions365: number;
}

export const FEATURE_LABELS: Record<keyof Omit<RetentionFeatures, "investorId" | "asOf">, string> = {
  aumInr: "Assets under management (INR)",
  drawdownPct: "Drawdown from 12-month peak (%)",
  negativeMonths6: "Months with a portfolio fall, last 6",
  belowBenchmarkMonths6: "Months behind the benchmark, last 6",
  return6mPct: "6-month portfolio return (%)",
  complaints90: "Complaints in last 90 days",
  unresolved90: "Unresolved requests in last 90 days",
  avgSentiment90: "Average note sentiment, last 90 days",
  contacts90: "Contacts in last 90 days",
  contactsPrev90: "Contacts in the 90 days before that",
  statementRequests90: "Statement / CAS requests, last 90 days",
  transferRequests90: "Transfer requests, last 90 days",
  competitorMentions90: "Competitor mentions in notes, last 90 days",
  daysSinceLogin: "Days since last portal login",
  redemptions365: "Redemptions in last 12 months",
};
assertNoProtectedLocal(Object.keys(FEATURE_LABELS));

function assertNoProtectedLocal(names: string[]) {
  assertNoProtected(names);
}

// â”€â”€ Scoring â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
interface Point { feature: string; label: string; points: number; value: number | string | null }
const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));
const round = (x: number, d = 4) => Math.round(x * 10 ** d) / 10 ** d;

/** Points -> probability: p = sigmoid(intercept + sum(points)). Top 3 positive contributions become the reasons. */
function toScore(intercept: number, pts: Point[]): { probability: number; drivers: Driver[] } {
  const z = intercept + pts.reduce((s, p) => s + p.points, 0);
  const drivers = pts
    .filter((p) => p.points > 0)
    .sort((a, b) => b.points - a.points)
    .slice(0, 3)
    .map((p) => ({ feature: p.feature, label: p.label, value: p.value, contribution: round(p.points, 3) }));
  return { probability: round(sigmoid(z)), drivers };
}

const bmMonths = (f: RetentionFeatures) => f.belowBenchmarkMonths6 ?? f.negativeMonths6;
const contactDrop =(f: RetentionFeatures) => (f.contactsPrev90 > 0 ? Math.max(0, (f.contactsPrev90 - f.contacts90) / f.contactsPrev90) : 0);

/** ML-06: P(redemption / attrition within 90 days). Intercept gives ~5% for a client with no risk signals. */
export function scoreAttrition(f: RetentionFeatures) {
  const pts: Point[] = [
    { feature: "belowBenchmarkMonths6", label: `Behind the benchmark in ${bmMonths(f)} of the last 6 months`, points: bmMonths(f) >= 3 ? 0.45 * bmMonths(f) : 0, value: bmMonths(f) },
    { feature: "drawdownPct", label: `Portfolio is ${f.drawdownPct.toFixed(1)}% below its 12-month peak`, points: Math.min(2, f.drawdownPct / 5), value: round(f.drawdownPct, 2) },
    { feature: "return6mPct", label: `6-month return ${f.return6mPct?.toFixed(1)}%`, points: f.return6mPct != null && f.return6mPct < 0 ? Math.min(1.5, -f.return6mPct / 5) : 0, value: f.return6mPct },
    { feature: "complaints90", label: `${f.complaints90} complaint(s) in the last 90 days`, points: 1.0 * Math.min(3, f.complaints90), value: f.complaints90 },
    { feature: "avgSentiment90", label: `Negative tone in recent notes (avg ${f.avgSentiment90?.toFixed(2)})`, points: f.avgSentiment90 != null && f.avgSentiment90 < -0.1 ? 3 * -f.avgSentiment90 : 0, value: f.avgSentiment90 },
    { feature: "contactsDrop", label: `Contact fell from ${f.contactsPrev90} to ${f.contacts90} in 90 days`, points: 1.2 * contactDrop(f), value: f.contacts90 },
    { feature: "unresolved90", label: `${f.unresolved90} unresolved request(s)`, points: 0.5 * Math.min(3, f.unresolved90), value: f.unresolved90 },
    { feature: "redemptions365", label: `${f.redemptions365} redemption(s) in the last 12 months`, points: 0.6 * Math.min(3, f.redemptions365), value: f.redemptions365 },
    { feature: "transferRequests90", label: `${f.transferRequests90} transfer request(s)`, points: 1.5 * Math.min(2, f.transferRequests90), value: f.transferRequests90 },
  ];
  return toScore(-3.0, pts);
}

/** ML-08: P(transfers assets out within 90 days). */
export function scoreTransferOut(f: RetentionFeatures) {
  const pts: Point[] = [
    { feature: "transferRequests90", label: `${f.transferRequests90} transfer request(s) in the last 90 days`, points: 3.0 * Math.min(2, f.transferRequests90), value: f.transferRequests90 },
    { feature: "statementRequests90", label: `${f.statementRequests90} statement / CAS request(s)`, points: 0.8 * Math.min(3, f.statementRequests90), value: f.statementRequests90 },
    { feature: "competitorMentions90", label: `Competitor mentioned ${f.competitorMentions90} time(s) in notes`, points: 1.2 * Math.min(2, f.competitorMentions90), value: f.competitorMentions90 },
    { feature: "daysSinceLogin", label: `No portal login for ${f.daysSinceLogin} days`, points: f.daysSinceLogin != null && f.daysSinceLogin > 90 ? Math.min(1, (f.daysSinceLogin - 90) / 90) : 0, value: f.daysSinceLogin },
    { feature: "avgSentiment90", label: `Negative tone in recent notes (avg ${f.avgSentiment90?.toFixed(2)})`, points: f.avgSentiment90 != null && f.avgSentiment90 < -0.1 ? 1.5 * -f.avgSentiment90 : 0, value: f.avgSentiment90 },
  ];
  return toScore(-3.5, pts);
}

/** ML-09: P(complaint within 90 days). */
export function scoreComplaint(f: RetentionFeatures) {
  const pts: Point[] = [
    { feature: "complaints90", label: `${f.complaints90} complaint(s) already in the last 90 days`, points: 1.2 * Math.min(3, f.complaints90), value: f.complaints90 },
    { feature: "unresolved90", label: `${f.unresolved90} unresolved request(s)`, points: 0.9 * Math.min(3, f.unresolved90), value: f.unresolved90 },
    { feature: "avgSentiment90", label: `Negative tone in recent notes (avg ${f.avgSentiment90?.toFixed(2)})`, points: f.avgSentiment90 != null && f.avgSentiment90 < -0.1 ? 3 * -f.avgSentiment90 : 0, value: f.avgSentiment90 },
    { feature: "drawdownPct", label: `Portfolio is ${f.drawdownPct.toFixed(1)}% below its 12-month peak`, points: Math.min(1, f.drawdownPct / 10), value: round(f.drawdownPct, 2) },
  ];
  return toScore(-3.2, pts);
}

/**
 * ML-10 relationship health 0..100. Documented weights (sum 100):
 *   performance 30 (drawdown, negative months), service 25 (complaints, unresolved), sentiment 20,
 *   engagement 15 (contact trend, logins), loyalty 10 (no redemptions / transfer signals).
 */
export const HEALTH_WEIGHTS = { performance: 30, service: 25, sentiment: 20, engagement: 15, loyalty: 10 } as const;
export function healthComponents(f: RetentionFeatures): Record<keyof typeof HEALTH_WEIGHTS, number> {
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  return {
    performance: clamp(1 - f.drawdownPct / 20 - bmMonths(f) / 12),
    service: clamp(1 - f.complaints90 / 3 - f.unresolved90 / 6),
    sentiment: f.avgSentiment90 == null ? 0.6 : clamp((f.avgSentiment90 + 1) / 2),
    engagement: clamp(1 - contactDrop(f) - (f.daysSinceLogin != null && f.daysSinceLogin > 90 ? 0.3 : 0)),
    loyalty: clamp(1 - f.redemptions365 / 3 - f.transferRequests90 / 1 - f.statementRequests90 / 6),
  };
}
export function healthScore(f: RetentionFeatures): number {
  const c = healthComponents(f);
  return Math.round((Object.keys(HEALTH_WEIGHTS) as (keyof typeof HEALTH_WEIGHTS)[]).reduce((s, k) => s + HEALTH_WEIGHTS[k] * c[k], 0));
}
/** Trend from the score 3 months earlier: a move of 5 points or more counts. */
export const trendOf = (now: number, before: number | null): "UP" | "FLAT" | "DOWN" =>
  before == null ? "FLAT" : now - before >= 5 ? "UP" : before - now >= 5 ? "DOWN" : "FLAT";

/** Builds all five predictions for one investor. */
export function predictRetention(f: RetentionFeatures, healthBefore: number | null = null): Prediction[] {
  const base = { investorId: f.investorId, subjectType: "INVESTOR" as const, subjectId: f.investorId, version: RETENTION_VERSION, asOf: f.asOf, method: "rules" as const, controlGroup: false };
  const att = scoreAttrition(f);
  const tr = scoreTransferOut(f);
  const cp = scoreComplaint(f);
  const h = healthScore(f);
  const comps = healthComponents(f);
  const weakest = (Object.keys(comps) as (keyof typeof comps)[]).sort((a, b) => comps[a] - comps[b]).slice(0, 3);
  return [
    { ...base, target: "ATTRITION_90D", modelId: RETENTION_MODEL_IDS.ATTRITION_90D, horizonDays: 90, probability: att.probability, value: null, label: null, band: bandOf(att.probability), drivers: att.drivers },
    { ...base, target: "MONEY_AT_RISK", modelId: RETENTION_MODEL_IDS.MONEY_AT_RISK, horizonDays: 90, probability: att.probability, value: Math.round(att.probability * f.aumInr), label: null, band: bandOf(att.probability), drivers: att.drivers },
    { ...base, target: "TRANSFER_OUT_90D", modelId: RETENTION_MODEL_IDS.TRANSFER_OUT_90D, horizonDays: 90, probability: tr.probability, value: null, label: null, band: bandOf(tr.probability), drivers: tr.drivers },
    { ...base, target: "COMPLAINT_90D", modelId: RETENTION_MODEL_IDS.COMPLAINT_90D, horizonDays: 90, probability: cp.probability, value: null, label: null, band: bandOf(cp.probability), drivers: cp.drivers },
    {
      ...base, target: "RELATIONSHIP_HEALTH", modelId: RETENTION_MODEL_IDS.RELATIONSHIP_HEALTH, horizonDays: null, probability: null, value: h, label: trendOf(h, healthBefore), band: null,
      drivers: weakest.map((k) => ({ feature: k, label: `${k} component ${Math.round(comps[k] * 100)}/100 (weight ${HEALTH_WEIGHTS[k]})`, value: round(comps[k], 3), contribution: round(HEALTH_WEIGHTS[k] * comps[k], 2) })),
    },
  ];
}

// â”€â”€ Point-in-time features from the database â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
/** Runs a feature query; a missing table (data not loaded yet) yields no rows rather than failing the whole build. */
async function safe<T>(sql: string, params: unknown[]): Promise<T[]> {
  try {
    return await q<T>(sql, params);
  } catch (e: any) {
    if (e?.code === "42P01" || e?.code === "42703") return [];
    throw e;
  }
}

export async function buildFeatures(asOf: string, investorIds?: string[]): Promise<RetentionFeatures[]> {
  const ids = investorIds ?? (await safe<{ investor_id: string }>("SELECT investor_id FROM investor_master ORDER BY 1", [])).map((r) => r.investor_id);
  if (!ids.length) return [];
  // NAV by month-end per investor (v_nav), last 12 months up to asOf, plus external flows per month.
  const navs = await safe<{ investor_id: string; d: string; nav: number }>(
    `SELECT investor_id, as_of_date::text AS d, SUM(nav)::float8 AS nav FROM v_nav
     WHERE investor_id = ANY($1::text[]) AND as_of_date <= $2::date AND as_of_date > $2::date - interval '13 months' GROUP BY 1, 2 ORDER BY 1, 2`,
    [ids, asOf],
  );
  const flows = await safe<{ investor_id: string; m: string; f: number; outs: number }>(
    `SELECT t.investor_id, to_char(t.trade_date, 'YYYY-MM') AS m,
            SUM(CASE WHEN t.txn_type = 'CAPITAL_INFLOW' THEN ABS(t.net_amount) ELSE -ABS(t.net_amount) END)::float8 AS f,
            COUNT(*) FILTER (WHERE t.txn_type IN ('CAPITAL_OUTFLOW','REDEMPTION'))::int AS outs
     FROM transactions t
     WHERE t.investor_id = ANY($1::text[]) AND t.txn_type IN ('CAPITAL_INFLOW','CAPITAL_OUTFLOW','REDEMPTION')
       AND t.trade_date <= $2::date AND t.trade_date > $2::date - interval '365 days' GROUP BY 1, 2`,
    [ids, asOf],
  );
  const inter = await safe<any>(
    `SELECT investor_id,
       COUNT(*) FILTER (WHERE kind = 'COMPLAINT' AND ts > $2::date - 90)::int AS complaints90,
       COUNT(*) FILTER (WHERE kind IN ('COMPLAINT','SERVICE_REQUEST') AND resolved IS FALSE AND ts > $2::date - 90)::int AS unresolved90,
       AVG(sentiment) FILTER (WHERE ts > $2::date - 90)::float8 AS sent90,
       COUNT(*) FILTER (WHERE kind IN ('CONTACT','REVIEW') AND ts > $2::date - 90)::int AS contacts90,
       COUNT(*) FILTER (WHERE kind IN ('CONTACT','REVIEW') AND ts > $2::date - 180 AND ts <= $2::date - 90)::int AS contacts_prev90,
       COUNT(*) FILTER (WHERE kind = 'STATEMENT_REQUEST' AND ts > $2::date - 90)::int AS stmt90,
       COUNT(*) FILTER (WHERE kind = 'TRANSFER_REQUEST' AND ts > $2::date - 90)::int AS transfer90,
       COUNT(*) FILTER (WHERE ts > $2::date - 90 AND ('competitor' = ANY(topics) OR summary ILIKE '%competitor%' OR summary ILIKE '%other advis%' OR summary ILIKE '%moving to%'))::int AS competitor90,
       ($2::date - MAX(ts) FILTER (WHERE kind = 'LOGIN')::date)::int AS days_since_login
     FROM app.interactions WHERE investor_id = ANY($1::text[]) AND ts < $2::date + 1 GROUP BY 1`,
    [ids, asOf],
  );
  // Each investor's benchmark = benchmark of the portfolio holding their largest account NAV at asOf.
  const bmRows = await safe<{ investor_id: string; benchmark_id: string }>(
    `SELECT DISTINCT ON (v.investor_id) v.investor_id, pm.benchmark_id
     FROM v_nav v JOIN portfolio_master pm ON pm.portfolio_id = v.portfolio_id
     WHERE v.investor_id = ANY($1::text[]) AND v.as_of_date <= $2::date AND v.as_of_date > $2::date - 45 AND pm.benchmark_id IS NOT NULL
     ORDER BY v.investor_id, v.nav DESC`,
    [ids, asOf],
  );
  const bmOf = new Map(bmRows.map((r) => [r.investor_id, r.benchmark_id]));
  const levelRows = bmRows.length
    ? await safe<{ benchmark_id: string; d: string; lvl: number }>(
        `SELECT benchmark_id, level_date::text AS d, index_level::float8 AS lvl FROM benchmark_levels
         WHERE benchmark_id = ANY($1::text[]) AND level_date <= $2::date AND level_date > $2::date - interval '14 months' ORDER BY 1, 2`,
        [[...new Set(bmRows.map((r) => r.benchmark_id))], asOf],
      )
    : [];
  const levels = new Map<string, { d: string; lvl: number }[]>();
  for (const r of levelRows) (levels.get(r.benchmark_id) ?? levels.set(r.benchmark_id, []).get(r.benchmark_id)!).push({ d: r.d, lvl: r.lvl });
  /** Last benchmark level on or before date d (series is sorted ascending). */
  const levelOn = (b: string, d: string): number | null => {
    const s = levels.get(b);
    if (!s) return null;
    let v: number | null = null;
    for (const p of s) { if (p.d <= d) v = p.lvl; else break; }
    return v;
  };
  const byInv = <T extends { investor_id: string }>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) (m.get(r.investor_id) ?? m.set(r.investor_id, []).get(r.investor_id)!).push(r);
    return m;
  };
  const navMap = byInv(navs);
  const flowMap = byInv(flows);
  const interMap = new Map(inter.map((r: any) => [r.investor_id, r]));

  return ids.map((id) => {
    const series = navMap.get(id) ?? [];
    const fl = flowMap.get(id) ?? [];
    const flowIn = (d: string) => fl.filter((x) => x.m === d.slice(0, 7)).reduce((s, x) => s + x.f, 0);
    const aum = series.length ? series[series.length - 1].nav : 0;
    // Flow-adjusted peak: compare each NAV against the running peak after removing later net flows (approximation).
    const peak = series.reduce((m, r) => Math.max(m, r.nav), 0);
    const netFlowsSincePeak = (() => {
      const pi = series.findIndex((r) => r.nav === peak);
      return series.slice(pi + 1).reduce((s, r) => s + flowIn(r.d), 0);
    })();
    const drawdown = peak > 0 ? Math.max(0, ((peak + netFlowsSincePeak - aum) / peak) * 100) : 0;
    const last7 = series.slice(-7);
    let neg = 0;
    for (let i = 1; i < last7.length; i++) if (last7[i].nav - flowIn(last7[i].d) < last7[i - 1].nav) neg++;
    // Months behind the benchmark: flow-adjusted portfolio return behind the benchmark's return over the same month.
    let below = 0;
    const bench = bmOf.get(id);
    for (let i = 1; i < last7.length; i++) {
      const prev = last7[i - 1];
      const invRet = prev.nav > 0 ? (last7[i].nav - flowIn(last7[i].d)) / prev.nav - 1 : 0;
      const l0 = bench ? levelOn(bench, prev.d) : null;
      const l1 = bench ? levelOn(bench, last7[i].d) : null;
      const benchRet = l0 && l1 ? l1 / l0 - 1 : 0; // no benchmark data: compare with zero (a fall)
      if (invRet < benchRet - 0.0025) below++; // behind by more than 0.25 percentage points
    }
    const s6 = last7.length >= 2 ? last7[0] : null;
    const ret6 = s6 && s6.nav > 0 ? ((aum - last7.slice(1).reduce((s, r) => s + flowIn(r.d), 0) - s6.nav) / s6.nav) * 100 : null;
    const it: any = interMap.get(id) ?? {};
    return {
      investorId: id,
      asOf,
      aumInr: Math.round(aum),
      drawdownPct: round(drawdown, 2),
      negativeMonths6: neg,
      belowBenchmarkMonths6: below,
      return6mPct: ret6 == null ? null : round(ret6, 2),
      complaints90: it.complaints90 ?? 0,
      unresolved90: it.unresolved90 ?? 0,
      avgSentiment90: it.sent90 ?? null,
      contacts90: it.contacts90 ?? 0,
      contactsPrev90: it.contacts_prev90 ?? 0,
      statementRequests90: it.stmt90 ?? 0,
      transferRequests90: it.transfer90 ?? 0,
      competitorMentions90: it.competitor90 ?? 0,
      daysSinceLogin: it.days_since_login ?? null,
      redemptions365: fl.reduce((s, x) => s + (x.outs ?? 0), 0),
    };
  });
}

const minus3Months = (d: string) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCMonth(t.getUTCMonth() - 3);
  return t.toISOString().slice(0, 10);
};

// â”€â”€ Trained retention models (ML engine) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// ATTRITION_90D / TRANSFER_OUT_90D / COMPLAINT_90D are fitted by predict/ml trainAndScore on a month-end point-in-time panel
// (features from data <= asOf, labels from (asOf, asOf + 90d]); the rules above are the fallback when outcomes are too few.
// MONEY_AT_RISK and RELATIONSHIP_HEALTH are formula models (post-steps) registered as composite/formula.
const HORIZON = 90;

export const RETENTION_FEATURES = [
  "aumLog", "drawdownPct", "belowBenchmarkMonths6", "return6mPct", "complaints90", "unresolved90", "avgSentiment90",
  "contactDrop", "contacts90", "statementRequests90", "transferRequests90", "competitorMentions90", "daysSinceLogin", "redemptions365",
] as const;

/** Plain-language reasons shown to RMs. */
export function retentionFeatureLabel(name: string, v: number): string {
  const n = (x: number, d = 1) => (Math.round(x * 10 ** d) / 10 ** d).toString();
  switch (name) {
    case "aumLog": return `Relationship size is about INR ${n(Math.exp(v) / 1e5)} lakh`;
    case "drawdownPct": return `Portfolio is ${n(v)}% below its 12-month peak`;
    case "belowBenchmarkMonths6": return `Behind the benchmark in ${n(v, 0)} of the last 6 months`;
    case "return6mPct": return `6-month portfolio return is ${n(v)}%`;
    case "complaints90": return `${n(v, 0)} complaint(s) in the last 90 days`;
    case "unresolved90": return `${n(v, 0)} unresolved request(s) in the last 90 days`;
    case "avgSentiment90": return `Average tone of recent notes is ${n(v, 2)} (negative is worse)`;
    case "contactDrop": return `Contact with the client fell by ${n(v * 100, 0)}% versus the previous 90 days`;
    case "contacts90": return `${n(v, 0)} contact(s) in the last 90 days`;
    case "statementRequests90": return `${n(v, 0)} statement / CAS request(s) in the last 90 days`;
    case "transferRequests90": return `${n(v, 0)} transfer request(s) in the last 90 days`;
    case "competitorMentions90": return `Another advisor mentioned ${n(v, 0)} time(s) in recent notes`;
    case "daysSinceLogin": return `No portal login for ${n(v, 0)} days`;
    case "redemptions365": return `${n(v, 0)} redemption(s) in the last 12 months`;
    default: return name;
  }
}

const toVector = (f: RetentionFeatures): number[] => [
  Math.log(Math.max(1, f.aumInr)), f.drawdownPct, bmMonths(f), f.return6mPct ?? 0, f.complaints90, f.unresolved90, f.avgSentiment90 ?? 0,
  contactDrop(f), f.contacts90, f.statementRequests90, f.transferRequests90, f.competitorMentions90,
  Math.min(365, f.daysSinceLogin ?? 180), f.redemptions365,
];

const panelCache = new Map<string, { at: number; p: Promise<{ asOf: string; f: RetentionFeatures }[]> }>();
export const clearRetentionPanelCache = () => panelCache.clear();

/** Month-end features for every funded investor, using only data <= asOf. Shared by the three specs within a training run. */
function featurePanel(dates: string[]) {
  const key = dates.join(",");
  const hit = panelCache.get(key);
  if (hit && Date.now() - hit.at < 120_000) return hit.p;
  const p = (async () => {
    const out: { asOf: string; f: RetentionFeatures }[] = [];
    for (const asOf of dates) for (const f of await buildFeatures(asOf)) if (f.aumInr > 0) out.push({ asOf, f });
    return out;
  })();
  panelCache.set(key, { at: Date.now(), p });
  p.catch(() => panelCache.delete(key));
  return p;
}

interface Events { outs: Map<string, string[]>; complaints: Map<string, string[]>; transfers: Map<string, string[]>; statements: Map<string, string[]> }
const push = (m: Map<string, string[]>, k: string, d: string) => (m.get(k) ?? m.set(k, []).get(k)!).push(d);

/** Outcome events in (lo, hi]. */
async function loadEvents(lo: string, hi: string): Promise<Events> {
  const ev: Events = { outs: new Map(), complaints: new Map(), transfers: new Map(), statements: new Map() };
  const outs = await safe<{ investor_id: string; d: string }>(
    `SELECT investor_id, trade_date::text AS d FROM transactions WHERE txn_type IN ('CAPITAL_OUTFLOW','REDEMPTION') AND trade_date > $1::date AND trade_date <= $2::date`, [lo, hi]);
  for (const r of outs) push(ev.outs, r.investor_id, r.d);
  const ints = await safe<{ investor_id: string; d: string; kind: string }>(
    `SELECT investor_id, ts::date::text AS d, kind FROM app.interactions WHERE kind IN ('COMPLAINT','TRANSFER_REQUEST','STATEMENT_REQUEST') AND ts::date > $1::date AND ts::date <= $2::date`, [lo, hi]);
  for (const r of ints) push(r.kind === "COMPLAINT" ? ev.complaints : r.kind === "TRANSFER_REQUEST" ? ev.transfers : ev.statements, r.investor_id, r.d);
  return ev;
}

const within = (ds: string[] | undefined, lo: string, hi: string) => (ds ?? []).filter((d) => d > lo && d <= hi);
type Labeler = (ev: Events, id: string, asOf: string, end: string) => 0 | 1;
const LABELERS: Record<"ATTRITION_90D" | "TRANSFER_OUT_90D" | "COMPLAINT_90D", Labeler> = {
  ATTRITION_90D: (ev, id, a, e) => (within(ev.outs.get(id), a, e).length ? 1 : 0),
  COMPLAINT_90D: (ev, id, a, e) => (within(ev.complaints.get(id), a, e).length ? 1 : 0),
  // A transfer request that is followed by an outflow, or accompanied by a statement request, in the window.
  TRANSFER_OUT_90D: (ev, id, a, e) => {
    const tr = within(ev.transfers.get(id), a, e).sort();
    if (!tr.length) return 0;
    return within(ev.outs.get(id), a, e).some((d) => d >= tr[0]) || within(ev.statements.get(id), a, e).length ? 1 : 0;
  },
};

const rowOf = (f: RetentionFeatures, asOf: string, y?: 0 | 1): PanelRow => ({
  investorId: f.investorId, subjectId: f.investorId, asOf, x: toVector(f), raw: f as unknown as PanelRow["raw"], ...(y === undefined ? {} : { y }),
});

function makeSpec(modelId: string, target: keyof typeof LABELERS, scorer: (f: RetentionFeatures) => { probability: number; drivers: Driver[] }, purpose: string, minPositives?: number): TargetSpec {
  const label = LABELERS[target];
  return {
    modelId, target, horizonDays: HORIZON, method: "logistic", subjectType: "INVESTOR", featureNames: [...RETENTION_FEATURES],
    featureLabels: retentionFeatureLabel, purpose, minPositives,
    dataNote: "Month-end point-in-time panel of funded investors: v_nav, transactions (incl. redemptions), app.interactions, benchmark_levels; labels from the following 90 days.",
    limitations: ["Trained on synthetic demo behaviour data", "Unresolved-request flag reflects the latest status, not the status on the as-of date", "Estimates, not certainties; an RM decides every action"],
    rulesFallback: (row) => scorer(row.raw as unknown as RetentionFeatures),
    async buildPanel(dates) {
      if (!dates.length) return [];
      const base = await featurePanel(dates);
      const ev = await loadEvents(dates[0], addDays(dates[dates.length - 1], HORIZON));
      return base.map(({ asOf, f }) => rowOf(f, asOf, label(ev, f.investorId, asOf, addDays(asOf, HORIZON))));
    },
    async scoreRows(asOf) {
      return (await buildFeatures(asOf)).filter((f) => f.aumInr > 0).map((f) => rowOf(f, asOf));
    },
  };
}

export const RETENTION_TARGET_SPECS: TargetSpec[] = [
  makeSpec(RETENTION_MODEL_IDS.ATTRITION_90D, "ATTRITION_90D", scoreAttrition, "Estimate which clients are likely to redeem or withdraw capital within 90 days, so an RM can hold a save conversation."),
  makeSpec(RETENTION_MODEL_IDS.TRANSFER_OUT_90D, "TRANSFER_OUT_90D", scoreTransferOut, "Estimate which clients are likely to move their assets to another provider within 90 days. Falls back to transparent rules while there are too few transfer outcomes to train.", 100),
  makeSpec(RETENTION_MODEL_IDS.COMPLAINT_90D, "COMPLAINT_90D", scoreComplaint, "Estimate which clients are likely to raise a complaint within 90 days."),
];

// â”€â”€ Formula models (post-steps) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
async function ensureFormulaModel(target: "MONEY_AT_RISK" | "RELATIONSHIP_HEALTH"): Promise<number> {
  const modelId = RETENTION_MODEL_IDS[target];
  const [cur] = await q<{ version: number }>(
    "SELECT version FROM app.model_registry WHERE model_id = $1 AND status = 'ACTIVE' AND method IN ('composite','formula')", [modelId]);
  if (cur) return cur.version;
  const mar = target === "MONEY_AT_RISK";
  const notes = mar
    ? "Formula model, not trained: money at risk = P(attrition within 90 days, from ATTRITION_90D) x current AUM (INR). Quality follows ATTRITION_90D."
    : "Composite formula, not trained: weighted 0-100 score (performance 30, service 25, sentiment 20, engagement 15, loyalty 10); trend compares with the snapshot 3 months earlier.";
  const metrics = { n: 0, positives: 0, notes };
  const r = await registerModel({
    modelId, target, method: mar ? "formula" : "composite", horizonDays: mar ? HORIZON : null, features: mar ? ["ATTRITION_90D probability", "aumInr"] : Object.keys(HEALTH_WEIGHTS),
    params: mar ? { formula: "probability x aumInr" } : { weights: HEALTH_WEIGHTS }, trainedFrom: null, trainedTo: null, testFrom: null, metrics,
    card: {
      purpose: mar ? "Rank clients by rupees likely to leave within 90 days." : "One 0-100 relationship health number with a trend for the RM desk.",
      target, horizonDays: mar ? HORIZON : null, data: mar ? "ATTRITION_90D predictions and v_nav" : "Retention feature snapshots (v_nav, interactions, transactions)",
      features: mar ? [{ name: "ATTRITION_90D", label: "Probability of leaving in 90 days" }, { name: "aumInr", label: "Assets under management (INR)" }]
        : Object.entries(HEALTH_WEIGHTS).map(([name, w]) => ({ name, label: `${name} (weight ${w})` })),
      method: mar ? "Formula: probability x AUM" : "Composite with documented weights", metrics,
      limitations: ["Not statistically trained", mar ? "Only as good as the attrition model" : "Weights are expert-set"],
      fairness: "No protected attributes (gender, age, location, religion, marital status) are used.", owner: "Yash",
    },
    activate: true,
  });
  return r.activated ? r.version : ((await activeModel(modelId))?.version ?? r.version);
}

/** MONEY_AT_RISK = P(attrition) x AUM, reading the freshly written ATTRITION_90D predictions. */
export async function scoreMoneyAtRisk(asOf: string = config.today): Promise<number> {
  const version = await ensureFormulaModel("MONEY_AT_RISK");
  const att = await q<any>(
    `SELECT DISTINCT ON (subject_id) investor_id, subject_id, as_of::text AS as_of, probability, band, drivers, method
     FROM app.predictions WHERE target = 'ATTRITION_90D' AND as_of = (SELECT MAX(as_of) FROM app.predictions WHERE target = 'ATTRITION_90D' AND as_of <= $1::date)
     ORDER BY subject_id, version DESC`, [asOf]);
  if (!att.length) return 0;
  const aum = new Map((await buildFeatures(att[0].as_of, att.map((r: any) => r.investor_id))).map((f) => [f.investorId, f.aumInr]));
  return writePredictions(att.map((r: any): Prediction => ({
    investorId: r.investor_id, subjectType: "INVESTOR", subjectId: r.subject_id, target: "MONEY_AT_RISK", modelId: RETENTION_MODEL_IDS.MONEY_AT_RISK, version,
    asOf: r.as_of, horizonDays: HORIZON, probability: r.probability, value: Math.round((r.probability ?? 0) * (aum.get(r.investor_id) ?? 0)), label: null,
    band: r.band, drivers: r.drivers, method: r.method === "model" ? "model" : "rules", controlGroup: false,
  })));
}

/** RELATIONSHIP_HEALTH composite for every investor, with the trend from the snapshot 3 months earlier; stores today's snapshot. */
export async function scoreHealth(asOf: string = config.today): Promise<number> {
  const version = await ensureFormulaModel("RELATIONSHIP_HEALTH");
  const feats = await buildFeatures(asOf);
  const db = await getDb();
  const before = new Map(
    (await safe<{ subject_id: string; features: any }>("SELECT subject_id, features FROM app.feature_snapshots WHERE feature_set = 'retention' AND as_of = $1", [minus3Months(asOf)]))
      .map((r) => [r.subject_id, healthScore(r.features as RetentionFeatures)]),
  );
  const preds: Prediction[] = [];
  for (const f of feats) {
    await db.query(
      `INSERT INTO app.feature_snapshots (investor_id, subject_id, feature_set, as_of, features) VALUES ($1, $1, 'retention', $2, $3)
       ON CONFLICT (feature_set, subject_id, as_of) DO UPDATE SET features = EXCLUDED.features`,
      [f.investorId, asOf, JSON.stringify(f)],
    );
    const h = predictRetention(f, before.get(f.investorId) ?? null).find((p) => p.target === "RELATIONSHIP_HEALTH")!;
    preds.push({ ...h, version });
  }
  return writePredictions(preds);
}

/**
 * Trains and scores the three retention models, then runs the MONEY_AT_RISK and RELATIONSHIP_HEALTH post-steps.
 * A model that fails to train is reported in `failures`; its previous predictions remain.
 */
export async function scoreRetention(asOf: string = config.today): Promise<{ scored: number; written: number; failures: { modelId: string; error: string }[] }> {
  clearRetentionPanelCache();
  let written = 0;
  let scored = 0;
  const failures: { modelId: string; error: string }[] = [];
  for (const spec of RETENTION_TARGET_SPECS) {
    try {
      const r = await trainAndScore(spec);
      written += r.scored;
      scored = Math.max(scored, r.scored);
    } catch (e: any) {
      failures.push({ modelId: spec.modelId, error: e.message });
    }
  }
  written += await scoreMoneyAtRisk(asOf);
  written += await scoreHealth(asOf);
  clearRetentionPanelCache();
  return { scored, written, failures };
}

// â”€â”€ Read API for the desk and Ask tools â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function badRequest(msg: string) {
  return Object.assign(new Error(msg), { statusCode: 400 });
}

export interface RetentionRow {
  investorId: string;
  investorName: string | null;
  asOf: string;
  attritionProbability: number;
  band: string | null;
  moneyAtRiskInr: number;
  transferOutProbability: number | null;
  complaintProbability: number | null;
  health: number | null;
  healthTrend: string | null;
  reasons: Driver[];
  method: string;
  modelVersion: string;
}

/** Ranked money-at-risk (ML-07) with main reasons, scoped to the investors the principal may see. */
export async function getRetentionView(p: Principal, opts: { investorId?: string; limit?: number } = {}): Promise<{ asOf: string | null; method: string; rows: RetentionRow[] }> {
  requireCap(p, "VIEW_PORTFOLIO_DATA");
  const limit = opts.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw badRequest("limit must be an integer between 1 and 500");
  if (opts.investorId != null && !/^[A-Za-z0-9_-]{1,40}$/.test(opts.investorId)) throw badRequest("invalid investorId");
  let ids: string[];
  if (opts.investorId) {
    await assertInvestor(p, opts.investorId);
    ids = [opts.investorId];
  } else ids = await accessibleInvestors(p);
  const rows = await q<any>(
    `WITH latest AS (SELECT MAX(as_of) AS d FROM app.predictions WHERE target = 'MONEY_AT_RISK' AND investor_id = ANY($1::text[]))
     SELECT m.investor_id, m.as_of, m.value AS mar, m.probability, m.band, m.drivers, m.method, m.model_id, m.version,
       (SELECT probability FROM app.predictions x WHERE x.target = 'TRANSFER_OUT_90D' AND x.subject_id = m.subject_id AND x.as_of = m.as_of ORDER BY version DESC LIMIT 1) AS transfer,
       (SELECT probability FROM app.predictions x WHERE x.target = 'COMPLAINT_90D' AND x.subject_id = m.subject_id AND x.as_of = m.as_of ORDER BY version DESC LIMIT 1) AS complaint,
       (SELECT value FROM app.predictions x WHERE x.target = 'RELATIONSHIP_HEALTH' AND x.subject_id = m.subject_id AND x.as_of = m.as_of ORDER BY version DESC LIMIT 1) AS health,
       (SELECT label FROM app.predictions x WHERE x.target = 'RELATIONSHIP_HEALTH' AND x.subject_id = m.subject_id AND x.as_of = m.as_of ORDER BY version DESC LIMIT 1) AS trend
     FROM app.predictions m, latest WHERE m.target = 'MONEY_AT_RISK' AND m.as_of = latest.d AND m.investor_id = ANY($1::text[])
     ORDER BY m.value DESC NULLS LAST, m.investor_id LIMIT $2`,
    [ids, limit],
  );
  const names = new Map(
    (await safe<{ investor_id: string; investor_name: string }>("SELECT investor_id, investor_name FROM investor_master WHERE investor_id = ANY($1::text[])", [rows.map((r) => r.investor_id)]))
      .map((r) => [r.investor_id, r.investor_name]),
  );
  return {
    asOf: rows[0]?.as_of ?? null,
    method: "Money at risk = P(attrition within 90 days) x current AUM (INR). Point-based rules model ML-06/ML-07.",
    rows: rows.map((r) => maskPii(p, {
      investorId: r.investor_id,
      investorName: names.get(r.investor_id) ?? null,
      asOf: r.as_of,
      attritionProbability: r.probability,
      band: r.band,
      moneyAtRiskInr: r.mar,
      transferOutProbability: r.transfer,
      complaintProbability: r.complaint,
      health: r.health,
      healthTrend: r.trend,
      reasons: r.drivers,
      method: r.method,
      modelVersion: `${r.model_id}@v${r.version}`,
    })),
  };
}

/** ML-10 relationship health for one investor: score, trend and components (recomputed from the stored snapshot). */
export async function getHealth(p: Principal, investorId: string) {
  requireCap(p, "VIEW_PORTFOLIO_DATA");
  if (!investorId || !/^[A-Za-z0-9_-]{1,40}$/.test(investorId)) throw badRequest("invalid investorId");
  await assertInvestor(p, investorId);
  const [snap] = await safe<{ as_of: string; features: any }>(
    "SELECT as_of::text, features FROM app.feature_snapshots WHERE feature_set = 'retention' AND subject_id = $1 ORDER BY as_of DESC LIMIT 1",
    [investorId],
  );
  const f: RetentionFeatures = snap?.features ?? (await buildFeatures(config.today, [investorId]))[0];
  const asOf = snap?.as_of ?? config.today;
  const [prev] = await safe<{ features: any }>(
    "SELECT features FROM app.feature_snapshots WHERE feature_set = 'retention' AND subject_id = $1 AND as_of <= $2::date ORDER BY as_of DESC LIMIT 1",
    [investorId, minus3Months(asOf)],
  );
  const score = healthScore(f);
  const previous = prev ? healthScore(prev.features) : null;
  const comps = healthComponents(f);
  return {
    investorId,
    asOf,
    score,
    previousScore: previous,
    trend: trendOf(score, previous),
    components: (Object.keys(HEALTH_WEIGHTS) as (keyof typeof HEALTH_WEIGHTS)[]).map((k) => ({ name: k, weight: HEALTH_WEIGHTS[k], score: Math.round(comps[k] * 100), points: Math.round(HEALTH_WEIGHTS[k] * comps[k] * 10) / 10 })),
    method: "Composite 0-100: performance 30, service 25, sentiment 20, engagement 15, loyalty 10. Trend compares with 3 months earlier (5-point threshold).",
  };
}

/** Spec descriptors for the model index / ML engine (predict/models/index.ts). */
export const RETENTION_SPECS = Object.entries(RETENTION_MODEL_IDS).map(([target, modelId]) => ({
  modelId,
  target: target as PredictionTarget,
  horizonDays: target === "RELATIONSHIP_HEALTH" ? null : 90,
  featureNames: Object.keys(FEATURE_LABELS),
  featureLabels: FEATURE_LABELS as Record<string, string>,
  subjectType: "INVESTOR" as const,
  run: scoreRetention,
}));
