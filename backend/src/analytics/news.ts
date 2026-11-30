// News feed and "why did it move". Deterministic: the verdict comes from the adjusted price move,
// the corporate-action calendar and the news feed. If none of them explains a move we say so;
// SECUREA never invents a cause.
import { q } from "../db/client.js";
import { corporateActions, dataCutoff, moveBetween, movesAround, priceSeries, type Move } from "./prices.js";

export interface NewsEvent {
  eventId: string;
  date: string;
  scope: string;
  symbol: string | null;
  issuerId: string | null;
  sector: string | null;
  type: string;
  headline: string;
  summary: string;
  sentiment: number | null;
  priceMovePct: number | null;
  windowDays: number | null;
  affectedPortfolios: string[];
  /** What the feed says this means for held positions, when it says anything. */
  impactNote: string | null;
  source: string;
  synthetic: boolean;
}

export interface RejectedEvent {
  eventId: string;
  reason: "UNKNOWN_ENTITY" | "INVALID_DATE";
  detail: string;
}

function toEvent(r: any): NewsEvent {
  return {
    eventId: r.event_id,
    date: String(r.event_date).slice(0, 10),
    scope: r.scope,
    symbol: r.symbol || null,
    issuerId: r.issuer_id || null,
    sector: r.sector || null,
    type: r.event_type,
    headline: r.headline,
    summary: r.summary,
    sentiment: r.sentiment == null || r.sentiment === "" ? null : Number(r.sentiment),
    priceMovePct: r.price_move_pct == null || r.price_move_pct === "" ? null : Number(r.price_move_pct),
    windowDays: r.move_window_days == null || r.move_window_days === "" ? null : Number(r.move_window_days),
    affectedPortfolios: String(r.affected_portfolios ?? "").split(";").filter(Boolean),
    impactNote: r.impact_note || null,
    source: r.source,
    synthetic: r.is_synthetic === "Y",
  };
}

/** Splits the raw feed into usable events and rejected ones. An event is rejected when it names a
 *  symbol that is not in the instrument master (UNKNOWN_ENTITY) or is dated after the data cut-off (INVALID_DATE). */
export async function cleanNewsFeed(): Promise<{ valid: NewsEvent[]; rejected: RejectedEvent[]; cutoff: string }> {
  const cutoff = await dataCutoff();
  const known = new Set((await q<{ symbol: string }>("SELECT symbol FROM instrument_master")).map((r) => r.symbol));
  const all = (await q<any>("SELECT * FROM news_events ORDER BY event_date, event_id")).map(toEvent);
  const valid: NewsEvent[] = [];
  const rejected: RejectedEvent[] = [];
  for (const e of all) {
    if (e.symbol && !known.has(e.symbol)) rejected.push({ eventId: e.eventId, reason: "UNKNOWN_ENTITY", detail: `${e.symbol} is not in the instrument master` });
    else if (e.date > cutoff) rejected.push({ eventId: e.eventId, reason: "INVALID_DATE", detail: `dated ${e.date}, after the data cut-off ${cutoff}` });
    else valid.push(e);
  }
  return { valid, rejected, cutoff };
}

export interface NewsQuery {
  symbols?: string[];
  sectors?: string[];
  includeMacro?: boolean;
  from?: string;
  to?: string;
}

export async function getNews(query: NewsQuery) {
  const { valid, rejected, cutoff } = await cleanNewsFeed();
  const issuerOf = new Map((await q<{ symbol: string; issuer_id: string }>("SELECT symbol, issuer_id FROM instrument_master")).map((r) => [r.symbol, r.issuer_id]));
  const issuers = new Set((query.symbols ?? []).map((s) => issuerOf.get(s)).filter(Boolean));
  const symbols = new Set(query.symbols ?? []);
  const sectors = new Set(query.sectors ?? []);
  const from = query.from ?? "0000-00-00";
  const to = query.to && query.to < cutoff ? query.to : cutoff;
  const events = valid.filter((e) => {
    if (e.date < from || e.date > to) return false;
    if (e.scope === "MACRO") return query.includeMacro ?? false;
    if (e.scope === "SECTOR") return !!e.sector && sectors.has(e.sector);
    return (e.symbol && symbols.has(e.symbol)) || (e.issuerId && issuers.has(e.issuerId));
  });
  return { events: events.sort((a, b) => (a.date < b.date ? 1 : -1)), rejected, cutoff, from: query.from, to };
}

export type MoveVerdict = "EXPLAINED_BY_CORPORATE_ACTION" | "EXPLAINED_BY_NEWS" | "NO_EXPLANATION_FOUND" | "NO_MATERIAL_MOVE" | "UNKNOWN_SYMBOL" | "NO_PRICE_DATA";

export interface MoveExplanation {
  symbol: string;
  date: string;
  verdict: MoveVerdict;
  oneDay: Move | null;
  forward: Move | null;
  /** The move the explanation is about: the larger adjusted move of the two. */
  headlineMove: Move | null;
  corporateActions: { type: string; exDate: string; factor: number; description: string }[];
  news: NewsEvent[];
  statement: string;
}

const MATERIAL_PCT = 5;
const FOLD: Record<number, string> = { 2: "twofold", 3: "threefold", 4: "fourfold", 5: "fivefold", 10: "tenfold" };
const MATCH_TRADING_DAYS = 3;

