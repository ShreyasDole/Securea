// Types for the model workspace API (backend/src/routes/models.ts).
export type ModelGroup = "SIP" | "Retention" | "Growth" | "Contact" | "Other";
export type ModelStatus = "DRAFT" | "ACTIVE" | "RETIRED";

export interface RegistryRow {
  modelId: string;
  version: number;
  target: string;
  group: ModelGroup;
  method: string;
  horizonDays: number | null;
  status: ModelStatus;
  trainedFrom: string | null;
  trainedTo: string | null;
  testFrom: string | null;
  metrics: { n: number | null; positives: number | null; auc: number | null; brier: number | null; precisionAt5: number | null; baseRate: number | null };
  activatedAt: string | null;
  activatedBy: string | null;
}

export interface FullMetrics {
  n?: number;
  positives?: number;
  auc?: number;
  brier?: number;
  logLoss?: number;
  precisionAt5?: number;
  precisionAt10?: number;
  baseRate?: number;
  lift?: { bin: number; n: number; rate: number; lift: number }[];
  calibration?: { bin: number; meanPred: number; observed: number; n: number }[];
  notes?: string;
}

export interface ModelVersion extends RegistryRow {
  features: string[];
  fullMetrics: FullMetrics;
  card: { purpose?: string; data?: string; method?: string; limitations?: string[]; fairness?: string; owner?: string; features?: { name: string; label: string }[] };
}

export interface ModelDetail {
  modelId: string;
  current: ModelVersion;
  versions: ModelVersion[];
  predictionDates: string[];
}

export interface Backtest {
  modelId: string;
  asOf: string;
  scored: number;
  labelled: number;
  positives: number;
  flagged: number;
  caught: number;
  precision: number | null;
  recall: number | null;
  medianLeadWeeks: number | null;
  summary: string;
  method: string;
}

export interface OutcomeRow {
  predictionId: number;
  investorId: string;
  subjectType: string;
  subjectId: string;
  version: number;
  asOf: string;
  probability: number | null;
  value: number | null;
  band: string | null;
  observed: boolean | null;
  observedValue: number | null;
  observedAt: string | null;
  hit: boolean | null;
}

export const pct = (x: number | null | undefined, dp = 0) => (x == null ? "–" : `${(x * 100).toFixed(dp)}%`);
export const num = (x: number | null | undefined, dp = 2) => (x == null ? "–" : x.toFixed(dp));
export const statusTone = (s: ModelStatus) => (s === "ACTIVE" ? "green" : s === "DRAFT" ? "amber" : "gray") as "green" | "amber" | "gray";
