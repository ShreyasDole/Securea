// Computes the full state of one PERSON from the Twin: every PMS account they hold, valued and measured together.
// Returns against a NAV-weighted blend of the benchmarks of the strategies they are in, goal feasibility, risk fit,
// mandate headroom per account, restrictions, data quality and a transparent health score. Nothing here is judged by a model.
import { q } from "../db/client.js";
import { goalProgress, investorFit } from "../domain/investor.js";
import { checkMandate } from "../domain/mandate.js";
import { performance, type Period, type PerformanceResult } from "../domain/performance.js";
import { overview } from "../domain/portfolio.js";
import { dataConfidence, filterScoped, type Finding } from "../domain/quality.js";
import { latestDate } from "../domain/scope.js";
import type { AccountState, GoalState, Health, InvestorState, RuleState, SeriesPoint } from "./types.js";

const r2 = (n: number) => Math.round(n * 100) / 100;
const PERIODS: Period[] = ["1M", "3M", "6M", "YTD", "1Y", "SI"];
const RANK = { PASS: 0, NEAR: 1, BREACH: 2 } as const;

export interface InvestorAccount {
  accountId: string;
  portfolioId: string;
  strategy: string;
  benchmarkId: string | null;
  benchmarkName: string | null;
  status: string;
  restrictionNote: string | null;
}

/** PMS accounts the person holds (sole or joint). */
export async function investorAccounts(investorId: string): Promise<InvestorAccount[]> {
  const rows = await q<any>(
    `SELECT DISTINCT a.account_id, a.portfolio_id, a.status, a.restriction_note, p.portfolio_name, p.benchmark_id, b.benchmark_name
     FROM account_master a LEFT JOIN account_holders h ON h.account_id = a.account_id
     LEFT JOIN portfolio_master p ON p.portfolio_id = a.portfolio_id
     LEFT JOIN benchmark_master b ON b.benchmark_id = p.benchmark_id
     WHERE a.account_type = 'PMS_DISCRETIONARY' AND (a.investor_id = $1 OR h.investor_id = $1) ORDER BY 1`,
    [investorId],
  );
  return rows.map((r) => ({ accountId: r.account_id, portfolioId: r.portfolio_id, strategy: r.portfolio_name ?? r.portfolio_id, benchmarkId: r.benchmark_id, benchmarkName: r.benchmark_name, status: r.status, restrictionNote: r.restriction_note }));
}

/** Everyone who has at least one PMS account. */
export async function monitoredInvestors(): Promise<string[]> {
  const rows = await q<any>(
    `SELECT DISTINCT i.investor_id FROM investor_master i
     WHERE EXISTS (SELECT 1 FROM account_master a LEFT JOIN account_holders h ON h.account_id = a.account_id
                   WHERE a.account_type = 'PMS_DISCRETIONARY' AND (a.investor_id = i.investor_id OR h.investor_id = i.investor_id)) ORDER BY 1`,
  );
  return rows.map((r) => r.investor_id);
}

const label = (s: number): Health => (s >= 80 ? "HEALTHY" : s >= 60 ? "WATCH" : "AT_RISK");

