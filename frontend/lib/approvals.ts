// Approvals, as the UI uses them. decide() is the helper the activity page and the cards call.
import { send } from "./api-write";

export interface Approval {
  id: string;
  policyId: string;
  actionType: string;
  subjectType: string;
  subjectId: string;
  requestedBy: string;
  requestedAt: string;
  approverRoles: string[];
  approvalsRequired: number;
  status: "PENDING" | "APPROVED" | "REJECTED";
  decisionNote: string | null;
  slaHours: number;
  slaBreached: boolean;
  linkedDocId: string | null;
  canDecide: boolean;
  changeSet?: ChangeSet | null;
}

export interface ChangeSet {
  id: string;
  title: string;
  status: string;
  changes: { op: string; table: string; key: Record<string, string>; field: string | null; oldValue: unknown; newValue: unknown; row: Record<string, unknown> | null }[];
}

export const ROLE_LABEL: Record<string, string> = {
  ROLE_OPS: "Operations",
  ROLE_COMPLIANCE: "Compliance",
  ROLE_RM: "a relationship manager",
  ROLE_PM: "a portfolio manager",
  ROLE_ADMIN: "an administrator",
};
export const roleNames = (roles: string[]) => roles.map((r) => ROLE_LABEL[r] ?? r).join(" or ");

/** Approve or reject a request. A maker-checker violation comes back as an ApiError with body.reason === "MAKER_CHECKER". */
export const decide = (id: string, decision: "APPROVE" | "REJECT", note: string | undefined, userId: string) =>
  send<Approval>("POST", `/api/approvals/${id}/decision`, userId, { decision, note });
