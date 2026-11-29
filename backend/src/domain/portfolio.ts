// Valuation, allocation and holdings. All weights are % of NAV (holdings + PMS trade-date cash),
// the same convention the PMS uses in holdings_pms.weight_pct.
import { q } from "../db/client.js";
import { latestDate } from "./scope.js";

export interface Slice {
  name: string;
  value: number;
  weight: number;
}

export interface Overview {
  asOf: string;
  accounts: string[];
  nav: number;
  holdingsValue: number;
  cash: number;
  cashPct: number;
  costValue: number;
  unrealisedGain: number;
  unrealisedGainPct: number;
  positions: number;
  byAssetClass: Slice[];
  bySubAssetClass: Slice[];
  bySector: Slice[];
  byMarketCap: Slice[];
  top: { symbol: string; name: string; value: number; weight: number; gainPct: number; sector: string | null }[];
  staleAccounts: string[];
}

const pct = (v: number, nav: number) => (nav ? (v / nav) * 100 : 0);

export async function overview(accountIds: string[], asOfArg?: string): Promise<Overview> {
  const asOf = asOfArg ?? (await latestDate());
  const [nav] = await q<{ holdings_value: number; cash: number; nav: number }>(
    "SELECT COALESCE(SUM(holdings_value),0) AS holdings_value, COALESCE(SUM(cash),0) AS cash, COALESCE(SUM(nav),0) AS nav FROM v_nav WHERE as_of_date = $1 AND account_id = ANY($2::text[])",
    [asOf, accountIds],
  );
  const rows = await q<any>(
    "SELECT * FROM v_holdings WHERE as_of_date = $1 AND account_id = ANY($2::text[])",
    [asOf, accountIds],
  );
  const group = (key: (r: any) => string): Slice[] => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + r.total_value);
    return [...m.entries()]
      .map(([name, value]) => ({ name, value, weight: pct(value, nav.nav) }))
      .sort((a, b) => b.value - a.value);
  };
  const byAssetClass = group((r) => r.asset_class ?? "Unclassified");
  if (nav.cash > 0) byAssetClass.push({ name: "CASH", value: nav.cash, weight: pct(nav.cash, nav.nav) });

  const bySym = new Map<string, { symbol: string; name: string; value: number; cost: number; sector: string | null }>();
  for (const r of rows) {
    const cur = bySym.get(r.isin) ?? { symbol: r.symbol, name: r.instrument_name, value: 0, cost: 0, sector: r.sector };
    cur.value += r.total_value;
    cur.cost += r.cost_value;
    bySym.set(r.isin, cur);
  }
  const cost = rows.reduce((s: number, r: any) => s + r.cost_value, 0);
  const mv = rows.reduce((s: number, r: any) => s + r.market_value, 0);

  const stale = [...new Set(rows.filter((r: any) => r.price_date < asOf).map((r: any) => r.account_id))] as string[];

  return {
    asOf,
    accounts: accountIds,
    nav: nav.nav,
    holdingsValue: nav.holdings_value,
    cash: nav.cash,
    cashPct: pct(nav.cash, nav.nav),
    costValue: cost,
    unrealisedGain: mv - cost,
    unrealisedGainPct: cost ? ((mv - cost) / cost) * 100 : 0,
    positions: rows.length,
    byAssetClass,
    bySubAssetClass: group((r) => r.sub_asset_class ?? "Unclassified"),
    bySector: group((r) => r.sector ?? "Unclassified").filter((s) => s.name !== "Sovereign" || s.value > 0),
    byMarketCap: group((r) => (r.market_cap_category ? r.market_cap_category : r.asset_class === "EQUITY" ? "Unclassified" : "n/a")),
    top: [...bySym.values()]
      .map((v) => ({
        symbol: v.symbol,
        name: v.name,
        value: v.value,
        weight: pct(v.value, nav.nav),
        gainPct: v.cost ? ((v.value - v.cost) / v.cost) * 100 : 0,
        sector: v.sector,
      }))
      .sort((a, b) => b.value - a.value),
    staleAccounts: stale,
  };
}

export async function holdings(accountIds: string[], asOfArg?: string) {
  const asOf = asOfArg ?? (await latestDate());
  return q<any>(
    `SELECT account_id, symbol, instrument_name, asset_class, sector, market_cap_category, quantity, avg_cost, price, price_date,
            cost_value, market_value, accrued_interest, total_value, weight_pct
     FROM v_holdings WHERE as_of_date = $1 AND account_id = ANY($2::text[]) ORDER BY total_value DESC`,
    [asOf, accountIds],
  );
}

export async function navHistory(accountIds: string[]) {
  return q<{ as_of_date: string; nav: number; holdings_value: number; cash: number }>(
    `SELECT as_of_date, SUM(nav) AS nav, SUM(holdings_value) AS holdings_value, SUM(cash) AS cash
     FROM v_nav WHERE account_id = ANY($1::text[]) GROUP BY 1 ORDER BY 1`,
    [accountIds],
  );
}
