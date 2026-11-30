// Active weights and Brinson-Fachler attribution against the strategy benchmark.
//
// Monthly, for every sector i:
//   wp_i  portfolio weight at the start of the month (% of NAV incl. cash)
//   wb_i  benchmark weight at the start of the month (latest constituent snapshot on or before it)
//   rb_i  benchmark sector return over the month (adjusted constituent prices, bottom-up)
//   RB    benchmark return = sum(wb_i * rb_i)
//   contribution_i = sector P&L / start NAV  (price change + income - net purchases)
//   Allocation_i = (wp_i - wb_i) * (rb_i - RB)
//   Selection_i  = contribution_i - wp_i * rb_i      (= wp_i * (rp_i - rb_i): selection with interaction folded in)
// Allocation + Selection summed over sectors = portfolio month return - RB, exactly.
// Effects are summed across months (arithmetic, not geometrically linked) so they reconcile to the
// bottom-up benchmark return (constituent price change plus cash dividends), not to the index level:
// whatever the reported index does beyond that (its own weighting and rebalancing) shows up as
// "benchmark data difference". Only equity benchmarks have constituent prices; bond
// and hybrid benchmarks get active weights where possible and no Brinson split.
import { q } from "../db/client.js";
import { performance, type Period } from "../domain/performance.js";
import { latestDate } from "../domain/scope.js";
import { adjustedPrice, corporateActions, factorOn, round } from "./prices.js";

const EQUITY_BENCHMARKS = new Set(["BM_LC", "BM_BROAD", "BM_MIDSMALL"]);
const CASH = "Cash";

export interface SectorEffect {
  sector: string;
  avgPortfolioWeight: number;
  avgBenchmarkWeight: number;
  avgActiveWeight: number;
  allocation: number;
  selection: number;
  total: number;
}

export interface ActiveWeight {
  name: string;
  portfolio: number;
  benchmark: number;
  active: number;
}

export interface Attribution {
  benchmarkId: string | null;
  benchmarkName: string | null;
  period: Period;
  from: string;
  to: string;
  supported: boolean;
  reason?: string;
  asOfWeights: string;
  benchmarkSnapshot: string | null;
  activeSectors: ActiveWeight[];
  activeSecurities: ActiveWeight[];
  /** Brinson results, % points over the window, summed monthly. */
  effects: SectorEffect[];
  totals: { allocation: number; selection: number; activeBottomUp: number } | null;
  portfolioReturnPct: number;
  indexReturnPct: number | null;
  benchmarkBottomUpPct: number | null;
  /** Reported active return (TWR minus index) split into what the Brinson effects explain and the rest. */
  reconciliation: { reportedActivePts: number | null; explainedPts: number | null; benchmarkDataDifferencePts: number | null; tradingAndLinkingPts: number | null } | null;
  method: string;
}

interface BenchRow {
  symbol: string;
  weight: number;
  sector: string;
}

async function benchmarkWeights(benchmarkId: string, onOrBefore: string): Promise<{ snapshot: string | null; rows: BenchRow[] }> {
  const [s] = await q<{ d: string }>("SELECT MAX(as_of_date) AS d FROM benchmark_constituents WHERE benchmark_id = $1 AND as_of_date <= $2", [benchmarkId, onOrBefore]);
  if (!s?.d) return { snapshot: null, rows: [] };
  const rows = await q<any>(
    "SELECT c.symbol, c.weight_pct, COALESCE(i.sector, 'Unclassified') AS sector FROM benchmark_constituents c LEFT JOIN instrument_master i ON i.isin = c.isin WHERE c.benchmark_id = $1 AND c.as_of_date = $2",
    [benchmarkId, s.d],
  );
  return { snapshot: s.d, rows: rows.map((r) => ({ symbol: r.symbol, weight: Number(r.weight_pct) / 100, sector: r.sector })) };
}

