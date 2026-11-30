// Approval workflow (PF-02/03): the one approvals system for Twin edits, documents and Create Twin.
// Rules: the requester's role must be allowed by approval_policies; the decider's role must be in the request's
// approver roles and have the capability; maker-checker (never the requester, never the document's uploader);
// SLA deadline from the policy. decideApproval runs in ONE transaction holding a row lock on the request
// (SELECT ... FOR UPDATE), so two concurrent decisions serialise and a change set is applied exactly once.
import { getDb, q, type Tx } from "../db/client.js";
import { AccessDenied, can, type Principal } from "../auth/principal.js";
import { recordActivity, recordAudit } from "../audit/index.js";
import { applyChangeSetTx, rejectChangeSetTx } from "../twin/changes.js";

export type ApprovalStatus = "PENDING" | "APPROVED" | "REJECTED";

export interface ApprovalRequestInput {
  actionType: string;
  subjectType: string;
  subjectId: string;
  payload?: Record<string, unknown>;
  changeSetId?: string;
  linkedDocId?: string;
  /** Overrides the policy's approver roles, e.g. Compliance only when a KYC field changes. */
  requiredApproverRoles?: string[];
}

export interface ApprovalRow {
  id: string;
  policyId: string;
  actionType: string;
  subjectType: string;
  subjectId: string;
  requestedBy: string;
  requestedAt: string;
  approvalsRequired: number;
  approverRoles: string[];
  status: ApprovalStatus;
  decidedAt: string | null;
  decisionNote: string | null;
  slaHours: number;
  slaDueAt: string | null;
  slaBreached: boolean;
  linkedDocId: string | null;
  changeSetId: string | null;
  approvals: { decider: string; decision: string; note: string | null }[];
  payload: Record<string, any>;
  seed?: boolean;
}
/** Kept for older imports. */
export type ApprovalRequest = ApprovalRow;

/** 403 with code MAKER_CHECKER: the decider requested the change (or uploaded the document). */
export class MakerCheckerViolation extends AccessDenied {
  reason = "MAKER_CHECKER";
  code = "MAKER_CHECKER";
  statusCode = 403;
}

/** 409: the request is no longer pending, or this person already decided it. */
export class ApprovalConflict extends Error {
  statusCode = 409;
  code = "APPROVAL_CONFLICT";
}

/** Runs on final APPROVE inside the decision transaction. The default applies the linked change set. */
export type ApprovalHandler = (request: ApprovalRow, decider: Principal, tx: Tx) => Promise<void>;
export type ResolvedHook = (request: ApprovalRow, outcome: "APPROVED" | "REJECTED", decider: Principal) => Promise<void>;

const handlers = new Map<string, ApprovalHandler>();
const resolvedHooks: ResolvedHook[] = [];

export function registerApprovalHandler(actionType: string, handler: ApprovalHandler) {
  handlers.set(actionType, handler);
}
export function handlerFor(actionType: string): ApprovalHandler | undefined {
  return handlers.get(actionType);
}
/** Runs after a final decision is committed (moves a document or a draft Twin on). */
export function onApprovalResolved(h: ResolvedHook) {
  resolvedHooks.push(h);
}

const CAPS: Record<string, string[]> = {
  DOCUMENT_EXTRACTION_ACCEPT: ["APPROVE_DOCUMENT_EXTRACTION"],
  CONFLICT_RESOLUTION: ["APPROVE_REQUESTS", "APPROVE_DOCUMENT_EXTRACTION"],
  TWIN_ACTIVATION: ["ACTIVATE_TWIN"],
};
const capsFor = (action: string) => CAPS[action] ?? ["APPROVE_REQUESTS"];
const iso = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));

function toRow(r: any, decisions: any[]): ApprovalRow {
  const due = r.sla_due_at ? new Date(r.sla_due_at).getTime() : new Date(r.requested_at).getTime() + Number(r.sla_hours) * 3_600_000;
  const end = r.decided_at ? new Date(r.decided_at).getTime() : Date.now();
  return {
    id: r.id, policyId: r.policy_id, actionType: r.action_type, subjectType: r.subject_type, subjectId: r.subject_id,
    requestedBy: r.requested_by, requestedAt: iso(r.requested_at)!, approvalsRequired: Number(r.approvals_required),
    approverRoles: (Array.isArray(r.approver_roles) ? r.approver_roles : String(r.approver_roles).split(";")).filter(Boolean), status: r.status, decidedAt: iso(r.decided_at),
    decisionNote: r.decision_note, slaHours: Number(r.sla_hours), slaDueAt: iso(r.sla_due_at), slaBreached: due < end,
    linkedDocId: r.linked_doc_id, changeSetId: r.change_set_id,
    approvals: decisions.filter((d) => d.decision === "APPROVE").map((d) => ({ decider: d.decider, decision: d.decision, note: d.note })),
    payload: r.payload ?? {},
  };
}

