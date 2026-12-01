// Live (delayed, indicative) NSE prices from Yahoo Finance. This is an OVERLAY for display only:
// the official NAV, mandate checks and every stored figure keep using the end-of-day prices in the database.
// Yahoo is an unofficial source (no licence, may throttle or change). Swap this one file for a licensed feed in production.

export interface LiveQuote {
  symbol: string;
  price: number;
  previousClose: number | null;
  changePct: number | null;
  /** When the exchange last traded, ISO. */
  quoteTime: string | null;
  marketState: "OPEN" | "CLOSED";
}

const TTL_MS = 15_000;
const TIMEOUT_MS = 6_000;
const MAX_PARALLEL = 6;
const cache = new Map<string, { at: number; quote: LiveQuote | null }>();
const inflight = new Map<string, Promise<LiveQuote | null>>();

/** NSE equity symbols as the book holds them ("ICICIBANK", "M&M") to Yahoo's ("ICICIBANK.NS", "M%26M.NS"). */
export const yahooSymbol = (s: string) => `${encodeURIComponent(s.trim().toUpperCase())}.NS`;

/** NSE cash session: 09:15 to 15:30 IST, Monday to Friday (holidays are not modelled; the quote time tells the truth). */
export function marketOpenNow(now = new Date()): boolean {
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  const day = ist.getUTCDay();
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return day >= 1 && day <= 5 && mins >= 9 * 60 + 15 && mins <= 15 * 60 + 30;
}

async function fetchOne(symbol: string): Promise<LiveQuote | null> {
  try {
    const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${yahooSymbol(symbol)}?interval=1d&range=5d`, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const result = (await res.json())?.chart?.result?.[0];
    const meta = result?.meta;
    const price = Number(meta?.regularMarketPrice);
    if (!Number.isFinite(price) || price <= 0) return null;
    // "chartPreviousClose" is the close before the START of the requested range, not yesterday's. Yesterday's close is the second-last daily candle.
    const closes: number[] = (result?.indicators?.quote?.[0]?.close ?? []).filter((c: unknown) => typeof c === "number");
    const prev = Number(closes.length >= 2 ? closes[closes.length - 2] : meta?.previousClose);
    const prevOk = Number.isFinite(prev) && prev > 0;
    return {
      symbol,
      price,
      previousClose: prevOk ? prev : null,
      changePct: prevOk ? ((price - prev) / prev) * 100 : null,
      quoteTime: meta?.regularMarketTime ? new Date(Number(meta.regularMarketTime) * 1000).toISOString() : null,
      marketState: marketOpenNow() ? "OPEN" : "CLOSED",
    };
  } catch {
    return null; // throttled, offline or unknown symbol: shown as "no live price", never guessed
  }
}

function quoteFor(symbol: string): Promise<LiveQuote | null> {
  const hit = cache.get(symbol);
  if (hit && Date.now() - hit.at < TTL_MS) return Promise.resolve(hit.quote);
  const running = inflight.get(symbol);
  if (running) return running;
  const p = fetchOne(symbol).then((quote) => {
    cache.set(symbol, { at: Date.now(), quote });
    inflight.delete(symbol);
    return quote;
  });
  inflight.set(symbol, p);
  return p;
}

/** Quotes for the given symbols. Cached for 15s and shared between users, so ten people watching costs one fetch per symbol. */
export async function liveQuotes(symbols: string[]): Promise<Map<string, LiveQuote>> {
  const uniq = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))];
  const out = new Map<string, LiveQuote>();
  for (let i = 0; i < uniq.length; i += MAX_PARALLEL) {
    const batch = uniq.slice(i, i + MAX_PARALLEL);
    const got = await Promise.all(batch.map(quoteFor));
    batch.forEach((s, k) => got[k] && out.set(s, got[k]!));
  }
  return out;
}