/** Drifts snapshot weights to `date`: each constituent grows with its own (adjusted) price since the snapshot. */
async function driftWeights(rows: BenchRow[], snapshot: string | null, date: string): Promise<BenchRow[]> {
  if (!snapshot || snapshot >= date) return rows;
  const grown: BenchRow[] = [];
  for (const r of rows) {
    const a = await adjustedPrice(r.symbol, snapshot);
    const b = await adjustedPrice(r.symbol, date);
    grown.push({ ...r, weight: a && b ? r.weight * (b.adjusted / a.adjusted) : r.weight });
  }
  const tot = grown.reduce((x, r) => x + r.weight, 0);
  return tot ? grown.map((r) => ({ ...r, weight: r.weight / tot })) : rows;
}

async function sectorWeights(accountIds: string[], date: string) {
  const rows = await q<any>("SELECT symbol, COALESCE(sector, 'Unclassified') AS sector, SUM(total_value) AS v FROM v_holdings WHERE as_of_date = $1 AND account_id = ANY($2::text[]) GROUP BY 1, 2", [date, accountIds]);
  const [n] = await q<{ nav: number; cash: number }>("SELECT COALESCE(SUM(nav),0) AS nav, COALESCE(SUM(cash),0) AS cash FROM v_nav WHERE as_of_date = $1 AND account_id = ANY($2::text[])", [date, accountIds]);
  const bySector = new Map<string, number>();
  const bySymbol = new Map<string, number>();
  for (const r of rows) {
    bySector.set(r.sector, (bySector.get(r.sector) ?? 0) + r.v / n.nav);
    bySymbol.set(r.symbol, (bySymbol.get(r.symbol) ?? 0) + r.v / n.nav);
  }
  if (n.cash > 0) bySector.set(CASH, n.cash / n.nav);
  return { bySector, bySymbol, nav: n.nav };
}

/** P&L by sector for one month: end value - start value - net purchases + income. */
async function sectorPnl(accountIds: string[], d0: string, d1: string) {
  const rows = await q<{ sector: string; pnl: number; v0: number }>(
    `WITH v1 AS (SELECT isin, SUM(total_value) v FROM holdings_pms WHERE as_of_date = $3 AND account_id = ANY($1::text[]) GROUP BY 1),
          v0 AS (SELECT isin, SUM(total_value) v FROM holdings_pms WHERE as_of_date = $2 AND account_id = ANY($1::text[]) GROUP BY 1),
          t AS (SELECT isin, SUM(CASE WHEN txn_type = 'BUY' THEN -gross_amount WHEN txn_type = 'SELL' THEN gross_amount
                                      WHEN txn_type IN ('DIVIDEND','INTEREST') THEN net_amount ELSE 0 END) AS flow
                FROM transactions WHERE account_id = ANY($1::text[]) AND trade_date > $2 AND trade_date <= $3 AND isin IS NOT NULL GROUP BY 1),
          k AS (SELECT COALESCE(v1.isin, v0.isin, t.isin) AS isin, COALESCE(v1.v,0) - COALESCE(v0.v,0) + COALESCE(t.flow,0) AS pnl, COALESCE(v0.v,0) AS v0
                FROM v1 FULL JOIN v0 ON v0.isin = v1.isin FULL JOIN t ON t.isin = COALESCE(v1.isin, v0.isin))
     SELECT COALESCE(i.sector, 'Unclassified') AS sector, SUM(k.pnl) AS pnl, SUM(k.v0) AS v0 FROM k JOIN instrument_master i ON i.isin = k.isin GROUP BY 1`,
    [accountIds, d0, d1],
  );
  return rows;
}

