// Trained SIP models ML-01..ML-05 on the shared ML engine (predict/ml trainAndScore). Rules in sip.ts stay as the fallback
// (engine uses them when fewer than 15 positive outcomes exist). Every feature is computed from data dated <= asOf
// (loadSipFeatures is point-in-time); labels come only from the window after asOf. No protected attributes.
import { q } from "../../db/client.js";
import { config } from "../../config.js";
import type { PanelRow, TargetSpec } from "../ml/index.js";
import { addDays } from "../ml/index.js";
import type { Driver } from "../types.js";
import {
  affordableStepUp, loadSipFeatures, recommendedDebitDay, scoreBounce, scoreNextInstalment, scoreRenewal, scoreStepUp, scoreStop90d,
  type SipFeatures,
} from "./sip.js";

export const SIP_FEATURE_NAMES = [
  "streak", "bounces12m", "skips12m", "salaryToDebitGap", "debitBeforeSalary", "noSalarySeen", "bonus90d", "negInteractions90d",
  "surplusRatio", "stepUpRoom", "instalmentsSeen", "tenureMonthsLeft",
  "late12m", "recentBounces3", "sipToSalary",
];

const LABELS: Record<string, (v: number) => string> = {
  streak: (v) => `${v} instalment(s) paid in a row`,
  bounces12m: (v) => `${v} bounce(s) in the last 12 months`,
  skips12m: (v) => `${v} skipped instalment(s) in the last 12 months`,
  salaryToDebitGap: (v) => (v >= 0 ? `Salary arrives ${v} day(s) before the debit` : `Debit falls ${-v} day(s) before salary`),
  debitBeforeSalary: (v) => (v ? "Debit date falls before the salary credit" : "Debit date falls after the salary credit"),
  noSalarySeen: (v) => (v ? "No salary credit seen in the last 4 months" : "Regular salary credit seen"),
  bonus90d: (v) => (v ? "Bonus received in the last 90 days" : "No bonus in the last 90 days"),
  negInteractions90d: (v) => `${v} complaint/negative interaction(s) in the last 90 days`,
  surplusRatio: (v) => `Monthly EMIs and SIPs take ${Math.round(v * 100)}% of salary`,
  stepUpRoom: (v) => (v > 0 ? `Cash flow leaves room for a ${Math.round(v * 100)}% step-up` : "No spare cash flow for a step-up"),
  instalmentsSeen: (v) => `${v} instalment(s) of history`,
  late12m: (v) => `${v} instalment(s) paid late in the last 12 months`,
  recentBounces3: (v) => `${v} bounce(s) among the last 3 instalments`,
  sipToSalary: (v) => `This SIP is ${(v * 100).toFixed(1)}% of monthly salary`,
  tenureMonthsLeft: (v) => (v > 0 ? `About ${Math.round(v)} month(s) of tenure left` : "No fixed tenure end"),
};
const featureLabels = (name: string, value: number) => (LABELS[name] ? LABELS[name](value) : name);

const raw = (f: SipFeatures): Record<string, number | string | null> => ({
  amountInr: f.amountInr, debitDay: f.debitDay, streak: f.streak, instalmentsSeen: f.instalmentsSeen, bounces12m: f.bounces12m, skips12m: f.skips12m, late12m: f.late12m ?? 0, recentBounces3: f.recentBounces3 ?? 0,
  salaryDay: f.salaryDay, salaryToDebitGap: f.salaryToDebitGap, monthlySalaryInr: f.monthlySalaryInr, monthlyEmiInr: f.monthlyEmiInr,
  existingSipsInr: f.existingSipsInr, bonus90d: f.bonus90d, negInteractions90d: f.negInteractions90d, daysToTenureEnd: f.daysToTenureEnd,
});
const n = (v: unknown) => (v == null ? null : Number(v));
/** Rebuild the SipFeatures the rule scorers need from a panel row's raw values. */
function fromRaw(r: PanelRow): SipFeatures {
  const x = r.raw;
  return {
    sipId: r.subjectId, investorId: r.investorId, schemeName: "", amountInr: Number(x.amountInr), debitDay: Number(x.debitDay), status: "ACTIVE", endDate: null,
    streak: Number(x.streak), instalmentsSeen: Number(x.instalmentsSeen), bounces12m: Number(x.bounces12m), skips12m: Number(x.skips12m), late12m: Number(x.late12m ?? 0), recentBounces3: Number(x.recentBounces3 ?? 0),
    salaryDay: n(x.salaryDay), salaryToDebitGap: n(x.salaryToDebitGap), monthlySalaryInr: Number(x.monthlySalaryInr), monthlyEmiInr: Number(x.monthlyEmiInr),
    existingSipsInr: Number(x.existingSipsInr), bonus90d: Number(x.bonus90d), negInteractions90d: Number(x.negInteractions90d),
    daysToTenureEnd: n(x.daysToTenureEnd), last12: [],
  };
}
function vector(f: SipFeatures): number[] {
  const surplus = f.monthlySalaryInr ? Math.min(3, (f.monthlyEmiInr + f.existingSipsInr) / f.monthlySalaryInr) : 0;
  const gap = f.salaryToDebitGap ?? 0;
  return [
    Math.min(f.streak, 24), f.bounces12m, f.skips12m, gap, f.salaryToDebitGap != null && f.salaryToDebitGap < 0 ? 1 : 0, f.salaryToDebitGap == null ? 1 : 0,
    f.bonus90d, f.negInteractions90d, surplus, f.amountInr ? affordableStepUp(f) / f.amountInr : 0, Math.min(f.instalmentsSeen, 36),
    f.daysToTenureEnd != null && f.daysToTenureEnd > 0 ? Math.min(f.daysToTenureEnd, 720) / 30 : 0,
    Math.min(f.late12m ?? 0, 12), f.recentBounces3 ?? 0, f.monthlySalaryInr ? Math.min(1, f.amountInr / f.monthlySalaryInr) : 0,
  ];
}
const toRow = (f: SipFeatures, asOf: string, y?: 0 | 1): PanelRow => ({ investorId: f.investorId, subjectId: f.sipId, asOf, x: vector(f), y, raw: raw(f) });

