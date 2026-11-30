// Next-best-action engine (NB-01..NB-14, MS-02, GV-22, GV-25, NF-01, NF-02).
// Deterministic: the same snapshot (as-of date, predictions, data) and model versions give the same scores.
import { q } from "../db/client.js";
import { config } from "../config.js";
import { accessibleInvestors, AccessDenied, type Principal } from "../auth/principal.js";
import { safeAudit } from "../audit/index.js";
import type { NBA } from "./types.js";
import { buildCandidates, loadCatalog, loadInvestor, refreshCandidate } from "./nba/candidates.js";
import { evaluateGates, type Candidate } from "./nba/gates.js";
import { inControlGroup, nbaScore, upliftFactor } from "./nba/score.js";

const TTL_DAYS = 14;
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);

export interface Scored { c: Candidate; score: number; uplift: number; gates: ReturnType<typeof evaluateGates> }

/** Scores and gates candidates for one investor; returns winners (passed all gates) and the rejected rest. Pure apart from loading. */
export async function computeInvestor(investorId: string, asOf: string = config.today) {
  const L = await loadInvestor(investorId, asOf, await loadCatalog());
  // GV-22: profiling opt-out removes the client from the engine entirely.
  if (L.ctx.policy && !L.ctx.policy.consentProfiling) return { optedOut: true, winners: [] as Scored[], rejected: [] as Scored[], ctx: L.ctx };
  const upl = L.preds.get("UPLIFT_CONTACT")?.[0];
  const fat = L.preds.get("CONTACT_FATIGUE")?.[0];
  const uplift = upliftFactor(upl?.value);
  const fatigue = Number(fat?.value ?? 0);
  const all: Scored[] = [];
  for (const c0 of buildCandidates(L)) {
    let c = c0;
    let g = evaluateGates(L.ctx, c);
    if (!g.passed && g.convertTo) { // expired profile / KYC: the action becomes a refresh task
      const r = refreshCandidate(L.ctx, `blocked ${c.actionType}`);
      r.reasons.push(`Would unlock: ${c.reasons[0]}`);
      c = r; g = evaluateGates(L.ctx, c);
    }
    all.push({ c, gates: g, uplift, score: nbaScore(c.propensity, c.valueInr, uplift, c.confidence, fatigue) });
  }
  const key = (s: Scored) => `${s.c.actionType}|${s.c.subjectId ?? ""}|${s.c.productId ?? ""}`;
  const seen = new Set<string>();
  const sorted = all.sort((a, b) => b.score - a.score || key(a).localeCompare(key(b))).filter((s) => (seen.has(key(s)) ? false : (seen.add(key(s)), true)));
  return { optedOut: false, winners: sorted.filter((s) => s.gates.passed), rejected: sorted.filter((s) => !s.gates.passed), ctx: L.ctx };
}

/** NB-13: recompute and persist one investor's NBAs. Respects snoozed/dismissed/acted rows (same dedupe key is not reactivated). */
export async function refreshInvestor(investorId: string, asOf: string = config.today): Promise<number> {
  const r = await computeInvestor(investorId, asOf);
  const control = inControlGroup(investorId);
  if (r.optedOut) {
    await q("UPDATE app.nba_actions SET status = 'EXPIRED' WHERE investor_id = $1 AND status IN ('ACTIVE','SNOOZED')", [investorId]);
    return 0;
  }
  const keep: string[] = [];
  for (const w of r.winners) {
    const c = w.c;
    const dedupe = `${investorId}|${c.actionType}|${c.subjectId ?? ""}|${c.productId ?? ""}`;
    keep.push(dedupe);
    const alternatives = [...r.rejected.map((x) => ({ actionType: x.c.actionType, productId: x.c.productId, reason: `Blocked by ${x.gates.gates.filter((g) => !g.passed).map((g) => `${g.name}: ${g.detail}`).join(" ")}` })),
      ...r.winners.filter((x) => x !== w && x.score < w.score).map((x) => ({ actionType: x.c.actionType, productId: x.c.productId, reason: `Lower expected value (${x.score.toFixed(0)} vs ${w.score.toFixed(0)}).` }))].slice(0, 2);
    const proposal = { decisionType: c.decisionType, payload: { ...c.payload, actionType: c.actionType, gates: w.gates.gates, reasons: c.reasons, modelVersions: c.modelVersions, score: w.score } };
    await q(
      `INSERT INTO app.nba_actions (investor_id, action_type, product_id, subject_id, score, propensity, value_inr, uplift, confidence, reasons, gates, proposal, alternatives, model_version, control_group, dedupe_key, as_of, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       ON CONFLICT (dedupe_key) DO UPDATE SET score = EXCLUDED.score, propensity = EXCLUDED.propensity, value_inr = EXCLUDED.value_inr, uplift = EXCLUDED.uplift,
         confidence = EXCLUDED.confidence, reasons = EXCLUDED.reasons, gates = EXCLUDED.gates, proposal = EXCLUDED.proposal, alternatives = EXCLUDED.alternatives,
         model_version = EXCLUDED.model_version, control_group = EXCLUDED.control_group, as_of = EXCLUDED.as_of, expires_at = EXCLUDED.expires_at,
         status = CASE WHEN app.nba_actions.status IN ('DISMISSED','ACTED') THEN app.nba_actions.status
                       WHEN app.nba_actions.status = 'SNOOZED' AND app.nba_actions.snooze_until > EXCLUDED.as_of THEN 'SNOOZED' ELSE 'ACTIVE' END`,
      [investorId, c.actionType, c.productId ?? null, c.subjectId ?? null, w.score, c.propensity, c.valueInr, w.uplift, c.confidence, JSON.stringify(c.reasons), JSON.stringify(w.gates.gates),
        JSON.stringify(proposal), JSON.stringify(alternatives), c.modelVersions.join(",") || "rules", control, dedupe, asOf, addDays(asOf, TTL_DAYS)],
    );
  }
  // Anything this investor no longer qualifies for, or past expiry, expires.
  await q(`UPDATE app.nba_actions SET status = 'EXPIRED' WHERE investor_id = $1 AND status IN ('ACTIVE','SNOOZED') AND (NOT (dedupe_key = ANY($2::text[])) OR expires_at < $3)`, [investorId, keep, asOf]);
  return r.winners.length;
}

