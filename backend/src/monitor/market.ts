// Market reader: Gemini with Google Search grounding finds recent public news that bears on a portfolio's holdings,
// sectors, benchmark and the rates/macro backdrop. Only public instrument and sector names leave the system (no investor
// names, no NAV, no account ids). Every item carries the source pages Google returned; nothing is stored without them.
import { config } from "../config.js";
import { geminiClient } from "../llm/gemini.js";
import { llmAllowed, recordLlmUsage, tokensFrom } from "../llm/budget.js";
import { q } from "../db/client.js";
import { saveIntel, setRefreshStatus, refreshStatus } from "./store.js";
import type { MarketIntelItem } from "./types.js";

/** What the search is built from: a strategy's public holdings. Nothing about any investor. */
export interface MarketContext {
  portfolioId: string;
  name: string;
  benchmarkName: string | null;
}

export const MARKET_REFRESH_MS = Number(process.env.MARKET_REFRESH_MS ?? 6 * 3600_000);

const SENT = new Set(["positive", "negative", "neutral"]);
const IMPACT = new Set(["high", "medium", "low"]);

export function parseIntelJson(text: string): any[] {
  const a = text.indexOf("[");
  const b = text.lastIndexOf("]");
  if (a < 0 || b <= a) return [];
  try {
    const v = JSON.parse(text.slice(a, b + 1));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function normaliseIntel(raw: any[], portfolioId: string | null, sources: { title: string; url: string }[], perItem: ({ title: string; url: string }[] | null)[] = []): MarketIntelItem[] {
  const out: MarketIntelItem[] = [];
  for (const [idx, r] of raw.slice(0, 12).entries()) {
    const clean = (v: unknown) => String(v ?? "").replace(/\s*\[\d+(?:\.\d+)?(?:\s*,\s*\d+(?:\.\d+)?)*\]/g, "").replace(/\s+/g, " ").trim();
    const headline = clean(r?.headline);
    const summary = clean(r?.summary);
    if (!headline || !summary) continue;
    const src = r?.source ? String(r.source) : null;
    const own = perItem[idx] ?? [];
    out.push({
      portfolioId,
      headline: headline.slice(0, 240),
      summary: summary.slice(0, 600),
      sentiment: SENT.has(r?.sentiment) ? r.sentiment : "neutral",
      impact: IMPACT.has(r?.impact) ? r.impact : "low",
      affects: Array.isArray(r?.affects) ? r.affects.map(String).slice(0, 6) : [],
      source: src,
      sources: (own.length ? own : sources).slice(0, 3),
      sourceMatch: own.length ? "item" : "batch",
    });
  }
  return out;
}


/** Each JSON object in the reply with its byte range (groundingSupports index UTF-8 bytes of the reply text). */
export function objectRanges(text: string): { raw: any; byteStart: number; byteEnd: number }[] {
  const out: { raw: any; byteStart: number; byteEnd: number }[] = [];
  for (const m of text.matchAll(/\{[^{}]*\}/g)) {
    try {
      out.push({ raw: JSON.parse(m[0]), byteStart: Buffer.byteLength(text.slice(0, m.index!)), byteEnd: Buffer.byteLength(text.slice(0, m.index! + m[0].length)) });
    } catch {
      /* not an item */
    }
  }
  return out;
}

/** Sources whose supported passage overlaps [start, end). */
export function sourcesForRange(supports: any[], chunkSrc: ({ title: string; url: string } | null)[], start: number, end: number) {
  const seen = new Set<string>();
  const out: { title: string; url: string }[] = [];
  for (const sp of supports) {
    const a = Number(sp?.segment?.startIndex ?? 0);
    const b = Number(sp?.segment?.endIndex ?? 0);
    if (b <= start || a >= end) continue;
    for (const i of sp.groundingChunkIndices ?? []) {
      const c = chunkSrc[i];
      if (c && !seen.has(c.url)) {
        seen.add(c.url);
        out.push(c);
      }
    }
  }
  return out;
}

export interface RefreshResult {
  status: "ok" | "unavailable" | "no_results" | "error";
  detail: string;
  added: MarketIntelItem[];
}

async function holdingNames(state: MarketContext): Promise<string[]> {
  const rows = await q<any>(
    `SELECT i.instrument_name AS n, i.sector AS s, SUM(h.total_value) AS v FROM holdings_pms h JOIN instrument_master i ON i.isin = h.isin
     WHERE h.portfolio_id = $1 AND h.as_of_date = (SELECT MAX(as_of_date) FROM holdings_pms) AND i.instrument_type IN ('EQUITY_SHARE','GSEC','CORPORATE_BOND')
     GROUP BY 1, 2 ORDER BY v DESC LIMIT 8`,
    [state.portfolioId],
  );
  return rows.map((r) => `${r.n}${r.s ? ` (${r.s})` : ""}`);
}

async function strategySectors(portfolioId: string): Promise<string[]> {
  const rows = await q<any>(
    `SELECT i.sector AS s, SUM(h.total_value) AS v FROM holdings_pms h JOIN instrument_master i ON i.isin = h.isin
     WHERE h.portfolio_id = $1 AND h.as_of_date = (SELECT MAX(as_of_date) FROM holdings_pms) AND i.sector IS NOT NULL GROUP BY 1 ORDER BY v DESC LIMIT 4`,
    [portfolioId],
  );
  return rows.map((r) => r.s);
}

export async function refreshMarketIntel(state: MarketContext): Promise<RefreshResult> {
  const ai = await geminiClient();
  if (!ai) {
    const detail = config.geminiKey ? "Gemini budget exhausted" : "No GEMINI_API_KEY configured";
    await setRefreshStatus(state.portfolioId, false, "unavailable", detail);
    return { status: "unavailable", detail, added: [] };
  }
  const names = await holdingNames(state);
  const sectors = await strategySectors(state.portfolioId);
  const prompt = `You are a market analyst for an Indian portfolio management service. You MUST use Google Search to find real news from the last 7 days that could affect an Indian portfolio with:
- Largest holdings: ${names.join("; ") || "n/a"}
- Main sectors: ${sectors.join(", ") || "n/a"}
- Benchmark: ${state.benchmarkName ?? "Nifty 50"}
Cover: (1) company-specific news for the holdings above, only if you actually find it; some names may be small or unlisted, so skip them silently; (2) sector trends for the sectors above; (3) the benchmark, RBI/rates and macro backdrop in India.
Return ONLY a JSON array of up to 8 items, most important first, no prose. Each item: {"headline": string, "summary": "one or two sentences, facts only", "sentiment": "positive"|"negative"|"neutral" (for a long holder), "impact": "high"|"medium"|"low", "affects": [holding or sector names], "source": "publisher name"}.
Never invent news. If nothing relevant is found return [].`;

  try {
    // Grounding is intermittent: the model sometimes answers without searching. Such answers carry no sources and are
    // rejected, so ask again (once) with the search requirement restated.
    let res: Awaited<ReturnType<typeof ai.models.generateContent>> | null = null;
    let sources: { title: string; url: string }[] = [];
    for (let attempt = 0; attempt < 2 && !sources.length; attempt++) {
      // geminiClient() checked the budget before the first call; the retry is a second paid call, so check again before every one.
      if (attempt > 0 && !(await llmAllowed())) break;
      res = await ai.models.generateContent({
        model: config.geminiModel,
        contents: [{ role: "user", parts: [{ text: attempt ? `You did not use Google Search. You MUST run Google Search now and base every item on the results.

${prompt}` : prompt }] }],
        config: { tools: [{ googleSearch: {} }], temperature: 0.1, maxOutputTokens: 12000 },
      });
      await recordLlmUsage({ model: config.geminiModel, purpose: "market_intel", ...tokensFrom(res.usageMetadata), groundingCalls: 1 });
      const chunks = res.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
      sources = chunks.filter((c) => c.web?.uri).map((c) => ({ title: c.web!.title ?? new URL(c.web!.uri!).hostname, url: c.web!.uri! }));
    }
    if (!res) throw new Error("no response");
    const text = res.text ?? "";
    const gm = res.candidates?.[0]?.groundingMetadata;
    const chunkSrc = (gm?.groundingChunks ?? []).map((c) => (c.web?.uri ? { title: c.web.title ?? new URL(c.web.uri).hostname, url: c.web.uri } : null));
    const ranges = objectRanges(text);
    const parsed = ranges.length ? ranges.map((r) => r.raw) : parseIntelJson(text);
    const perItem = ranges.length ? ranges.map((r) => sourcesForRange(gm?.groundingSupports ?? [], chunkSrc, r.byteStart, r.byteEnd)) : [];
    const items = normaliseIntel(parsed, state.portfolioId, sources, perItem).filter((i) => i.sources.length > 0);
    if (!items.length) {
      console.warn(`market intel ${state.portfolioId}: no usable items; sources=${sources.length}; raw=${JSON.stringify((res.text ?? "").slice(0, 600))}; finish=${res.candidates?.[0]?.finishReason}; gm=${JSON.stringify(res.candidates?.[0]?.groundingMetadata ?? null).slice(0, 500)}`);
      const detail = sources.length ? "Search ran but returned no usable items" : "Search returned no grounded sources";
      await setRefreshStatus(state.portfolioId, true, "no_results", detail);
      return { status: "no_results", detail, added: [] };
    }
    const added = await saveIntel(items);
    await setRefreshStatus(state.portfolioId, true, "ok", `${items.length} items, ${added.length} new, ${sources.length} sources`);
    return { status: "ok", detail: `${added.length} new of ${items.length}`, added };
  } catch (e: any) {
    await setRefreshStatus(state.portfolioId, false, "error", String(e.message).slice(0, 300));
    return { status: "error", detail: e.message, added: [] };
  }
}

export async function marketRefreshDue(portfolioId: string): Promise<boolean> {
  const s = await refreshStatus(portfolioId);
  if (!s) return true;
  return Date.now() - new Date(s.lastAttempt).getTime() > MARKET_REFRESH_MS;
}
