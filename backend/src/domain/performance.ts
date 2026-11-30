// Returns. Method (stated in every answer): monthly Modified Dietz, linked geometrically.
//   r = (NAV_end - NAV_start - F) / (NAV_start + sum(F_i * w_i)),  w_i = days remaining / days in interval
// NAV = PMS holdings value + PMS trade-date cash. External flows = capital inflow / outflow.
import { q } from "../db/client.js";
import { monthEnds } from "./scope.js";

export type Period = "1M" | "3M" | "6M" | "YTD" | "1Y" | "SI";

export interface MonthlyReturn {
  from: string;
  to: string;
  navStart: number;
  navEnd: number;
  flow: number;
  returnPct: number;
  benchmarkPct: number | null;
}

export interface PerformanceResult {
  method: string;
  period: Period;
  from: string;
  to: string;
  returnPct: number;
  benchmarkId: string | null;
  benchmarkName: string | null;
  benchmarkReturnPct: number | null;
  excessPct: number | null;
  startNav: number;
  endNav: number;
  netFlows: number;
  monthly: MonthlyReturn[];
  contributors: Contribution[];
  detractors: Contribution[];
}

export interface Contribution {
  symbol: string;
  name: string;
  pnl: number;
  contributionPct: number;
}

const dayDiff = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;

export async function resolvePeriod(period: Period): Promise<{ from: string; to: string }> {
  const me = await monthEnds();
  const to = me[me.length - 1];
  const idx = me.length - 1;
  if (period === "SI") return { from: me[0], to }; // since the first month-end, the dataset's documented inception basis
  if (period === "YTD") {
    const year = to.slice(0, 4);
    const prev = [...me].reverse().find((d) => d < `${year}-01-01`);
    return { from: prev ?? "", to };
  }
  const back = { "1M": 1, "3M": 3, "6M": 6, "1Y": 12 }[period];
  return { from: me[Math.max(0, idx - back)], to };
}

async function benchmarkLevel(benchmarkId: string, onOrBefore: string): Promise<number | null> {
  const [r] = await q<{ index_level: number }>(
    "SELECT index_level FROM benchmark_levels WHERE benchmark_id = $1 AND level_date <= $2 ORDER BY level_date DESC LIMIT 1",
    [benchmarkId, onOrBefore],
  );
  return r?.index_level ?? null;
}

