// Create Twin routes (Workflow 1).
//   POST /api/twins                    start a draft from { investor, risk?, goals?, preferences?, accounts? }
//   GET  /api/twins                    the caller's drafts
//   GET  /api/twins/:id                one draft
//   PUT  /api/twins/:id                replace the draft's fields while it is still a draft
//   POST /api/twins/:id/documents      attach uploaded documents: { documentIds: [...] }
//   GET  /api/twins/:id/review         completeness checklist, discrepancies against the documents, relationship preview
//   POST /api/twins/:id/activate       ask for activation approval (policy AP01); the Twin changes only when it is granted
//   GET  /api/twins/lookup?crmRef=     is this CRM record already in the Twin?
import type { FastifyInstance } from "fastify";
import { principalOf } from "../auth/request.js";
import { AccessDenied, accessibleInvestors, can, type Principal } from "../auth/principal.js";
import { q } from "../db/client.js";
import { activateDraft, attachDocuments, createDraft, DuplicateInvestor, getDraft, Invalid, listDrafts, reviewDraft, updateDraft } from "../twins/create.js";

export function registerTwinCreateRoutes(app: FastifyInstance, principalOf: (req: any) => Promise<Principal>) {
  const guard = async (reply: any, fn: () => Promise<unknown>, ok = 200) => {
    try {
      return reply.code(ok).send(await fn());
    } catch (e: any) {
      if (e instanceof AccessDenied) throw e;
      if (e instanceof Invalid) return reply.code(422).send({ error: e.message, problems: e.problems });
      if (e instanceof DuplicateInvestor) return reply.code(409).send({ error: e.message, existing: e.existing });
      return reply.code(400).send({ error: e.message });
    }
  };

  app.post("/api/twins", async (req, reply) => {
    const p = await principalOf(req);
    return guard(reply, () => createDraft(p, (req.body ?? {}) as any), 201);
  });

  app.get("/api/twins", async (req) => listDrafts(await principalOf(req)));

  // the strategies an account can be linked to, and the RMs a Twin can be assigned to
  app.get("/api/twins/options", async (req) => {
    const p = await principalOf(req);
    if (!can(p, "UPLOAD_DATA") && !can(p, "ACTIVATE_TWIN")) throw new AccessDenied(`The ${p.roleName} role cannot create a Financial Twin.`);
    return {
      strategies: await q("SELECT portfolio_id, portfolio_name, asset_class_focus FROM portfolio_master WHERE status = 'ACTIVE' ORDER BY portfolio_id"),
      relationshipManagers: await q("SELECT user_id, full_name FROM users WHERE role_id = 'ROLE_RM' AND status = 'ACTIVE' ORDER BY user_id"),
    };
  });

  app.get("/api/twins/lookup", async (req, reply) => {
    const p = await principalOf(req);
    if (!can(p, "UPLOAD_DATA") && !can(p, "ACTIVATE_TWIN")) throw new AccessDenied(`The ${p.roleName} role cannot create a Financial Twin.`);
    const ref = (req.query as any).crmRef as string | undefined;
    if (!ref) return reply.code(400).send({ error: "crmRef is required." });
    const [r] = await q<any>("SELECT investor_id, investor_name, source_id, source_record_id FROM investor_master WHERE source_record_id = $1", [ref]);
    if (!r) return { found: false };
    // Name and ids only for investors in the caller's scope (and PII-cleared roles); otherwise just "already exists".
    const inScope = (await accessibleInvestors(p)).includes(r.investor_id);
    return inScope && p.pii ? { found: true, alreadyInTwin: true, investor: r } : { found: true, alreadyInTwin: true, investor: { investor_id: inScope ? r.investor_id : null } };
  });

  app.get("/api/twins/:id", async (req, reply) => {
    const p = await principalOf(req);
    const d = await getDraft(p, (req.params as any).id);
    return d ?? reply.code(404).send({ error: "No such draft." });
  });

  app.put("/api/twins/:id", async (req, reply) => {
    const p = await principalOf(req);
    return guard(reply, () => updateDraft(p, (req.params as any).id, (req.body ?? {}) as any));
  });

  app.post("/api/twins/:id/documents", async (req, reply) => {
    const p = await principalOf(req);
    const ids = ((req.body ?? {}) as any).documentIds;
    if (!Array.isArray(ids) || !ids.length) return reply.code(400).send({ error: "documentIds is required." });
    return guard(reply, () => attachDocuments(p, (req.params as any).id, ids));
  });

  app.get("/api/twins/:id/review", async (req, reply) => {
    const p = await principalOf(req);
    return guard(reply, () => reviewDraft(p, (req.params as any).id));
  });

  app.post("/api/twins/:id/activate", async (req, reply) => {
    const p = await principalOf(req);
    return guard(reply, () => activateDraft(p, (req.params as any).id), 202);
  });
}

export async function register(app: FastifyInstance) {
  registerTwinCreateRoutes(app, principalOf);
}
