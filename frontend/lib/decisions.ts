// Types and labels for the investment-decision workflow (/api/decisions). Mirrors backend/src/decisions/engine.ts.
export type Stage = "DRAFT" | "COMPLIANCE_REVIEW" | "CIO_APPROVAL" | "CLIENT_CONSENT" | "EXECUTION" | "RECONCILIATION" | "CLOSED" | "REJECTED" | "WITHDRAWN";

export interface DecisionRow {
  id: string; type: "REBALANCE" | "EXCEPTION_REQUEST"; title: string; portfolioId: string; portfolioName: string; stage: Stage; stageLabel: string; open: boolean;
  createdBy: string; createdByName: string; createdAt: string; updatedAt: string; notionalInr: number; needsCio: boolean; clients: number; consented: number;
  outcome: string | null; recommendationId: string | null; waitingOn: string | null; yourMove: boolean; blocked: string | null;
}

export interface Trade { id: string; accountId: string; investorId: string; investorName: string; symbol: string; isin: string; side: "SELL"; qty: number; price: number; value: number; ruleId: string; limit: number | null; fromPct: number; toPct: number }
export interface Check { id: string; label: string; status: "pass" | "warn" | "fail"; detail: string }
export interface ActionOption { action: string; label: string; tone: "primary" | "danger" | "neutral"; needsNote: boolean; disabledReason?: string; investors?: { id: string; name: string }[] }
export interface DecisionEvent { id: number; at: string; actorId: string | null; actorName: string; actorRole: string | null; action: string; fromStage: string | null; toStage: string | null; note: string | null }

export interface DecisionDetail {
  id: string; type: "REBALANCE" | "EXCEPTION_REQUEST"; title: string; portfolioId: string; portfolioName: string; stage: Stage; stageLabel: string; open: boolean;
  createdBy: string; createdByName: string; createdAt: string; updatedAt: string; rationale: string; trades: Trade[]; exceptionDays: number | null;
  breaches: { ruleId: string; accountId: string; ruleType: string; offender: string | null; actual: number | null; limit: number | null; severity: string }[];
  investorIds: string[]; accountIds: string[]; consents: Record<string, { by: string; byName: string; at: string; mode: string; note: string | null }>;
  notionalInr: number; aumInr: number; needsCio: boolean; cioReasons: string[]; checks: Check[]; outcome: string | null; recommendationId: string | null;
  waitingOn: string | null; plan: { stage: Stage; label: string; role: string }[]; actions: ActionOption[]; events: DecisionEvent[]; isMaker: boolean;
}

export interface DecisionMeta { thresholds: { cioNotionalInr: number; cioPctOfAum: number }; rules: string[] }

export const STAGE_TONE: Record<Stage, "blue" | "amber" | "green" | "red" | "gray"> = {
  DRAFT: "gray", COMPLIANCE_REVIEW: "amber", CIO_APPROVAL: "amber", CLIENT_CONSENT: "blue", EXECUTION: "blue", RECONCILIATION: "blue", CLOSED: "green", REJECTED: "red", WITHDRAWN: "gray",
};

export const EVENT_LABEL: Record<string, string> = {
  CREATED: "Drafted", EDITED: "Edited", SUBMIT: "Submitted for review", COMPLIANCE_APPROVE: "Compliance approved", CIO_APPROVE: "CIO approved", REQUEST_CHANGES: "Sent back for changes",
  REJECT: "Rejected", RECORD_CONSENT: "Client consent recorded", BOOK_EXECUTION: "Execution recorded", CONFIRM_RECONCILED: "Reconciled", WITHDRAW: "Withdrawn",
};

export const rupees = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
export const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
