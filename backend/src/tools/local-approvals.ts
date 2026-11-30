// LOCAL STAND-IN for Yash's src/tools/approvals.ts (Y2): list_approvals and check_approval_policy.
// Read-only. They read the dataset's approval_requests (seed rows) together with the requests raised through
// the local write layer. Delete this file when his tools are merged; the tool names are the same.
import { q } from "../db/client.js";
import { can, requireCap } from "../auth/principal.js";
import { getDocument } from "../documents/store.js";
import { listApprovals } from "../documents/write-layer.js";
import type { ToolDef } from "./types.js";

interface Row {
  id: string;
  actionType: string;
  subject: string;
  requestedBy: string;
  status: string;
  slaHours: number;
  slaBreached: boolean;
  decidedAt: string | null;
  note: string | null;
  approverRoles?: string[];
  approverIds?: string[];
  source: "dataset" | "live";
}

const listApprovalsTool: ToolDef = {
  name: "list_approvals",
  label: () => "Listing approval requests",
  description: "Approval requests the user raised or may decide, with status and SLA. Filter by status (PENDING, APPROVED, REJECTED) or sla_breached. Read-only.",
  parameters: { type: "object", properties: { status: { type: "string", enum: ["PENDING", "APPROVED", "REJECTED"] }, sla_breached: { type: "boolean" } } },
  async run(args, ctx) {
    requireCap(ctx.principal, "VIEW_PORTFOLIO_DATA");
    const p = ctx.principal;
    const seed = await q<any>("SELECT * FROM approval_requests ORDER BY request_id");
    const rows: Row[] = seed.map((r) => ({
      id: r.request_id, actionType: r.action_type, subject: `${r.subject_type} ${r.subject_id}`, requestedBy: r.requested_by, status: r.status,
      slaHours: Number(r.sla_hours), slaBreached: r.sla_breached === "Y", decidedAt: r.decided_at || null, note: r.decision_note || null,
      approverIds: String(r.approver_ids).split(";").filter(Boolean), source: "dataset" as const,
    }));
    for (const a of await listApprovals()) {
      rows.push({ id: a.id, actionType: a.actionType, subject: `${a.subjectType} ${a.subjectId}`, requestedBy: a.requestedBy, status: a.status, slaHours: a.slaHours, slaBreached: a.slaBreached, decidedAt: a.decidedAt, note: a.decisionNote, approverRoles: a.approverRoles, source: "live" });
    }
    const broad = can(p, "APPROVE_REQUESTS") || can(p, "APPROVE_DOCUMENT_EXTRACTION");
    let out = rows.filter((r) => broad || r.requestedBy === p.userId || r.approverIds?.includes(p.userId) || r.approverRoles?.includes(p.role));
    if (args.status) out = out.filter((r) => r.status === args.status);
    if (args.sla_breached != null) out = out.filter((r) => r.slaBreached === !!args.sla_breached);
    return {
      data: { count: out.length, requests: out, breachedSla: out.filter((r) => r.slaBreached).map((r) => r.id) },
      blocks: out.length
        ? [{ type: "table", title: "Approval requests", columns: ["Request", "Action", "Subject", "Status", "SLA"], rows: out.slice(0, 12).map((r) => [r.id, r.actionType.replace(/_/g, " ").toLowerCase(), r.subject, r.status.toLowerCase(), r.slaBreached ? `breached (${r.slaHours}h)` : `${r.slaHours}h`]) }]
        : [],
      sources: [{ label: "Approval requests", detail: "Dataset requests and requests raised in SECUREA" }],
    };
  },
};

const checkApprovalPolicy: ToolDef = {
  name: "check_approval_policy",
  label: (a) => `Checking the approval policy for ${String(a.action_type ?? "the action").toLowerCase().replace(/_/g, " ")}`,
  description:
    "Who may request and who must approve an action (for example DOCUMENT_EXTRACTION_ACCEPT, CONFLICT_RESOLUTION, TWIN_ACTIVATION), including the maker-checker rule. Pass document_id to check whether the current user is the uploader and so cannot approve. Read-only.",
  parameters: { type: "object", properties: { action_type: { type: "string" }, document_id: { type: "string" } }, required: ["action_type"] },
  async run(args, ctx) {
    const p = ctx.principal;
    const [pol] = await q<any>("SELECT * FROM approval_policies WHERE action_type = $1", [String(args.action_type).toUpperCase()]);
    if (!pol) throw new Error(`No approval policy for ${args.action_type}.`);
    let uploader: string | null = null;
    if (args.document_id) uploader = (await getDocument(String(args.document_id).toUpperCase()))?.uploadedBy ?? null;
    const approverRoles = String(pol.approver_roles).split(";");
    const data = {
      policyId: pol.policy_id,
      actionType: pol.action_type,
      description: pol.description,
      requesterRoles: String(pol.requester_roles).split(";"),
      approverRoles,
      minApprovers: Number(pol.min_approvers),
      condition: pol.condition || null,
      slaHours: Number(pol.sla_hours),
      yourRoleMayApprove: approverRoles.includes(p.role),
      uploader,
      youUploadedIt: uploader != null && uploader === p.userId,
      makerChecker: uploader != null && uploader === p.userId ? "You uploaded this document, so someone else must approve it." : null,
    };
    return { data, sources: [{ label: "Approval policies", detail: `${pol.policy_id}: ${pol.description}` }] };
  },
};

export const localApprovalTools: ToolDef[] = [listApprovalsTool, checkApprovalPolicy];