export async function requestApproval(p: Principal, a: ApprovalRequestInput): Promise<string> {
  const deny = async (reason: string, msg: string) => {
    await recordAudit(p, { action: "REQUEST_APPROVAL", entityType: a.subjectType, entityId: a.subjectId, outcome: "DENIED", reason });
    throw new AccessDenied(msg);
  };
  if (!a.actionType || !a.subjectType || !a.subjectId) throw Object.assign(new Error("actionType, subjectType and subjectId are required."), { statusCode: 400 });
  if (!can(p, "REQUEST_APPROVAL")) return deny("Role lacks REQUEST_APPROVAL", `${p.roleName} cannot request approvals.`);
  const [pol] = await q<any>("SELECT * FROM approval_policies WHERE action_type = $1", [a.actionType]);
  if (!pol) throw Object.assign(new Error(`No approval policy for ${a.actionType}.`), { statusCode: 400 });
  const requesters = String(pol.requester_roles).split(";");
  if (!requesters.includes("SYSTEM") && !requesters.includes(p.role))
    return deny(`${a.actionType} may be requested by ${requesters.join(", ")}`, `${p.roleName} cannot request ${a.actionType}: policy ${pol.policy_id} allows ${requesters.join(", ")}.`);
  const roles = (a.requiredApproverRoles?.length ? a.requiredApproverRoles : String(pol.approver_roles).split(";")).filter(Boolean);
  const slaHours = Number(pol.sla_hours ?? 24) || 24;
  const [r] = await q<{ id: string }>(
    `INSERT INTO app.approval_requests (id, policy_id, action_type, subject_type, subject_id, requested_by, requester_role, approvals_required,
                                       approver_roles, status, sla_hours, sla_due_at, linked_doc_id, payload, change_set_id)
     VALUES ('AR' || lpad(nextval('app.approval_request_seq')::text, 3, '0'), $1,$2,$3,$4,$5,$6,$7,$8::text[],'PENDING',$9, now() + make_interval(hours => $9::int), $10, $11::jsonb, $12)
     RETURNING id`,
    [pol.policy_id, a.actionType, a.subjectType, a.subjectId, p.userId, p.role, Number(pol.min_approvers ?? 1) || 1, roles, slaHours, a.linkedDocId ?? null, JSON.stringify(a.payload ?? {}), a.changeSetId ?? null],
  );
  await recordAudit(p, { action: "REQUEST_APPROVAL", entityType: a.subjectType, entityId: a.subjectId, outcome: "ALLOWED", reason: `${r.id} ${a.actionType}` });
  await recordActivity({ actorType: "USER", actorUserId: p.userId, activityType: "APPROVAL_REQUESTED", entityType: "APPROVAL_REQUEST", entityId: r.id, summary: `${a.actionType} requested for ${a.subjectType} ${a.subjectId} (approvers: ${roles.join(" or ")})` });
  return r.id;
}

export async function getApproval(id: string): Promise<ApprovalRow | null> {
  const [r] = await q<any>("SELECT * FROM app.approval_requests WHERE id = $1", [id]);
  if (!r) return null;
  return toRow(r, await q("SELECT * FROM app.approval_decisions WHERE request_id = $1 ORDER BY id", [id]));
}

export async function listApprovals(opts: { status?: string; subjectType?: string; subjectId?: string; linkedDocId?: string } = {}): Promise<ApprovalRow[]> {
  const rows = await q<any>(
    `SELECT * FROM app.approval_requests WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR subject_type = $2)
       AND ($3::text IS NULL OR subject_id = $3) AND ($4::text IS NULL OR linked_doc_id = $4)
     ORDER BY requested_at DESC, id DESC`,
    [opts.status ?? null, opts.subjectType ?? null, opts.subjectId ?? null, opts.linkedDocId ?? null],
  );
  if (!rows.length) return [];
  const decisions = await q<any>("SELECT * FROM app.approval_decisions WHERE request_id = ANY($1::text[]) ORDER BY id", [rows.map((r) => r.id)]);
  return rows.map((r) => toRow(r, decisions.filter((d) => d.request_id === r.id)));
}

