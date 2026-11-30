// Types for the live Financial Twin of a person (/api/clients). Mirrors backend/src/monitor/types.ts.

export type Health = "HEALTHY" | "WATCH" | "AT_RISK";
export type Sev = "high" | "medium" | "low";
export type GoalStatus = "ON_TRACK" | "STRETCH" | "AT_RISK" | "UNKNOWN";

export interface ClientSummary {
  investorId: string;
  name?: string;
  classification?: string | null;
  kycStatus?: string;
  rmName?: string | null;
  asOf?: string;
  nav?: number;
  netWorthInr?: number | null;
  strategies?: string[];
  accounts?: number;
  health?: number;
  healthLabel?: Health;
  returns?: Record<string, { returnPct: number; excessPct: number | null }>;
  mandate?: { breach: number; near: number; pass: number };
  goals?: { name: string; status: GoalStatus }[];
  concern?: { name: string; delta: number; why: string } | null;
  scope: "full" | "partial";
  pending?: boolean;
  accountsVisible?: number;
  accountsTotal?: number;
  lastChecked?: string;
  latestEvent?: TwinEvent | null;
}

export interface RuleState {
  ruleId: string; accountId: string; strategy: string; ruleType: string; scope: string; operator: string; limit: number | null; actual: number | null;
  status: "PASS" | "NEAR" | "BREACH"; severity: "HARD" | "SOFT"; offender?: string; headroom: number | null; detail: string;
}
export interface AccountState {
  accountId: string; portfolioId: string; strategy: string; benchmark: string | null; status: string; restrictionNote: string | null;
  nav: number; sharePct: number; returnSincePct: number | null; benchmarkSincePct: number | null;
}
export interface GoalState {
  goalId: string; name: string; type: string; priority: number; target: number; targetDate: string | null; yearsLeft: number | null;
  requiredCagrPct: number | null; status: GoalStatus; why: string;
}
export interface InvestorState {
  investorId: string; name: string; type: string; classification: string | null; kycStatus: string; rmName: string | null; asOf: string; nav: number;
  netWorth: { netWorthInr: number | null; liquidInr: number | null; incomeInr: number | null; asOf: string | null; pmsSharePct: number | null; conflict: boolean };
  accounts: AccountState[];
  returns: { period: string; returnPct: number; benchmarkPct: number | null; excessPct: number | null }[];
  historicalCagrPct: number | null;
  contributors: { symbol: string; name: string; pnl: number; contributionPct: number }[];
  detractors: { symbol: string; name: string; pnl: number; contributionPct: number }[];
  concentration: { top1: { symbol: string; weight: number } | null; top5Pct: number; effectivePositions: number; topSector: { name: string; weight: number } | null };
  allocation: { assetClass: { name: string; weight: number }[]; sector: { name: string; weight: number }[] };
  risk: { category: string | null; maxEquityPct: number | null; equityPct: number; gapPct: number | null; withinCap: boolean | null; validUntil: string | null; stale: boolean };
  goals: GoalState[];
  mandate: { pass: number; near: number; breach: number; rules: RuleState[] };
  relationships: { name: string; type: string; investorId: string | null }[];
  findings: { high: number; dataHigh: number; medium: number; low: number; confidence: number; top: { category: string; key: string; severity: Sev; summary: string }[] };
  staleAccounts: string[];
  maxDrawdownPct: number;
  health: { score: number; label: Health; components: { name: string; delta: number; why: string }[] };
}

export interface SeriesPoint { date: string; nav: number; portfolioIdx: number; benchmarkIdx: number | null; top1Pct: number | null; cashPct: number | null }
export interface TwinEvent { id?: string; investorId: string; kind: string; severity: Sev; title: string; detail: string; createdAt?: string }
export interface Insight { id: string; title: string; detail: string; weight: 1 | 2 | 3 }
export interface TrendNote { id: string; direction: "up" | "down" | "flat"; label: string; detail: string }
export interface ActionSuggestion { id: string; title: string; why: string; chatPrompt: string; weight: 1 | 2 | 3 }
export interface IntelItem {
  id?: string; strategy?: string; headline: string; summary: string; sentiment: "positive" | "negative" | "neutral"; impact: "high" | "medium" | "low";
  affects: string[]; source: string | null; sources: { title: string; url: string }[]; sourceMatch?: "item" | "batch"; fetchedAt?: string;
}
export interface Brief {
  headline: string; narrative: string; narrativeSource: "gemini" | "rules"; whatHappened: string[];
  trends: TrendNote[]; strengths: Insight[]; weaknesses: Insight[]; actions: ActionSuggestion[];
}
export interface TwinResponse {
  scope: "full" | "partial";
  note?: string;
  state: InvestorState;
  series: SeriesPoint[];
  brief: Brief;
  events: TwinEvent[];
  intel: IntelItem[];
  market: { lastOk?: string | null; lastAttempt?: string | null; refreshEveryMs: number; source: string; strategies: string[] } | null;
  monitor: { snapshotAt: string; lastChecked: string; intervalMs: number; healthHistory: { id: number; at: string; health: number; nav: number }[] } | null;
}

export const HEALTH_TONE: Record<Health, "green" | "amber" | "red"> = { HEALTHY: "green", WATCH: "amber", AT_RISK: "red" };
export const HEALTH_LABEL: Record<Health, string> = { HEALTHY: "In good shape", WATCH: "Needs attention", AT_RISK: "At risk" };
export const GOAL_TONE: Record<GoalStatus, "green" | "amber" | "red" | "gray"> = { ON_TRACK: "green", STRETCH: "amber", AT_RISK: "red", UNKNOWN: "gray" };
export const GOAL_LABEL: Record<GoalStatus, string> = { ON_TRACK: "On track", STRETCH: "A stretch", AT_RISK: "At risk", UNKNOWN: "Can't judge" };

export const pct = (n: number | null | undefined, d = 2) => (n == null ? "n/a" : `${n >= 0 ? "+" : ""}${n.toFixed(d)}%`);
export const pp = (n: number | null | undefined) => (n == null ? "n/a" : `${n >= 0 ? "+" : ""}${n.toFixed(2)}pp`);
export const initials = (n?: string) => (n ?? "?").split(/\s+/).map((x) => x[0]).slice(0, 2).join("").toUpperCase();

export function ago(iso?: string | null): string {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
