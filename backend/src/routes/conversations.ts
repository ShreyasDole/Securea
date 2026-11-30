// PF-06 conversations routes (owner: Yash). Owner-only: every handler scopes by the caller's userId.
import type { FastifyInstance } from "fastify";
import { principalOf } from "../auth/request.js";
import { requireCap } from "../auth/principal.js";
import * as store from "../conversations/store.js";

export async function register(app: FastifyInstance) {
  const who = async (req: any) => {
    const p = await principalOf(req);
    requireCap(p, "ASK_SECUREA");
    return p;
  };

  app.get("/api/conversations", async (req) => {
    const p = await who(req);
    const qs = (req.query ?? {}) as { q?: string; limit?: string; before?: string; archived?: string };
    return store.listConversations(p.userId, { q: qs.q, limit: qs.limit != null ? Number(qs.limit) : undefined, before: qs.before, includeArchived: qs.archived === "1" || qs.archived === "true" });
  });

  app.get("/api/conversations/:id", async (req) => {
    const p = await who(req);
    return store.getConversation(p.userId, (req.params as any).id);
  });

  app.patch("/api/conversations/:id", async (req) => {
    const p = await who(req);
    return store.updateConversation(p.userId, (req.params as any).id, (req.body ?? {}) as any);
  });

  app.delete("/api/conversations/:id", async (req) => {
    const p = await who(req);
    return store.deleteConversation(p.userId, (req.params as any).id);
  });

  app.post("/api/conversations/:id/messages/:mid/feedback", async (req) => {
    const p = await who(req);
    const { id, mid } = req.params as any;
    const b = (req.body ?? {}) as { value?: unknown; note?: unknown };
    return store.setFeedback(p.userId, id, mid, b.value ?? null, b.note);
  });

  app.post("/api/conversations/:id/messages/:mid/remember", async (req) => {
    const p = await who(req);
    const { id, mid } = req.params as any;
    return store.remember(p.userId, id, mid, ((req.body ?? {}) as any).fact);
  });

  app.get("/api/memories", async (req) => store.listMemories((await who(req)).userId));
  app.patch("/api/memories", async (req) => store.patchMemory((await who(req)).userId, (req.body ?? {}) as any));
}
