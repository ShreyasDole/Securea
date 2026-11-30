import type { Block, Source } from "../blocks.js";

export type ReportType = "PORTFOLIO_REVIEW" | "INVESTOR_SUMMARY" | "PERFORMANCE_COMMENTARY" | "RISK" | "SCENARIO";
export const REPORT_TYPES: ReportType[] = ["PORTFOLIO_REVIEW", "INVESTOR_SUMMARY", "PERFORMANCE_COMMENTARY", "RISK", "SCENARIO"];

export const REPORT_TITLE: Record<ReportType, string> = {
  PORTFOLIO_REVIEW: "Portfolio review",
  INVESTOR_SUMMARY: "Investor summary",
  PERFORMANCE_COMMENTARY: "Performance commentary",
  RISK: "Risk report",
  SCENARIO: "Scenario analysis",
};

/** One section: the tool that produced it, a templated sentence that only restates its numbers, and its blocks. */
export interface ReportSection {
  title: string;
  tool: string;
  commentary: string;
  blocks: Block[];
  /** Set when the tool could not run (for example no bonds to stress); the report still renders. */
  error?: string;
}

export interface ReportSpec {
  title: string;
  type: ReportType;
  scopeLabel: string;
  scope: { kind?: string; id?: string };
  period: string | null;
  asOf: string | null;
  generatedAt: string;
  pages: number;
  generatedBy: { userId: string; name: string; role: string };
  sections: ReportSection[];
  sources: Source[];
  methodNotes: string[];
}

export interface StoredReport {
  id: string;
  type: ReportType;
  title: string;
  scopeLabel: string;
  ownerId: string;
  createdAt: string;
  spec: ReportSpec;
}

/** A flat table a block can be reduced to. Used for XLSX sheets and CSV. */
export interface Table {
  name: string;
  columns: string[];
  rows: (string | number | null)[][];
}
