// Explicit, deterministic alert rules (UI-25). Each rule reads app.* tables and returns candidate alerts with a stable
// dedupe key, so running the engine twice never duplicates an alert. Thresholds are constants here, not model output.
import { q } from "../db/client.js";
import { config } from "../config.js";
import { inr } from "../format.js";

export interface AlertCandidate {
  rule: string;
  severity: "HIGH" | "MEDIUM" | "LOW";
  investorId: string | null;
  accountId: string | null;
  title: string;
  detail: string;
  evidence: Record<string, unknown>;
  dedupeKey: string;
}

export const THRESHOLDS = {
  bandJumpTargets: ["ATTRITION_90D", "SIP_STOP_90D", "SIP_BOUNCE_NEXT"],
  bounceWithinDays: 3,
  bounceMinProbability: 0.5,
  maturityWithinDays: 7,
  moneyAtRiskInr: 2_500_000, // 25 lakh
  expiryWithinDays: 30,
};

const DAY = 86_400_000;
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => isoDate(new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY));
const toIso = (v: unknown) => (v instanceof Date ? isoDate(v) : String(v).slice(0, 10));

/** Next debit date on or after `today` for a monthly debit day. */
export function nextDebitDate(today: string, debitDay: number): string {
  const t = new Date(`${today}T00:00:00Z`);
  let d = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), debitDay));
  if (d < t) d = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, debitDay));
  return isoDate(d);
}

const LABEL: Record<string, string> = { ATTRITION_90D: "attrition risk (90 days)", SIP_STOP_90D: "SIP stop risk (90 days)", SIP_BOUNCE_NEXT: "next SIP debit bounce risk" };

/** Prediction band moved to HIGH between the previous and the latest as-of for the same subject. */
async function bandJumps(): Promise<AlertCandidate[]> {
  const rows = await q<any>(
    `WITH ranked AS (
       SELECT investor_id, target, subject_type, subject_id, as_of, band, probability, model_id, version,
              row_number() OVER (PARTITION BY target, subject_type, subject_id ORDER BY as_of DESC, version DESC) AS rn
       FROM app.predictions WHERE target = ANY($1::text[]) AND control_group = false)
     SELECT l.*, p.band AS prev_band, p.as_of AS prev_as_of, p.probability AS prev_probability
     FROM ranked l JOIN ranked p ON p.target = l.target AND p.subject_type = l.subject_type AND p.subject_id = l.subject_id AND p.rn = 2
     WHERE l.rn = 1 AND l.band = 'HIGH' AND COALESCE(p.band, '') <> 'HIGH'`,
    [THRESHOLDS.bandJumpTargets],
  );
  return rows.map((r) => ({
    rule: "PREDICTION_BAND_HIGH",
    severity: "HIGH",
    investorId: r.investor_id,
    accountId: null,
    title: `${r.investor_id}: ${LABEL[r.target] ?? r.target} rose to HIGH`,
    detail: `${r.subject_type} ${r.subject_id}: ${r.prev_band ?? "no band"} on ${toIso(r.prev_as_of)} to HIGH (${Math.round(Number(r.probability) * 100)}%) on ${toIso(r.as_of)}. Model ${r.model_id} v${r.version}.`,
    evidence: { target: r.target, subjectType: r.subject_type, subjectId: r.subject_id, asOf: toIso(r.as_of), probability: Number(r.probability), previousBand: r.prev_band, previousAsOf: toIso(r.prev_as_of), previousProbability: r.prev_probability == null ? null : Number(r.prev_probability), model: `${r.model_id} v${r.version}` },
    dedupeKey: `PREDICTION_BAND_HIGH:${r.target}:${r.subject_type}:${r.subject_id}:${toIso(r.as_of)}`,
  }));
}

