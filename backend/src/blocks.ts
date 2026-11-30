// UI blocks the frontend renders. They come from tool results, never from model text,
// so every chart and table is backed by a calculation.
export type Block =
  | { type: "facts"; title?: string; items: { label: string; value: string; tone?: "up" | "down" | "flat" | "warn" }[] }
  | { type: "allocation"; title: string; data: { name: string; value: number; weight: number }[]; note: string }
  | { type: "performance"; title: string; data: { month: string; portfolio: number; benchmark: number | null }[]; benchmark: string | null; method: string }
  | { type: "holdings"; title: string; /** Query string for /api/export that returns this table in full. */ export?: string; rows: { name: string; cls: string; value: string; weight: number; pnl: number }[] }
  | { type: "concentration"; title: string; rows: { name: string; weight: number; limit: number }[]; note: string }
  | { type: "mandate"; title: string; export?: string; rules: { account: string; rule: string; limit: string; actual: string; status: "PASS" | "NEAR" | "BREACH"; severity: string; detail: string }[] }
  | { type: "findings"; title: string; items: { category: string; key: string; severity: "high" | "medium" | "low"; summary: string }[] }
  | { type: "investor"; name: string; code: string; kind: string; kyc: string; risk: string; riskNote?: string; rm: string; netWorth: string; goals: string[]; flags: string[] }
  | { type: "proposal"; title: string; status: string; changes: { label: string; from: string; to: string }[]; checks: { label: string; ok: boolean }[]; note?: string }
  | { type: "prices"; title: string; symbol: string; adjusted: boolean; data: { date: string; price: number; raw: number }[]; note: string }
  | { type: "news"; title: string; items: { date: string; kind: string; headline: string; symbol?: string; sentiment?: number | null }[]; note: string }
  | { type: "table"; title: string; columns: string[]; rows: (string | number | null)[][]; note?: string }
  | {
      type: "document";
      /** The fields the existing card renders: file, type, period, who it matched, and one row per difference. */
      file: string;
      docType: string;
      period: string;
      matched: string;
      fields: { label: string; value: string; status: "match" | "mismatch" | "new" }[];
      /** Present on real documents (it is how the UI tells them from the old mock). */
      documentId: string;
      status: string;
      asOf: string | null;
      /** Lines that differ from the Twin, with the document's value and the Twin's. */
      differences: { label: string; field: string; extracted: string | number | null; twin: string | number | null; status: string; note?: string }[];
      matchedLines: number;
      summary: { lines: number; quantityDiffs: number; priceDiffs: number; unknownEntities: number; missingInTwin: number; missingInDoc: number; mismatch: number; newItems: number };
      notes: string[];
      warnings: string[];
    }
  | { type: "report"; reportId: string; title: string; reportType: string; scope: string; asOf: string | null; pages: number; sections: { title: string; summary: string }[]; downloads: { pdf: string; xlsx: string }; sources: string[] }
  | { type: "prediction"; title: string; investor?: string; items: { target: string; label: string; probability: number | null; value?: string | null; band: "HIGH" | "MEDIUM" | "LOW" | null; reasons: string[]; action?: string }[]; asOf: string | null; modelVersion: string; method: string }
  | { type: "draft"; title: string; to: string; subject: string; body: string; status: string; note: string }
  | { type: "actions"; actions: QuickAction[] };

export interface QuickAction {
  id: string;
  type: string;
  label: string;
  allowed: boolean;
  requiresApproval: boolean;
  approverRoles?: string[];
  inMvp: boolean;
  note?: string;
  args?: Record<string, unknown>;
}

export interface Source {
  label: string;
  detail: string;
}
