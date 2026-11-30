// Health, identity, LLM usage and the chat stream.
import type { FastifyInstance } from "fastify";
import { config } from "../config.js";
import { q } from "../db/client.js";
import { accessibleInvestors, can, AccessDenied } from "../auth/principal.js";
import { principalOf } from "../auth/request.js";
import { runAgent } from "../agent/agent.js";
import type { ChatTurn } from "../agent/types.js";
import { llmAllowed, usageSummary } from "../llm/budget.js";

export async function register(app: FastifyInstance) {
  app.get("/health", async () => ({
    ok: true,
    engine: config.geminiKey && (await llmAllowed()) ? "gemini" : "offline",
    model: config.geminiModel,
    today: config.today,
  }));

  app.get("/api/users", async () =>
    q("SELECT u.user_id, u.full_name, u.role_id, r.role_name FROM users u JOIN roles r ON r.role_id = u.role_id WHERE u.status = 'ACTIVE' ORDER BY 1"),
  );

  app.get("/api/me", async (req) => {
    const p = await principalOf(req);
    const investors = await accessibleInvestors(p);
    const rows = investors.length
      ? await q("SELECT investor_id, investor_name, investor_classification, kyc_status FROM investor_master WHERE investor_id = ANY($1::text[]) ORDER BY 1", [investors])
      : [];
    return { userId: p.userId, name: p.name, role: p.role, roleName: p.roleName, capabilities: [...p.caps], pii: p.pii, investors: rows };
  });

  /** Gemini spend against the GEMINI_BUDGET_USD cap. */
  app.get("/api/llm/usage", async (req) => {
    const p = await principalOf(req);
    if (!can(p, "VIEW_AUDIT_TRAIL") && !/admin/i.test(`${p.role} ${p.roleName}`)) throw new AccessDenied("LLM usage is visible to Compliance, Operations and Admin only.");
    return usageSummary();
  });

  app.post("/api/chat", async (req, reply) => {
    const p = await principalOf(req);
    const body = (req.body ?? {}) as { message?: string; history?: ChatTurn[]; investorId?: string; conversationId?: string; documentIds?: string[] };
    if (!body.message?.trim()) return reply.code(400).send({ error: "message is required" });
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": (req.headers.origin as string) ?? "*",
    });
    const send = (e: unknown) => reply.raw.write(`data: ${JSON.stringify(e)}\n\n`);
    try {
      await runAgent({ principal: p, message: body.message, history: body.history, investorId: body.investorId, documentIds: Array.isArray(body.documentIds) ? body.documentIds.map(String).slice(0, 5) : undefined }, send);
    } catch (e: any) {
      send({ type: "error", message: e.message });
      send({ type: "done", toolsUsed: [], engine: "offline" });
    }
    reply.raw.end();
    return reply;
  });
}
