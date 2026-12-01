// Stock detail for the Workbench: price chart, quote, valuation and fundamentals. Staff only; market data, no client data.
//   GET /api/market/stocks/:symbol?range=1D|1M|6M|1Y|5Y
import type { FastifyInstance } from "fastify";
import { principalOf, requireStaff } from "../auth/request.js";
import { RANGES, stockDetail, validSymbol, type Range } from "../market/stock.js";

export async function register(app: FastifyInstance) {
  app.get("/api/market/stocks/:symbol", async (req, reply) => {
    const p = await principalOf(req);
    requireStaff(p);
    const symbol = String((req.params as any).symbol ?? "").toUpperCase();
    if (!validSymbol(symbol)) return reply.code(400).send({ error: "That is not a valid NSE symbol." });
    const r = String((req.query as any)?.range ?? "1Y").toUpperCase();
    const range = (RANGES as string[]).includes(r) ? (r as Range) : "1Y";
    const out = await stockDetail(symbol, range);
    if (!out) return reply.code(404).send({ error: `No market data found for ${symbol}. It may not be listed on NSE under that symbol, or the data source is not reachable right now.` });
    return out;
  });
}
