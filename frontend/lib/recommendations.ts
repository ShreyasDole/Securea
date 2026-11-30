// Types for /api/portfolios/:id/recommendations and /api/clients/:id/recommendations. Mirrors backend/src/recommendations/engine.ts.
import type { Stage } from "./decisions";

export type Priority = "high" | "medium" | "low";

export interface Recommendation {
  id: string;
  scope: "PORTFOLIO" | "CLIENT";
  kind: string;
  priority: Priority;
  title: string;
  why: string;
  evidence: string[];
  accountIds: string[];
  action:
    | { kind: "DECISION"; type: "REBALANCE" | "EXCEPTION_REQUEST"; portfolioId: string; label: string; note: string }
    | { kind: "REVIEW"; label: string; tab?: string }
    | null;
  decisions: { id: string; stage: Stage; stageLabel: string; open: boolean }[];
}

export interface RecommendationSet { asOf: string; canAct: boolean; items: Recommendation[] }

export const PRIORITY_TONE: Record<Priority, "red" | "amber" | "gray"> = { high: "red", medium: "amber", low: "gray" };
export const PRIORITY_LABEL: Record<Priority, string> = { high: "Act now", medium: "Soon", low: "Keep an eye" };
