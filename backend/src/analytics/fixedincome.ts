// Fixed-income analytics: yield to maturity, duration, convexity and parallel rate shocks.
// Method (matches the reference in tools/datagen): semi-annual coupons counted back from maturity,
// first period = days to next coupon / 182.5, YTM solved on the dirty price (clean + accrued per 100).
// Price impact of a parallel shift dy is approximated by  -D_mod*dy + 0.5*C*dy^2  and cross-checked
// against a full re-pricing at y + dy. Matured bonds are excluded and flagged.
import { q } from "../db/client.js";
import { latestDate } from "../domain/scope.js";
import { round } from "./prices.js";

const MS_DAY = 86_400_000;
const d = (iso: string) => new Date(iso + "T00:00:00Z");
const iso = (dt: Date) => dt.toISOString().slice(0, 10);

function addMonths(dt: Date, n: number): Date {
  const total = dt.getUTCMonth() + n;
  const y = dt.getUTCFullYear() + Math.floor(total / 12);
  const m = ((total % 12) + 12) % 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(dt.getUTCDate(), last)));
}

export interface Cashflows {
  /** Period offsets from settlement in coupon periods: f, f+1, ... */
  times: number[];
  flows: number[];
  freq: number;
}

/** Cash flows per 100 face. Dates counted back from maturity in steps of 12/freq months. */
export function cashflows(couponPct: number, maturity: string, settle: string, freq = 2): Cashflows | null {
  const mat = d(maturity);
  const st = d(settle);
  if (mat <= st) return null;
  const step = 12 / freq;
  const dates: Date[] = [];
  for (let k = 0, c = mat; c > st; k++, c = addMonths(mat, -step * (k))) dates.push(c);
  dates.reverse();
  const f = (dates[0].getTime() - st.getTime()) / MS_DAY / (365 / freq);
  const times = dates.map((_, i) => f + i);
  const flows = dates.map((_, i) => couponPct / freq + (i === dates.length - 1 ? 100 : 0));
  return { times, flows, freq };
}

export const priceFromYield = (cf: Cashflows, y: number) => cf.flows.reduce((s, c, i) => s + c / (1 + y / cf.freq) ** cf.times[i], 0);

