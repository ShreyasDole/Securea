// Pre-sales desk and Client 360 prediction read models (backend/src/routes/presales.ts). Shared types come from lib/predict.ts.
import type { Band, Driver } from "./predict";

export interface DeskSummary {
  asOf: string;
  clientsInScope: number;
  opportunities: { count: number; valueInr: number; highConfidence: number };
  atRisk: { count: number; moneyAtRiskInr: number; high: number };
  moneyMoving: { count: number; amountInr: number; windowDays: number; from: string; to: string };
  method: string;
}

export interface DeskGate { name: string; passed: boolean; detail: string }

export interface DeskOpportunity {
  nbaId: string;
  investorId: string;
  investorName: string;
  actionType: string;
  productId: string | null;
  productName: string | null;
  productCategory: string | null;
  score: number;
  valueInr: number | null;
  confidence: number | null;
  band: Band | null;
  reasons: string[];
  gates: DeskGate[];
  gatesPassed: number;
  gatesTotal: number;
  blocked: boolean;
  modelVersion: string | null;
  status: string;
  asOf: string;
}

export interface AtRiskRow {
  investorId: string;
  investorName: string;
  moneyAtRiskInr: number | null;
  probability: number | null;
  band: Band | null;
  mainReason: string | null;
  reasons: Driver[];
  modelVersion: string | null;
  asOf: string | null;
  horizonDays: number | null;
}

export interface MoneyMovingItem { kind: "MATURITY" | "IDLE_CASH" | "DIVIDEND"; id: string; investorId: string; investorName: string; date: string; amountInr: number | null; detail: string }

export interface ClientHealth {
  investorId: string;
  available: boolean;
  score: number | null;
  trend: "UP" | "FLAT" | "DOWN" | null;
  delta?: number | null;
  components: Driver[];
  history: { asOf: string; score: number | null }[];
  asOf: string | null;
  modelVersion: string | null;
}

export interface SipPred { probability: number | null; value: number | null; label: string | null; band: Band | null; reasons: Driver[]; modelVersion: string; asOf: string; horizonDays: number | null }

export interface SipOutlookRow {
  sipId: string;
  schemeName: string;
  amountInr: number | null;
  debitDay: number | null;
  status: string | null;
  mandateStatus: string | null;
  nextDebit: SipPred | null;
  stopRisk: SipPred | null;
  bounceRisk: SipPred | null;
  recommendedDebitDay: number | null;
  stepUp: { probability: number | null; affordableAmountInr: number | null; band: Band | null; reasons: Driver[]; modelVersion: string } | null;
  hasPredictions: boolean;
}

export interface LikelyNextItem {
  id: number;
  target: string;
  title: string;
  action: string;
  probability: number;
  band: Band;
  valueInr: number | null;
  horizonDays: number | null;
  reasons: Driver[];
  modelVersion: string;
  asOf: string;
}

export const pctOf = (p: number | null | undefined) => (p == null ? "n/a" : `${Math.round(p * 100)}%`);
export const BAND_TONE: Record<Band, "red" | "amber" | "green"> = { HIGH: "red", MEDIUM: "amber", LOW: "green" };
export const words = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
