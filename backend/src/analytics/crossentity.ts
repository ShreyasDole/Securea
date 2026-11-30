// Cross-entity questions: who holds a security, how two scopes compare, and what changed between two dates.
// Everything is computed from the PMS holdings snapshots and respects the account list it is given
// (callers pass only accounts the user may see).
import { q } from "../db/client.js";
import { overview } from "../domain/portfolio.js";
import { performance, type Period } from "../domain/performance.js";
import { latestDate, monthEnds } from "../domain/scope.js";
import { round } from "./prices.js";

// ── who holds ────────────────────────────────────────────────────────────────

export interface HolderRow {
  accountId: string;
  accountName: string;
  portfolioId: string;
  portfolioName: string;
  investorId: string;
  investorName: string;
  symbol: string;
  quantity: number;
  value: number;
  weightPctNav: number;
}

export interface WhoHolds {
  asOf: string;
  target: { kind: "SECURITY" | "ISSUER"; id: string; name: string; symbols: string[] };
  direct: HolderRow[];
  viaFunds: { fundSymbol: string; accountId: string; investorId: string; fundValue: number; weightInFundPct: number; indirectValue: number }[];
  byPortfolio: { portfolioId: string; portfolioName: string; value: number; accounts: number }[];
  byInvestor: { investorId: string; investorName: string; value: number; accounts: number }[];
  totalValue: number;
}

export async function resolveTarget(input: string) {
  const s = String(input ?? "").trim();
  const [inst] = await q<any>("SELECT symbol, instrument_name, issuer_id FROM instrument_master WHERE upper(symbol) = upper($1) OR upper(isin) = upper($1) LIMIT 1", [s]);
  if (inst) return { kind: "SECURITY" as const, id: inst.symbol as string, name: inst.instrument_name as string, symbols: [inst.symbol as string] };
  const [iss] = await q<any>("SELECT issuer_id, issuer_name FROM issuer_master WHERE upper(issuer_id) = upper($1) OR lower(issuer_name) LIKE lower($2) ORDER BY (upper(issuer_id) = upper($1)) DESC LIMIT 1", [s, `%${s.replace(/[\\%_]/g, "\\$&")}%`]);
  if (iss) {
    const syms = (await q<{ symbol: string }>("SELECT symbol FROM instrument_master WHERE issuer_id = $1", [iss.issuer_id])).map((r) => r.symbol);
    return { kind: "ISSUER" as const, id: iss.issuer_id as string, name: iss.issuer_name as string, symbols: syms };
  }
  const [byName] = await q<any>("SELECT symbol, instrument_name FROM instrument_master WHERE lower(instrument_name) LIKE lower($1) LIMIT 1", [`%${s.replace(/[\\%_]/g, "\\$&")}%`]);
  if (byName) return { kind: "SECURITY" as const, id: byName.symbol as string, name: byName.instrument_name as string, symbols: [byName.symbol as string] };
  return null;
}