/** For a bare month (YYYY-MM): the trading day with the most striking move, raw or adjusted, starting that month. */
export async function strikingDayIn(symbol: string, yearMonth: string): Promise<string | null> {
  const series = await priceSeries(symbol);
  let best: { date: string; score: number } | null = null;
  for (let i = 1; i < series.length; i++) {
    if (!series[i].date.startsWith(yearMonth)) continue;
    const one = moveBetween(series, i - 1, i);
    const end = Math.min(i + 21, series.length - 1);
    const fwd = end > i ? moveBetween(series, i, end) : null;
    const score = Math.max(Math.abs(one.rawPct), Math.abs(one.adjustedPct), fwd ? Math.abs(fwd.adjustedPct) : 0);
    if (!best || score > best.score) best = { date: series[i].date, score };
  }
  return best?.date ?? null;
}

export async function explainMove(symbol: string, dateIn: string): Promise<MoveExplanation> {
  let date = dateIn;
  if (/^\d{4}-\d{2}$/.test(dateIn)) date = (await strikingDayIn(symbol, dateIn)) ?? `${dateIn}-01`;
  const base = { symbol, date, oneDay: null, forward: null, headlineMove: null, corporateActions: [], news: [] };
  const [inst] = await q<{ symbol: string }>("SELECT symbol FROM instrument_master WHERE symbol = $1", [symbol]);
  if (!inst) return { ...base, verdict: "UNKNOWN_SYMBOL", statement: `${symbol} is not in the instrument master, so there is nothing to explain.` };

  const { series, oneDay, forward } = await movesAround(symbol, date);
  if (!oneDay && !forward) return { ...base, verdict: "NO_PRICE_DATA", statement: `No price history for ${symbol} on or after ${date}.` };
  const cand = [oneDay, forward].filter(Boolean) as Move[];
  const headline = cand.sort((a, b) => Math.abs(b.adjustedPct) - Math.abs(a.adjustedPct))[0];

  // trading-day window around the date
  const idx = series.findIndex((p) => p.date >= date);
  const lo = series[Math.max(0, idx - MATCH_TRADING_DAYS)].date;
  const hi = series[Math.min(series.length - 1, idx + MATCH_TRADING_DAYS)].date;

  const cas = (await corporateActions(symbol)).filter((a) => a.exDate >= lo && a.exDate <= hi).map((a) => ({ type: a.type, exDate: a.exDate, factor: a.factor, description: a.description }));
  const { valid } = await cleanNewsFeed();
  const issuer = (await q<{ issuer_id: string }>("SELECT issuer_id FROM instrument_master WHERE symbol = $1", [symbol]))[0]?.issuer_id;
  const news = valid.filter((e) => e.date >= lo && e.date <= hi && (e.symbol === symbol || (e.issuerId === issuer && e.scope === "INSTRUMENT")));

  const rawBig = oneDay != null && Math.abs(oneDay.rawPct) >= MATERIAL_PCT;
  const out = { ...base, oneDay, forward, headlineMove: headline, corporateActions: cas, news };

  if (cas.length && rawBig && Math.abs(oneDay!.adjustedPct) < MATERIAL_PCT) {
    const c = cas[0];
    return { ...out, verdict: "EXPLAINED_BY_CORPORATE_ACTION", statement: `The quoted price fell ${Math.abs(oneDay!.rawPct).toFixed(1)}% only because of a ${c.description.toLowerCase()} (ex-date ${c.exDate}). After adjusting, the move is ${oneDay!.adjustedPct.toFixed(1)}%: not a loss: the number of shares held rose ${FOLD[c.factor] ?? `${c.factor}x`} and the position's value is unchanged.` };
  }
  if (Math.abs(headline.adjustedPct) < MATERIAL_PCT) {
    return { ...out, verdict: "NO_MATERIAL_MOVE", statement: `After adjusting for corporate actions, ${symbol} moved ${headline.adjustedPct.toFixed(1)}% around ${date}, which is below the ${MATERIAL_PCT}% materiality threshold.` };
  }
  const span = headline.tradingDays === 1 ? "in one session" : `over ${headline.tradingDays} trading days`;
  if (news.length) {
    return { ...out, verdict: "EXPLAINED_BY_NEWS", statement: `${symbol} moved ${headline.adjustedPct.toFixed(1)}% ${span} (adjusted). A news item within ${MATCH_TRADING_DAYS} trading days is a plausible driver: "${news[0].headline}" (${news[0].date}). This is correlation in time, not proof of cause.` };
  }
  return { ...out, verdict: "NO_EXPLANATION_FOUND", statement: `${symbol} moved ${headline.adjustedPct.toFixed(1)}% ${span} (adjusted), but I found no explanation in the news feed or the corporate-action calendar within ${MATCH_TRADING_DAYS} trading days. I will not guess a cause.` };
}

/** Adjusted moves at or above the threshold, for finding unexplained ones in bulk (used by data-quality). */
export async function largeMoves(symbol: string, thresholdPct = MATERIAL_PCT) {
  const series = await priceSeries(symbol);
  const out: Move[] = [];
  for (let i = 1; i < series.length; i++) {
    const m = (series[i].adjusted / series[i - 1].adjusted - 1) * 100;
    if (Math.abs(m) >= thresholdPct) out.push({ from: series[i - 1].date, to: series[i].date, rawPct: 0, adjustedPct: Math.round(m * 100) / 100, tradingDays: 1 });
  }
  return out;
}