export function solveYtm(cf: Cashflows, dirty: number): number {
  let lo = 0;
  let hi = 0.5;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (priceFromYield(cf, mid) > dirty) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export interface BondMetrics {
  ytmPct: number;
  macaulayYears: number;
  modifiedDuration: number;
  convexity: number;
  dirtyPrice: number;
  yearsToMaturity: number;
}

export function bondMetrics(cf: Cashflows, dirty: number, years: number): BondMetrics {
  const y = solveYtm(cf, dirty);
  const k = cf.freq;
  let pv = 0;
  let wt = 0;
  let cx = 0;
  cf.flows.forEach((c, i) => {
    const t = cf.times[i];
    const p = c / (1 + y / k) ** t;
    pv += p;
    wt += (t / k) * p;
    cx += (t * (t + 1)) * p / (k * k);
  });
  const mac = wt / pv;
  return {
    ytmPct: y * 100,
    macaulayYears: mac,
    modifiedDuration: mac / (1 + y / k),
    convexity: cx / pv / (1 + y / k) ** 2,
    dirtyPrice: dirty,
    yearsToMaturity: years,
  };
}

/** -D*dy + 0.5*C*dy^2 with dy in decimal. Returns a fraction of price. */
export const approxImpact = (m: BondMetrics, dy: number) => -m.modifiedDuration * dy + 0.5 * m.convexity * dy * dy;

export interface BondPosition {
  account: string;
  symbol: string;
  name: string;
  isin: string;
  type: string;
  rating: string | null;
  coupon: number;
  maturity: string;
  value: number;
  weightPctNav: number;
  metrics: BondMetrics | null;
  /** Approx impact of the shock as a fraction of value, and the exact re-pricing as a cross-check. */
  impactPct?: number;
  fullRepricePct?: number;
  impactInr?: number;
  fullRepriceInr?: number;
  excluded?: string;
}

export interface FixedIncomeResult {
  asOf: string;
  nav: number;
  bonds: BondPosition[];
  bondValue: number;
  bondPctNav: number;
  /** Value-weighted over included bonds. */
  portfolioModifiedDuration: number | null;
  portfolioMacaulayYears: number | null;
  portfolioYtmPct: number | null;
  portfolioConvexity: number | null;
  excluded: { symbol: string; reason: string }[];
}

export async function fixedIncome(accountIds: string[], asOfArg?: string): Promise<FixedIncomeResult> {
  const asOf = asOfArg ?? (await latestDate());
  const rows = await q<any>(
    `SELECT h.account_id, h.isin, h.symbol, h.total_value, h.instrument_name, h.instrument_type, h.credit_rating,
            i.coupon_rate_pct, i.maturity_date, i.coupon_frequency, i.status
     FROM v_holdings h JOIN instrument_master i ON i.isin = h.isin
     WHERE h.as_of_date = $1 AND h.account_id = ANY($2::text[]) AND h.instrument_type IN ('GSEC','CORPORATE_BOND')`,
    [asOf, accountIds],
  );
  const [nav] = await q<{ nav: number }>("SELECT COALESCE(SUM(nav),0) AS nav FROM v_nav WHERE as_of_date = $1 AND account_id = ANY($2::text[])", [asOf, accountIds]);
  const bonds: BondPosition[] = [];
  const excluded: { symbol: string; reason: string }[] = [];
  for (const r of rows) {
    const [px] = await q<any>(
      "SELECT price, accrued_interest_per_100 FROM market_prices WHERE isin = $1 AND price_type = 'CLEAN_PRICE' AND price_date <= $2::date ORDER BY price_date DESC LIMIT 1",
      [r.isin, asOf],
    );
    const base = {
      account: r.account_id,
      symbol: r.symbol,
      name: r.instrument_name,
      isin: r.isin,
      type: r.instrument_type,
      rating: r.credit_rating,
      coupon: Number(r.coupon_rate_pct),
      maturity: String(r.maturity_date).slice(0, 10),
      value: r.total_value,
      weightPctNav: round((r.total_value / nav.nav) * 100, 2),
    };
    const freq = String(r.coupon_frequency).toUpperCase().startsWith("QUARTER") ? 4 : String(r.coupon_frequency).toUpperCase().startsWith("ANNUAL") ? 1 : 2;
    const cf = cashflows(base.coupon, base.maturity, asOf, freq);
    if (!cf) {
      const reason = `matured on ${base.maturity} but still held and marked ${r.status}`;
      excluded.push({ symbol: r.symbol, reason });
      bonds.push({ ...base, metrics: null, excluded: reason });
      continue;
    }
    if (!px) {
      excluded.push({ symbol: r.symbol, reason: "no clean price" });
      bonds.push({ ...base, metrics: null, excluded: "no clean price" });
      continue;
    }
    const dirty = Number(px.price) + Number(px.accrued_interest_per_100 ?? 0);
    const years = (d(base.maturity).getTime() - d(asOf).getTime()) / MS_DAY / 365;
    bonds.push({ ...base, metrics: bondMetrics(cf, dirty, years) });
  }
  const inc = bonds.filter((b) => b.metrics);
  const bondValue = bonds.reduce((s, b) => s + b.value, 0);
  const incValue = inc.reduce((s, b) => s + b.value, 0);
  const wavg = (f: (m: BondMetrics) => number) => (incValue ? inc.reduce((s, b) => s + b.value * f(b.metrics!), 0) / incValue : null);
  return {
    asOf,
    nav: nav.nav,
    bonds,
    bondValue,
    bondPctNav: round((bondValue / nav.nav) * 100, 2),
    portfolioModifiedDuration: wavg((m) => m.modifiedDuration),
    portfolioMacaulayYears: wavg((m) => m.macaulayYears),
    portfolioYtmPct: wavg((m) => m.ytmPct),
    portfolioConvexity: wavg((m) => m.convexity),
    excluded,
  };
}

export interface RateShock extends FixedIncomeResult {
  bps: number;
  totalImpactInr: number;
  totalImpactPctNav: number;
  totalImpactPctBonds: number;
  fullRepriceInr: number;
  assumptions: string[];
}

/** Parallel shift of `bps` basis points applied to every direct bond's yield to maturity. Fund holdings are excluded. */
export async function rateShock(accountIds: string[], bps: number, asOf?: string): Promise<RateShock> {
  const fi = await fixedIncome(accountIds, asOf);
  const dy = bps / 10_000;
  let tot = 0;
  let full = 0;
  for (const b of fi.bonds) {
    if (!b.metrics) continue;
    const cf = cashflows(b.coupon, b.maturity, fi.asOf)!;
    const y0 = b.metrics.ytmPct / 100;
    const repriced = priceFromYield(cf, y0 + dy) / b.metrics.dirtyPrice - 1;
    b.impactPct = approxImpact(b.metrics, dy);
    b.fullRepricePct = repriced;
    b.impactInr = b.value * b.impactPct;
    b.fullRepriceInr = b.value * repriced;
    tot += b.impactInr;
    full += b.fullRepriceInr;
  }
  const incValue = fi.bonds.filter((b) => b.metrics).reduce((s, b) => s + b.value, 0);
  return {
    ...fi,
    bps,
    totalImpactInr: tot,
    totalImpactPctNav: fi.nav ? (tot / fi.nav) * 100 : 0,
    totalImpactPctBonds: incValue ? (tot / incValue) * 100 : 0,
    fullRepriceInr: full,
    assumptions: [
      "Parallel shift: every bond's yield to maturity moves by the same number of basis points",
      "Price impact ≈ −Modified duration × Δy + ½ × Convexity × Δy², cross-checked against a full re-pricing",
      "Direct bond and G-sec holdings only; fund look-through is excluded",
      "Instantaneous shock: no carry, roll-down, credit-spread change or reinvestment",
      "This is a sensitivity estimate, not a forecast of where rates will go",
    ],
  };
}

// ── yield curve and market rates ─────────────────────────────────────────────

export interface CurvePoint {
  tenor: number;
  yieldPct: number;
  interpolated?: boolean;
}

export const STANDARD_TENORS = [0.25, 0.5, 1, 2, 3, 5, 7, 10, 15, 20, 30];

export async function yieldCurve(asOfArg?: string, interpolateMissing = false) {
  const asOf = asOfArg ?? (await latestDate());
  const [snap] = await q<{ d: string }>("SELECT MAX(as_of_date) AS d FROM yield_curve_snapshots WHERE as_of_date <= $1", [asOf]);
  if (!snap?.d) return null;
  const rows = await q<{ tenor_years: number; yield_pct: number }>("SELECT tenor_years, yield_pct FROM yield_curve_snapshots WHERE as_of_date = $1 ORDER BY tenor_years", [snap.d]);
  const points: CurvePoint[] = rows.map((r) => ({ tenor: Number(r.tenor_years), yieldPct: Number(r.yield_pct) }));
  const missing = STANDARD_TENORS.filter((t) => !points.some((p) => p.tenor === t));
  if (interpolateMissing) {
    for (const t of missing) {
      const lo = [...points].filter((p) => p.tenor < t).sort((a, b) => b.tenor - a.tenor)[0];
      const hi = [...points].filter((p) => p.tenor > t).sort((a, b) => a.tenor - b.tenor)[0];
      if (lo && hi) points.push({ tenor: t, yieldPct: round(lo.yieldPct + ((hi.yieldPct - lo.yieldPct) * (t - lo.tenor)) / (hi.tenor - lo.tenor), 3), interpolated: true });
    }
    points.sort((a, b) => a.tenor - b.tenor);
  }
  return { snapshotDate: snap.d, points, missingTenors: missing, interpolated: interpolateMissing && missing.length > 0 };
}

export type RateField = "repo_rate" | "tbill_91d" | "gsec_1y" | "gsec_5y" | "gsec_10y";

/** Market-rate series with outliers (decimal slips such as 72.41) detected and replaced by the previous valid value. */
export async function cleanRateSeries(field: RateField) {
  const rows = await q<any>(`SELECT rate_date, ${field} AS v FROM market_rates ORDER BY rate_date`);
  const vals = rows.map((r) => Number(r.v));
  const out: { date: string; value: number; raw: number; outlier: boolean }[] = [];
  let lastGood: number | null = null;
  rows.forEach((r, i) => {
    const near = vals.slice(Math.max(0, i - 5), i + 6).filter((_, j) => j !== Math.min(i, 5)).sort((a, b) => a - b);
    const med = near[Math.floor(near.length / 2)];
    const outlier = Math.abs(vals[i] - med) > 1.0;
    if (!outlier) lastGood = vals[i];
    out.push({ date: String(r.rate_date).slice(0, 10), raw: vals[i], outlier, value: outlier && lastGood != null ? lastGood : vals[i] });
  });
  return out;
}

export async function latestValidRate(field: RateField, asOfArg?: string) {
  const asOf = asOfArg ?? (await latestDate());
  const s = (await cleanRateSeries(field)).filter((p) => p.date <= asOf);
  const last = s[s.length - 1];
  return last ? { date: last.date, value: last.value, wasOutlier: last.outlier, raw: last.raw } : null;
}

void iso;

/** Bonds whose maturity is on or before `asOf` but which instrument_master still marks ACTIVE (e.g. PRIT92526). */
export async function maturedButActive(asOfArg?: string) {
  const asOf = asOfArg ?? (await latestDate());
  return q<{ symbol: string; maturity_date: string; status: string }>(
    "SELECT symbol, maturity_date, status FROM instrument_master WHERE instrument_type IN ('GSEC','CORPORATE_BOND') AND maturity_date <= $1::date AND status = 'ACTIVE' ORDER BY symbol",
    [asOf],
  );
}