/** Daily batch over every investor that has any behaviour, prediction or signal data. */
export async function refreshAll(asOf: string = config.today, actor: Principal | null = null) {
  const t0 = Date.now();
  const ids = (await q<{ id: string }>(
    `SELECT investor_id AS id FROM app.predictions UNION SELECT investor_id FROM app.sip_registry UNION SELECT investor_id FROM app.client_products
     UNION SELECT investor_id FROM app.opportunity_signals ORDER BY 1`)).map((r) => r.id);
  let actions = 0;
  for (const id of ids) actions += await refreshInvestor(id, asOf);
  const ms = Date.now() - t0;
  await safeAudit(actor, { action: "NBA:REFRESH_ALL", entityType: "NBA_BATCH", entityId: asOf, outcome: "ALLOWED", reason: `${ids.length} investors, ${actions} actions, ${ms} ms` });
  return { investors: ids.length, actions, ms, asOf };
}

export function rowToNba(r: any): NBA {
  return {
    nbaId: r.nba_id, investorId: r.investor_id, actionType: r.action_type, productId: r.product_id ?? undefined, subjectId: r.subject_id ?? undefined,
    score: r.score, propensity: r.propensity, valueInr: r.value_inr, uplift: r.uplift, confidence: r.confidence, reasons: r.reasons, gates: r.gates,
    proposal: r.proposal, alternatives: r.alternatives, modelVersion: r.model_version, controlGroup: r.control_group, status: r.status, asOf: r.as_of, expiresAt: r.expires_at,
  };
}

const ROLE_DENY = new Set(["CLIENT"]);

/** Interface for Shreyas and the desk: ranked active NBAs within the caller's scope. Control-group rows are excluded from contact lists. */
export async function nextBestActions(p: Principal, opts: { investorId?: string; limit?: number; actionType?: string; includeControl?: boolean } = {}): Promise<NBA[]> {
  if (ROLE_DENY.has(p.role)) throw new AccessDenied(`${p.roleName} cannot see next-best actions.`);
  const scope = await accessibleInvestors(p);
  if (opts.investorId && !scope.includes(opts.investorId)) throw new AccessDenied(`${p.name} (${p.roleName}) is not authorised to access investor ${opts.investorId}.`);
  const ids = opts.investorId ? [opts.investorId] : scope;
  const limit = Math.max(1, Math.min(500, opts.limit ?? 50));
  const rows = await q<any>(
    `SELECT * FROM app.nba_actions WHERE investor_id = ANY($1::text[]) AND (status = 'ACTIVE' OR (status = 'SNOOZED' AND snooze_until <= $2))
       AND (expires_at IS NULL OR expires_at >= $2) AND ($3::text IS NULL OR action_type = $3) AND ($4 OR NOT control_group)
     ORDER BY score DESC, nba_id LIMIT $5`,
    [ids, config.today, opts.actionType ?? null, !!opts.includeControl, limit],
  );
  await safeAudit(p, { action: "NBA:LIST", entityType: "INVESTOR", entityId: opts.investorId ?? "*", outcome: "ALLOWED", reason: `${rows.length} actions` });
  return rows.map(rowToNba).map((n) => (p.pii ? n : { ...n, proposal: { ...n.proposal, payload: { ...n.proposal.payload, investorName: "•••• (restricted)" } } }));
}

/** NB-14: why this, why now, why not the alternatives. Deterministic text from stored fields (the LLM may paraphrase it). */
export function explainNba(n: NBA) {
  return {
    nbaId: n.nbaId,
    whyThis: n.reasons,
    whyNow: `Computed as of ${n.asOf}; valid until ${n.expiresAt ?? "next refresh"}.`,
    score: { value: n.score, formula: "propensity x value_inr x uplift_factor x confidence - fatigue penalty (expected INR value)", propensity: n.propensity, valueInr: n.valueInr, uplift: n.uplift, confidence: n.confidence },
    gates: n.gates,
    whyNotAlternatives: n.alternatives ?? [],
    modelVersion: n.modelVersion,
    controlGroup: n.controlGroup ? "This client is in the 5% global control group: scored for measurement, never contacted from NBA." : null,
  };
}