export async function whoHolds(targetInput: string, accountIds: string[], asOfArg?: string): Promise<WhoHolds | null> {
  const target = await resolveTarget(targetInput);
  if (!target) return null;
  const asOf = asOfArg ?? (await latestDate());
  const rows = await q<any>(
    `SELECT h.account_id, a.account_name, h.portfolio_id, p.portfolio_name, h.investor_id, i.investor_name, h.symbol, h.quantity, h.total_value, n.nav
     FROM v_holdings h
     JOIN account_master a ON a.account_id = h.account_id
     LEFT JOIN portfolio_master p ON p.portfolio_id = h.portfolio_id
     LEFT JOIN investor_master i ON i.investor_id = h.investor_id
     LEFT JOIN v_nav n ON n.account_id = h.account_id AND n.as_of_date = h.as_of_date
     WHERE h.as_of_date = $1 AND h.account_id = ANY($2::text[]) AND h.symbol = ANY($3::text[]) AND h.quantity > 0
     ORDER BY h.total_value DESC`,
    [asOf, accountIds, target.symbols],
  );
  const direct: HolderRow[] = rows.map((r) => ({
    accountId: r.account_id,
    accountName: r.account_name,
    portfolioId: r.portfolio_id,
    portfolioName: r.portfolio_name,
    investorId: r.investor_id,
    investorName: r.investor_name,
    symbol: r.symbol,
    quantity: r.quantity,
    value: r.total_value,
    weightPctNav: r.nav ? round((r.total_value / r.nav) * 100, 2) : 0,
  }));

  // indirect: funds whose latest factsheet contains the target
  const viaFunds: WhoHolds["viaFunds"] = [];
  const snaps = await q<{ fund_isin: string; d: string }>("SELECT fund_isin, MAX(as_of_date) AS d FROM fund_constituents WHERE as_of_date <= $1 GROUP BY 1", [asOf]);
  for (const sn of snaps) {
    const cons = await q<any>("SELECT fund_symbol, weight_pct FROM fund_constituents WHERE fund_isin = $1 AND as_of_date = $2 AND constituent_symbol = ANY($3::text[])", [sn.fund_isin, sn.d, target.symbols]);
    if (!cons.length) continue;
    const w = cons.reduce((s, c) => s + Number(c.weight_pct), 0);
    const held = await q<any>("SELECT account_id, investor_id, total_value FROM v_holdings WHERE as_of_date = $1 AND isin = $2 AND account_id = ANY($3::text[])", [asOf, sn.fund_isin, accountIds]);
    for (const h of held) viaFunds.push({ fundSymbol: cons[0].fund_symbol, accountId: h.account_id, investorId: h.investor_id, fundValue: h.total_value, weightInFundPct: round(w, 2), indirectValue: Math.round((h.total_value * w) / 100) });
  }

  const group = <T extends { value: number }>(key: (r: HolderRow) => string, make: (r: HolderRow) => Omit<T, "value" | "accounts">) => {
    const m = new Map<string, any>();
    for (const r of direct) {
      const k = key(r);
      const c = m.get(k) ?? { ...make(r), value: 0, accounts: 0 };
      c.value += r.value;
      c.accounts += 1;
      m.set(k, c);
    }
    return [...m.values()].sort((a, b) => b.value - a.value);
  };
  return {
    asOf,
    target,
    direct,
    viaFunds,
    byPortfolio: group((r) => r.portfolioId, (r) => ({ portfolioId: r.portfolioId, portfolioName: r.portfolioName })),
    byInvestor: group((r) => r.investorId, (r) => ({ investorId: r.investorId, investorName: r.investorName })),
    totalValue: direct.reduce((s, r) => s + r.value, 0),
  };
}

// ── compare two scopes ──────────────────────────────────────────────────────

export interface ScopeSummary {
  label: string;
  accountIds: string[];
  asOf: string;
  nav: number;
  cashPct: number;
  positions: number;
  returnPct: number;
  benchmarkName: string | null;
  benchmarkReturnPct: number | null;
  excessPct: number | null;
  allocation: { name: string; weight: number }[];
  top: { symbol: string; weight: number }[];
}

export async function summariseScope(label: string, accountIds: string[], period: Period, benchmarkId: string | null): Promise<ScopeSummary> {
  const ov = await overview(accountIds);
  const perf = await performance(accountIds, period, benchmarkId);
  return {
    label,
    accountIds,
    asOf: ov.asOf,
    nav: ov.nav,
    cashPct: round(ov.cashPct, 2),
    positions: ov.positions,
    returnPct: round(perf.returnPct, 2),
    benchmarkName: perf.benchmarkName,
    benchmarkReturnPct: perf.benchmarkReturnPct == null ? null : round(perf.benchmarkReturnPct, 2),
    excessPct: perf.excessPct == null ? null : round(perf.excessPct, 2),
    allocation: ov.byAssetClass.map((a) => ({ name: a.name, weight: round(a.weight, 2) })),
    top: ov.top.slice(0, 5).map((t) => ({ symbol: t.symbol, weight: round(t.weight, 2) })),
  };
}

export async function compareScopes(a: ScopeSummary, b: ScopeSummary) {
  const symbolsOf = async (acc: string[], asOf: string) => (await q<{ symbol: string }>("SELECT DISTINCT symbol FROM v_holdings WHERE as_of_date = $1 AND account_id = ANY($2::text[])", [asOf, acc])).map((r) => r.symbol);
  const sa = new Set(await symbolsOf(a.accountIds, a.asOf));
  const sb = new Set(await symbolsOf(b.accountIds, b.asOf));
  const common = [...sa].filter((s) => sb.has(s));
  const classes = [...new Set([...a.allocation, ...b.allocation].map((x) => x.name))];
  const allocationDiff = classes.map((name) => {
    const wa = a.allocation.find((x) => x.name === name)?.weight ?? 0;
    const wb = b.allocation.find((x) => x.name === name)?.weight ?? 0;
    return { name, a: wa, b: wb, diff: round(wa - wb, 2) };
  });
  return {
    navDiff: a.nav - b.nav,
    returnDiffPts: round(a.returnPct - b.returnPct, 2),
    commonHoldings: common,
    onlyA: sa.size - common.length,
    onlyB: sb.size - common.length,
    overlapPctOfSmaller: round((common.length / Math.max(1, Math.min(sa.size, sb.size))) * 100, 1),
    allocationDiff,
  };
}

