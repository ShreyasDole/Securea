// SIP behaviour features and labels (ML-01..ML-05), point in time.
// Everything here is pure TypeScript over a loaded "SIP world" (registry, instalments, cash flows, interactions,
// offers, market index). A feature at as-of date T only reads facts dated on or before T; a label only reads facts
// dated in (T, T + horizon]. That is what lets the same code build the training panel (many past month-ends) and
// score today. Protected attributes (predict/types.ts PROTECTED_FEATURES) are never loaded.
import { q } from "../../db/client.js";

// ── Raw rows ────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface SipRow {
  sip_id: string;
  investor_id: string;
  product_id: string;
  scheme_name: string;
  amount_inr: number;
  frequency: "MONTHLY" | "QUARTERLY" | "WEEKLY";
  debit_day: number;
  start_date: string;
  end_date: string | null;
  mandate_status: string;
  mandate_expiry: string | null;
  step_up_pct: number;
  status: "ACTIVE" | "PAUSED" | "STOPPED" | "COMPLETED";
  stopped_on: string | null;
}
export interface InstalmentRow {
  sip_id: string;
  due_date: string;
  paid_date: string | null;
  amount_inr: number;
  status: "PAID" | "BOUNCED" | "SKIPPED" | "PENDING";
  bounce_reason: string | null;
}
export interface CashRow {
  investor_id: string;
  event_date: string;
  kind: string;
  amount_inr: number;
}
export interface InteractionRow {
  investor_id: string;
  day: string;
  kind: string;
  sentiment: number | null;
}
export interface OfferRow {
  investor_id: string;
  action_type: string;
  status: string;
  day: string;
}

export interface SipWorld {
  sips: SipRow[];
  bySip: Map<string, SipRow>;
  instalments: Map<string, InstalmentRow[]>; // per sip, ascending due_date
  cash: Map<string, CashRow[]>; // per investor, ascending event_date
  interactions: Map<string, InteractionRow[]>; // per investor, ascending day
  offers: Map<string, OfferRow[]>; // per investor, ascending day
  sipsByInvestor: Map<string, SipRow[]>;
  market: { date: string; level: number }[]; // Nifty 50 price index (BM_LC), ascending
  /** Kaplan-Meier style baselines cached per as-of date (filled lazily by the survival model). */
  cache: Map<string, unknown>;
}

