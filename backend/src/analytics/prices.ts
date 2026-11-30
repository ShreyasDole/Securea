// Corporate-action-adjusted prices. A split or bonus changes the quoted price without changing value,
// so raw closes show false crashes (PRAGSOFT -80%, PUSHPAKAV -50%, TARANGEL -50%). Every move and
// return in SECUREA is computed on the adjusted series. Dividends are NOT adjusted: these are price
// returns, and income is reported separately.
import { q } from "../db/client.js";

export interface CorporateAction {
  caId: string;
  symbol: string;
  type: "SPLIT" | "BONUS";
  exDate: string;
  /** Multiplier applied to share count: split new/old, bonus (old+new)/old. Prices before ex-date are divided by it. */
  factor: number;
  description: string;
}

export interface PricePoint {
  date: string;
  raw: number;
  adjusted: number;
  /** Cumulative adjustment factor applied to this date (1 = no later split or bonus). */
  factor: number;
}

export function actionFactor(type: string, old: number, nw: number): number {
  if (!(old > 0) || !(nw > 0)) return 1;
  if (type === "SPLIT") return nw / old;
  if (type === "BONUS") return (old + nw) / old;
  return 1;
}

export async function corporateActions(symbol?: string): Promise<CorporateAction[]> {
  const rows = await q<any>(
    `SELECT ca_id, symbol, action_type, ex_date, ratio_old, ratio_new, description FROM corporate_actions
     WHERE action_type IN ('SPLIT','BONUS') ${symbol ? "AND symbol = $1" : ""} ORDER BY ex_date`,
    symbol ? [symbol] : [],
  );
  return rows.map((r) => ({
    caId: r.ca_id,
    symbol: r.symbol,
    type: r.action_type,
    exDate: String(r.ex_date).slice(0, 10),
    factor: actionFactor(r.action_type, Number(r.ratio_old), Number(r.ratio_new)),
    description: r.description,
  }));
}

/** Factor to divide a raw price on `date` by: product of all actions whose ex-date is after it. */
export function factorOn(actions: CorporateAction[], date: string): number {
  return actions.filter((a) => a.exDate > date).reduce((f, a) => f * a.factor, 1);
}

export async function priceSeries(symbol: string, from?: string, to?: string): Promise<PricePoint[]> {
  const rows = await q<{ price_date: string; price: number }>(
    `SELECT price_date, price FROM market_prices WHERE symbol = $1 AND price_type = 'CLOSE'
       AND ($2::date IS NULL OR price_date >= $2::date) AND ($3::date IS NULL OR price_date <= $3::date) ORDER BY price_date`,
    [symbol, from ?? null, to ?? null],
  );
  const actions = await corporateActions(symbol);
  return rows.map((r) => {
    const factor = factorOn(actions, r.price_date);
    return { date: r.price_date, raw: r.price, adjusted: round(r.price / factor, 4), factor };
  });
}

/** Adjusted close on `date`, or the last close before it. Null if the symbol has no price by then. */
export async function adjustedPrice(symbol: string, date: string): Promise<PricePoint | null> {
  const [r] = await q<{ price_date: string; price: number }>(
    "SELECT price_date, price FROM market_prices WHERE symbol = $1 AND price_type = 'CLOSE' AND price_date <= $2::date ORDER BY price_date DESC LIMIT 1",
    [symbol, date],
  );
  if (!r) return null;
  const factor = factorOn(await corporateActions(symbol), r.price_date);
  return { date: r.price_date, raw: r.price, adjusted: round(r.price / factor, 4), factor };
}

/** Last date the price feed covers. Anything dated later is not usable evidence. */
export async function dataCutoff(): Promise<string> {
  const [r] = await q<{ d: string }>("SELECT MAX(price_date) AS d FROM market_prices");
  return r.d;
}

export interface Move {
  from: string;
  to: string;
  rawPct: number;
  adjustedPct: number;
  tradingDays: number;
}

/** Move between two points of a series, both raw and adjusted. */
export function moveBetween(series: PricePoint[], i: number, j: number): Move {
  const a = series[i];
  const b = series[j];
  return {
    from: a.date,
    to: b.date,
    rawPct: round((b.raw / a.raw - 1) * 100, 2),
    adjustedPct: round((b.adjusted / a.adjusted - 1) * 100, 2),
    tradingDays: j - i,
  };
}

/** One-day move into `date` (vs the previous trading day), and the forward move over `windowDays` trading days. */
export async function movesAround(symbol: string, date: string, windowDays = 21) {
  const series = await priceSeries(symbol);
  const idx = series.findIndex((p) => p.date >= date);
  if (idx < 0) return { series, oneDay: null as Move | null, forward: null as Move | null };
  const oneDay = idx > 0 ? moveBetween(series, idx - 1, idx) : null;
  const end = Math.min(idx + windowDays, series.length - 1);
  const forward = end > idx ? moveBetween(series, idx, end) : null;
  return { series, oneDay, forward };
}

export const round = (n: number, dp = 2) => Math.round(n * 10 ** dp) / 10 ** dp;
