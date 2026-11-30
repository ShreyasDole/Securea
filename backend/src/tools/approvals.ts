// Approval tools (list_approvals, check_approval_policy). Implementation: ./local-approvals.ts over the unified write layer.
import type { OfflineRoute, ToolDef } from "./types.js";
import { localApprovalTools } from "./local-approvals.js";

export const TOOLS: ToolDef[] = localApprovalTools.map((t) =>
  t.name === "list_approvals" && !t.explain
    ? {
        ...t,
        explain: (d: any) =>
          d.count
            ? `${d.count} approval request(s)${d.breachedSla?.length ? `, ${d.breachedSla.length} past SLA (${d.breachedSla.slice(0, 3).join(", ")})` : ""}.`
            : "No approval requests match.",
      }
    : t.name === "check_approval_policy" && !t.explain
      ? {
          ...t,
          explain: (d: any) =>
            `${d.actionType}: approved by ${d.approverRoles.join(" or ")} (min ${d.minApprovers}, SLA ${d.slaHours}h).${d.makerChecker ? " " + d.makerChecker : ""}`,
        }
      : t,
);

export const OFFLINE_ROUTES: OfflineRoute[] = [
  {
    match: (m) => /\b(pending|open|my|list|show)\b.*\bapprovals?\b|\bapproval (requests?|queue)\b|\bwaiting (on|for) (my )?approval/.test(m),
    plan: (m) => [{ name: "list_approvals", args: /\bpending|waiting|open\b/.test(m) ? { status: "PENDING" } : /\bbreach|overdue|sla\b/.test(m) ? { sla_breached: true } : {} }],
  },
  {
    match: (m) => /\bwho (can|must|may) approve\b|approval polic(y|ies)/.test(m),
    plan: (m) => {
      const a = /document|extraction/.test(m) ? "DOCUMENT_EXTRACTION_ACCEPT" : /conflict/.test(m) ? "CONFLICT_RESOLUTION" : "TWIN_ACTIVATION";
      return [{ name: "check_approval_policy", args: { action_type: a } }];
    },
  },
];