/** Records one decision. Order of checks: pending, approver role, capability, maker-checker, already decided, then the count. */
export async function decideApproval(p: Principal, id: string, decision: "APPROVE" | "REJECT", note?: string): Promise<ApprovalRow> {
  if (decision !== "APPROVE" && decision !== "REJECT") throw Object.assign(new Error("decision must be APPROVE or REJECT."), { statusCode: 400 });
  const db = await getDb();
  let denied: { reason: string; err: Error } | null = null;
  const outcome = await db.transaction(async (tx) => {
    // the row lock serialises concurrent deciders; everything below sees the committed state of the request
    const { rows } = await tx.query<any>("SELECT * FROM app.approval_requests WHERE id = $1 FOR UPDATE", [id]);
    if (!rows.length) throw Object.assign(new Error(`No approval request ${id}.`), { statusCode: 404 });
    const decisions = (await tx.query<any>("SELECT * FROM app.approval_decisions WHERE request_id = $1 ORDER BY id", [id])).rows;
    const req = toRow(rows[0], decisions);
    if (req.status !== "PENDING") throw new ApprovalConflict(`${id} was already ${req.status.toLowerCase()}.`);
    if (!req.approverRoles.includes(p.role)) {
      denied = { reason: `Role ${p.role} is not an approver for ${req.actionType}`, err: new AccessDenied(`${p.roleName} cannot decide ${req.actionType}: policy ${req.policyId} needs ${req.approverRoles.join(" or ")}.`) };
      return null;
    }
    if (!capsFor(req.actionType).some((c) => can(p, c))) {
      denied = { reason: `Role lacks ${capsFor(req.actionType).join(" or ")}`, err: new AccessDenied(`${p.roleName} does not have the capability to decide ${req.actionType}.`) };
      return null;
    }
    const uploader = req.payload?.uploader as string | undefined;
    if (p.userId === req.requestedBy || (uploader && p.userId === uploader)) {
      const who = p.userId === req.requestedBy ? "requester" : "uploader";
      denied = { reason: `MAKER_CHECKER: approver is the ${who}`, err: new MakerCheckerViolation(`Maker-checker: ${p.name} ${who === "requester" ? "requested this" : "uploaded the document"}, so someone else must decide it.`) };
      return null;
    }
    if (decisions.some((d) => d.decider === p.userId)) throw new ApprovalConflict(`${p.name} has already decided ${id}.`);

    await tx.query("INSERT INTO app.approval_decisions (request_id, decider, decider_role, decision, note) VALUES ($1,$2,$3,$4,$5)", [id, p.userId, p.role, decision, note ?? null]);
    if (decision === "REJECT") {
      await tx.query("UPDATE app.approval_requests SET status = 'REJECTED', decided_at = now(), decision_note = $2, decided_by = $3 WHERE id = $1", [id, note ?? null, p.userId]);
      if (req.changeSetId) await rejectChangeSetTx(tx, req.changeSetId);
      return "REJECTED" as const;
    }
    const approvals = req.approvals.length + 1;
    if (approvals < req.approvalsRequired) return "WAITING" as const; // a second approver is still needed
    const after: ApprovalRow = { ...req, approvals: [...req.approvals, { decider: p.userId, decision, note: note ?? null }] };
    const handler: ApprovalHandler = handlers.get(req.actionType) ?? (async (r, d, t) => { if (r.changeSetId) await applyChangeSetTx(t, d, r.changeSetId, { approved: true }); });
    await handler(after, p, tx); // any throw rolls back the decision too
    await tx.query("UPDATE app.approval_requests SET status = 'APPROVED', decided_at = now(), decision_note = $2, decided_by = $3 WHERE id = $1", [id, note ?? null, p.userId]);
    return "APPROVED" as const;
  });

  if (denied) {
    const d = denied as { reason: string; err: Error };
    await recordAudit(p, { action: decision, entityType: "APPROVAL_REQUEST", entityId: id, outcome: "DENIED", reason: d.reason });
    throw d.err;
  }
  if (!outcome) throw new Error(`Decision on ${id} was not recorded.`);
  await recordAudit(p, { action: decision, entityType: "APPROVAL_REQUEST", entityId: id, outcome: "ALLOWED", reason: note });
  const done = (await getApproval(id))!;
  await recordActivity({
    actorType: "USER", actorUserId: p.userId, activityType: outcome === "WAITING" ? "APPROVAL_DECISION_RECORDED" : `APPROVAL_${outcome}`,
    entityType: "APPROVAL_REQUEST", entityId: id,
    summary: `${done.actionType} ${id} ${outcome === "WAITING" ? "approved by one approver, waiting for another" : outcome.toLowerCase()} by ${p.name}`,
  });
  if (outcome === "APPROVED" || outcome === "REJECTED") for (const h of resolvedHooks) await h(done, outcome, p);
  return done;
}