// ── Date helpers (ISO yyyy-mm-dd, UTC) ───────────────────────────────────────────────────────────────────────────────
const DAY = 86_400_000;
export const toTime = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`);
export const addDays = (d: string, n: number) => new Date(toTime(d) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((toTime(b) - toTime(a)) / DAY);
const dayOfMonth = (d: string) => Number(d.slice(8, 10));
const median = (xs: number[]) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const clip = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const round2 = (x: number) => Math.round(x * 100) / 100;

function groupSorted<T>(rows: T[], key: (r: T) => string, order: (r: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    let arr = m.get(k);
    if (!arr) m.set(k, (arr = []));
    arr.push(r);
  }
  for (const arr of m.values()) arr.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
  return m;
}

/** Loads the SIP world, optionally restricted to some investors. Tables that do not exist yet read as empty. */
export async function loadSipWorld(investorIds?: string[]): Promise<SipWorld> {
  const filter = investorIds ? " WHERE investor_id = ANY($1::text[])" : "";
  const args = investorIds ? [investorIds] : [];
  const safe = async <T>(sql: string, params: unknown[] = args): Promise<T[]> => {
    try {
      return await q<T>(sql, params);
    } catch (e: any) {
      if (e?.code === "42P01") return []; // undefined_table: data not loaded yet
      throw e;
    }
  };
  const sips = await safe<SipRow>(
    `SELECT sip_id, investor_id, product_id, scheme_name, amount_inr, frequency, debit_day, start_date::text AS start_date,
            end_date::text AS end_date, mandate_status, mandate_expiry::text AS mandate_expiry, step_up_pct, status,
            stopped_on::text AS stopped_on
       FROM app.sip_registry${filter} ORDER BY sip_id`,
  );
  const sipIds = sips.map((s) => s.sip_id);
  const inst = await safe<InstalmentRow>(
    `SELECT sip_id, due_date::text AS due_date, paid_date::text AS paid_date, amount_inr, status, bounce_reason
       FROM app.sip_instalments WHERE sip_id = ANY($1::text[])`,
    [sipIds],
  );
  const cash = await safe<CashRow>(
    `SELECT investor_id, event_date::text AS event_date, kind, amount_inr FROM app.cashflow_events${filter}`,
  );
  const inter = await safe<InteractionRow>(
    `SELECT investor_id, (ts AT TIME ZONE 'UTC')::date::text AS day, kind, sentiment FROM app.interactions${filter}`,
  );
  const offers = await safe<OfferRow>(
    `SELECT investor_id, action_type, status, (updated_at AT TIME ZONE 'UTC')::date::text AS day FROM app.offers${filter}`,
  );
  const market = await safe<{ date: string; level: number }>(
    `SELECT level_date::text AS date, index_level::float8 AS level FROM public.benchmark_levels
      WHERE benchmark_id = 'BM_LC' ORDER BY level_date`,
    [],
  );
  return {
    sips,
    bySip: new Map(sips.map((s) => [s.sip_id, s])),
    instalments: groupSorted(inst, (r) => r.sip_id, (r) => r.due_date),
    cash: groupSorted(cash, (r) => r.investor_id, (r) => r.event_date),
    interactions: groupSorted(inter, (r) => r.investor_id, (r) => r.day),
    offers: groupSorted(offers, (r) => r.investor_id, (r) => r.day),
    sipsByInvestor: groupSorted(sips, (r) => r.investor_id, (r) => r.sip_id),
    market,
    cache: new Map(),
  };
}

// ── Lifecycle ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** The date the SIP stopped or paused, if it did. Falls back to the last due date when the registry has no date. */
export function stopDate(w: SipWorld, s: SipRow): string | null {
  if (s.status !== "STOPPED" && s.status !== "PAUSED") return null;
  if (s.stopped_on) return s.stopped_on;
  const inst = w.instalments.get(s.sip_id) ?? [];
  return inst.length ? inst[inst.length - 1].due_date : s.start_date;
}

/** True when the SIP was running on `asOf`: started, not yet stopped, not past its tenure end. */
export function isLive(w: SipWorld, s: SipRow, asOf: string): boolean {
  if (s.start_date > asOf) return false;
  const stop = stopDate(w, s);
  if (stop && stop <= asOf) return false;
  if (s.end_date && s.end_date <= asOf) return false;
  return true;
}

const monthlyEquivalent = (s: SipRow, amount: number) =>
  s.frequency === "QUARTERLY" ? amount / 3 : s.frequency === "WEEKLY" ? (amount * 52) / 12 : amount;

/** The instalment amount in force on `asOf` (last instalment on or before it, else the registered amount). */
export function amountAt(w: SipWorld, s: SipRow, asOf: string): number {
  const inst = (w.instalments.get(s.sip_id) ?? []).filter((i) => i.due_date <= asOf);
  return inst.length ? inst[inst.length - 1].amount_inr : s.amount_inr;
}

// ── Features ────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface SipFeatures {
  /** Consecutive paid instalments ending at the latest due date. */
  streak: number;
  /** Instalments due so far. */
  instalments: number;
  paidLast12: number;
  dueLast12: number;
  bouncesLast6: number;
  bouncesTotal: number;
  /** Paid instalments among the last 3 that cleared after their due date (a "near bounce"). */
  lateLast3: number;
  /** Days the latest salary credit arrives before the debit day (negative: after the debit). 0 when unknown. */
  salaryLeadDays: number;
  /** How far the salary day moved recently (absolute days). */
  salaryShiftDays: number;
  noSalary: 0 | 1;
  recentBonus: 0 | 1;
  /** Salary growth: mean salary over the last 90 days against the 90 to 270 days before, minus 1. */
  salaryGrowth: number;
  /** Monthly surplus after EMIs and all SIPs, in multiples of this SIP's instalment (clipped -5..20). */
  surplusRatio: number;
  /** This instalment as a share of the monthly salary (0..2; 0 when salary unknown). */
  amountToSalary: number;
  /** Nifty 50 drawdown from its trailing 12-month high, 0..1. */
  marketDrawdown: number;
  /** Complaints or clearly negative interactions in the last 90 days. */
  negInteractions90: number;
  /** Past step-ups (instalment amount rose by at least 4%). */
  stepUps: number;
  /** Months until the tenure ends (capped at 60; 60 when open-ended). */
  monthsToEnd: number;
  /** Kaplan-Meier baseline: P(stop within the next 3 instalments | survived this far), from SIPs before as-of. */
  kmBaseline3: number;
}

/** Context numbers the specs and the UI need alongside the model features (never fed to a model). */
export interface SipContext {
  amountInr: number;
  debitDay: number;
  salaryDay: number | null;
  salaryMonthlyInr: number | null;
  emiMonthlyInr: number;
  sipsMonthlyInr: number;
  surplusMonthlyInr: number | null;
}

export const NEG_SENTIMENT = -0.3;

function marketDrawdown(w: SipWorld, asOf: string): number {
  const key = `dd:${asOf}`;
  if (w.cache.has(key)) return w.cache.get(key) as number;
  const from = addDays(asOf, -365);
  let peak = 0;
  let last = 0;
  for (const m of w.market) {
    if (m.date < from) continue;
    if (m.date > asOf) break;
    peak = Math.max(peak, m.level);
    last = m.level;
  }
  const dd = peak > 0 && last > 0 ? round2(1 - last / peak) : 0;
  w.cache.set(key, dd);
  return dd;
}

/**
 * Kaplan-Meier survival over instalment counts, built only from what was known on `asOf`: SIPs that had stopped by
 * then are events at their instalment count; SIPs still running are censored at their count so far.
 * Returns S(n) as an array indexed by instalment count. Computed once per as-of date and cached.
 */
export function kmCurve(w: SipWorld, asOf: string, km: (d: number[], e: number[]) => { t: number; survival: number }[]): number[] {
  const key = `km:${asOf}`;
  if (w.cache.has(key)) return w.cache.get(key) as number[];
  const durations: number[] = [];
  const events: number[] = [];
  for (const s of w.sips) {
    if (s.start_date > asOf) continue;
    const stop = stopDate(w, s);
    const stopped = stop != null && stop <= asOf;
    const until = stopped ? stop! : asOf;
    const n = (w.instalments.get(s.sip_id) ?? []).filter((i) => i.due_date <= until).length;
    durations.push(n);
    events.push(stopped ? 1 : 0);
  }
  const curve = durations.length ? km(durations, events) : [];
  const maxT = Math.max(0, ...durations) + 4;
  const s: number[] = new Array(maxT + 1).fill(1);
  let j = 0;
  let cur = 1;
  const pts = [...curve].sort((a, b) => a.t - b.t);
  for (let t = 0; t <= maxT; t++) {
    while (j < pts.length && pts[j].t <= t) cur = pts[j++].survival;
    s[t] = cur;
  }
  w.cache.set(key, s);
  return s;
}

/** P(stop within the next k instalments | survived n), from a KM curve. */
export function conditionalStop(curve: number[], n: number, k = 3): number {
  if (!curve.length) return 0;
  const at = (t: number) => curve[Math.min(t, curve.length - 1)];
  const sn = at(n);
  return sn > 0 ? round2(clip(1 - at(n + k) / sn, 0, 1)) : 0;
}

/** Computes the point-in-time features for one live SIP on `asOf`. */
export function sipFeatures(
  w: SipWorld,
  s: SipRow,
  asOf: string,
  km?: (d: number[], e: number[]) => { t: number; survival: number }[],
): { features: SipFeatures; context: SipContext } {
  const past = (w.instalments.get(s.sip_id) ?? []).filter((i) => i.due_date <= asOf && i.status !== "PENDING");
  let streak = 0;
  for (let i = past.length - 1; i >= 0 && past[i].status === "PAID"; i--) streak++;
  const last12 = past.slice(-12);
  const last6 = past.slice(-6);
  const isBounce = (i: InstalmentRow) => i.status === "BOUNCED" || i.status === "SKIPPED";
  const lateLast3 = past.slice(-3).filter((i) => i.status === "PAID" && i.paid_date != null && i.paid_date > i.due_date).length;
  let stepUps = 0;
  for (let i = 1; i < past.length; i++) if (past[i].amount_inr >= past[i - 1].amount_inr * 1.04) stepUps++;

  // Cash flows in the look-back windows.
  const cash = (w.cash.get(s.investor_id) ?? []).filter((c) => c.event_date <= asOf);
  const within = (c: CashRow, days: number) => c.event_date > addDays(asOf, -days);
  const salaries = cash.filter((c) => c.kind === "SALARY");
  const recentSal = salaries.filter((c) => within(c, 180));
  const salaryMonthly = recentSal.length ? mean(recentSal.map((c) => c.amount_inr)) : null;
  const sal90 = salaries.filter((c) => within(c, 90));
  const salPrev = salaries.filter((c) => !within(c, 90) && within(c, 270));
  const salaryGrowth = sal90.length && salPrev.length ? round2(clip(mean(sal90.map((c) => c.amount_inr)) / mean(salPrev.map((c) => c.amount_inr)) - 1, -1, 2)) : 0;
  const latestSal = salaries.filter((c) => within(c, 62)).at(-1) ?? null;
  const salaryDay = latestSal ? dayOfMonth(latestSal.event_date) : null;
  const priorDays = salaries.filter((c) => latestSal && c.event_date < latestSal.event_date && within(c, 240)).map((c) => dayOfMonth(c.event_date));
  const salaryShiftDays = salaryDay != null && priorDays.length ? Math.round(Math.min(15, Math.abs(salaryDay - median(priorDays)))) : 0;
  let salaryLeadDays = 0;
  if (salaryDay != null) {
    salaryLeadDays = s.debit_day - salaryDay;
    if (salaryLeadDays < -15) salaryLeadDays += 30; // salary late in the month, debit early next month
  }
  const recentBonus: 0 | 1 = cash.some((c) => c.kind === "BONUS" && within(c, 90)) ? 1 : 0;
  const emiMonthly = cash.filter((c) => c.kind === "EMI" && within(c, 92)).reduce((a, c) => a + c.amount_inr, 0) / 3;
  const sipsMonthly = (w.sipsByInvestor.get(s.investor_id) ?? [])
    .filter((x) => isLive(w, x, asOf))
    .reduce((a, x) => a + monthlyEquivalent(x, amountAt(w, x, asOf)), 0);
  const amount = amountAt(w, s, asOf);
  const surplus = salaryMonthly != null ? salaryMonthly - emiMonthly - sipsMonthly : null;

  const inter = (w.interactions.get(s.investor_id) ?? []).filter((i) => i.day <= asOf && i.day > addDays(asOf, -90));
  const negInteractions90 = inter.filter((i) => i.kind === "COMPLAINT" || (i.sentiment != null && i.sentiment <= NEG_SENTIMENT)).length;

  const monthsToEnd = s.end_date ? clip(Math.round(daysBetween(asOf, s.end_date) / 30.4), 0, 60) : 60;
  const kmBaseline3 = km ? conditionalStop(kmCurve(w, asOf, km), past.length, 3) : 0;

  return {
    features: {
      streak,
      instalments: past.length,
      paidLast12: last12.filter((i) => i.status === "PAID").length,
      dueLast12: last12.length,
      bouncesLast6: last6.filter(isBounce).length,
      bouncesTotal: past.filter(isBounce).length,
      lateLast3,
      salaryLeadDays,
      salaryShiftDays,
      noSalary: salaryDay == null ? 1 : 0,
      recentBonus,
      salaryGrowth,
      surplusRatio: surplus != null ? round2(clip(surplus / amount, -5, 20)) : 0,
      amountToSalary: salaryMonthly ? round2(clip(monthlyEquivalent(s, amount) / salaryMonthly, 0, 2)) : 0,
      marketDrawdown: marketDrawdown(w, asOf),
      negInteractions90,
      stepUps,
      monthsToEnd,
      kmBaseline3,
    },
    context: {
      amountInr: amount,
      debitDay: s.debit_day,
      salaryDay,
      salaryMonthlyInr: salaryMonthly != null ? Math.round(salaryMonthly) : null,
      emiMonthlyInr: Math.round(emiMonthly),
      sipsMonthlyInr: Math.round(sipsMonthly),
      surplusMonthlyInr: surplus != null ? Math.round(surplus) : null,
    },
  };
}

// ── Labels ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The first instalment due in (asOf, asOf + days], resolved (not PENDING). */
function nextInstalment(w: SipWorld, s: SipRow, asOf: string, days: number): InstalmentRow | null {
  const to = addDays(asOf, days);
  return (w.instalments.get(s.sip_id) ?? []).find((i) => i.due_date > asOf && i.due_date <= to) ?? null;
}

/** 1 when the next instalment clears; 0 when it bounces, is skipped, or the SIP stops first. undefined: unknown. */
export function labelNextInstalment(w: SipWorld, s: SipRow, asOf: string, horizon: number): 0 | 1 | undefined {
  const nx = nextInstalment(w, s, asOf, horizon);
  if (nx) return nx.status === "PAID" ? 1 : nx.status === "PENDING" ? undefined : 0;
  const stop = stopDate(w, s);
  if (stop && stop > asOf && stop <= addDays(asOf, horizon)) return 0;
  return undefined; // nothing was due (quarterly SIP, tenure end, or data ends)
}

/** 1 when the SIP stops or pauses within the horizon. */
export function labelStop(w: SipWorld, s: SipRow, asOf: string, horizon: number): 0 | 1 {
  const stop = stopDate(w, s);
  return stop != null && stop > asOf && stop <= addDays(asOf, horizon) ? 1 : 0;
}

/** 1 when the next instalment bounces (BOUNCED); 0 when it clears or is skipped by the client. */
export function labelBounce(w: SipWorld, s: SipRow, asOf: string, horizon: number): 0 | 1 | undefined {
  const nx = nextInstalment(w, s, asOf, horizon);
  if (!nx || nx.status === "PENDING") return undefined;
  return nx.status === "BOUNCED" ? 1 : 0;
}

/** 1 when the instalment amount rises by at least 4% within the horizon, or the client accepts a step-up offer. */
export function labelStepUp(w: SipWorld, s: SipRow, asOf: string, horizon: number): 0 | 1 {
  const base = amountAt(w, s, asOf);
  const to = addDays(asOf, horizon);
  const rose = (w.instalments.get(s.sip_id) ?? []).some((i) => i.due_date > asOf && i.due_date <= to && i.amount_inr >= base * 1.04);
  const accepted = (w.offers.get(s.investor_id) ?? []).some((o) => o.action_type === "SIP_STEP_UP" && o.status === "ACCEPTED" && o.day > asOf && o.day <= to);
  return rose || accepted ? 1 : 0;
}

/** Renewal subjects: live SIPs whose tenure ends within the horizon. */
export const nearTenureEnd = (s: SipRow, asOf: string, horizon: number) => s.end_date != null && s.end_date > asOf && s.end_date <= addDays(asOf, horizon);

/** 1 when the client starts another SIP in the same product within 30 days before to 60 days after the tenure end. */
export function labelRenewal(w: SipWorld, s: SipRow): 0 | 1 {
  if (!s.end_date) return 0;
  const from = addDays(s.end_date, -30);
  const to = addDays(s.end_date, 60);
  return (w.sipsByInvestor.get(s.investor_id) ?? []).some((x) => x.sip_id !== s.sip_id && x.product_id === s.product_id && x.start_date >= from && x.start_date <= to) ? 1 : 0;
}

// ── Deterministic recommendations ───────────────────────────────────────────────────────────────────────────────────
export const SALARY_BUFFER_DAYS = 2;
export const MAX_DEBIT_DAY = 28;
export const PRUDENT_SHARE = 0.3;
export const STEP_UP_CAP = 0.5;
export const STEP_UP_ROUND = 500;

/** Recommended debit day: salary day + 2 days of buffer, capped to the 28th (mandates allow days 1..28). */
export function recommendedDebitDay(salaryDay: number | null, currentDay: number): number {
  if (salaryDay == null) return currentDay;
  return Math.min(MAX_DEBIT_DAY, Math.max(1, salaryDay + SALARY_BUFFER_DAYS));
}

export interface StepUpAffordability {
  salaryMonthlyInr: number | null;
  emiMonthlyInr: number;
  sipsMonthlyInr: number;
  surplusMonthlyInr: number | null;
  prudentShare: number;
  capPct: number;
  /** The affordable increase in the monthly instalment, INR (0 when nothing is affordable). */
  increaseInr: number;
  newAmountInr: number;
  method: string;
}

/**
 * Affordable step-up: (salary - EMIs - existing SIPs) x prudent share, rounded down to Rs 500, capped at +50% of the
 * current instalment. Zero when salary is unknown or the surplus is not positive.
 */
export function affordableStepUp(ctx: SipContext): StepUpAffordability {
  const surplus = ctx.surplusMonthlyInr;
  let increase = 0;
  if (surplus != null && surplus > 0) {
    const raw = Math.min(surplus * PRUDENT_SHARE, ctx.amountInr * STEP_UP_CAP);
    increase = Math.floor(raw / STEP_UP_ROUND) * STEP_UP_ROUND;
  }
  return {
    salaryMonthlyInr: ctx.salaryMonthlyInr,
    emiMonthlyInr: ctx.emiMonthlyInr,
    sipsMonthlyInr: ctx.sipsMonthlyInr,
    surplusMonthlyInr: surplus,
    prudentShare: PRUDENT_SHARE,
    capPct: STEP_UP_CAP * 100,
    increaseInr: increase,
    newAmountInr: ctx.amountInr + increase,
    method: `(salary - EMIs - existing SIPs) x ${PRUDENT_SHARE * 100}%, rounded down to Rs ${STEP_UP_ROUND}, capped at +${STEP_UP_CAP * 100}% of the current instalment`,
  };
}

/** Expected instalment at which the SIP drops off, from a 90-day (about 3 instalment) stop probability. */
export function expectedDropOffInstalment(p90: number, instalmentsSoFar: number): number | null {
  if (!(p90 > 0)) return null;
  const h = 1 - Math.pow(1 - Math.min(p90, 0.999), 1 / 3); // per-instalment hazard
  const remaining = Math.ceil(Math.log(0.5) / Math.log(1 - h)); // median remaining instalments
  return instalmentsSoFar + Math.max(1, remaining);
}