export function scoreHealth(s: Pick<InvestorState, "mandate" | "returns" | "concentration" | "findings" | "staleAccounts" | "maxDrawdownPct" | "risk" | "goals" | "kycStatus" | "accounts">) {
  const components: { name: string; delta: number; why: string }[] = [];
  const add = (name: string, delta: number, why: string) => delta !== 0 && components.push({ name, delta: -Math.round(delta * 10) / 10, why });
  for (const r of s.mandate.rules) {
    const tag = `${r.strategy}: ${r.ruleType}${r.offender ? " " + r.offender : ""}`;
    if (r.status === "BREACH") add("Mandate breach", r.severity === "HARD" ? 15 : 8, `${tag} ${r.actual}% vs ${r.operator} ${r.limit}%`);
  }
  const near = s.mandate.rules.filter((r) => r.status === "NEAR");
  if (near.length) add("Mandate headroom thin", Math.min(9, near.length * 3), `${near.length} rule(s) within 10% of their limit`);
  if (s.risk.withinCap === false && s.risk.gapPct != null) add("Above risk-profile equity cap", Math.min(8, 3 + s.risk.gapPct * 0.15), `equity ${r2(s.risk.equityPct)}% vs cap ${s.risk.maxEquityPct}% (PMS assets only; other assets are not visible)`);
  if (!s.risk.category) add("No risk assessment", 8, "no risk profile on file");
  else if (s.risk.stale) add("Risk assessment expired", 6, `valid until ${s.risk.validUntil}`);
  if (s.kycStatus !== "VERIFIED") add("KYC not verified", 8, `status ${s.kycStatus}`);
  const atRisk = s.goals.filter((g) => g.status === "AT_RISK");
  if (atRisk.length) add("Goal off track", Math.min(10, atRisk.length * 5), atRisk.map((g) => g.name).join(", "));
  const stretch = s.goals.filter((g) => g.status === "STRETCH");
  if (stretch.length) add("Goal is a stretch", Math.min(4, stretch.length * 2), stretch.map((g) => g.name).join(", "));
  const oneY = s.returns.find((x) => x.period === "1Y") ?? s.returns.find((x) => x.period === "SI");
  if (oneY?.excessPct != null && oneY.excessPct < 0) add("Lagging benchmark", Math.min(10, Math.abs(oneY.excessPct) * 1.5), `${oneY.period} excess ${r2(oneY.excessPct)}pp`);
  if (s.concentration.top1 && s.concentration.top1.weight > 12) add("Single-name concentration", Math.min(8, (s.concentration.top1.weight - 12) * 0.8), `${s.concentration.top1.symbol} is ${r2(s.concentration.top1.weight)}% of their NAV`);
  const restricted = s.accounts.filter((a) => a.status === "RESTRICTED");
  if (restricted.length) add("Restricted account", 4, `${restricted.map((a) => a.accountId).join(", ")}`);
  if (s.findings.confidence < 100) add("Data confidence", Math.min(15, (100 - s.findings.confidence) * 0.25), `confidence ${s.findings.confidence}/100 (${s.findings.high} high, ${s.findings.medium} medium open findings)`);
  if (s.staleAccounts.length) add("Stale prices", 4, `${s.staleAccounts.length} account(s) priced before the as-of date`);
  if (s.maxDrawdownPct < -10) add("Drawdown", Math.min(6, (Math.abs(s.maxDrawdownPct) - 10) * 0.5), `max drawdown ${r2(s.maxDrawdownPct)}%`);
  let score = Math.max(0, Math.min(100, Math.round(100 + components.reduce((t, c) => t + c.delta, 0))));
  if (s.mandate.rules.some((r) => r.status === "BREACH" && r.severity === "HARD") && score > 69) {
    components.push({ name: "Hard-breach cap", delta: 69 - score, why: "a hard mandate breach cannot score as healthy" });
    score = 69;
  }
  // Largest deduction first, so "main drag" (components[0]) is the biggest cost to the score. The cap row is a consequence, not a cause: it goes last.
  components.sort((a, b) => (a.name === "Hard-breach cap" ? 1 : b.name === "Hard-breach cap" ? -1 : a.delta - b.delta));
  return { score, label: label(score), components };
}

function maxDrawdown(series: SeriesPoint[]): number {
  let peak = -Infinity;
  let dd = 0;
  for (const s of series) {
    peak = Math.max(peak, s.portfolioIdx);
    dd = Math.min(dd, (s.portfolioIdx / peak - 1) * 100);
  }
  return r2(dd);
}

const key = (d: string) => String(d).slice(0, 10);
const yearsBetween = (a: string, b: string) => (Date.parse(key(b)) - Date.parse(key(a))) / (365.25 * 86_400_000);

