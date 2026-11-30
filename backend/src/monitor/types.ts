// Types for the live Financial Twin of one person (investor): everything they hold across all their accounts,
// their goals, risk fit, restrictions, health, change events and the market context around their holdings.

export type Severity = "high" | "medium" | "low";
export type Health = "HEALTHY" | "WATCH" | "AT_RISK";

export interface PeriodReturn {
  period: string;
  returnPct: number;
  /** NAV-weighted blend of the benchmarks of the strategies the person is invested in. */
  benchmarkPct: number | null;
  excessPct: number | null;
}

export interface RuleState {
  ruleId: string;
  accountId: string;
  strategy: string;
  ruleType: string;
  scope: string;
  operator: string;
  limit: number | null;
  actual: number | null;
  status: "PASS" | "NEAR" | "BREACH";
  severity: "HARD" | "SOFT";
  offender?: string;
  headroom: number | null;
  detail: string;
}

export interface AccountState {
  accountId: string;
  portfolioId: string;
  strategy: string;
  benchmark: string | null;
  status: string;
  restrictionNote: string | null;
  nav: number;
  sharePct: number;
  returnSincePct: number | null;
  benchmarkSincePct: number | null;
}

export type GoalStatus = "ON_TRACK" | "STRETCH" | "AT_RISK" | "UNKNOWN";

export interface GoalState {
  goalId: string;
  name: string;
  type: string;
  priority: number;
  target: number;
  targetDate: string | null;
  yearsLeft: number | null;
  /** Compound return per year the PMS assets alone would need to reach the target with no further contributions. */
  requiredCagrPct: number | null;
  status: GoalStatus;
  why: string;
}

export interface RiskFit {
  category: string | null;
  maxEquityPct: number | null;
  equityPct: number;
  gapPct: number | null;
  withinCap: boolean | null;
  validUntil: string | null;
  stale: boolean;
}

export interface InvestorState {
  investorId: string;
  name: string;
  type: string;
  classification: string | null;
  kycStatus: string;
  rmName: string | null;
  asOf: string;
  nav: number;
  netWorth: { netWorthInr: number | null; liquidInr: number | null; incomeInr: number | null; asOf: string | null; pmsSharePct: number | null; conflict: boolean };
  accounts: AccountState[];
  returns: PeriodReturn[];
  /** Annualised since-inception return of all the PMS money together; the yardstick for goal feasibility. */
  historicalCagrPct: number | null;
  contributors: { symbol: string; name: string; pnl: number; contributionPct: number }[];
  detractors: { symbol: string; name: string; pnl: number; contributionPct: number }[];
  concentration: { top1: { symbol: string; weight: number } | null; top5Pct: number; effectivePositions: number; topSector: { name: string; weight: number } | null };
  allocation: { assetClass: { name: string; weight: number }[]; sector: { name: string; weight: number }[] };
  risk: RiskFit;
  goals: GoalState[];
  mandate: { pass: number; near: number; breach: number; rules: RuleState[] };
  relationships: { name: string; type: string; investorId: string | null }[];
  findings: { high: number; dataHigh: number; medium: number; low: number; confidence: number; top: { category: string; key: string; severity: Severity; summary: string }[] };
  staleAccounts: string[];
  maxDrawdownPct: number;
  health: { score: number; label: Health; components: { name: string; delta: number; why: string }[] };
}

export interface SeriesPoint {
  date: string;
  nav: number;
  portfolioIdx: number;
  benchmarkIdx: number | null;
  top1Pct: number | null;
  cashPct: number | null;
}

export interface TwinEvent {
  id?: string;
  investorId: string;
  kind: string;
  severity: Severity;
  title: string;
  detail: string;
  evidence?: Record<string, unknown>;
  createdAt?: string;
}

export interface Insight {
  id: string;
  title: string;
  detail: string;
  /** 1 (minor) to 3 (major). */
  weight: 1 | 2 | 3;
  evidence?: Record<string, unknown>;
}

export interface TrendNote {
  id: string;
  direction: "up" | "down" | "flat";
  label: string;
  detail: string;
}

export interface ActionSuggestion {
  id: string;
  title: string;
  why: string;
  /** Opens the decision flow in chat; prepare_rebalance and propose_action keep their approval gate. */
  chatPrompt: string;
  weight: 1 | 2 | 3;
}

export interface MarketIntelItem {
  id?: string;
  /** The strategy (portfolio) whose holdings the search was built from. */
  portfolioId: string | null;
  strategy?: string;
  headline: string;
  summary: string;
  sentiment: "positive" | "negative" | "neutral";
  impact: "high" | "medium" | "low";
  affects: string[];
  source: string | null;
  sources: { title: string; url: string }[];
  /** "item": the sources Google mapped to this passage. "batch": sources consulted for the whole search. */
  sourceMatch?: "item" | "batch";
  fetchedAt?: string;
}

export interface Brief {
  headline: string;
  narrative: string;
  narrativeSource: "gemini" | "rules";
  whatHappened: string[];
  trends: TrendNote[];
  strengths: Insight[];
  weaknesses: Insight[];
  actions: ActionSuggestion[];
}