async function benchmarkSectorReturns(rows: BenchRow[], d0: string, d1: string) {
  const bySector = new Map<string, { w: number; wr: number }>();
  for (const r of rows) {
    const p0 = await adjustedPrice(r.symbol, d0);
    const p1 = await adjustedPrice(r.symbol, d1);
    if (!p0 || !p1) continue;
    // total return: cash dividends with an ex-date in (d0, d1], restated to today's share terms
    const acts = await corporateActions(r.symbol);
    const divs = await q<{ ex_date: string; dividend_per_share: number }>("SELECT ex_date, dividend_per_share FROM corporate_actions WHERE symbol = $1 AND action_type = 'DIVIDEND' AND ex_date > $2::date AND ex_date <= $3::date", [r.symbol, d0, d1]);
    const div = divs.reduce((x, c) => x + Number(c.dividend_per_share) / factorOn(acts, String(c.ex_date).slice(0, 10)), 0);
    const ret = (p1.adjusted + div) / p0.adjusted - 1;
    const c = bySector.get(r.sector) ?? { w: 0, wr: 0 };
    c.w += r.weight;
    c.wr += r.weight * ret;
    bySector.set(r.sector, c);
  }
  const out = new Map<string, { weight: number; ret: number }>();
  for (const [s, c] of bySector) out.set(s, { weight: c.w, ret: c.w ? c.wr / c.w : 0 });
  const total = [...out.values()].reduce((s, x) => s + x.weight * x.ret, 0);
  return { bySector: out, total };
}

