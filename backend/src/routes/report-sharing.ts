// Sharing reports (see reports/sharing.ts for the rules).
//   GET    /api/report-shares                         reports colleagues shared with the caller
//   POST   /api/reports/:id/share                     { userIds[], note? }   colleagues who can already see what the report covers
//   GET    /api/reports/:id/shares
//   DELETE /api/reports/:id/shares/:userId
//   POST   /api/reports/:id/releases                  { recipientName, recipientEmail, recipientOrg?, formats?, message? }  asks Compliance to approve sending it outside the firm
//   GET    /api/reports/:id/releases
//   POST   /api/reports/:id/releases/:rid/sent        { note? }   requester records that an approved release was sent
//   GET    /api/report-releases                       release requests the caller raised, or (Compliance) may decide
// Compliance decides a release through the shared approvals queue: POST /api/approvals/:approvalId/decision.
import type { FastifyInstance } from "fastify";
import { AccessDenied, can } from "../auth/principal.js";
import { principalOf } from "../auth/request.js";
import { MakerCheckerViolation } from "../documents/write-layer.js";
import { intParam } from "./validate.js";
import { markSent, migrateSharing, myReleases, releasesOf, requestRelease, shareReport, sharedWithMe, sharesOf, unshareReport } from "../reports/sharing.js";

const idOf = (req: any) => String(req.params.id).toUpperCase();

export async function register(app: FastifyInstance) {
  await migrateSharing();

  app.get("/api/report-shares", async (req) => sharedWithMe(await principalOf(req)));

  app.post("/api/reports/:id/share", async (req, reply) => {
    const p = await principalOf(req);
    if (!can(p, "GENERATE_REPORT") && !can(p, "VIEW_PORTFOLIO_DATA")) throw new AccessDenied(`${p.roleName} cannot share reports.`);
    const b = (req.body ?? {}) as any;
    const ids = Array.isArray(b.userIds) ? b.userIds.map(String) : [];
    if (!ids.length) return reply.code(400).send({ error: "userIds must list at least one colleague." });
    try {
      return await shareReport(p, idOf(req), ids, b.note);
    } catch (e: any) {
      if (e instanceof AccessDenied) throw e;
      return reply.code(404).send({ error: e.message });
    }
  });

  app.get("/api/reports/:id/shares", async (req) => sharesOf(await principalOf(req), idOf(req)));

  app.delete("/api/reports/:id/shares/:userId", async (req, reply) => {
    const p = await principalOf(req);
    const ok = await unshareReport(p, idOf(req), String((req.params as any).userId));
    return ok ? { removed: true } : reply.code(404).send({ error: "No such share." });
  });

  app.post("/api/reports/:id/releases", async (req, reply) => {
    const p = await principalOf(req);
    try {
      return reply.code(201).send(await requestRelease(p, idOf(req), (req.body ?? {}) as any));
    } catch (e: any) {
      if (e instanceof AccessDenied) throw e;
      return reply.code(409).send({ error: e.message });
    }
  });

  app.get("/api/reports/:id/releases", async (req) => releasesOf(await principalOf(req), idOf(req)));

  app.post("/api/reports/:id/releases/:rid/sent", async (req, reply) => {
    const p = await principalOf(req);
    const releaseId = intParam((req.params as any).rid, "release id", { def: -1, min: 1 });
    try {
      return await markSent(p, idOf(req), releaseId, ((req.body ?? {}) as any).note);
    } catch (e: any) {
      if (e instanceof MakerCheckerViolation) return reply.code(403).send({ error: e.message, reason: "MAKER_CHECKER" });
      if (e instanceof AccessDenied) throw e;
      return reply.code(409).send({ error: e.message });
    }
  });

  app.get("/api/report-releases", async (req) => myReleases(await principalOf(req)));
}
