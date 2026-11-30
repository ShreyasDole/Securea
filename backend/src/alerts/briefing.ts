// Daily briefing (UI-24) and suggested questions (UI-27) for the signed-in user. Everything is read from stored
// alerts, next-best actions, cash flows and interactions inside the caller's investor scope; no number is generated.
import { q } from "../db/client.js";
import { config } from "../config.js";
import { accessibleInvestors, type Principal } from "../auth/principal.js";
import { inr } from "../format.js";
import { listAlertsFor, type AlertRow } from "./engine.js";
import { addDays } from "./rules.js";

export interface Briefing {
  asOf: string;
  user: string;
  method: string;
  newHighAlerts: AlertRow[];
  openAlertCounts: { HIGH: number; MEDIUM: number; LOW: number };
  topOpportunities: { nbaId: string; investorId: string; actionType: string; productId: string | null; score: number; valueInr: number | null; reason: string | null }[];
  moneyMoving: { investorId: string; date: string; kind: string; amountInr: number; label: string }[];
  overdueFollowUps: { investorId: string; since: string; kind: string; channel: string; summary: string | null }[];
  notes: string[];
}

/** Runs one section and records why it was empty when its source table is not there yet. */
async function section<T>(name: string, notes: string[], fn: () => Promise<T[]>): Promise<T[]> {
  try {
    return await fn();
  } catch (e: any) {
    notes.push(`${name} unavailable: ${String(e?.message ?? e).slice(0, 120)}`);
    return [];
  }
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

export async function buildBriefing(p: Principal, today = config.today): Promise<Briefing> {
  const investors = await accessibleInvestors(p);
  const notes: string[] = [];
  const open = await listAlertsFor(p, { status: "OPEN", limit: 500, investors });
  const openAlertCounts = { HIGH: 0, MEDIUM: 0, LOW: 0 };
  for (const a of open) openAlertCounts[a.severity]++;
  const newHighAlerts = open.filter((a) => a.severity === "HIGH").slice(0, 10);

  const topOpportunities = await section("Opportunities", notes, async () => {
    const rows = await q<any>(
      `SELECT nba_id, investor_id, action_type, product_id, score, value_inr, reasons FROM app.nba_actions
       WHERE investor_id = ANY($1::text[]) AND status = 'ACTIVE' AND control_group = false AND (expires_at IS NULL OR expires_at >= $2::date)
       ORDER BY score DESC LIMIT 5`,
      [investors, today],
    );
    return rows.map((r) => ({
      nbaId: r.nba_id, investorId: r.investor_id, actionType: r.action_type, productId: r.product_id, score: Number(r.score),
      valueInr: r.value_inr == null ? null : Number(r.value_inr), reason: Array.isArray(r.reasons) && r.reasons.length ? String(r.reasons[0]) : null,
    }));
  });

  const moneyMoving = await section("Money moving", notes, async () => {
    const flows = await q<any>(
      `SELECT investor_id, event_date, kind, amount_inr FROM app.cashflow_events
       WHERE investor_id = ANY($1::text[]) AND event_date BETWEEN $2::date AND $3::date
         AND kind IN ('LARGE_CREDIT','LARGE_DEBIT','BONUS','MATURITY_PROCEEDS')
       ORDER BY abs(amount_inr) DESC LIMIT 8`,
      [investors, addDays(today, -7), addDays(today, 7)],
    );
    const maturing = await q<any>(
      `SELECT investor_id, maturity_date, product_id, value_inr FROM app.client_products
       WHERE investor_id = ANY($1::text[]) AND status = 'ACTIVE' AND maturity_date BETWEEN $2::date AND $3::date
       ORDER BY value_inr DESC NULLS LAST LIMIT 8`,
      [investors, today, addDays(today, 7)],
    );
    return [
      ...flows.map((r) => ({ investorId: r.investor_id, date: iso(r.event_date), kind: r.kind, amountInr: Number(r.amount_inr), label: `${r.kind.replace(/_/g, " ").toLowerCase()} of ${inr(Number(r.amount_inr))}` })),
      ...maturing.map((r) => ({ investorId: r.investor_id, date: iso(r.maturity_date), kind: "MATURITY", amountInr: Number(r.value_inr ?? 0), label: `${r.product_id} maturing (${inr(Number(r.value_inr ?? 0))})` })),
    ].slice(0, 10);
  });

  // Inbound complaints and service requests still unresolved after 7 days.
  const overdueFollowUps = await section("Follow-ups", notes, async () => {
    const rows = await q<any>(
      `SELECT investor_id, ts, kind, channel, summary FROM app.interactions
       WHERE investor_id = ANY($1::text[]) AND direction = 'INBOUND' AND kind IN ('COMPLAINT','SERVICE_REQUEST','TRANSFER_REQUEST','STATEMENT_REQUEST')
         AND resolved IS NOT TRUE AND ts < $2::date
       ORDER BY ts ASC LIMIT 8`,
      [investors, addDays(today, -7)],
    );
    return rows.map((r) => ({ investorId: r.investor_id, since: iso(r.ts), kind: r.kind, channel: r.channel, summary: p.pii ? r.summary : null }));
  });

  return {
    asOf: today,
    user: p.name,
    method: "Open alerts from deterministic rules, active next-best actions ranked by score, cash flows and maturities within 7 days, inbound requests unresolved after 7 days.",
    newHighAlerts, openAlertCounts, topOpportunities, moneyMoving, overdueFollowUps, notes,
  };
}

const ACTION_Q: Record<string, (id: string) => string> = {
  SIP_STEP_UP: (id) => `Is ${id} ready for a SIP step-up?`,
  RETENTION_CALL: (id) => `Why is ${id} at risk of leaving?`,
  REINVESTMENT: (id) => `What should ${id} do with maturing money?`,
  PRODUCT_PROPOSAL: (id) => `What product fits ${id} next?`,
  PROTECTION_REVIEW: (id) => `Does ${id} have a protection gap?`,
  TAX_ACTION: (id) => `What tax action makes sense for ${id}?`,
};

/** 3-5 suggested questions from open alerts and next-best actions, with generic fallbacks. */
export async function buildSuggestions(p: Principal): Promise<string[]> {
  const b = await buildBriefing(p);
  const out: string[] = [];
  const push = (s: string) => { if (!out.includes(s) && out.length < 5) out.push(s); };
  if (b.openAlertCounts.HIGH + b.openAlertCounts.MEDIUM > 0) push("Brief me on today's alerts");
  for (const a of b.newHighAlerts.slice(0, 2)) push(`Investigate: ${a.title}`);
  for (const o of b.topOpportunities.slice(0, 2)) push((ACTION_Q[o.actionType] ?? ((id: string) => `What is the next best action for ${id}?`))(o.investorId));
  for (const f of ["What's new today?", "Which clients need attention this week?", "Show my top opportunities"]) if (out.length < 3) push(f);
  return out;
}
