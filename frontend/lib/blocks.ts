// UI blocks. The backend emits most of these from tool results; "document" and "report" are
// still produced locally for the upload and report demos.
export interface Source {
  label: string;
  detail: string;
}

export interface QuickAction {
  id: string;
  type: string;
  label: string;
  allowed: boolean;
  requiresApproval: boolean;
  approverRoles?: string[];
  inMvp: boolean;
  note?: string;
}

export type Block =
  | { type: "facts"; title?: string; items: { label: string; value: string; tone?: "up" | "down" | "flat" | "warn" }[] }
  | { type: "allocation"; title?: string; data: { name: string; value: number; weight: number }[]; note: string }
  | { type: "performance"; title?: string; data: { month: string; portfolio: number; benchmark: number | null }[]; benchmark: string | null; method?: string }
  | { type: "holdings"; title?: string; rows: { name: string; cls: string; value: string; weight: number; pnl: number }[] }
  | { type: "concentration"; title?: string; rows: { name: string; weight: number; limit: number }[]; note?: string }
  | { type: "mandate"; title: string; rules: { account: string; rule: string; limit: string; actual: string; status: "PASS" | "NEAR" | "BREACH"; severity: string; detail: string }[] }
  | { type: "findings"; title: string; items: { category: string; key: string; severity: "high" | "medium" | "low"; summary: string }[] }
  | { type: "investor"; name: string; code: string; kind: string; kyc: string; risk: string; riskNote?: string; rm: string; netWorth: string; goals: string[]; flags: string[] }
  | { type: "proposal"; title: string; status: string; changes: { label: string; from: string; to: string }[]; checks: { label: string; ok: boolean }[]; note?: string }
  | { type: "actions"; actions: QuickAction[] }
  | { type: "document"; file: string; docType: string; period: string; matched: string; fields: { label: string; value: string; status: "match" | "mismatch" | "new" }[] }
  | { type: "report"; title: string; pages: number; sections: string[] };
