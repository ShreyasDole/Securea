// Issuer Twin: financials with validation, and parent/subsidiary relationships with group exposure.
//
// Validation: the four most recent quarters must add up to the TTM row. A quarter that is 100x too large
// (reported in lakh instead of crore) breaks that, and dividing it by 100 restores it. Such a row is rejected
// for the affected fields and never used in ratios or growth.
import { q } from "../db/client.js";
import { round } from "./prices.js";

const TOLERANCE = 0.05;
const SUM_FIELDS = ["revenue_cr", "ebitda_cr", "pat_cr"] as const;
type SumField = (typeof SUM_FIELDS)[number];

export interface FinancialRow {
  period: string;
  periodType: "ANNUAL" | "QUARTER" | "TTM";
  periodEnd: string;
  revenueCr: number | null;
  ebitdaCr: number | null;
  patCr: number | null;
  totalDebtCr: number | null;
  netWorthCr: number | null;
  cashCr: number | null;
  roePct: number | null;
  debtEquity: number | null;
  interestCover: number | null;
  nimPct: number | null;
  gnpaPct: number | null;
  pe: number | null;
  pb: number | null;
  dividendYieldPct: number | null;
  reportedDate: string;
  /** Fields rejected by validation: they are nulled above and never used. */
  rejected?: { fields: string[]; reason: "UNIT_ERROR"; detail: string };
}

export interface ValidationIssue {
  symbol: string;
  issuerId: string;
  period: string;
  fields: string[];
  reason: "UNIT_ERROR" | "QUARTERS_DONT_SUM_TO_TTM";
  detail: string;
  factor?: number;
}

const num = (v: any) => (v === "" || v == null ? null : Number(v));

function toRow(r: any): FinancialRow {
  return {
    period: r.period,
    periodType: r.period_type,
    periodEnd: String(r.period_end).slice(0, 10),
    revenueCr: num(r.revenue_cr),
    ebitdaCr: num(r.ebitda_cr),
    patCr: num(r.pat_cr),
    totalDebtCr: num(r.total_debt_cr),
    netWorthCr: num(r.net_worth_cr),
    cashCr: num(r.cash_cr),
    roePct: num(r.roe_pct),
    debtEquity: num(r.debt_equity),
    interestCover: num(r.interest_cover),
    nimPct: num(r.nim_pct),
    gnpaPct: num(r.gnpa_pct),
    pe: num(r.pe),
    pb: num(r.pb),
    dividendYieldPct: num(r.dividend_yield_pct),
    reportedDate: String(r.reported_date).slice(0, 10),
  };
}

const FIELD_OF: Record<SumField, keyof FinancialRow> = { revenue_cr: "revenueCr", ebitda_cr: "ebitdaCr", pat_cr: "patCr" };

/** Checks the last four quarters against TTM for every issuer. Pure over the rows it is given. */
export function validateRows(symbol: string, issuerId: string, rows: FinancialRow[]): ValidationIssue[] {
  const quarters = rows.filter((r) => r.periodType === "QUARTER").sort((a, b) => (a.periodEnd < b.periodEnd ? -1 : 1)).slice(-4);
  const ttm = rows.find((r) => r.periodType === "TTM");
  if (quarters.length < 4 || !ttm) return [];
  const issues: ValidationIssue[] = [];
  for (const f of SUM_FIELDS) {
    const key = FIELD_OF[f] as "revenueCr" | "ebitdaCr" | "patCr";
    const t = ttm[key];
    const vals = quarters.map((x) => x[key]);
    if (t == null || vals.some((v) => v == null)) continue;
    const sum = (vals as number[]).reduce((s, v) => s + v, 0);
    if (Math.abs(sum / t - 1) <= TOLERANCE) continue;
    // try each quarter as the 100x culprit
    let fixed = false;
    quarters.forEach((qr, i) => {
      const adj = sum - (vals[i] as number) + (vals[i] as number) / 100;
      if (!fixed && Math.abs(adj / t - 1) <= TOLERANCE) {
        fixed = true;
        issues.push({
          symbol,
          issuerId,
          period: qr.period,
          fields: [f],
          reason: "UNIT_ERROR",
          factor: 100,
          detail: `${f} ${vals[i]} is 100x too large (lakh reported as crore): the four quarters sum to ${round(sum, 1)} against TTM ${t}; dividing by 100 gives ${round(adj, 1)}.`,
        });
      }
    });
    if (!fixed) issues.push({ symbol, issuerId, period: "last 4 quarters", fields: [f], reason: "QUARTERS_DONT_SUM_TO_TTM", detail: `${f}: the four quarters sum to ${round(sum, 1)} against TTM ${t}.` });
  }
  // merge issues on the same quarter
  const merged = new Map<string, ValidationIssue>();
  for (const i of issues) {
    const k = `${i.period}|${i.reason}`;
    const m = merged.get(k);
    if (m) {
      m.fields.push(...i.fields);
      m.detail += " " + i.detail;
    } else merged.set(k, { ...i, fields: [...i.fields] });
  }
  return [...merged.values()];
}

