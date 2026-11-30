// Health, identity, LLM usage and the chat stream.
import type { FastifyInstance } from "fastify";
import { config } from "../config.js";
import { q } from "../db/client.js";
import { accessibleInvestors, assertInvestor, can, AccessDenied } from "../auth/principal.js";
import { principalOf } from "../auth/request.js";
import { authMode } from "../auth/jwt.js";
import { runAgent } from "../agent/agent.js";
import type { ChatTurn } from "../agent/types.js";
import { llmAllowed, usageSummary } from "../llm/budget.js";
import * as convStore from "../conversations/store.js";

export async function register(app: FastifyInstance) {
  app.get("/health", async () => ({
    ok: true,
    engine: config.geminiKey && (await llmAllowed()) ? "gemini" : "offline",
    model: config.geminiModel,
    today: config.today,
  }));

  // Public (the login page lists demo accounts): ids, names and roles only, never email, phone or other PII.
  app.get("/api/users", async () => {
    if (authMode() === "jwt" && process.env.SEED_DEMO_USERS !== "1") throw Object.assign(new Error("Not available."), { statusCode: 401 });
    return q("SELECT u.user_id, u.full_name, u.role_id, r.role_name FROM users u JOIN roles r ON r.role_id = u.role_id WHERE u.status = 'ACTIVE' ORDER BY 1");
  });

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
    if (body.investorId !== undefined && body.investorId !== null && body.investorId !== "") {
      if (typeof body.investorId !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(body.investorId)) return reply.code(400).send({ error: "investorId is not valid" });
      await assertInvestor(p, body.investorId); // AccessDenied -> 403 before any stream starts
    } else {
      body.investorId = undefined;
    }
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": (req.headers.origin as string) ?? "*",
    });
    const write = (e: unknown) => reply.raw.write(`data: ${JSON.stringify(e)}\n\n`);
    // PF-06: the turn is persisted. A missing/unknown conversationId starts a new conversation, announced first.
    const answer = { text: "", blocks: [] as unknown[], sources: [] as unknown[], tools: [] as string[], engine: null as string | null, errors: [] as string[] };
    const send = (e: any) => {
      if (e?.type === "text") answer.text += e.delta;
      else if (e?.type === "block") answer.blocks.push(e.block);
      else if (e?.type === "sources") answer.sources = e.sources;
      else if (e?.type === "error") answer.errors.push(e.message);
      else if (e?.type === "done") {
        answer.tools = e.toolsUsed ?? [];
        answer.engine = e.engine ?? null;
      }
      write(e);
    };
    let convId: string | null = null;
    try {
      let history: ChatTurn[] | undefined;
      if (body.conversationId) {
        try {
          history = await convStore.loadHistory(p.userId, body.conversationId);
          convId = body.conversationId;
        } catch {
          convId = null; // not the caller's conversation (or gone): start a fresh one instead
        }
      }
      if (!convId) {
        const conv = await convStore.createConversation(p.userId, body.investorId, convStore.fallbackTitle(body.message));
        convId = conv.id;
        write({ type: "conversation", id: conv.id, title: conv.title });
        // Better title in the background (budget-guarded); never blocks the answer.
        const cid = conv.id;
        convStore.autoTitle(body.message).then((t) => q("UPDATE app.conversations SET title = $2 WHERE id = $1", [cid, t])).catch(() => {});
      }
      await convStore.addMessage(convId, { role: "user", text: body.message });
      const memories = await convStore.approvedMemories(p.userId, body.investorId);
      await runAgent({ principal: p, message: body.message, history: history ?? [], investorId: body.investorId, memories, documentIds: Array.isArray(body.documentIds) ? body.documentIds.map(String).slice(0, 5) : undefined }, send);
    } catch (e: any) {
      send({ type: "error", message: e.message });
      send({ type: "done", toolsUsed: [], engine: "offline" });
    }
    if (convId) {
      const text = answer.text || answer.errors.join("\n");
      await convStore.addMessage(convId, { role: "assistant", text, blocks: answer.blocks, sources: answer.sources, toolsUsed: answer.tools, engine: answer.engine }).then(
        (m) => write({ type: "message", id: m.id, conversationId: convId }),
        () => {},
      );
    }
    reply.raw.end();
    return reply;
  });
}