/** `attribution: false` skips the per-security P&L query when only returns are needed (it is the slow part). */
export async function performance(accountIds: string[], period: Period, benchmarkId?: string | null, opts: { attribution?: boolean } = {}): Promise<PerformanceResult> {
  const me = await monthEnds();
  const navs = await q<{ as_of_date: string; nav: number }>(
    "SELECT as_of_date, SUM(nav) AS nav FROM v_nav WHERE account_id = ANY($1::text[]) GROUP BY 1 ORDER BY 1",
    [accountIds],
  );
  const navAt = new Map(navs.map((n) => [n.as_of_date, n.nav]));
  const flows = await q<{ trade_date: string; f: number }>(
    `SELECT trade_date, SUM(CASE WHEN txn_type = 'CAPITAL_INFLOW' THEN ABS(net_amount) ELSE -ABS(net_amount) END) AS f
     FROM transactions WHERE account_id = ANY($1::text[]) AND txn_type IN ('CAPITAL_INFLOW','CAPITAL_OUTFLOW') GROUP BY 1 ORDER BY 1`,
    [accountIds],
  );
  const firstFlow = flows[0]?.trade_date ?? me[0];
  const { from: pFrom, to } = await resolvePeriod(period);
  const dates = [firstFlow, ...me].filter((d, i, a) => a.indexOf(d) === i && d <= to).sort();
  const startDate = pFrom || dates[0];
  const chain = dates.filter((d) => d >= startDate);

  const monthly: MonthlyReturn[] = [];
  let growth = 1;
  for (let i = 1; i < chain.length; i++) {
    const d0 = chain[i - 1];
    const d1 = chain[i];
    const navStart = navAt.get(d0) ?? 0;
    const navEnd = navAt.get(d1) ?? 0;
    const span = Math.max(1, dayDiff(d0, d1));
    let F = 0;
    let weighted = 0;
    for (const f of flows) {
      if (f.trade_date > d0 && f.trade_date <= d1) {
        F += f.f;
        weighted += f.f * ((dayDiff(f.trade_date, d1)) / span);
      }
    }
    const denom = navStart + weighted;
    const r = denom > 0 ? (navEnd - navStart - F) / denom : 0;
    growth *= 1 + r;
    monthly.push({ from: d0, to: d1, navStart, navEnd, flow: F, returnPct: r * 100, benchmarkPct: null });
  }

  let bmName: string | null = null;
  let bmReturn: number | null = null;
  if (benchmarkId) {
    const [b] = await q<{ benchmark_name: string }>("SELECT benchmark_name FROM benchmark_master WHERE benchmark_id = $1", [benchmarkId]);
    bmName = b?.benchmark_name ?? benchmarkId;
    for (const m of monthly) {
      const a = await benchmarkLevel(benchmarkId, m.from);
      const z = await benchmarkLevel(benchmarkId, m.to);
      m.benchmarkPct = a && z ? (z / a - 1) * 100 : null;
    }
    const a = await benchmarkLevel(benchmarkId, startDate);
    const z = await benchmarkLevel(benchmarkId, to);
    bmReturn = a && z ? (z / a - 1) * 100 : null;
  }

  const attribution = opts.attribution === false ? [] : await attributionFor(accountIds, startDate, to, navAt.get(startDate) || (navAt.get(to) ?? 1));
  const returnPct = (growth - 1) * 100;
  return {
    method: "Time-weighted return, monthly Modified Dietz linked; NAV = holdings + PMS trade-date cash",
    period,
    from: startDate,
    to,
    returnPct,
    benchmarkId: benchmarkId ?? null,
    benchmarkName: bmName,
    benchmarkReturnPct: bmReturn,
    excessPct: bmReturn == null ? null : returnPct - bmReturn,
    startNav: navAt.get(startDate) ?? 0,
    endNav: navAt.get(to) ?? 0,
    netFlows: flows.filter((f) => f.trade_date > startDate && f.trade_date <= to).reduce((s, f) => s + f.f, 0),
    monthly,
    contributors: attribution.slice(0, 5),
    detractors: attribution.filter((a) => a.pnl < 0).slice(-5).reverse(),
  };
}

/** Per-security P&L over the window: change in value, plus sells and income, less buys. */
async function attributionFor(accountIds: string[], from: string, to: string, baseNav: number): Promise<Contribution[]> {
  const rows = await q<{ isin: string; symbol: string; name: string; pnl: number }>(
    `WITH v1 AS (SELECT isin, SUM(total_value) v FROM holdings_pms WHERE as_of_date = $3 AND account_id = ANY($1::text[]) GROUP BY 1),
          v0 AS (SELECT isin, SUM(total_value) v FROM holdings_pms WHERE as_of_date = $2 AND account_id = ANY($1::text[]) GROUP BY 1),
          t AS (SELECT isin,
                  SUM(CASE WHEN txn_type = 'BUY' THEN -gross_amount WHEN txn_type = 'SELL' THEN gross_amount
                           WHEN txn_type IN ('DIVIDEND','INTEREST') THEN net_amount ELSE 0 END) AS flow
                FROM transactions WHERE account_id = ANY($1::text[]) AND trade_date > $2 AND trade_date <= $3 AND isin IS NOT NULL GROUP BY 1)
     SELECT COALESCE(v1.isin, v0.isin, t.isin) AS isin, i.symbol, i.instrument_name AS name,
            COALESCE(v1.v,0) - COALESCE(v0.v,0) + COALESCE(t.flow,0) AS pnl
     FROM v1 FULL JOIN v0 ON v0.isin = v1.isin FULL JOIN t ON t.isin = COALESCE(v1.isin, v0.isin)
     JOIN instrument_master i ON i.isin = COALESCE(v1.isin, v0.isin, t.isin)
     ORDER BY pnl DESC`,
    [accountIds, from || "1900-01-01", to],
  );
  return rows.map((r) => ({
    symbol: r.symbol,
    name: r.name,
    pnl: r.pnl,
    contributionPct: baseNav ? (r.pnl / baseNav) * 100 : 0,
  }));
}
