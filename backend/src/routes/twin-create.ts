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
import { AccessDenied, accessibleInvestors, requireCap, type Principal } from "../auth/principal.js";
import { q } from "../db/client.js";
import { activateDraft, attachDocuments, createDraft, DuplicateInvestor, getDraft, Invalid, listDrafts, requireCreator, reviewDraft, updateDraft } from "../twins/create.js";

export function registerTwinCreateRoutes(app: FastifyInstance, principalOf: (req: any) => Promise<Principal>) {
  /** A database failure in words a person can act on. The raw text goes to the log, never to the screen. */
  const plain = (e: any): string => {
    const col = e?.column ? ` (${String(e.column).replace(/_/g, " ")})` : "";
    switch (e?.code) {
      case "22003": return "One of the numbers is too large to store. Check the amounts, for example a goal's target amount.";
      case "22007": case "22008": return "One of the dates is not valid. Use the format YYYY-MM-DD.";
      case "22P02": return "One of the values is in the wrong format. Check the numbers and dates you entered.";
      case "23502": return `A required field is missing${col}.`;
      case "23503": return "Something this record refers to does not exist, for example an unknown portfolio or relationship manager.";
      case "23505": return "A record with the same details already exists.";
      case "23514": return `One of the values is not allowed${col}.`;
      case "40P01": case "55P03": return "The system was busy with another change. Please try again in a moment.";
      default: return typeof e?.message === "string" && e.message && !/^(select|insert|update|delete)\b/i.test(e.message) ? e.message : "Something went wrong while saving. Please try again; if it keeps happening, tell your administrator.";
    }
  };
  const guard = async (reply: any, fn: () => Promise<unknown>, ok = 200) => {
    try {
      return reply.code(ok).send(await fn());
    } catch (e: any) {
      if (e instanceof AccessDenied) throw e;
      if (e instanceof Invalid) return reply.code(422).send({ error: e.message, problems: e.problems });
      if (e instanceof DuplicateInvestor) return reply.code(409).send({ error: e.message, existing: e.existing });
      app.log.error({ err: e, code: e?.code }, "twin onboarding step failed");
      return reply.code(400).send({ error: plain(e) });
    }
  };

  app.post("/api/twins", async (req, reply) => {
    const p = await principalOf(req);
    return guard(reply, () => createDraft(p, (req.body ?? {}) as any), 201);
  });

  app.get("/api/twins", async (req) => listDrafts(await principalOf(req)));

  // the strategies an account can be linked to, and the RMs a Twin can be assigned to
  app.get("/api/twins/options", async (req) => {
    requireCreator(await principalOf(req));
    return {
      strategies: await q("SELECT portfolio_id, portfolio_name, asset_class_focus FROM portfolio_master WHERE status = 'ACTIVE' ORDER BY portfolio_id"),
      relationshipManagers: await q("SELECT user_id, full_name FROM users WHERE role_id = 'ROLE_RM' AND status = 'ACTIVE' ORDER BY user_id"),
    };
  });

  app.get("/api/twins/lookup", async (req, reply) => {
    const p = await principalOf(req);
    requireCreator(p);
    requireCap(p, "VIEW_INVESTOR_PII"); // the answer names a client
    const ref = (req.query as any).crmRef;
    if (typeof ref !== "string" || !ref.trim()) return reply.code(400).send({ error: "crmRef is required." });
    if (ref.length > 100) return reply.code(400).send({ error: "crmRef is too long." });
    const [r] = await q<any>("SELECT investor_id, investor_name, source_id, source_record_id FROM investor_master WHERE source_record_id = $1", [ref.trim()]);
    if (!r) return { found: false };
    // Someone who creates Twins must be able to learn the record already exists, but only sees who it is when it is in their scope.
    if (!(await accessibleInvestors(p)).includes(r.investor_id)) return { found: true, alreadyInTwin: true, investor: null, note: "This CRM record is already in the Twin, under a client outside your access." };
    return { found: true, alreadyInTwin: true, investor: r };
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