interface Future {
  inst: { due: string; status: string; amount: number }[];
  stoppedOn: string | null;
  endDate: string | null;
  investorId: string;
  productId: string;
}
/** Everything about SIPs AFTER asOf, used only for labels (never for features). */
async function loadFuture(ids: string[], asOf: string, horizon: number): Promise<Map<string, Future>> {
  const out = new Map<string, Future>();
  if (!ids.length) return out;
  const reg = await q<any>(`SELECT sip_id, investor_id, product_id, stopped_on, end_date FROM app.sip_registry WHERE sip_id = ANY($1::text[])`, [ids]);
  for (const r of reg) out.set(r.sip_id, { inst: [], stoppedOn: r.stopped_on ?? null, endDate: r.end_date ?? null, investorId: r.investor_id, productId: r.product_id });
  const rows = await q<any>(
    `SELECT sip_id, due_date, status, amount_inr FROM app.sip_instalments WHERE sip_id = ANY($1::text[]) AND due_date > $2 AND due_date <= $3 ORDER BY sip_id, due_date`,
    [ids, asOf, addDays(asOf, horizon)],
  );
  for (const r of rows) out.get(r.sip_id)?.inst.push({ due: r.due_date, status: r.status, amount: Number(r.amount_inr) });
  return out;
}

type Labeler = (f: SipFeatures, fu: Future, asOf: string) => 0 | 1 | undefined;
const resolved = (s: string) => s === "PAID" || s === "BOUNCED" || s === "SKIPPED";

const labelNext: Labeler = (_f, fu, asOf) => {
  const nx = fu.inst.find((i) => i.due <= addDays(asOf, 35));
  return nx && resolved(nx.status) ? (nx.status === "PAID" ? 1 : 0) : undefined;
};
const labelStop: Labeler = (_f, fu, asOf) => {
  if (fu.stoppedOn && fu.stoppedOn > asOf && fu.stoppedOn <= addDays(asOf, 90)) return 1;
  const w = fu.inst.filter((i) => i.due <= addDays(asOf, 90));
  for (let i = 1; i < w.length; i++) if (w[i].status === "BOUNCED" && w[i - 1].status === "BOUNCED") return 1;
  return 0;
};
const labelBounce: Labeler = (_f, fu, asOf) => {
  const nx = fu.inst.find((i) => i.due <= addDays(asOf, 35));
  return nx && resolved(nx.status) ? (nx.status === "BOUNCED" ? 1 : 0) : undefined;
};
const labelStepUp: Labeler = (f, fu, asOf) => {
  const w = fu.inst.filter((i) => i.due <= addDays(asOf, 180));
  if (!w.length) return undefined;
  return w.some((i) => i.amount > f.amountInr * 1.0001) ? 1 : 0;
};
/** Renewed = instalments continue past the tenure end, or the investor starts a new SIP in the same product around it. */
async function labelRenewals(fs: SipFeatures[], asOf: string): Promise<Map<string, 0 | 1>> {
  const out = new Map<string, 0 | 1>();
  if (!fs.length) return out;
  const rows = await q<any>(
    `SELECT r.sip_id, (EXISTS (SELECT 1 FROM app.sip_instalments i WHERE i.sip_id = r.sip_id AND i.due_date > r.end_date AND i.status = 'PAID')
        OR EXISTS (SELECT 1 FROM app.sip_registry r2 WHERE r2.investor_id = r.investor_id AND r2.product_id = r.product_id AND r2.sip_id <> r.sip_id
                   AND r2.start_date > r.end_date - 31 AND r2.start_date <= r.end_date + 60)) AS renewed
     FROM app.sip_registry r WHERE r.sip_id = ANY($1::text[]) AND r.end_date > $2`,
    [fs.map((f) => f.sipId), asOf],
  );
  for (const r of rows) out.set(r.sip_id, r.renewed ? 1 : 0);
  return out;
}