/** `onlyAccounts` limits the twin to the accounts the caller may see (a live, unstored view). */
export async function computeInvestorState(investorId: string, allFindingsList: Finding[], onlyAccounts?: string[]): Promise<{ state: InvestorState; series: SeriesPoint[] } | null> {
  const accts = (await investorAccounts(investorId)).filter((a) => !onlyAccounts || onlyAccounts.includes(a.accountId));
  if (!accts.length) return null;
  const ids = accts.map((a) => a.accountId);
  const asOf = await latestDate();
  const [inv] = await q<any>("SELECT * FROM investor_master WHERE investor_id = $1", [investorId]);
  if (!inv) return null;
  const [rm] = inv.rm_user_id ? await q<any>("SELECT full_name FROM users WHERE user_id = $1", [inv.rm_user_id]) : [];
  const o = await overview(ids, asOf);

  // Returns: the person's money as one pool, against the NAV-weighted blend of each account's strategy benchmark.
  const combined: Record<string, PerformanceResult> = {};
  const perAcct: Record<string, Record<string, PerformanceResult>> = {};
  for (const p of PERIODS) combined[p] = await performance(ids, p, null, { attribution: p === "1M" });
  for (const a of accts) {
    perAcct[a.accountId] = {};
    for (const p of PERIODS) perAcct[a.accountId][p] = await performance([a.accountId], p, a.benchmarkId, { attribution: false });
  }
  const blend = (period: string): number | null => {
    let w = 0;
    let s = 0;
    for (const a of accts) {
      const r = perAcct[a.accountId][period];
      // Weight by NAV at the start of the window; since inception that is ~0, so use the current NAV instead.
      const wt = period === "SI" ? r.endNav : r.startNav;
      if (r.benchmarkReturnPct != null && wt > 0) {
        w += wt;
        s += wt * r.benchmarkReturnPct;
      }
    }
    return w ? s / w : null;
  };
  const returns = PERIODS.map((p) => {
    const b = blend(p);
    return { period: p, returnPct: r2(combined[p].returnPct), benchmarkPct: b == null ? null : r2(b), excessPct: b == null ? null : r2(combined[p].returnPct - b) };
  });
  const si = combined.SI;
  const yrs = yearsBetween(si.from, si.to);
  const historicalCagrPct = yrs >= 0.5 ? r2((Math.pow(1 + si.returnPct / 100, 1 / yrs) - 1) * 100) : null;

  // Series: combined growth of 100 against the blended benchmark, month by month.
  const navs = await q<any>("SELECT as_of_date AS d, SUM(nav) AS nav, SUM(cash) AS cash FROM v_nav WHERE account_id = ANY($1::text[]) GROUP BY 1 ORDER BY 1", [ids]);
  const tops = await q<any>(`SELECT d, MAX(v) AS top FROM (SELECT as_of_date AS d, isin, SUM(total_value) AS v FROM holdings_pms WHERE account_id = ANY($1::text[]) GROUP BY 1, 2) t GROUP BY 1`, [ids]);
  const topAt = new Map(tops.map((t) => [key(t.d), Number(t.top)]));
  const acctMonthly = accts.map((a) => new Map(perAcct[a.accountId].SI.monthly.map((m) => [key(m.to), m])));
  const monthly = new Map(si.monthly.map((m) => [key(m.to), m]));
  let pIdx = 100;
  let bIdx = 100;
  const series: SeriesPoint[] = navs.map((n: any) => {
    const d = key(n.d);
    const m = monthly.get(d);
    if (m) {
      pIdx *= 1 + m.returnPct / 100;
      let w = 0;
      let s = 0;
      for (const am of acctMonthly) {
        const x = am.get(d);
        if (x && x.benchmarkPct != null && x.navStart > 0) {
          w += x.navStart;
          s += x.navStart * x.benchmarkPct;
        }
      }
      if (w) bIdx *= 1 + s / w / 100;
    }
    const nav = Number(n.nav);
    return { date: d, nav, portfolioIdx: r2(pIdx), benchmarkIdx: r2(bIdx), top1Pct: nav ? r2(((topAt.get(d) ?? 0) / nav) * 100) : null, cashPct: nav ? r2((Number(n.cash) / nav) * 100) : null };
  });

  // Accounts.
  const navByAcct = new Map((await q<any>("SELECT account_id, nav FROM v_nav WHERE as_of_date = $1 AND account_id = ANY($2::text[])", [asOf, ids])).map((r) => [r.account_id, Number(r.nav)]));
  const accounts: AccountState[] = accts.map((a) => ({
    accountId: a.accountId, portfolioId: a.portfolioId, strategy: a.strategy, benchmark: a.benchmarkName, status: a.status, restrictionNote: a.restrictionNote,
    nav: Math.round(navByAcct.get(a.accountId) ?? 0), sharePct: o.nav ? r2(((navByAcct.get(a.accountId) ?? 0) / o.nav) * 100) : 0,
    returnSincePct: r2(perAcct[a.accountId].SI.returnPct), benchmarkSincePct: perAcct[a.accountId].SI.benchmarkReturnPct == null ? null : r2(perAcct[a.accountId].SI.benchmarkReturnPct!),
  })).sort((a, b) => b.nav - a.nav);
  const strat = new Map(accts.map((a) => [a.accountId, a.strategy]));

  // Mandate, per account (a breach belongs to the account and its strategy).
  const issuers = new Map((await q<any>("SELECT issuer_id, issuer_name FROM issuer_master")).map((i) => [i.issuer_id as string, i.issuer_name as string]));
  const rules: RuleState[] = (await checkMandate(ids, asOf)).map((r) => {
    const max = r.operator === "<=";
    const name = r.offender ? issuers.get(r.offender) : undefined;
    return {
      ruleId: r.ruleId, accountId: r.accountId, strategy: strat.get(r.accountId) ?? r.portfolioId, ruleType: r.ruleType, scope: r.scope, operator: r.operator, limit: r.limit, actual: r.actual,
      status: r.status, severity: r.severity, offender: name ?? r.offender, headroom: r.limit == null || r.actual == null ? null : r2(max ? r.limit - r.actual : r.actual - r.limit),
      detail: name && r.offender ? r.detail.split(r.offender).join(name) : r.detail,
    };
  }).sort((a, b) => RANK[b.status] - RANK[a.status] || (a.headroom ?? 1e9) - (b.headroom ?? 1e9));

  // Risk fit and goals.
  const fit = await investorFit(investorId, ids);
  const risk = {
    category: fit.risk?.risk_category ?? null, maxEquityPct: fit.risk?.max_equity_allocation_pct == null ? null : Number(fit.risk.max_equity_allocation_pct),
    equityPct: r2(fit.equityPct), gapPct: fit.gap == null ? null : r2(fit.gap), withinCap: fit.withinCap, validUntil: fit.risk?.valid_until ? key(fit.risk.valid_until) : null, stale: fit.stale,
  };
  const goals: GoalState[] = (await goalProgress(investorId, ids)).map((g, i) => {
    let status: GoalState["status"] = "UNKNOWN";
    let why = g.note;
    if (g.requiredCagrPct != null && historicalCagrPct != null) {
      const req = g.requiredCagrPct;
      status = o.nav >= g.target ? "ON_TRACK" : req <= historicalCagrPct * 0.8 ? "ON_TRACK" : req <= historicalCagrPct * 1.25 ? "STRETCH" : "AT_RISK";
      why = o.nav >= g.target ? "Already at or above the target on PMS assets alone." : `Needs about ${req}% a year from these PMS assets alone over ${g.yearsLeft} years; they have compounded at ${historicalCagrPct}% a year so far. Other assets are not modelled.`;
    } else if (g.requiredCagrPct == null && g.targetDate && (g.yearsLeft ?? 0) <= 0) {
      status = "AT_RISK";
      why = "The target date has passed.";
    }
    return { goalId: g.goalId, name: g.name, type: g.type, priority: i + 1, target: g.target, targetDate: g.targetDate, yearsLeft: g.yearsLeft, requiredCagrPct: g.requiredCagrPct, status, why };
  });

  // Net worth context (latest profile; flag a source conflict).
  const fin = await q<any>("SELECT * FROM investor_financial_profile WHERE investor_id = $1 ORDER BY as_of_date DESC, CASE source_id WHEN 'SRC_CRM' THEN 1 WHEN 'SRC_UPLOAD' THEN 2 ELSE 3 END", [investorId]);
  const same = fin.filter((f) => key(f.as_of_date) === key(fin[0]?.as_of_date ?? ""));
  const nw = fin[0]?.net_worth_inr == null ? null : Number(fin[0].net_worth_inr);
  const rels = (await q<any>("SELECT related_party_name, relationship_type, related_investor_id FROM investor_relationships WHERE investor_id = $1", [investorId])).map((r) => ({ name: r.related_party_name, type: r.relationship_type, investorId: r.related_investor_id ?? null }));

  // Findings that touch this person: their accounts, themselves, and the instruments they hold.
  const raw = filterScoped(allFindingsList, ids, [investorId], o.top.map((t) => t.symbol));
  const conf = dataConfidence(raw);
  const sev = { high: 0, medium: 0, low: 0 };
  raw.forEach((f) => sev[f.severity]++);
  const sevRank = { high: 0, medium: 1, low: 2 } as const;
  const findings = {
    ...sev, dataHigh: raw.filter((f) => f.severity === "high" && !f.category.includes("MANDATE")).length, confidence: conf.score,
    top: [...raw].sort((a, b) => sevRank[a.severity] - sevRank[b.severity]).slice(0, 8).map((f) => ({ category: f.category, key: f.key, severity: f.severity, summary: f.summary })),
  };

  const weights = o.top.map((t) => t.weight);
  const hhi = weights.reduce((s, w) => s + (w / 100) ** 2, 0);
  const sectors = o.bySector.filter((s) => s.name !== "Unclassified");
  const m1 = combined["1M"];
  const base = {
    kycStatus: inv.kyc_status as string,
    accounts,
    mandate: { pass: rules.filter((r) => r.status === "PASS").length, near: rules.filter((r) => r.status === "NEAR").length, breach: rules.filter((r) => r.status === "BREACH").length, rules },
    returns,
    concentration: {
      top1: o.top[0] ? { symbol: o.top[0].symbol, weight: r2(o.top[0].weight) } : null,
      top5Pct: r2(weights.slice(0, 5).reduce((a, b) => a + b, 0)),
      effectivePositions: hhi ? Math.round((1 / hhi) * 10) / 10 : 0,
      topSector: sectors[0] ? { name: sectors[0].name, weight: r2(sectors[0].weight) } : null,
    },
    risk,
    goals,
    findings,
    staleAccounts: o.staleAccounts,
    maxDrawdownPct: maxDrawdown(series),
  };

  const state: InvestorState = {
    investorId,
    name: inv.investor_name,
    type: inv.investor_type,
    classification: inv.investor_classification ?? null,
    rmName: rm?.full_name ?? null,
    asOf: key(asOf),
    nav: Math.round(o.nav),
    netWorth: {
      netWorthInr: nw, liquidInr: fin[0]?.liquid_assets_inr == null ? null : Number(fin[0].liquid_assets_inr), incomeInr: fin[0]?.annual_income_inr == null ? null : Number(fin[0].annual_income_inr),
      asOf: fin[0] ? key(fin[0].as_of_date) : null, pmsSharePct: nw ? r2((o.nav / nw) * 100) : null, conflict: same.length > 1 && new Set(same.map((f) => f.net_worth_inr)).size > 1,
    },
    historicalCagrPct,
    contributors: m1.contributors.map((c) => ({ ...c, pnl: Math.round(c.pnl), contributionPct: r2(c.contributionPct) })),
    detractors: m1.detractors.map((c) => ({ ...c, pnl: Math.round(c.pnl), contributionPct: r2(c.contributionPct) })),
    allocation: {
      assetClass: o.byAssetClass.slice(0, 6).map((s) => ({ name: s.name, weight: r2(s.weight) })),
      sector: sectors.slice(0, 6).map((s) => ({ name: s.name, weight: r2(s.weight) })),
    },
    relationships: rels,
    ...base,
    health: scoreHealth(base),
  };
  return { state, series };
}
