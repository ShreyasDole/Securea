// Types for reports and their sharing (/api/reports, /api/report-shares, /api/report-releases). Mirrors backend/src/reports.
export type ReportType = "PORTFOLIO_REVIEW" | "INVESTOR_SUMMARY" | "PERFORMANCE_COMMENTARY" | "RISK" | "SCENARIO";

export const REPORT_TYPES: { key: ReportType; label: string; hint: string }[] = [
  { key: "PORTFOLIO_REVIEW", label: "Portfolio review", hint: "Value, performance, mandate and data quality in one pack." },
  { key: "INVESTOR_SUMMARY", label: "Investor summary", hint: "One client: holdings, performance, goals. Contains client data." },
  { key: "PERFORMANCE_COMMENTARY", label: "Performance commentary", hint: "Return against benchmark with attribution." },
  { key: "RISK", label: "Risk report", hint: "Concentration, mandate headroom and stress." },
  { key: "SCENARIO", label: "Scenario analysis", hint: "Rate-shock impact on the bond holdings." },
];
export const PERIODS = ["1M", "3M", "6M", "YTD", "1Y", "SI"] as const;

export interface ReportRow { id: string; type: ReportType; title: string; scopeLabel: string; ownerId: string; createdAt: string }
export interface SharedReportRow extends ReportRow { ownerName: string | null; sharedBy: string; sharedByName: string | null; sharedAt: string; note: string | null }
export interface ReportDetail extends ReportRow {
  spec: {
    asOf: string | null; pages: number; period: string | null; generatedAt: string; methodNotes: string[]; sources: { label: string }[];
    generatedBy: { userId: string; name: string; role: string };
    sections: { title: string; tool: string; commentary: string; error?: string }[];
    scope: { kind?: string; id?: string };
  };
}

export interface Share { reportId: string; sharedWith: string; sharedWithName: string; sharedBy: string; sharedByName: string; note: string | null; sharedAt: string }
export type ReleaseState = "PENDING" | "APPROVED" | "REJECTED" | "SENT";
export interface Release {
  id: number; reportId: string; approvalId: string; state: ReleaseState; requestedBy: string; requestedByName: string; requestedAt: string;
  recipientName: string; recipientOrg: string | null; recipientEmail: string; formats: string[]; message: string | null;
  decidedBy: string | null; decidedByName: string | null; decidedAt: string | null; decisionNote: string | null; slaHours: number | null;
  sentAt: string | null; sentByName: string | null; sentNote: string | null; containsClientData: boolean;
}
export type ReleaseInbox = Release & { title: string; scopeLabel: string; canDecide: boolean };

export const RELEASE_TONE: Record<ReleaseState, "amber" | "blue" | "red" | "green"> = { PENDING: "amber", APPROVED: "blue", REJECTED: "red", SENT: "green" };
export const RELEASE_LABEL: Record<ReleaseState, string> = { PENDING: "Waiting for Compliance", APPROVED: "Approved, not yet sent", REJECTED: "Rejected", SENT: "Sent" };
export const typeLabel = (t: string) => REPORT_TYPES.find((x) => x.key === t)?.label ?? t.replace(/_/g, " ").toLowerCase();
