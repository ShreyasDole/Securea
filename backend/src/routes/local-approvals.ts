// LOCAL STAND-IN for Yash's src/routes/approvals.ts (same paths and shapes: see context.txt, Y2).
//   GET  /api/approvals?status=PENDING        requests the caller raised or may decide
//   GET  /api/approvals/:id                   one request, with the change set it would apply
//   POST /api/approvals/:id/decision          { decision: 'APPROVE' | 'REJECT', note }
// A maker-checker violation is a 403 with reason MAKER_CHECKER. Replace this file with his when it merges.
import type { FastifyInstance } from "fastify";
import { AccessDenied, can, type Principal } from "../auth/principal.js";
import { decideApproval, getApproval, getChangeSet, listApprovals, MakerCheckerViolation, type ApprovalRow } from "../documents/write-layer.js";

const mayDecide = (p: Principal, a: ApprovalRow) => a.status === "PENDING" && a.approverRoles.includes(p.role) && a.requestedBy !== p.userId && a.payload?.uploader !== p.userId;
const visible = (p: Principal, a: ApprovalRow) => a.requestedBy === p.userId || a.approverRoles.includes(p.role) || can(p, "APPROVE_REQUESTS");
const shape = (p: Principal, a: ApprovalRow) => ({ ...a, canDecide: mayDecide(p, a) });

export function registerApprovalRoutes(app: FastifyInstance, principalOf: (req: any) => Promise<Principal>) {
  app.get("/api/approvals", async (req) => {
    const p = await principalOf(req);
    const qs = req.query as Record<string, string | undefined>;
    return (await listApprovals({ status: qs.status, subjectType: qs.subject_type, subjectId: qs.subject_id })).filter((a) => visible(p, a)).map((a) => shape(p, a));
  });

  app.get("/api/approvals/:id", async (req, reply) => {
    const p = await principalOf(req);
    const a = await getApproval((req.params as any).id);
    if (!a) return reply.code(404).send({ error: "No such approval request." });
    if (!visible(p, a)) throw new AccessDenied(`${p.name} (${p.roleName}) cannot see ${a.id}.`);
    return { ...shape(p, a), changeSet: a.changeSetId ? await getChangeSet(a.changeSetId) : null };
  });

  app.post("/api/approvals/:id/decision", async (req, reply) => {
    const p = await principalOf(req);
    const body = (req.body ?? {}) as { decision?: string; note?: string };
    if (body.decision !== "APPROVE" && body.decision !== "REJECT") return reply.code(400).send({ error: "decision must be APPROVE or REJECT." });
    try {
      const done = await decideApproval(p, (req.params as any).id, body.decision, body.note);
      return shape(p, done);
    } catch (e: any) {
      if (e instanceof MakerCheckerViolation) return reply.code(403).send({ error: e.message, reason: "MAKER_CHECKER", code: "MAKER_CHECKER" });
      if (e instanceof AccessDenied) throw e;
      if (e?.statusCode === 404) return reply.code(404).send({ error: e.message });
      return reply.code(409).send({ error: e.message });
    }
  });
}

export async function register(app: FastifyInstance) {
  const { principalOf } = await import("../auth/request.js");
  registerApprovalRoutes(app, principalOf);
}
