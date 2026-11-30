// Whole wallet of one client (see wallet/view.ts).
//   GET /api/clients/:id/wallet-view                    everything they hold: in-house plus held away, duplicates removed, conflicts, freshness
//   GET /api/clients/:id/sips-view                      each SIP: instalment calendar, bounces, streak, mandate, next debit
//   GET /api/clients/:id/cashflows?months=&kind=   salary, bonus, EMI, large credits and debits, FD maturities, dividends
// Needs VIEW_PORTFOLIO_DATA and VIEW_INVESTOR_PII, and the investor must be in the caller's scope.
import type { FastifyInstance } from "fastify";
import { principalOf } from "../auth/request.js";
import { assertWalletAccess } from "../wallet/access.js";
import { buildCashflows, buildSips, buildWallet } from "../wallet/view.js";
import { intParam } from "./validate.js";

const KINDS = ["SALARY", "BONUS", "EMI", "FD_MATURITY", "DIVIDEND", "LARGE_CREDIT", "LARGE_DEBIT"];

export async function register(app: FastifyInstance) {
  app.get("/api/clients/:id/wallet-view", async (req, reply) => {
    const id = await assertWalletAccess(await principalOf(req), (req.params as any).id);
    return (await buildWallet(id)) ?? reply.code(404).send({ error: `No investor ${id}.` });
  });

  app.get("/api/clients/:id/sips-view", async (req) => {
    const id = await assertWalletAccess(await principalOf(req), (req.params as any).id);
    return buildSips(id);
  });

  app.get("/api/clients/:id/cashflows", async (req, reply) => {
    const p = await principalOf(req);
    const qs = req.query as Record<string, unknown>;
    const months = intParam(qs.months, "months", { def: 12, min: 1, max: 60 });
    const kind = qs.kind == null || qs.kind === "" ? undefined : String(qs.kind).toUpperCase();
    if (kind && !KINDS.includes(kind)) return reply.code(400).send({ error: `kind must be one of ${KINDS.join(", ")}.` });
    const id = await assertWalletAccess(p, (req.params as any).id);
    return buildCashflows(id, { months, kind });
  });
}
