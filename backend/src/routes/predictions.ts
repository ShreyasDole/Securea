// Predictions API (owner: Yash; UI-14..UI-17, UI-21). Read-only over app.predictions / app.model_registry.
// Every route: principalOf -> requireCap -> investor scope -> PII masking. Bad input answers 400.
import type { FastifyInstance } from "fastify";
import { principalOf } from "../auth/request.js";
import { accessibleInvestors, assertInvestor, maskPii, requireCap } from "../auth/principal.js";
import { clientSummary, isTarget, latestPredictions, predictionById } from "../predict/read.js";

const INVESTOR_RE = /^[A-Za-z0-9_-]{1,40}$/;

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { statusCode: 400 });
}

export async function register(app: FastifyInstance) {
  // GET /api/predictions?investorId=&target=&limit=
  app.get("/api/predictions", async (req) => {
    const p = await principalOf(req);
    requireCap(p, "VIEW_PORTFOLIO_DATA");
    const { investorId, target, limit } = req.query as { investorId?: string; target?: string; limit?: string };
    if (target !== undefined && target !== "" && !isTarget(target)) throw badRequest(`Unknown prediction target "${target}".`);
    const lim = limit === undefined || limit === "" ? 100 : Number(limit);
    if (!Number.isInteger(lim) || lim < 1 || lim > 500) throw badRequest("limit must be an integer between 1 and 500.");
    let investorIds: string[];
    if (investorId) {
      if (!INVESTOR_RE.test(investorId)) throw badRequest("investorId is not valid.");
      await assertInvestor(p, investorId);
      investorIds = [investorId];
    } else {
      investorIds = await accessibleInvestors(p);
    }
    const items = await latestPredictions({ investorIds, targets: target ? [target as any] : undefined, limit: lim });
    const asOf = items.reduce<string | null>((m, r) => (!m || r.asOf > m ? r.asOf : m), null);
    return { asOf, items: items.map((r) => maskPii(p, r)) };
  });

  // GET /api/predictions/:id (with all drivers and the model it came from)
  app.get("/api/predictions/:id", async (req) => {
    const p = await principalOf(req);
    requireCap(p, "VIEW_PORTFOLIO_DATA");
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id) || id < 1) throw badRequest("Prediction id must be a positive integer.");
    const row = await predictionById(id);
    if (!row) throw Object.assign(new Error(`Prediction ${id} not found.`), { statusCode: 404 });
    await assertInvestor(p, row.investorId);
    return maskPii(p, row);
  });

  // GET /api/clients/:id/predictions (grouped summary for the client page)
  app.get("/api/clients/:id/predictions", async (req) => {
    const p = await principalOf(req);
    requireCap(p, "VIEW_PORTFOLIO_DATA");
    const investorId = (req.params as { id: string }).id;
    if (!INVESTOR_RE.test(investorId)) throw badRequest("investorId is not valid.");
    await assertInvestor(p, investorId);
    return maskPii(p, await clientSummary(investorId));
  });
}
