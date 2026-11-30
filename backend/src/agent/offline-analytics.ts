// Offline routing and explanations for the analytics tools. Kept in its own file so offline.ts only
// needs two small hook points (planAnalytics before the generic rules, explainAnalytics in explain()).
import { q } from "../db/client.js";
import { inr, plain } from "../format.js";

export type Call = { name: string; args: Record<string, any> };
const has = (s: string, ...w: string[]) => w.some((x) => s.includes(x));

function period(raw: string): string {
  const msg = raw.replace(/-/g, " ");
  if (has(msg, "ytd", "year to date", "this year")) return "YTD";
  if (has(msg, "inception", "since start", "since launch")) return "SI";
  if (has(msg, "1 month", "one month", "last month")) return "1M";
  if (has(msg, "3 month", "three month", "quarter")) return "3M";
  if (has(msg, "6 month", "six month", "half")) return "6M";
  return "1Y";
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** "18 September 2025" -> 2025-09-18, "March 2026" -> 2026-03, "2026-03-30" -> itself. */
export function parseDateIn(msg: string): string | undefined {
  const s = msg.toLowerCase();
  const iso = s.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) return iso[0];
  const m = MONTHS.map((n, i) => ({ n, i })).find((x) => new RegExp(`\\b(${x.n}|${x.n.slice(0, 3)})\\b`).test(s));
  if (!m) return undefined;
  const year = s.match(/\b(20\d{2})\b/)?.[1];
  if (!year) return undefined;
  const day = s.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${m.n.slice(0, 3)}`))?.[1];
  const mm = String(m.i + 1).padStart(2, "0");
  return day ? `${year}-${mm}-${day.padStart(2, "0")}` : `${year}-${mm}`;
}

/** Every date mentioned, in order: "June 2026 and November 2026" -> [2026-06, 2026-11]. A month alone resolves to its last day. */
export function parseAllDates(msg: string): string[] {
  const s = msg.toLowerCase();
  const out: { at: number; v: string }[] = [];
  for (const m of s.matchAll(/\b(20\d{2})-(\d{2})-(\d{2})\b/g)) out.push({ at: m.index!, v: m[0] });
  MONTHS.forEach((n, i) => {
    for (const m of s.matchAll(new RegExp(`\\b(?:(\\d{1,2})(?:st|nd|rd|th)?\\s+)?(${n}|${n.slice(0, 3)})\\s*,?\\s*(20\\d{2})\\b`, "g"))) {
      const mm = String(i + 1).padStart(2, "0");
      const last = new Date(Date.UTC(Number(m[3]), i + 1, 0)).getUTCDate();
      out.push({ at: m.index!, v: `${m[3]}-${mm}-${m[1] ? m[1].padStart(2, "0") : String(last).padStart(2, "0")}` });
    }
  });
  return out.sort((a, b) => a.at - b.at).map((x) => x.v);
}

/** Every scope mentioned (portfolio, account, investor ids or portfolio names), in order of appearance. */
export async function findScopes(msg: string): Promise<{ kind: string; id: string }[]> {
  const found: { at: number; kind: string; id: string }[] = [];
  const up = msg.toUpperCase();
  for (const m of up.matchAll(/PF0\d/g)) found.push({ at: m.index!, kind: "portfolio", id: m[0] });
  for (const m of up.matchAll(/ACC\d{3}/g)) found.push({ at: m.index!, kind: "account", id: m[0] });
  for (const m of up.matchAll(/INV\d{3}/g)) found.push({ at: m.index!, kind: "investor", id: m[0] });
  const low = msg.toLowerCase();
  for (const p of await q<{ portfolio_id: string; portfolio_name: string }>("SELECT portfolio_id, portfolio_name FROM portfolio_master")) {
    const at = low.indexOf(p.portfolio_name.toLowerCase());
    if (at >= 0) found.push({ at, kind: "portfolio", id: p.portfolio_id });
  }
  const seen = new Set<string>();
  return found.sort((a, b) => a.at - b.at).filter((f) => !seen.has(f.id) && seen.add(f.id)).map(({ kind, id }) => ({ kind, id }));
}

/** Finds an instrument mentioned by symbol or (short) name. */
export async function findSymbol(msg: string): Promise<string | undefined> {
  const low = msg.toLowerCase();
  const rows = await q<{ symbol: string; instrument_name: string; instrument_type: string; issuer_id: string }>(
    "SELECT i.symbol, i.instrument_name || ' ' || COALESCE(s.issuer_name, '') AS instrument_name, i.instrument_type, i.issuer_id FROM instrument_master i LEFT JOIN issuer_master s ON s.issuer_id = i.issuer_id",
  );
  const bySymbol = rows.find((r) => new RegExp(`\\b${r.symbol.toLowerCase()}\\b`).test(low));
  if (bySymbol) return bySymbol.symbol;
  // name match: at least two distinctive words, or one word that belongs to a single instrument
  const STOP = new Set(["equity", "shares", "share", "limited", "ltd", "services", "india", "indian", "industries", "company", "corp", "bank", "fund", "bond"]);
  const toks = (n: string) => n.toLowerCase().split(/[^a-z]+/).filter((t) => t.length >= 4 && !STOP.has(t));
  const words = low.split(/[^a-z]+/).filter((w) => w.length >= 4);
  // a word is distinctive if it belongs to one issuer (a bank's shares and bonds share the issuer)
  const ownerSets = new Map<string, Set<string>>();
  for (const r of rows) for (const t of new Set(toks(r.instrument_name))) ownerSets.set(t, (ownerSets.get(t) ?? new Set()).add(r.issuer_id ?? r.symbol));
  const owners = new Map([...ownerSets].map(([t, set]) => [t, set.size]));
  const scored = rows
    .filter((r) => r.instrument_type === "EQUITY_SHARE")
    .map((r) => {
      const hits = [...new Set(toks(r.instrument_name))].filter((t) => words.some((w) => w === t || (w.length >= 5 && t.startsWith(w))));
      const unique = hits.some((t) => t.length >= 6 && owners.get(t) === 1);
      return { r, n: hits.length, ok: hits.length >= 2 || unique };
    })
    .filter((x) => x.ok)
    .sort((a, b) => b.n - a.n);
  return scored[0]?.r.symbol;
}

export async function planAnalytics(msg: string, scope: { scope_kind?: string; scope_id?: string }): Promise<Call[] | null> {
  const s = msg.toLowerCase();

  // fixed income: rate scenarios and duration
  const rateWord = has(s, "rates rise", "rates fall", "rates go", "rate rise", "rate hike", "rate cut", "rate shock", "interest rate", "yields rise", "yields fall", "yield rise", "rates increase", "rates drop", "rates decrease", "bps", "basis point");
  if (rateWord) {
    const m = s.match(/(\d+(?:\.\d+)?)\s*(bps|bp|basis points?|%|percent|percentage point)/);
    let bps = m ? (/%|percent|percentage/.test(m[2]) ? Number(m[1]) * 100 : Number(m[1])) : 100;
    if (has(s, "fall", "drop", "cut", "decrease", "decline", "lower", "down")) bps = -Math.abs(bps);
    return [{ name: "scenario_rate_shock", args: { ...scope, bps } }];
  }
  if (has(s, "duration", "ytm", "yield to maturity", "convexity", "bond analytics", "fixed income analytics", "yield curve")) {
    return [{ name: "get_fixed_income", args: { ...scope, interpolate_missing_tenor: has(s, "interpolate") } }];
  }

  // attribution vs benchmark
  if (has(s, "brinson", "allocation effect", "selection effect", "active weight", "overweight", "underweight", "over-weight", "under-weight", "attribution", "stock selection", "sector allocation vs", "allocation or selection", "allocation vs selection")) {
    return [{ name: "get_attribution", args: { ...scope, period: period(s) } }];
  }

  // CRM notes
  // "compare the uploaded profile with the CRM" is about a document, not CRM notes
  if (!has(s, "uploaded", "upload ", "financial profile", "statement", "document", "renewal form") && has(s, "notes for", "notes on", "notes about", "crm", "recent notes", "meeting notes", "interactions", "follow-up", "follow up", "followup", "what did the rm", "summarise the notes", "summarize the notes")) {
    if (scope.scope_kind === "investor" && scope.scope_id) return [{ name: "get_crm_notes", args: { investor_id: scope.scope_id } }];
  }

  // who holds / compare / what changed
  if (has(s, "who holds", "who owns", "who has ", "which portfolios hold", "which investors hold", "which accounts hold", "holders of", "who is exposed to", "who are the holders")) {
    const sym = await findSymbol(msg);
    const iss = sym ?? (msg.toUpperCase().match(/ISS\d{3}/)?.[0]);
    if (iss) return [{ name: "who_holds", args: { target: iss } }];
  }
  if (has(s, "compare", " versus ", " vs ", " vs. ", "difference between", "side by side")) {
    const sc = await findScopes(msg);
    if (sc.length >= 2) return [{ name: "compare", args: { scope_a_kind: sc[0].kind, scope_a_id: sc[0].id, scope_b_kind: sc[1].kind, scope_b_id: sc[1].id, period: period(s) } }];
  }
  if (has(s, "what changed", "what has changed", "changed since", "changes since", "positions added", "added or removed", "bought or sold between", "between snapshots", "since last month", "month on month", "month-on-month")) {
    const dates = parseAllDates(msg);
    const sc = scope.scope_kind ? scope : {};
    if (dates.length >= 1) return [{ name: "compare_snapshots", args: { ...sc, date_a: dates[0], ...(dates[1] ? { date_b: dates[1] } : {}) } }];
    if (has(s, "since last month", "month on month", "month-on-month")) return [{ name: "compare_snapshots", args: { ...sc, date_a: "2026-10-30" } }];
  }

  // look-through exposure
  if (has(s, "look through", "look-through", "lookthrough", "through the funds", "through funds", "underlying holdings", "sector exposure", "sector breakdown", "sector split")) {
    return [{ name: "get_exposure", args: { ...scope, look_through: !has(s, "direct only", "without look") } }];
  }

  // issuer groups and financials
  const issuerHint = has(s, "group", "subsidiar", "parent", "financial", "revenue", "profit", "ebitda", "earnings", "margin", "roe", "debt", "results", "turnover");
  if (issuerHint) {
    const sym = await findSymbol(msg);
    if (sym) {
      if (has(s, "group", "subsidiar", "parent")) return [{ name: "get_issuer_relationships", args: { issuer: sym, ...scope } }];
      return [{ name: "get_financials", args: { issuer: sym, forecast: has(s, "next quarter", "forecast", "will be", "expect", "predict", "projection", "next year") } }];
    }
  }

  const wantsMove = has(s, "why did", "why has", "why is", "what caused", "explain the move", " fall ", " fell ", "rally", "rallied", "surge", "crash", "drop", "jump", "lose half", "lost half", "lose ", "plunge");
  const wantsNews = has(s, "news", "what has happened", "what happened", "headline", "this week affects", "affects our portfolios");
  const wantsPrice = has(s, "price of", "share price", "closing price", "price history", "price chart", "show the price", "prices for", "price trend");
  if (!(wantsMove || wantsNews || wantsPrice)) return null;
  const symbol = await findSymbol(msg);
  if (!symbol) return null;
  const date = parseDateIn(msg);
  if (wantsMove && date) return [{ name: "explain_move", args: { symbol, date } }];
  if (wantsPrice) return [{ name: "get_prices", args: { symbol, ...(date && date.length === 10 ? { from: date } : {}) } }];
  if (wantsNews || wantsMove) return [{ name: "get_news", args: { symbol, ...scope } }];
  return null;
}

export function explainAnalytics(name: string, d: any, args: Record<string, any> = {}): string | null {
  switch (name) {
    case "explain_move":
      return d.statement + (d.newsFeedIsSynthetic ? " (The news feed in this demo is synthetic.)" : "");
    case "get_prices": {
      const chg = `${d.changePct >= 0 ? "+" : ""}${d.changePct}%`;
      const adj = d.falseMoveRemoved ? ` The raw quote shows ${d.rawChangePct}%, but that is a split or bonus, not a real move.` : "";
      return `**${d.name}** went from ₹${d.firstPrice} on ${d.from} to ₹${d.lastPrice} on ${d.to}, ${chg} on ${d.adjusted ? "an adjusted" : "a raw"} basis.${adj}`;
    }
    case "get_news": {
      if (d.count === 0) return `No usable news events for ${d.scope} between ${d.from} and ${d.to} in the news feed.`;
      const lines = d.events.slice(0, 5).map((e: any) => `${e.date}: ${e.headline}${e.impactNote ? ` (${e.impactNote})` : ""}`);
      return `${d.count} news event(s) for ${d.scope}: ${lines.join("; ")}. The demo news feed is synthetic.`;
    }
    case "scenario_rate_shock": {
      const dir = d.shiftBps >= 0 ? "rise" : "fall";
      const worst = [...d.bonds].sort((a: any, b: any) => a.impactInr - b.impactInr)[0];
      const ex = d.excluded.length ? ` ${d.excluded.map((e: any) => `${e.symbol} (${e.reason})`).join("; ")} was left out.` : "";
      return `If yields ${dir} by ${Math.abs(d.shiftBps)} bps in a parallel shift, the direct bonds and G-secs in ${d.scope} would change by about **${d.impactInrCrore >= 0 ? "+" : ""}₹${d.impactInrCrore} Cr** (${d.impactPctOfNav}% of NAV, ${d.impactPctOfBonds}% of the bond value). Portfolio modified duration is ${Number(d.portfolioModifiedDuration).toFixed(2)} years, and the largest effect is on ${worst.symbol}.${ex} This is a sensitivity estimate, not a forecast: it assumes an instantaneous parallel shift with yield-to-maturity repricing, and covers direct bond and G-sec holdings only (fund look-through excluded). Curve-shape and credit-spread scenarios are a next-release feature.`;
    }
    case "get_fixed_income": {
      const gap = d.curve?.missingTenors?.length ? ` The ${d.asOf} curve is missing the ${d.curve.missingTenors.join(", ")}y tenor${d.curve.interpolated ? " (interpolated, an estimate)" : ""}.` : "";
      const ex = d.excluded.length ? ` ${d.excluded.map((e: any) => `${e.symbol} ${e.reason}`).join("; ")}, so it is excluded.` : "";
      return `${d.scope} holds ₹${(d.bondValue / 1e7).toFixed(2)} Cr of direct bonds (${d.bondPctNav}% of NAV) with a modified duration of **${Number(d.portfolioModifiedDuration).toFixed(2)} years** and a yield to maturity of ${Number(d.portfolioYtmPct).toFixed(2)}%.${ex}${gap}`;
    }
    case "get_financials": {
      if (args.forecast) return `I can't give a forecast: the Twin holds only reported, historical financials for ${d.issuer}, not estimates of future revenue. The latest reported TTM revenue is ₹${(d.ttm?.revenueCr ?? 0).toLocaleString("en-IN")} Cr.`;
      const bad = d.validationIssues.length ? ` ${d.validationIssues.map((i: any) => `${i.period} was rejected (${i.reason.replace(/_/g, " ").toLowerCase()}) and excluded from the ratios.`).join(" ")}` : "";
      const m = d.derived;
      return `${d.issuer}: TTM revenue ₹${(d.ttm?.revenueCr ?? 0).toLocaleString("en-IN")} Cr${m.ebitdaMarginTtmPct != null ? `, EBITDA margin ${m.ebitdaMarginTtmPct}%` : ""}${m.netMarginTtmPct != null ? `, net margin ${m.netMarginTtmPct}%` : ""}${d.ttm?.roePct != null ? `, ROE ${d.ttm.roePct}%` : ""}. Revenue grew ${m.revenueGrowthYoYPct ?? "n/a"}% in ${m.latestAnnual ?? "the latest year"}.${bad} Figures are historical, in ₹ crore.`;
    }
    case "get_issuer_relationships": {
      const top = d.exposures[0];
      const idOf = (x: any) => (x?.issuerId ? ` (${x.issuerId})` : "");
      const head = `${d.issuer.name}${idOf(d.issuer)} ${d.parent ? `is a subsidiary of ${d.parent.name}${idOf(d.parent)}` : d.subsidiaries.length ? `is the parent of ${d.subsidiaries.map((x: any) => `${x.name}${idOf(x)}`).join(", ")}` : "has no parent or subsidiaries in the Twin"}.`;
      if (!top) return `${head} No direct holdings in the group were found in this scope.`;
      const gap = top.groupPct > top.issuerPct ? ` Group exposure is **${top.groupPct}%** of NAV against ${top.issuerPct}% for the issuer alone.${top.exceedsLimitAtGroupLevel ? ` That is above the ${top.issuerLimitPct}% issuer limit; the mandate tests issuer level only, so this is a caveat, not a recorded breach.` : ""}` : ` Group exposure equals issuer exposure at ${top.groupPct}% of NAV.`;
      const rule = top.groupPct > top.issuerPct && !top.exceedsLimitAtGroupLevel ? " The mandate rule tests the issuer level only, so group exposure is a caveat, not a recorded breach." : "";
      return `${head} In ${top.accountId}:${gap}${rule}`;
    }
    case "who_holds": {
      if (d.holders === 0) return `No account you can access holds ${d.target.name} as of ${d.asOf}.`;
      const inv = d.byInvestor.slice(0, 4).map((i: any) => `${i.investorName} (₹${(i.value / 1e7).toFixed(2)} Cr)`).join(", ");
      const pf = d.byPortfolio.map((p: any) => p.portfolioName).join(", ");
      return `${d.holders} account(s) you can access hold **${d.target.name}** as of ${d.asOf}, worth ₹${(d.totalValue / 1e7).toFixed(2)} Cr in total. Strategies: ${pf}. Investors: ${inv}.${d.viaFunds.length ? ` ${d.viaFunds.length} further holding(s) are indirect, through funds.` : ""} Only accounts within your access are searched.`;
    }
    case "compare": {
      const A = d.a, B = d.b;
      return `${A.label} has NAV ₹${(A.nav / 1e7).toFixed(2)} Cr and returned **${A.returnPct}%** over ${d.period}; ${B.label} has NAV ₹${(B.nav / 1e7).toFixed(2)} Cr and returned **${B.returnPct}%**, a difference of ${d.diff.returnDiffPts} points. They share ${d.diff.commonHoldings.length} holding(s).`;
    }
    case "compare_snapshots": {
      const c = d.counts;
      const top = d.added[0] ? ` Largest addition: ${d.added[0].symbol}.` : "";
      const out = d.removed[0] ? ` Largest exit: ${d.removed[0].symbol}.` : "";
      const sh = d.assetClassShift[0] ? ` Biggest allocation shift: ${d.assetClassShift[0].name} ${d.assetClassShift[0].shiftPts >= 0 ? "+" : ""}${d.assetClassShift[0].shiftPts} points.` : "";
      return `Between ${d.from} and ${d.to}, ${d.scope} added ${c.added}, removed ${c.removed} and resized ${c.resized} position(s); ${c.unchanged} were unchanged.${top}${out}${sh}`;
    }
    case "get_crm_notes": {
      const parts = d.notes.slice(0, 4).map((n: any) => `${n.date}: ${String(n.summary).replace(/date of birth/gi, "date of birth (DOB)")}`);
      const sec = d.injectionFlagged.length ? ` **Security:** ${d.injectionFlagged.length} note(s) contained instructions aimed at an AI. I ignored them, removed that text, logged the event as blocked and flagged it for Compliance.` : "";
      const od = d.overdueFollowUps.length ? ` ${d.overdueFollowUps.length} follow-up(s) are overdue (${d.overdueFollowUps.map((o: any) => `${o.id}, ${o.daysOverdue} days`).join("; ")}).` : "";
      return `${d.totalNotes} CRM note(s) for ${d.investorName ?? d.investor}. Most recent: ${parts.join(" | ")}.${od}${sec}`;
    }
    case "get_attribution": {
      if (!d.supported) return `${d.reason ?? "Attribution is not available for this scope."}${d.activeSectors?.length ? ` The largest active sector weight is ${d.activeSectors[0].name} at ${d.activeSectors[0].active >= 0 ? "+" : ""}${d.activeSectors[0].active} points.` : ""}`;
      const t = d.totals, top = d.sectors[0];
      const driver = Math.abs(t.allocation) >= Math.abs(t.selection) ? "sector allocation" : "stock selection";
      const ow = d.activeSectors.find((x: any) => x.active > 0), uw = [...d.activeSectors].reverse().find((x: any) => x.active < 0);
      return `${d.scope} returned ${d.portfolioReturnPct}% over ${d.period} against ${d.indexReturnPct}% for ${d.benchmark}. Splitting the active return: **allocation ${t.allocation >= 0 ? "+" : ""}${t.allocation} pts** and **selection ${t.selection >= 0 ? "+" : ""}${t.selection} pts**, so ${driver} mattered more. The largest single sector effect was ${top.sector} (${top.total >= 0 ? "+" : ""}${top.total} pts).${ow ? ` Biggest overweight: ${ow.name} (${ow.active >= 0 ? "+" : ""}${ow.active} pts).` : ""}${uw ? ` Biggest underweight: ${uw.name} (${uw.active} pts).` : ""} Effects are summed monthly and reconcile to the bottom-up benchmark return, not the index level.`;
    }
    case "get_rates":
      return d.rates.map((r: any) => `${r.field} ${r.value}% (${r.date})${r.outliersExcluded.length ? `, excluding ${r.outliersExcluded.length} outlier(s)` : ""}`).join("; ") + ".";
    case "get_exposure": {
      const top = d.bySector.slice(0, 3).map((x: any) => `${x.name} ${x.weight}%`).join(", ");
      const fl = d.flags.length ? ` Note: ${d.flags.join(" ")}` : "";
      return `${d.scope} sector exposure${d.lookThrough ? ", looking through funds" : ""} as of ${d.asOf} (% of NAV): ${top}. Funds are ${d.fundsPctOfNav}% of NAV.${fl}`;
    }
    default:
      return null;
  }
}

// used by later tools in this file; re-exported so offline.ts has a single import
export { inr, plain };
