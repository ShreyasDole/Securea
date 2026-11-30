// Recommendations on the portfolio and client pages (see recommendations/engine.ts).
//   GET /api/portfolios/:id/recommendations   what to do about this portfolio; decision-type items can start a draft
//   GET /api/clients/:id/recommendations      what to do about this person (their portfolios' breaches plus KYC, risk, goals, data)
// Starting a recommendation is POST /api/decisions with { type, portfolioId, recommendationId }.
import type { FastifyInstance } from "fastify";
import { AccessDenied, requireCap } from "../auth/principal.js";
import { principalOf } from "../auth/request.js";
import { migrateDecisions } from "../decisions/engine.js";
import { clientRecommendations, portfolioRecommendations } from "../recommendations/engine.js";

export async function register(app: FastifyInstance) {
  await migrateDecisions();

  app.get("/api/portfolios/:id/recommendations", async (req, reply) => {
    const p = await principalOf(req);
    requireCap(p, "VIEW_PORTFOLIO_DATA");
    try {
      return await portfolioRecommendations(p, String((req.params as any).id).toUpperCase());
    } catch (e: any) {
      if (e instanceof AccessDenied) throw e;
      return reply.code(404).send({ error: e.message });
    }
  });

  app.get("/api/clients/:id/recommendations", async (req, reply) => {
    const p = await principalOf(req);
    requireCap(p, "VIEW_PORTFOLIO_DATA");
    requireCap(p, "VIEW_INVESTOR_PII");
    const id = String((req.params as any).id).toUpperCase();
    const out = await clientRecommendations(p, id);
    return out ?? reply.code(404).send({ error: `No monitored twin for ${id}.` });
  });
}
