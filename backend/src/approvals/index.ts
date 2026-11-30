// Approval workflow (Y2). The signatures below are the shared contract; Y2 implements them.
import type { Principal } from "../auth/principal.js";

export interface ApprovalRequestInput {
  actionType: string;
  subjectType: string;
  subjectId: string;
  payload: Record<string, unknown>;
  changeSetId?: string;
}

export interface ApprovalRequest {
  request_id: string;
  action_type: string;
  subject_type: string;
  subject_id: string;
  status: string;
  requested_by: string;
  payload: Record<string, unknown> | null;
  change_set_id: string | null;
}

export type ApprovalHandler = (request: ApprovalRequest, decider: Principal) => Promise<void>;

const handlers = new Map<string, ApprovalHandler>();

export function registerApprovalHandler(actionType: string, handler: ApprovalHandler) {
  handlers.set(actionType, handler);
}

export function handlerFor(actionType: string): ApprovalHandler | undefined {
  return handlers.get(actionType);
}

export async function requestApproval(_p: Principal, _input: ApprovalRequestInput): Promise<string> {
  throw new Error("Approvals are not implemented yet (Y2).");
}