async function loadRows(symbol: string): Promise<{ issuerId: string; rows: FinancialRow[] }> {
  const raw = await q<any>("SELECT * FROM issuer_financials WHERE symbol = $1 ORDER BY period_end, period_type", [symbol]);
  return { issuerId: raw[0]?.issuer_id, rows: raw.map(toRow) };
}

/** Validation issues for every issuer in the table. Used by the data-quality detectors. */
export async function allFinancialIssues(): Promise<ValidationIssue[]> {
  const symbols = (await q<{ symbol: string }>("SELECT DISTINCT symbol FROM issuer_financials ORDER BY 1")).map((r) => r.symbol);
  const out: ValidationIssue[] = [];
  for (const s of symbols) {
    const { issuerId, rows } = await loadRows(s);
    out.push(...validateRows(s, issuerId, rows));
  }
  return out;
}

const ZERO_OUT: Record<string, (keyof FinancialRow)[]> = { revenue_cr: ["revenueCr"], ebitda_cr: ["ebitdaCr"], pat_cr: ["patCr"] };

export interface Financials {
  symbol: string;
  issuerId: string;
  issuerName: string;
  annual: FinancialRow[];
  quarters: FinancialRow[];
  ttm: FinancialRow | null;
  issues: ValidationIssue[];
  derived: {
    revenueGrowthYoYPct: number | null;
    ebitdaMarginTtmPct: number | null;
    netMarginTtmPct: number | null;
    latestAnnual: string | null;
  };
}

export async function financials(symbolIn: string): Promise<Financials | null> {
  const [inst] = await q<any>(
    "SELECT i.symbol, i.issuer_id, s.issuer_name FROM instrument_master i LEFT JOIN issuer_master s ON s.issuer_id = i.issuer_id WHERE upper(i.symbol) = upper($1) OR i.issuer_id = upper($1) OR lower(s.issuer_name) LIKE lower($2) ORDER BY (upper(i.symbol) = upper($1)) DESC LIMIT 1",
    [symbolIn, `%${symbolIn.replace(/[\\%_]/g, "\\$&")}%`],
  );
  if (!inst) return null;
  const sym = (await q<{ symbol: string }>("SELECT symbol FROM issuer_financials WHERE issuer_id = $1 LIMIT 1", [inst.issuer_id]))[0]?.symbol ?? inst.symbol;
  const { rows } = await loadRows(sym);
  if (rows.length === 0) return { symbol: sym, issuerId: inst.issuer_id, issuerName: inst.issuer_name, annual: [], quarters: [], ttm: null, issues: [], derived: { revenueGrowthYoYPct: null, ebitdaMarginTtmPct: null, netMarginTtmPct: null, latestAnnual: null } };
  const issues = validateRows(sym, inst.issuer_id, rows).filter((i) => i.reason === "UNIT_ERROR");
  const cleaned = rows.map((r) => {
    const bad = issues.filter((i) => i.period === r.period);
    if (!bad.length) return r;
    const fields = bad.flatMap((b) => b.fields);
    const c: FinancialRow = { ...r, rejected: { fields, reason: "UNIT_ERROR", detail: bad.map((b) => b.detail).join(" ") } };
    for (const f of fields) for (const k of ZERO_OUT[f] ?? []) (c as any)[k] = null;
    return c;
  });
  const annual = cleaned.filter((r) => r.periodType === "ANNUAL");
  const quarters = cleaned.filter((r) => r.periodType === "QUARTER");
  const ttm = cleaned.find((r) => r.periodType === "TTM") ?? null;
  const [a1, a0] = [annual[annual.length - 1], annual[annual.length - 2]];
  return {
    symbol: sym,
    issuerId: inst.issuer_id,
    issuerName: inst.issuer_name,
    annual,
    quarters,
    ttm,
    issues,
    derived: {
      revenueGrowthYoYPct: a1?.revenueCr != null && a0?.revenueCr ? round((a1.revenueCr / a0.revenueCr - 1) * 100, 2) : null,
      ebitdaMarginTtmPct: ttm?.ebitdaCr != null && ttm.revenueCr ? round((ttm.ebitdaCr / ttm.revenueCr) * 100, 2) : null,
      netMarginTtmPct: ttm?.patCr != null && ttm.revenueCr ? round((ttm.patCr / ttm.revenueCr) * 100, 2) : null,
      latestAnnual: a1?.period ?? null,
    },
  };
}

// ── relationships ────────────────────────────────────────────────────────────

export interface IssuerNode {
  issuerId: string;
  name: string;
  type: string;
  parentId: string | null;
  group: string | null;
  sector: string | null;
}