export async function attribution(accountIds: string[], period: Period, benchmarkId: string | null): Promise<Attribution> {
  const perf = await performance(accountIds, period, benchmarkId);
  const asOf = perf.to ?? (await latestDate());
  const base: Attribution = {
    benchmarkId,
    benchmarkName: perf.benchmarkName,
    period,
    from: perf.from,
    to: perf.to,
    supported: false,
    asOfWeights: asOf,
    benchmarkSnapshot: null,
    activeSectors: [],
    activeSecurities: [],
    effects: [],
    totals: null,
    portfolioReturnPct: round(perf.returnPct, 2),
    indexReturnPct: perf.benchmarkReturnPct == null ? null : round(perf.benchmarkReturnPct, 2),
    benchmarkBottomUpPct: null,
    reconciliation: null,
    method: "Brinson-Fachler by sector, monthly, effects summed across months; selection includes interaction",
  };
  if (!benchmarkId) return { ...base, reason: "This scope spans several strategies, so there is no single benchmark to attribute against." };

  // active weights at the end date
  const end = await sectorWeights(accountIds, asOf);
  const bEndRaw = await benchmarkWeights(benchmarkId, asOf);
  const bEnd = { snapshot: bEndRaw.snapshot, rows: await driftWeights(bEndRaw.rows, bEndRaw.snapshot, asOf) };
  base.benchmarkSnapshot = bEnd.snapshot;
  if (!bEnd.rows.length || bEnd.rows.every((r) => !r.sector)) return { ...base, reason: `No constituent weights are loaded for ${benchmarkId}.` };
  const isComposite = bEnd.rows.some((r) => r.symbol.startsWith("BM_"));
  if (!isComposite) {
    const bSector = new Map<string, number>();
    for (const r of bEnd.rows) bSector.set(r.sector, (bSector.get(r.sector) ?? 0) + r.weight);
    const bSym = new Map(bEnd.rows.map((r) => [r.symbol, r.weight]));
    const names = new Set([...end.bySector.keys(), ...bSector.keys()]);
    base.activeSectors = [...names]
      .map((name) => ({ name, portfolio: round((end.bySector.get(name) ?? 0) * 100, 2), benchmark: round((bSector.get(name) ?? 0) * 100, 2), active: round(((end.bySector.get(name) ?? 0) - (bSector.get(name) ?? 0)) * 100, 2) }))
      .sort((a, b) => Math.abs(b.active) - Math.abs(a.active));
    const syms = new Set([...end.bySymbol.keys(), ...bSym.keys()]);
    base.activeSecurities = [...syms]
      .map((name) => ({ name, portfolio: round((end.bySymbol.get(name) ?? 0) * 100, 2), benchmark: round((bSym.get(name) ?? 0) * 100, 2), active: round(((end.bySymbol.get(name) ?? 0) - (bSym.get(name) ?? 0)) * 100, 2) }))
      .sort((a, b) => Math.abs(b.active) - Math.abs(a.active))
      .slice(0, 12);
  }
  if (!EQUITY_BENCHMARKS.has(benchmarkId) || isComposite) {
    return { ...base, supported: false, reason: `${perf.benchmarkName ?? benchmarkId} is a ${isComposite ? "composite" : "fixed-income"} benchmark: constituent price returns are not meaningful for it, so no Brinson split is shown${base.activeSectors.length ? "; active weights are shown" : ""}.` };
  }

  // monthly Brinson-Fachler
  const agg = new Map<string, { wp: number; wb: number; alloc: number; sel: number; n: number }>();
  let sumRp = 0;
  let sumRb = 0;
  let months = 0;
  for (const m of perf.monthly) {
    const nav0 = m.navStart;
    if (!nav0) continue;
    const wp = await sectorWeights(accountIds, m.from);
    if (!wp.nav) continue; // not a snapshot date
    const bw = await benchmarkWeights(benchmarkId, m.from);
    const brets = await benchmarkSectorReturns(await driftWeights(bw.rows, bw.snapshot, m.from), m.from, m.to);
    const RB = brets.total;
    const pnl = await sectorPnl(accountIds, m.from, m.to);
    const contrib = new Map<string, number>(pnl.map((r) => [r.sector, r.pnl / wp.nav]));
    const sectors = new Set([...wp.bySector.keys(), ...brets.bySector.keys(), ...contrib.keys()]);
    let rp = 0;
    for (const sct of sectors) {
      const wpi = wp.bySector.get(sct) ?? 0;
      const wbi = brets.bySector.get(sct)?.weight ?? 0;
      const rbi = brets.bySector.get(sct)?.ret ?? 0;
      const ci = contrib.get(sct) ?? 0;
      rp += ci;
      const a = (wpi - wbi) * (rbi - RB);
      const s = ci - wpi * rbi;
      const c = agg.get(sct) ?? { wp: 0, wb: 0, alloc: 0, sel: 0, n: 0 };
      c.wp += wpi;
      c.wb += wbi;
      c.alloc += a;
      c.sel += s;
      c.n += 1;
      agg.set(sct, c);
    }
    sumRp += rp;
    sumRb += RB;
    months += 1;
  }
  const effects: SectorEffect[] = [...agg.entries()]
    .map(([sector, c]) => ({
      sector,
      avgPortfolioWeight: round((c.wp / Math.max(1, months)) * 100, 2),
      avgBenchmarkWeight: round((c.wb / Math.max(1, months)) * 100, 2),
      avgActiveWeight: round(((c.wp - c.wb) / Math.max(1, months)) * 100, 2),
      allocation: round(c.alloc * 100, 3),
      selection: round(c.sel * 100, 3),
      total: round((c.alloc + c.sel) * 100, 3),
    }))
    .sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
  const totalAlloc = effects.reduce((s, e) => s + e.allocation, 0);
  const totalSel = effects.reduce((s, e) => s + e.selection, 0);
  const activeBottomUp = (sumRp - sumRb) * 100;
  const reported = base.indexReturnPct == null ? null : round(base.portfolioReturnPct - base.indexReturnPct, 2);
  return {
    ...base,
    supported: true,
    effects,
    totals: { allocation: round(totalAlloc, 3), selection: round(totalSel, 3), activeBottomUp: round(activeBottomUp, 3) },
    benchmarkBottomUpPct: round(sumRb * 100, 2),
    reconciliation: {
      reportedActivePts: reported,
      explainedPts: round(totalAlloc + totalSel, 2),
      benchmarkDataDifferencePts: base.indexReturnPct == null ? null : round(sumRb * 100 - base.indexReturnPct, 2),
      tradingAndLinkingPts: reported == null || base.indexReturnPct == null ? null : round(reported - (totalAlloc + totalSel) - (sumRb * 100 - base.indexReturnPct), 2),
    },
  };
}