/** Active SIP whose next debit is within 3 days and whose latest bounce prediction is at or above 50%. */
async function predictedBounces(today: string): Promise<AlertCandidate[]> {
  const rows = await q<any>(
    `SELECT s.sip_id, s.investor_id, s.scheme_name, s.amount_inr, s.debit_day, p.probability, p.as_of, p.model_id, p.version
     FROM app.sip_registry s
     JOIN LATERAL (SELECT * FROM app.predictions x WHERE x.target = 'SIP_BOUNCE_NEXT' AND x.subject_type = 'SIP' AND x.subject_id = s.sip_id
                   ORDER BY x.as_of DESC, x.version DESC LIMIT 1) p ON true
     WHERE s.status = 'ACTIVE' AND p.probability >= $1`,
    [THRESHOLDS.bounceMinProbability],
  );
  const out: AlertCandidate[] = [];
  for (const r of rows) {
    const due = nextDebitDate(today, Number(r.debit_day));
    if (due > addDays(today, THRESHOLDS.bounceWithinDays)) continue;
    out.push({
      rule: "PREDICTED_BOUNCE",
      severity: "HIGH",
      investorId: r.investor_id,
      accountId: null,
      title: `${r.investor_id}: SIP debit on ${due} likely to bounce`,
      detail: `${r.scheme_name} SIP of ${inr(Number(r.amount_inr))} due ${due}; predicted bounce probability ${Math.round(Number(r.probability) * 100)}% (model ${r.model_id} v${r.version}, as of ${toIso(r.as_of)}).`,
      evidence: { sipId: r.sip_id, dueDate: due, amountInr: Number(r.amount_inr), probability: Number(r.probability) },
      dedupeKey: `PREDICTED_BOUNCE:${r.sip_id}:${due}`,
    });
  }
  return out;
}

async function maturities(today: string): Promise<AlertCandidate[]> {
  const rows = await q<any>(
    `SELECT c.investor_id, c.product_id, c.folio_or_policy_no, c.value_inr, c.maturity_date, pc.name
     FROM app.client_products c LEFT JOIN app.product_catalog pc ON pc.product_id = c.product_id
     WHERE c.status = 'ACTIVE' AND c.maturity_date BETWEEN $1::date AND $2::date`,
    [today, addDays(today, THRESHOLDS.maturityWithinDays)],
  );
  return rows.map((r) => ({
    rule: "MATURITY_7D",
    severity: "MEDIUM",
    investorId: r.investor_id,
    accountId: null,
    title: `${r.investor_id}: ${r.name ?? r.product_id} matures on ${toIso(r.maturity_date)}`,
    detail: `${r.value_inr != null ? inr(Number(r.value_inr)) : "Value unknown"} matures within ${THRESHOLDS.maturityWithinDays} days; plan the reinvestment conversation.`,
    evidence: { productId: r.product_id, folio: r.folio_or_policy_no, valueInr: r.value_inr == null ? null : Number(r.value_inr), maturityDate: toIso(r.maturity_date) },
    dedupeKey: `MATURITY_7D:${r.investor_id}:${r.product_id}:${r.folio_or_policy_no ?? ""}:${toIso(r.maturity_date)}`,
  }));
}

async function moneyAtRisk(): Promise<AlertCandidate[]> {
  const rows = await q<any>(
    `SELECT DISTINCT ON (subject_id) investor_id, subject_id, value, probability, as_of, model_id, version
     FROM app.predictions WHERE target = 'MONEY_AT_RISK' AND control_group = false ORDER BY subject_id, as_of DESC, version DESC`,
  );
  return rows
    .filter((r) => Number(r.value) >= THRESHOLDS.moneyAtRiskInr)
    .map((r) => ({
      rule: "MONEY_AT_RISK",
      severity: "HIGH",
      investorId: r.investor_id,
      accountId: null,
      title: `${r.investor_id}: ${inr(Number(r.value))} at risk`,
      detail: `Expected money at risk (P(attrition) x AUM) is ${inr(Number(r.value))}, above the ${inr(THRESHOLDS.moneyAtRiskInr)} threshold, as of ${toIso(r.as_of)} (model ${r.model_id} v${r.version}).`,
      evidence: { valueInr: Number(r.value), asOf: toIso(r.as_of), thresholdInr: THRESHOLDS.moneyAtRiskInr },
      dedupeKey: `MONEY_AT_RISK:${r.subject_id}:${toIso(r.as_of)}`,
    }));
}