// ── what changed between two dates ──────────────────────────────────────────

export interface PositionChange {
  symbol: string;
  name: string;
  change: "ADDED" | "REMOVED" | "RESIZED" | "UNCHANGED";
  qtyBefore: number;
  qtyAfter: number;
  valueBefore: number;
  valueAfter: number;
  weightBefore: number;
  weightAfter: number;
}

/** Latest month-end snapshot on or before `date`. */
export async function snapDate(date: string): Promise<string | null> {
  const me = await monthEnds();
  return [...me].reverse().find((d) => d <= date) ?? null;
}

export async function compareSnapshots(accountIds: string[], dateA: string, dateB: string) {
  let [a, b] = [await snapDate(dateA), await snapDate(dateB)];
  if (!a || !b) return null;
  if (a > b) [a, b] = [b, a];
  const load = async (d: string) => {
    const rows = await q<any>("SELECT isin, symbol, instrument_name, asset_class, sector, SUM(quantity) AS qty, SUM(total_value) AS v FROM v_holdings WHERE as_of_date = $1 AND account_id = ANY($2::text[]) GROUP BY 1,2,3,4,5", [d, accountIds]);
    const [n] = await q<{ nav: number }>("SELECT COALESCE(SUM(nav),0) AS nav FROM v_nav WHERE as_of_date = $1 AND account_id = ANY($2::text[])", [d, accountIds]);
    return { rows, nav: n.nav };
  };
  const [A, B] = [await load(a), await load(b)];
  const byIsin = new Map<string, PositionChange>();
  const put = (r: any, side: "A" | "B") => {
    const c = byIsin.get(r.isin) ?? { symbol: r.symbol, name: r.instrument_name, change: "UNCHANGED" as const, qtyBefore: 0, qtyAfter: 0, valueBefore: 0, valueAfter: 0, weightBefore: 0, weightAfter: 0 };
    if (side === "A") {
      c.qtyBefore = r.qty;
      c.valueBefore = r.v;
      c.weightBefore = round((r.v / A.nav) * 100, 2);
    } else {
      c.qtyAfter = r.qty;
      c.valueAfter = r.v;
      c.weightAfter = round((r.v / B.nav) * 100, 2);
    }
    byIsin.set(r.isin, c);
  };
  A.rows.forEach((r) => put(r, "A"));
  B.rows.forEach((r) => put(r, "B"));
  const changes = [...byIsin.values()].map((c) => ({
    ...c,
    change: (c.qtyBefore === 0 && c.qtyAfter > 0 ? "ADDED" : c.qtyBefore > 0 && c.qtyAfter === 0 ? "REMOVED" : Math.abs(c.qtyAfter - c.qtyBefore) > 1e-6 ? "RESIZED" : "UNCHANGED") as PositionChange["change"],
  }));
  const shift = (key: "asset_class" | "sector") => {
    const w = (rows: any[], nav: number) => {
      const m = new Map<string, number>();
      for (const r of rows) m.set(r[key] ?? "Unclassified", (m.get(r[key] ?? "Unclassified") ?? 0) + r.v);
      return new Map([...m].map(([k, v]) => [k, (v / nav) * 100]));
    };
    const wa = w(A.rows, A.nav);
    const wb = w(B.rows, B.nav);
    return [...new Set([...wa.keys(), ...wb.keys()])]
      .map((name) => ({ name, before: round(wa.get(name) ?? 0, 2), after: round(wb.get(name) ?? 0, 2), shiftPts: round((wb.get(name) ?? 0) - (wa.get(name) ?? 0), 2) }))
      .sort((x, y) => Math.abs(y.shiftPts) - Math.abs(x.shiftPts));
  };
  return {
    from: a,
    to: b,
    navBefore: A.nav,
    navAfter: B.nav,
    added: changes.filter((c) => c.change === "ADDED").sort((x, y) => y.valueAfter - x.valueAfter),
    removed: changes.filter((c) => c.change === "REMOVED").sort((x, y) => y.valueBefore - x.valueBefore),
    resized: changes.filter((c) => c.change === "RESIZED").sort((x, y) => Math.abs(y.valueAfter - y.valueBefore) - Math.abs(x.valueAfter - x.valueBefore)),
    unchanged: changes.filter((c) => c.change === "UNCHANGED").length,
    assetClassShift: shift("asset_class"),
    sectorShift: shift("sector"),
  };
}