function panelBuilder(horizon: number, labeler: Labeler | null, tenureOnly = false) {
  return async (asOfDates: string[]): Promise<PanelRow[]> => {
    const out: PanelRow[] = [];
    for (const asOf of asOfDates) {
      let fs = await loadSipFeatures(asOf, { activeAt: true });
      if (tenureOnly) fs = fs.filter((f) => f.daysToTenureEnd != null && f.daysToTenureEnd > 0 && f.daysToTenureEnd <= 180);
      if (!fs.length) continue;
      if (labeler) {
        const fut = await loadFuture(fs.map((f) => f.sipId), asOf, horizon);
        for (const f of fs) {
          const fu = fut.get(f.sipId);
          const y = fu ? labeler(f, fu, asOf) : undefined;
          if (y !== undefined) out.push(toRow(f, asOf, y));
        }
      } else {
        const ren = await labelRenewals(fs, asOf);
        for (const f of fs) if (ren.has(f.sipId)) out.push(toRow(f, asOf, ren.get(f.sipId)));
      }
    }
    return out;
  };
}

async function currentRows(asOf: string, tenureOnly = false): Promise<PanelRow[]> {
  let fs = (await loadSipFeatures(asOf, { activeAt: true })).filter((f) => f.status === "ACTIVE");
  if (tenureOnly) fs = fs.filter((f) => f.daysToTenureEnd != null && f.daysToTenureEnd > 0 && f.daysToTenureEnd <= 180);
  return fs.map((f) => toRow(f, asOf));
}

const fallback = (fn: (f: SipFeatures) => { probability: number; drivers: Driver[] } | null) => (row: PanelRow) =>
  fn(fromRaw(row)) ?? { probability: 0.5, drivers: [] };

/**
 * Blend of the trained model and a transparent rule: final = max(model, rule). Drivers and method come from whichever won
 * (method "rules" when the rule won, so the UI and NBA reasons say so). The model can raise but never lower the rule, which
 * keeps an obviously strong or obviously fragile client from being hidden by a thin training history.
 */
const rulesMax = (rule: (f: SipFeatures) => { probability: number; drivers: Driver[] } | null, modelCap = 1) =>
  (row: PanelRow, model: { probability: number; drivers: Driver[] }) => {
    // modelCap: a weak model (ML-04 AUC 0.65) informs ranking but cannot move a client out of LOW; only the transparent rule can reach the HIGH band.
    const m = { ...model, probability: Math.min(model.probability, modelCap) };
    const r = rule(fromRaw(row));
    return r && r.probability > m.probability ? { probability: r.probability, drivers: r.drivers, method: "rules" as const } : m;
  };

const base = {
  subjectType: "SIP" as const,
  method: "logistic" as const,
  featureNames: SIP_FEATURE_NAMES,
  featureLabels,
  dataNote: "Monthly point-in-time panel of active SIPs: features from SIP history, cash flows and interactions dated on or before each as-of date; labels from the window after it.",
  limitations: ["Trained on synthetic demo behaviour data", "Estimates, not certainties; an RM decides every action"],
  scoreRows: (asOf: string) => currentRows(asOf),
};
void config;

export const SIP_TARGET_SPECS: TargetSpec[] = [
  {
    ...base, modelId: "ML-01", target: "SIP_NEXT_INSTALMENT", horizonDays: 35, purpose: "Probability the next SIP instalment clears",
    buildPanel: panelBuilder(35, labelNext),
    rulesFallback: fallback(scoreNextInstalment),
  },
  {
    ...base, modelId: "ML-02", target: "SIP_STOP_90D", horizonDays: 90, purpose: "Probability the SIP is stopped or has two bounces in a row within 90 days",
    buildPanel: panelBuilder(90, labelStop),
    rulesFallback: fallback(scoreStop90d),
    blend: rulesMax(scoreStop90d),
    label: (row) => scoreStop90d(fromRaw(row)).label,
  },
  {
    ...base, modelId: "ML-03", target: "SIP_BOUNCE_NEXT", horizonDays: 35, purpose: "Probability the next debit bounces, with a recommended debit day",
    buildPanel: panelBuilder(35, labelBounce),
    rulesFallback: fallback(scoreBounce),
    label: (row) => {
      const f = fromRaw(row);
      return String(recommendedDebitDay(f.salaryDay, f.debitDay));
    },
  },
  {
    ...base, modelId: "ML-04", target: "SIP_STEP_UP", horizonDays: 180, purpose: "Propensity to accept a step-up, with an affordable amount",
    buildPanel: panelBuilder(180, labelStepUp),
    rulesFallback: fallback(scoreStepUp),
    blend: rulesMax(scoreStepUp, 0.29),
    value: (row) => affordableStepUp(fromRaw(row)),
  },
  {
    ...base, modelId: "ML-05", target: "SIP_RENEWAL", horizonDays: 180, purpose: "Probability the SIP is renewed at tenure end",
    buildPanel: panelBuilder(180, null, true),
    scoreRows: (asOf: string) => currentRows(asOf, true),
    rulesFallback: (row: PanelRow) => scoreRenewal(fromRaw(row)) ?? { probability: 0.5, drivers: [] },
  },
];
