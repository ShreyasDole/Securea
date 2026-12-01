// One stock's detail page: price history, quote, valuation and fundamentals, from Yahoo Finance (unofficial, delayed, indicative).
// Yahoo's fundamentals need a session cookie and a "crumb"; both are fetched once and reused. Nothing here is stored or feeds the books.
import { liveQuotes, marketOpenNow, yahooSymbol } from "./live.js";

const UA = "Mozilla/5.0";
const TIMEOUT_MS = 8_000;

export type Range = "1D" | "1M" | "6M" | "1Y" | "5Y";
export const RANGES: Range[] = ["1D", "1M", "6M", "1Y", "5Y"];
const RANGE_QS: Record<Range, string> = {
  "1D": "interval=5m&range=1d",
  "1M": "interval=1d&range=1mo",
  "6M": "interval=1d&range=6mo",
  "1Y": "interval=1d&range=1y",
  "5Y": "interval=1wk&range=5y",
};

/** NSE tickers only: letters, digits, & and -. Keeps odd input out of the outbound URL. */
export const validSymbol = (s: string) => /^[A-Z0-9&-]{1,20}$/.test(s);

let session: { cookie: string; crumb: string; at: number } | null = null;

async function getSession(force = false) {
  if (!force && session && Date.now() - session.at < 3_600_000) return session;
  const seed = await fetch("https://fc.yahoo.com", { headers: { "User-Agent": UA }, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  const cookie = (seed.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const res = await fetch("https://query1.finance.yahoo.com/v1/test/getcrumb", { headers: { "User-Agent": UA, Cookie: cookie }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const crumb = (await res.text()).trim();
  if (!res.ok || !crumb || crumb.includes("<")) throw new Error("Yahoo did not give a session.");
  session = { cookie, crumb, at: Date.now() };
  return session;
}

async function summaryRaw(symbol: string): Promise<any> {
  const mods = "price,summaryDetail,defaultKeyStatistics,financialData,assetProfile";
  for (const attempt of [0, 1]) {
    const s = await getSession(attempt === 1);
    const res = await fetch(`https://query2.finance.yahoo.com/v10/finance/quoteSummary/${yahooSymbol(symbol)}?modules=${mods}&crumb=${encodeURIComponent(s.crumb)}`, {
      headers: { "User-Agent": UA, Cookie: s.cookie },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 401 || res.status === 403) continue; // stale session: fetch a new one once
    if (!res.ok) return null;
    return (await res.json())?.quoteSummary?.result?.[0] ?? null;
  }
  return null;
}

/** Yahoo wraps numbers as {raw, fmt}. Take the number; anything missing is null, never zero. */
const num = (v: any): number | null => {
  const x = typeof v === "object" && v !== null ? v.raw : v;
  return typeof x === "number" && Number.isFinite(x) ? x : null;
};

async function historyRaw(symbol: string, range: Range) {
  const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${yahooSymbol(symbol)}?${RANGE_QS[range]}`, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) return null;
  const r = (await res.json())?.chart?.result?.[0];
  if (!r) return null;
  const ts: number[] = r.timestamp ?? [];
  const close: (number | null)[] = r.indicators?.quote?.[0]?.close ?? [];
  const points = ts.map((t, i) => ({ t: new Date(t * 1000).toISOString(), close: close[i] })).filter((p): p is { t: string; close: number } => typeof p.close === "number");
  return { meta: r.meta ?? {}, points };
}

const memo = new Map<string, { at: number; v: any }>();
async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.v as T;
  const v = await fn();
  if (v) memo.set(key, { at: Date.now(), v });
  return v;
}

export async function stockDetail(symbol: string, range: Range) {
  const [sum, hist, lq] = await Promise.all([
    cached(`s:${symbol}`, 300_000, () => summaryRaw(symbol).catch(() => null)),
    cached(`h:${symbol}:${range}`, range === "1D" ? 15_000 : 60_000, () => historyRaw(symbol, range).catch(() => null)),
    // the price itself always comes from the short-lived live quote (15s), never from the 5-minute fundamentals or chart caches
    liveQuotes([symbol]).then((m) => m.get(symbol) ?? null).catch(() => null),
  ]);
  if (!sum && !hist) return null;
  const sd = sum?.summaryDetail ?? {}, ks = sum?.defaultKeyStatistics ?? {}, fd = sum?.financialData ?? {}, pr = sum?.price ?? {}, ap = sum?.assetProfile ?? {};
  const m = hist?.meta ?? {};
  const price = lq?.price ?? num(pr.regularMarketPrice) ?? num(m.regularMarketPrice);
  // Never m.chartPreviousClose: for a 1M or 1Y chart that is the close before the range began, not yesterday's.
  const prev = lq?.previousClose ?? num(sd.previousClose) ?? num(pr.regularMarketPreviousClose) ?? num(m.previousClose);
  // The chart ends at the live price: the cached candles can be a minute or more behind the quote.
  const points = [...(hist?.points ?? [])];
  if (lq && points.length) {
    const last = points[points.length - 1];
    if (range === "1D") {
      if (lq.quoteTime && lq.quoteTime > last.t) points.push({ t: lq.quoteTime, close: lq.price });
      else points[points.length - 1] = { ...last, close: lq.price };
    } else if (!lq.quoteTime || lq.quoteTime.slice(0, 10) >= last.t.slice(0, 10)) {
      points[points.length - 1] = { ...last, close: lq.price }; // today's (or this week's) candle
    }
  }
  // P/E is price over earnings per share, so it moves with the price; day range widens if the price breaks it.
  const eps = num(ks.trailingEps);
  const livePE = price != null && eps != null && eps > 0 ? price / eps : null;
  const hi = [num(m.regularMarketDayHigh) ?? num(sd.dayHigh), price].filter((v): v is number => v != null);
  const lo = [num(m.regularMarketDayLow) ?? num(sd.dayLow), price].filter((v): v is number => v != null);
  return {
    symbol,
    source: "Yahoo Finance (delayed, indicative)",
    fetchedAt: new Date().toISOString(),
    marketOpen: marketOpenNow(),
    name: pr.longName ?? pr.shortName ?? m.longName ?? symbol,
    exchange: m.fullExchangeName ?? "NSE",
    currency: m.currency ?? "INR",
    profile: { sector: ap.sector ?? null, industry: ap.industry ?? null, website: ap.website ?? null, employees: num(ap.fullTimeEmployees), summary: ap.longBusinessSummary ?? null },
    quote: {
      price,
      previousClose: prev,
      change: price != null && prev ? price - prev : null,
      changePct: price != null && prev ? ((price - prev) / prev) * 100 : null,
      dayHigh: hi.length ? Math.max(...hi) : null,
      dayLow: lo.length ? Math.min(...lo) : null,
      week52High: num(m.fiftyTwoWeekHigh) ?? num(sd.fiftyTwoWeekHigh),
      week52Low: num(m.fiftyTwoWeekLow) ?? num(sd.fiftyTwoWeekLow),
      volume: num(m.regularMarketVolume) ?? num(sd.volume),
      marketCap: num(pr.marketCap) ?? num(sd.marketCap),
      quoteTime: lq?.quoteTime ?? (m.regularMarketTime ? new Date(Number(m.regularMarketTime) * 1000).toISOString() : null),
    },
    valuation: {
      trailingPE: livePE ?? num(sd.trailingPE),
      forwardPE: num(sd.forwardPE) ?? num(ks.forwardPE),
      priceToBook: price != null && num(ks.bookValue) ? price / (num(ks.bookValue) as number) : num(ks.priceToBook),
      eps: num(ks.trailingEps),
      bookValue: num(ks.bookValue),
      dividendYieldPct: num(sd.dividendYield) != null ? (num(sd.dividendYield) as number) * 100 : null,
      beta: num(sd.beta) ?? num(ks.beta),
      priceToSales: num(sd.priceToSalesTrailing12Months),
    },
    fundamentals: {
      revenue: num(fd.totalRevenue),
      revenueGrowthPct: num(fd.revenueGrowth) != null ? (num(fd.revenueGrowth) as number) * 100 : null,
      grossMarginPct: num(fd.grossMargins) != null ? (num(fd.grossMargins) as number) * 100 : null,
      operatingMarginPct: num(fd.operatingMargins) != null ? (num(fd.operatingMargins) as number) * 100 : null,
      profitMarginPct: num(fd.profitMargins) != null ? (num(fd.profitMargins) as number) * 100 : null,
      roePct: num(fd.returnOnEquity) != null ? (num(fd.returnOnEquity) as number) * 100 : null,
      roaPct: num(fd.returnOnAssets) != null ? (num(fd.returnOnAssets) as number) * 100 : null,
      debtToEquity: num(fd.debtToEquity),
      currentRatio: num(fd.currentRatio),
      freeCashflow: num(fd.freeCashflow),
      totalCash: num(fd.totalCash),
      totalDebt: num(fd.totalDebt),
    },
    range,
    history: points,
    fundamentalsAvailable: !!sum,
  };
}
