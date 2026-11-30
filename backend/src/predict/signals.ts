// DF-08: opportunity signals. Deterministic detectors (Shreyas's modules) write through upsertSignal; the dedupe key
// makes re-running a detector idempotent (the latest evidence wins, detected_at is kept).
import { q } from "../db/client.js";
import { accessibleInvestors, type Principal } from "../auth/principal.js";
import type { SignalInput, SignalType } from "./types.js";

const TYPES: SignalType[] = ["MATURITY", "REINVESTMENT", "IDLE_CASH", "TAX_LOSS_HARVEST", "LTCG_HARVEST", "TAX_SAVING_HEADROOM", "PROTECTION_GAP", "NOMINATION_GAP", "PMS_ELIGIBLE", "AIF_ELIGIBLE", "LIFE_EVENT", "SIP_TENURE_END", "MANDATE_EXPIRY", "RISK_PROFILE_DUE", "CONCENTRATION"];

const bad = (m: string) => Object.assign(new Error(m), { statusCode: 400 });

export interface SignalRow {
  id: number; investorId: string; signalType: SignalType; productId: string | null; amountInr: number | null; dueDate: string | null;
  evidence: Record<string, unknown>; source: string; detectedAt: string; expiresAt: string | null; dedupeKey: string;
}

export async function upsertSignal(s: SignalInput): Promise<{ id: number; inserted: boolean }> {
  if (!s?.investorId || !s.dedupeKey || !s.source) throw bad("investorId, dedupeKey and source are required");
  if (!TYPES.includes(s.signalType)) throw bad(`Unknown signal type ${s.signalType}`);
  const [r] = await q<{ id: number; inserted: boolean }>(
    `INSERT INTO app.opportunity_signals (investor_id, signal_type, product_id, amount_inr, due_date, evidence, source, expires_at, dedupe_key)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9)
     ON CONFLICT (dedupe_key) DO UPDATE SET product_id = EXCLUDED.product_id, amount_inr = EXCLUDED.amount_inr, due_date = EXCLUDED.due_date,
       evidence = EXCLUDED.evidence, source = EXCLUDED.source, expires_at = EXCLUDED.expires_at
     RETURNING id, (xmax = 0) AS inserted`,
    [s.investorId, s.signalType, s.productId ?? null, s.amountInr ?? null, s.dueDate ?? null, JSON.stringify(s.evidence ?? {}), s.source, s.expiresAt ?? null, s.dedupeKey],
  );
  return r;
}

/** Live (unexpired) signals the principal may see, optionally for one investor. */
export async function listSignals(p: Principal, opts: { investorId?: string } = {}): Promise<SignalRow[]> {
  let ids = await accessibleInvestors(p);
  if (opts.investorId) ids = ids.filter((i) => i === opts.investorId);
  if (!ids.length) return [];
  const rows = await q<any>(
    `SELECT id, investor_id, signal_type, product_id, amount_inr, due_date, evidence, source, detected_at, expires_at, dedupe_key
       FROM app.opportunity_signals WHERE investor_id = ANY($1::text[]) AND (expires_at IS NULL OR expires_at > now())
      ORDER BY due_date NULLS LAST, detected_at DESC`,
    [ids],
  );
  return rows.map((r) => ({ id: r.id, investorId: r.investor_id, signalType: r.signal_type, productId: r.product_id, amountInr: r.amount_inr, dueDate: r.due_date, evidence: r.evidence, source: r.source, detectedAt: new Date(r.detected_at).toISOString(), expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null, dedupeKey: r.dedupe_key }));
}
