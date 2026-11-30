// Look-through exposure: sector and issuer exposure including what sits inside mutual funds and ETFs.
// Fund holdings are split into their constituents using the latest factsheet on or before the valuation
// date. If a factsheet's weights do not sum to 100% the gap is shown as its own "unallocated" bucket and
// flagged: it is never normalised away. All weights are % of NAV (holdings plus cash).
import { q } from "../db/client.js";
import { overview } from "../domain/portfolio.js";
import { round } from "./prices.js";

export interface ExposureSlice {
  name: string;
  value: number;
  weight: number;
  /** Share of this slice that comes from funds (look-through), in % of NAV. */
  viaFundsWeight?: number;
}

export interface FundCoverage {
  fundSymbol: string;
  fundName: string;
  value: number;
  weightPctNav: number;
  snapshotDate: string | null;
  /** Sum of constituent weights, % of the fund. Null if no factsheet is available. */
  coveragePct: number | null;
  complete: boolean;
  snapshotAgeDays: number | null;
  constituents: number;
}

export interface IssuerExposure {
  issuerId: string;
  name: string;
  direct: number;
  viaFunds: number;
  value: number;
  weight: number;
}

export interface Exposure {
  asOf: string;
  nav: number;
  lookThrough: boolean;
  bySector: ExposureSlice[];
  byIssuer: IssuerExposure[];
  funds: FundCoverage[];
  fundValuePctNav: number;
  flags: string[];
  method: string;
}

/** Coverage of a factsheet, the unallocated gap, and whether it is complete. The gap is reported, never redistributed. */
export function factsheetGap(rows: { weight_pct: number | string }[]) {
  const coverage = rows.reduce((s, c) => s + Number(c.weight_pct), 0);
  return { coverage, gap: Math.max(0, 100 - coverage), complete: Math.abs(coverage - 100) <= 0.05 };
}

const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

