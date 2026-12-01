// Live prices overlay and PM ideas.
//   GET /api/workbench/investors/:id/live   a client's equity holdings re-priced at the latest quote
//   GET /api/portfolios/:id/live            the same for one portfolio (what a portfolio manager works on)
//   GET /api/portfolios/:id/ideas           ideas for the PM to review, with reasoning (pm/ideas.ts)
// Display only. Nothing here is stored or feeds the mandate engine, the official NAV or any decision.
import type { FastifyInstance } from "fastify";
import { AccessDenied, accessibleAccounts, can, requireCap } from "../auth/principal.js";
import { principalOf, requireStaff } from "../auth/request.js";
import { q } from "../db/client.js";
import { holdings } from "../domain/portfolio.js";
import { resolveScope } from "../domain/scope.js";
import { liveQuotes, marketOpenNow } from "../market/live.js";
import { portfolioIdeas } from "../pm/ideas.js";

async function liveBook(accountIds: string[]) {
  const rows = (await holdings(accountIds)).filter((r: any) => r.asset_class === "EQUITY" && Number(r.quantity) > 0);
  const quotes = await liveQuotes(rows.map((r: any) => String(r.symbol)));

  // one line per symbol across the accounts
  const bySym = new Map<string, { qty: number; eodValue: number }>();
  for (const r of rows) {
    const k = String(r.symbol).toUpperCase();
    const cur = bySym.get(k) ?? { qty: 0, eodValue: 0 };
    cur.qty += Number(r.quantity);
    cur.eodValue += Number(r.market_value);
    bySym.set(k, cur);
  }
  const items = [...bySym.entries()].map(([symbol, h]) => {
    const qt = quotes.get(symbol);
    const liveValue = qt ? qt.price * h.qty : null;
    return {
      symbol,
      livePrice: qt?.price ?? null,
      dayChangePct: qt?.changePct ?? null,
      quoteTime: qt?.quoteTime ?? null,
      eodValue: h.eodValue,
      liveValue,
      deltaInr: liveValue == null ? null : liveValue - h.eodValue,
    };
  });
  // The total compares like with like: only positions that have a live price are re-priced.
  const priced = items.filter((i) => i.liveValue != null);
  const eodPriced = priced.reduce((s, i) => s + i.eodValue, 0);
  const livePriced = priced.reduce((s, i) => s + (i.liveValue as number), 0);
  return {
    source: "Yahoo Finance (delayed, indicative)",
    fetchedAt: new Date().toISOString(),
    marketOpen: marketOpenNow(),
    priced: priced.length,
    equityPositions: items.length,
    eodPricedValue: eodPriced,
    livePricedValue: livePriced,
    deltaInr: livePriced - eodPriced,
    deltaPct: eodPriced ? ((livePriced - eodPriced) / eodPriced) * 100 : null,
    items,
  };
}

/** The accounts of one portfolio that this person may see. Same rule as /api/portfolios/:id. */
async function visiblePortfolioAccounts(p: Awaited<ReturnType<typeof principalOf>>, pid: string) {
  requireCap(p, "VIEW_PORTFOLIO_DATA");
  const visible = await accessibleAccounts(p);
  const rows = await q<{ account_id: string }>("SELECT account_id FROM account_master WHERE portfolio_id = $1 AND account_id = ANY($2::text[]) ORDER BY 1", [pid, visible]);
  if (!rows.length) {
    const [exists] = await q("SELECT 1 FROM portfolio_master WHERE portfolio_id = $1", [pid]);
    if (!exists) return null;
    throw new AccessDenied(`${p.name} (${p.roleName}) is not authorised to access portfolio ${pid}.`);
  }
  return rows.map((r) => r.account_id);
}

export async function register(app: FastifyInstance) {
  app.get("/api/workbench/investors/:id/live", async (req) => {
    const p = await principalOf(req);
    requireStaff(p);
    const scope = await resolveScope(p, { kind: "investor", id: (req.params as any).id as string });
    return liveBook(scope.accountIds);
  });

  app.get("/api/portfolios/:id/live", async (req, reply) => {
    const p = await principalOf(req);
    const pid = String((req.params as any).id).toUpperCase();
    const acc = await visiblePortfolioAccounts(p, pid);
    if (!acc) return reply.code(404).send({ error: `No portfolio ${pid}.` });
    return liveBook(acc);
  });

  app.get("/api/portfolios/:id/ideas", async (req, reply) => {
    const p = await principalOf(req);
    const pid = String((req.params as any).id).toUpperCase();
    const acc = await visiblePortfolioAccounts(p, pid);
    if (!acc) return reply.code(404).send({ error: `No portfolio ${pid}.` });
    return { ...(await portfolioIdeas(pid, acc)), canPrepare: can(p, "PREPARE_PROPOSAL") };
  });
}