/** Model drift from the ML engine when it exists; skipped otherwise (the module is built by another workstream). */
async function modelDrift(): Promise<AlertCandidate[]> {
  let mod: any;
  try {
    mod = await import(/* @vite-ignore */ ["..", "predict", "ml", "drift.js"].join("/"));
  } catch {
    return [];
  }
  const fn = mod.driftReport ?? mod.checkDrift ?? mod.drift;
  if (typeof fn !== "function" || fn.length > 0) return []; // driftReport needs score matrices; run through the trainer, not here
  const res = await fn();
  const list: any[] = Array.isArray(res) ? res : Array.isArray(res?.models) ? res.models : [];
  return list
    .filter((m) => m && (m.drifted === true || m.status === "DRIFT" || Number(m.psi) >= 0.25))
    .map((m) => ({
      rule: "MODEL_DRIFT",
      severity: "MEDIUM",
      investorId: null,
      accountId: null,
      title: `Model ${m.modelId ?? m.model_id ?? "unknown"} shows drift`,
      detail: `Population stability index ${m.psi != null ? Number(m.psi).toFixed(2) : "n/a"}; review before relying on its scores.`,
      evidence: m,
      dedupeKey: `MODEL_DRIFT:${m.modelId ?? m.model_id ?? "unknown"}:${m.version ?? ""}:${config.today}`,
    }));
}

/** Risk profile validity ending within 30 days (or already lapsed). */
async function riskProfileExpiry(today: string): Promise<AlertCandidate[]> {
  const rows = await q<any>(
    `SELECT DISTINCT ON (investor_id) investor_id, valid_until FROM investor_risk_profile
     WHERE valid_until IS NOT NULL ORDER BY investor_id, valid_until DESC`,
  );
  const horizon = addDays(today, THRESHOLDS.expiryWithinDays);
  return rows
    .filter((r) => toIso(r.valid_until) <= horizon)
    .map((r) => {
      const until = toIso(r.valid_until);
      const lapsed = until < today;
      return {
        rule: "RISK_PROFILE_EXPIRY",
        severity: lapsed ? "HIGH" : "MEDIUM",
        investorId: r.investor_id,
        accountId: null,
        title: `${r.investor_id}: risk profile ${lapsed ? "expired" : "expires"} on ${until}`,
        detail: `Suitability checks need a current risk profile; refresh it ${lapsed ? "before any new proposal" : "within the next 30 days"}.`,
        evidence: { validUntil: until },
        dedupeKey: `RISK_PROFILE_EXPIRY:${r.investor_id}:${until}`,
      } satisfies AlertCandidate;
    });
}

async function kycPending(): Promise<AlertCandidate[]> {
  const rows = await q<any>(`SELECT investor_id, kyc_status FROM investor_master WHERE kyc_status IS NOT NULL AND upper(kyc_status) NOT IN ('VERIFIED','ACTIVE','COMPLETE','COMPLETED','VALID')`);
  return rows.map((r) => ({
    rule: "KYC_EXPIRY",
    severity: "MEDIUM",
    investorId: r.investor_id,
    accountId: null,
    title: `${r.investor_id}: KYC status ${r.kyc_status}`,
    detail: "KYC is not verified; no new product can be proposed until it is renewed.",
    evidence: { kycStatus: r.kyc_status },
    dedupeKey: `KYC_EXPIRY:${r.investor_id}:${r.kyc_status}`,
  }));
}

async function openComplaints(): Promise<AlertCandidate[]> {
  const rows = await q<any>(
    `SELECT investor_id, count(*)::int AS n, min(ts) AS oldest, max(id) AS last_id FROM app.interactions
     WHERE kind = 'COMPLAINT' AND resolved IS NOT TRUE GROUP BY investor_id`,
  );
  return rows.map((r) => ({
    rule: "OPEN_COMPLAINT",
    severity: "HIGH",
    investorId: r.investor_id,
    accountId: null,
    title: `${r.investor_id}: ${r.n} open complaint${r.n > 1 ? "s" : ""}`,
    detail: `Oldest open since ${toIso(r.oldest)}. Resolve before any sales conversation.`,
    evidence: { open: r.n, oldest: toIso(r.oldest) },
    dedupeKey: `OPEN_COMPLAINT:${r.investor_id}:${r.last_id}`,
  }));
}

export const RULES: { name: string; run: (today: string) => Promise<AlertCandidate[]> }[] = [
  { name: "PREDICTION_BAND_HIGH", run: () => bandJumps() },
  { name: "PREDICTED_BOUNCE", run: predictedBounces },
  { name: "MATURITY_7D", run: maturities },
  { name: "MONEY_AT_RISK", run: () => moneyAtRisk() },
  { name: "MODEL_DRIFT", run: () => modelDrift() },
  { name: "RISK_PROFILE_EXPIRY", run: riskProfileExpiry },
  { name: "KYC_EXPIRY", run: () => kycPending() },
  { name: "OPEN_COMPLAINT", run: () => openComplaints() },
];