export async function exposure(accountIds: string[], lookThrough: boolean, asOfArg?: string): Promise<Exposure> {
  const ov = await overview(accountIds, asOfArg);
  const asOf = ov.asOf;
  const rows = await q<any>("SELECT * FROM v_holdings WHERE as_of_date = $1 AND account_id = ANY($2::text[])", [asOf, accountIds]);
  const issuers = new Map((await q<any>("SELECT issuer_id, issuer_name FROM issuer_master")).map((r) => [r.issuer_id as string, r.issuer_name as string]));
  const issuerBySymbol = new Map((await q<any>("SELECT symbol, issuer_id FROM instrument_master")).map((r) => [r.symbol as string, r.issuer_id as string]));

  const sector = new Map<string, { value: number; viaFunds: number }>();
  const issuer = new Map<string, { direct: number; viaFunds: number }>();
  const addSector = (name: string, v: number, via: boolean) => {
    const c = sector.get(name) ?? { value: 0, viaFunds: 0 };
    c.value += v;
    if (via) c.viaFunds += v;
    sector.set(name, c);
  };
  const addIssuer = (id: string, v: number, via: boolean) => {
    const c = issuer.get(id) ?? { direct: 0, viaFunds: 0 };
    if (via) c.viaFunds += v;
    else c.direct += v;
    issuer.set(id, c);
  };

  const flags: string[] = [];
  const funds: FundCoverage[] = [];
  const fundRows = rows.filter((r: any) => r.instrument_type === "MUTUAL_FUND" || r.instrument_type === "ETF");
  const fundIsins = [...new Set(fundRows.map((r: any) => r.isin))];

  // latest factsheet on or before the valuation date, per fund
  const constituents = new Map<string, { snapshot: string; rows: any[] }>();
  if (lookThrough && fundIsins.length) {
    const snaps = await q<{ fund_isin: string; d: string }>(
      "SELECT fund_isin, MAX(as_of_date) AS d FROM fund_constituents WHERE fund_isin = ANY($1::text[]) AND as_of_date <= $2 GROUP BY 1",
      [fundIsins, asOf],
    );
    for (const s of snaps) {
      const cr = await q<any>("SELECT * FROM fund_constituents WHERE fund_isin = $1 AND as_of_date = $2", [s.fund_isin, s.d]);
      constituents.set(s.fund_isin, { snapshot: s.d, rows: cr });
    }
  }

  for (const r of rows) {
    const isFund = r.instrument_type === "MUTUAL_FUND" || r.instrument_type === "ETF";
    const cons = isFund && lookThrough ? constituents.get(r.isin) : undefined;
    if (!cons) {
      addSector(r.sector ?? (isFund ? `${r.sub_asset_class ?? "Fund"} (not looked through)` : "Unclassified"), r.total_value, false);
      if (r.issuer_id) addIssuer(r.issuer_id, r.total_value, false);
      if (isFund && lookThrough) {
        funds.push({ fundSymbol: r.symbol, fundName: r.instrument_name, value: r.total_value, weightPctNav: round((r.total_value / ov.nav) * 100, 2), snapshotDate: null, coveragePct: null, complete: false, snapshotAgeDays: null, constituents: 0 });
        flags.push(`${r.symbol}: no constituent factsheet on or before ${asOf}, so it is shown as a single line.`);
      }
      continue;
    }
    const { coverage, gap, complete } = factsheetGap(cons.rows);
    for (const c of cons.rows) {
      const v = (r.total_value * Number(c.weight_pct)) / 100;
      const sec = c.sector || ({ GSEC: "Sovereign", TBILL: "Sovereign", TREPS: "Cash & TREPS", COMMODITY: "Commodity" } as Record<string, string>)[c.asset_type] || c.asset_type;
      addSector(sec, v, true);
      const iss = issuerBySymbol.get(c.constituent_symbol);
      if (iss) addIssuer(iss, v, true);
    }
    if (!complete) {
      addSector("Unallocated (incomplete factsheet)", (r.total_value * gap) / 100, true);
      flags.push(`${r.symbol}: constituent weights sum to ${round(coverage, 1)}% at ${cons.snapshot}, not 100%. The ${round(gap, 1)}% gap is shown as unallocated and was not redistributed.`);
    }
    funds.push({
      fundSymbol: r.symbol,
      fundName: r.instrument_name,
      value: r.total_value,
      weightPctNav: round((r.total_value / ov.nav) * 100, 2),
      snapshotDate: cons.snapshot,
      coveragePct: round(coverage, 2),
      complete,
      snapshotAgeDays: days(cons.snapshot, asOf),
      constituents: cons.rows.length,
    });
  }
  if (ov.cash > 0) addSector("Cash", ov.cash, false);

  // one line per fund even if several accounts hold it
  const merged = new Map<string, FundCoverage>();
  for (const f of funds) {
    const m = merged.get(f.fundSymbol);
    if (m) {
      m.value += f.value;
      m.weightPctNav = round(m.weightPctNav + f.weightPctNav, 2);
    } else merged.set(f.fundSymbol, { ...f });
  }
  funds.length = 0;
  funds.push(...merged.values());
  const seenFlags = new Set<string>();
  const uniqFlags = flags.filter((f) => !seenFlags.has(f) && seenFlags.add(f));
  flags.length = 0;
  flags.push(...uniqFlags);

  const stale = funds.filter((f) => f.snapshotAgeDays != null && f.snapshotAgeDays > 100);
  for (const f of stale) flags.push(`${f.fundSymbol}: factsheet is ${f.snapshotAgeDays} days old (${f.snapshotDate}).`);

  const w = (v: number) => round((v / ov.nav) * 100, 2);
  const bySector = [...sector.entries()]
    .map(([name, c]) => ({ name, value: Math.round(c.value), weight: w(c.value), viaFundsWeight: w(c.viaFunds) }))
    .sort((a, b) => b.value - a.value);
  const byIssuer = [...issuer.entries()]
    .map(([id, c]) => ({ issuerId: id, name: issuers.get(id) ?? id, direct: w(c.direct), viaFunds: w(c.viaFunds), value: Math.round(c.direct + c.viaFunds), weight: w(c.direct + c.viaFunds) }))
    .sort((a, b) => b.weight - a.weight);

  return {
    asOf,
    nav: ov.nav,
    lookThrough,
    bySector,
    byIssuer,
    funds,
    fundValuePctNav: w(fundRows.reduce((s: number, r: any) => s + r.total_value, 0)),
    flags,
    method: lookThrough
      ? "Each fund holding is split by its latest factsheet weights on or before the valuation date; weights are % of NAV including cash; incomplete factsheets are flagged, not normalised"
      : "Direct holdings only; funds are shown as single lines",
  };
}

export interface SnapshotCoverage {
  fundSymbol: string;
  snapshotDate: string;
  coveragePct: number;
  complete: boolean;
}

/** Coverage of every fund factsheet (fund x snapshot date). Used by the look-through and by the data-quality detector. */
export async function fundSnapshotCoverage(): Promise<SnapshotCoverage[]> {
  const rows = await q<{ fund_symbol: string; as_of_date: string; total: number }>(
    "SELECT fund_symbol, as_of_date, SUM(weight_pct) AS total FROM fund_constituents GROUP BY 1, 2 ORDER BY 1, 2",
  );
  return rows.map((r) => ({ fundSymbol: r.fund_symbol, snapshotDate: String(r.as_of_date).slice(0, 10), coveragePct: round(Number(r.total), 2), complete: Math.abs(Number(r.total) - 100) <= 0.05 }));
}