export async function issuerTree(): Promise<Map<string, IssuerNode>> {
  const rows = await q<any>("SELECT issuer_id, issuer_name, issuer_type, parent_issuer_id, group_name, sector FROM issuer_master");
  return new Map(rows.map((r) => [r.issuer_id, { issuerId: r.issuer_id, name: r.issuer_name, type: r.issuer_type, parentId: r.parent_issuer_id || null, group: r.group_name || null, sector: r.sector || null }]));
}

/** The issuer, its ultimate parent and every issuer under that parent (the group). */
export function groupOf(tree: Map<string, IssuerNode>, issuerId: string) {
  let root = tree.get(issuerId);
  const seen = new Set<string>();
  while (root?.parentId && tree.has(root.parentId) && !seen.has(root.issuerId)) {
    seen.add(root.issuerId);
    root = tree.get(root.parentId);
  }
  const rootId = root?.issuerId ?? issuerId;
  const members: IssuerNode[] = [];
  for (const n of tree.values()) {
    let cur: IssuerNode | undefined = n;
    const guard = new Set<string>();
    while (cur && !guard.has(cur.issuerId)) {
      if (cur.issuerId === rootId) {
        members.push(n);
        break;
      }
      guard.add(cur.issuerId);
      cur = cur.parentId ? tree.get(cur.parentId) : undefined;
    }
  }
  return { rootId, members };
}

export interface GroupExposureRow {
  accountId: string;
  accountName: string;
  portfolioId: string;
  nav: number;
  issuerPct: number;
  groupPct: number;
  byIssuer: { issuerId: string; name: string; pct: number }[];
  issuerLimitPct: number | null;
  exceedsLimitAtGroupLevel: boolean;
}

export async function issuerRelationships(issuerId: string, accountIds: string[], asOfArg?: string) {
  const tree = await issuerTree();
  const self = tree.get(issuerId);
  if (!self) return null;
  const { rootId, members } = groupOf(tree, issuerId);
  const root = tree.get(rootId)!;
  const parent = self.parentId ? tree.get(self.parentId) ?? null : null;
  const subsidiaries = [...tree.values()].filter((n) => n.parentId === issuerId);
  const [asOfRow] = await q<{ d: string }>("SELECT MAX(as_of_date) AS d FROM holdings_pms");
  const asOf = asOfArg ?? asOfRow.d;
  const memberIds = members.map((m) => m.issuerId);

  const navs = await q<any>("SELECT account_id, nav FROM v_nav WHERE as_of_date = $1 AND account_id = ANY($2::text[])", [asOf, accountIds]);
  const rows = await q<any>(
    "SELECT account_id, issuer_id, SUM(total_value) AS v FROM v_holdings WHERE as_of_date = $1 AND account_id = ANY($2::text[]) AND issuer_id = ANY($3::text[]) AND instrument_type NOT IN ('MUTUAL_FUND','ETF') GROUP BY 1, 2",
    [asOf, accountIds, memberIds],
  );
  const accInfo = await q<any>("SELECT account_id, account_name, portfolio_id FROM account_master WHERE account_id = ANY($1::text[])", [accountIds]);
  const rules = await q<any>("SELECT portfolio_id, limit_pct FROM portfolio_mandate_rules WHERE rule_type = 'MAX_SINGLE_ISSUER_PCT'");
  const limitOf = new Map(rules.map((r) => [r.portfolio_id as string, Number(r.limit_pct)]));

  const exposures: GroupExposureRow[] = [];
  for (const n of navs) {
    const mine = rows.filter((r) => r.account_id === n.account_id);
    if (!mine.length) continue;
    const info = accInfo.find((a) => a.account_id === n.account_id);
    const pct = (v: number) => (v / n.nav) * 100;
    const issuerV = mine.filter((r) => r.issuer_id === issuerId).reduce((s, r) => s + r.v, 0);
    const groupV = mine.reduce((s, r) => s + r.v, 0);
    const limit = limitOf.get(info.portfolio_id) ?? null;
    exposures.push({
      accountId: n.account_id,
      accountName: info.account_name,
      portfolioId: info.portfolio_id,
      nav: n.nav,
      issuerPct: round(pct(issuerV), 2),
      groupPct: round(pct(groupV), 2),
      byIssuer: mine.map((r) => ({ issuerId: r.issuer_id, name: tree.get(r.issuer_id)?.name ?? r.issuer_id, pct: round(pct(r.v), 2) })).sort((a, b) => b.pct - a.pct),
      issuerLimitPct: limit,
      exceedsLimitAtGroupLevel: limit != null && round(pct(groupV), 2) > limit && round(pct(issuerV), 2) <= limit,
    });
  }
  return {
    asOf,
    issuer: self,
    parent,
    subsidiaries,
    ultimateParent: root,
    groupName: root.group ?? self.group,
    group: members,
    exposures: exposures.sort((a, b) => b.groupPct - a.groupPct),
  };
}
