// Point-in-time data and features shared by the growth (ML-11..ML-15) and contact (ML-16..ML-18) models.
//
// Everything is loaded once into memory (the behaviour tables are small: thousands of rows) and features are computed
// "as of" a date using only events dated on or before it, so training panels over many month-ends do not leak the
// future. Known approximation: client_products.status and investor_goals carry current state only, so for historical
// as-of dates a product counts as held from start_date to maturity_date regardless of its current status.
import { q } from "../../db/client.js";
import { config } from "../../config.js";
import type { ProductCategory } from "../types.js";
import { assertNoProtected } from "../ml/fairness.js";

export const DAY_MS = 86_400_000;
export const addDays = (iso: string, n: number) => new Date(Date.parse(iso) + n * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);

/** PMS and AIF regulatory minimum ticket (SEBI): Rs 50 lakh. */
export const PMS_MIN_TICKET_INR = 5_000_000;
/** A lump sum is a new non-SIP investment of at least Rs 1 lakh. */
export const LUMPSUM_MIN_INR = 100_000;
export const MF_CATEGORIES: ProductCategory[] = ["MF_SIP", "MF_LUMPSUM", "STP", "ETF"];
export const LUMPSUM_CATEGORIES: ProductCategory[] = ["MF_LUMPSUM", "PMS", "AIF", "BOND", "NCD", "GSEC", "SGB", "FD", "ETF", "INTERNATIONAL"];

export interface ProductRow { investorId: string; productId: string; category: ProductCategory; startDate: string | null; maturityDate: string | null; value: number; amount: number; status: string; heldAway: boolean; feePct: number }
export interface SipRow { investorId: string; sipId: string; monthly: number; startDate: string; endDate: string | null; stoppedOn: string | null; status: string }
export interface CashRow { investorId: string; date: string; kind: string; amount: number }
export interface LifeRow { investorId: string; date: string | null; type: string; status: string }
export interface OfferRow { offerId: string; investorId: string; productId: string | null; category: ProductCategory | null; actionType: string; channel: string; holdout: boolean; status: string; createdAt: string }
export interface PolicyRow { investorId: string; consentMarketing: boolean; channels: string[]; maxPerMonth: number; doNotContactUntil: string | null }
export interface CatalogRow { productId: string; name: string; category: ProductCategory; feePct: number; minTicket: number; riskClass: number }

export interface GrowthData {
  investors: string[];
  catalog: Map<string, CatalogRow>;
  categories: ProductCategory[];
  products: ProductRow[];
  sips: SipRow[];
  cash: CashRow[];
  life: LifeRow[];
  offers: OfferRow[];
  policies: Map<string, PolicyRow>;
  /** investor -> risk assessments ascending by date (score 1 conservative .. 5 aggressive). */
  risk: Map<string, { date: string; score: number; category: string }[]>;
  /** investor -> active goals (current state; no creation date on file). */
  goals: Map<string, { n: number; retirement: boolean; education: boolean }>;
  /** Earliest dated behaviour event; panels start here. */
  minDate: string | null;
}

async function tableExists(qualified: string): Promise<boolean> {
  const [r] = await q<{ ok: string | null }>("SELECT to_regclass($1) AS ok", [qualified]);
  return r?.ok != null;
}

/** Maps free-text risk categories ("Moderately Aggressive", "CONSERVATIVE", ...) to 1..5. */
export function riskScoreOf(category: string | null | undefined): number {
  const s = String(category ?? "").toUpperCase();
  if (!s) return 3;
  const cons = s.includes("CONSERV") || s.includes("LOW"), aggr = s.includes("AGGRESS") || s.includes("HIGH") || s.includes("GROWTH");
  const mod = s.includes("MODERAT") || s.includes("BALANCED") || s.includes("MEDIUM");
  if (cons && mod) return 2;
  if (aggr && mod) return 4;
  if (s.includes("VERY") && aggr) return 5;
  if (cons) return 1;
  if (aggr) return 5;
  return 3;
}

const monthlyOf = (amount: number, freq: string) => (freq === "QUARTERLY" ? amount / 3 : freq === "WEEKLY" ? (amount * 52) / 12 : amount);

export async function loadGrowthData(): Promise<GrowthData> {
  const catalogRows = await q<any>("SELECT product_id, name, category, COALESCE(annual_fee_pct, 0) AS fee, min_ticket_inr, risk_class FROM app.product_catalog");
  const catalog = new Map<string, CatalogRow>(catalogRows.map((r) => [r.product_id, { productId: r.product_id, name: r.name, category: r.category, feePct: Number(r.fee), minTicket: Number(r.min_ticket_inr), riskClass: Number(r.risk_class) }]));
  const categories = [...new Set(catalogRows.map((r) => r.category as ProductCategory))].sort();

  const products: ProductRow[] = (await q<any>(
    `SELECT cp.investor_id, cp.product_id, pc.category, cp.start_date, cp.maturity_date, COALESCE(cp.value_inr, cp.cost_inr, 0) AS value,
            COALESCE(cp.cost_inr, cp.value_inr, 0) AS amount, cp.status, cp.held_away, COALESCE(pc.annual_fee_pct, 0) AS fee
     FROM app.client_products cp JOIN app.product_catalog pc ON pc.product_id = cp.product_id`,
  )).map((r) => ({ investorId: r.investor_id, productId: r.product_id, category: r.category, startDate: r.start_date, maturityDate: r.maturity_date, value: Number(r.value), amount: Number(r.amount), status: r.status, heldAway: r.held_away, feePct: Number(r.fee) }));

  const sips: SipRow[] = (await q<any>("SELECT sip_id, investor_id, amount_inr, frequency, start_date, end_date, stopped_on, status FROM app.sip_registry")).map((r) => ({
    investorId: r.investor_id, sipId: r.sip_id, monthly: monthlyOf(Number(r.amount_inr), r.frequency), startDate: r.start_date, endDate: r.end_date, stoppedOn: r.stopped_on, status: r.status,
  }));
  const cash: CashRow[] = (await q<any>("SELECT investor_id, event_date, kind, amount_inr FROM app.cashflow_events")).map((r) => ({ investorId: r.investor_id, date: r.event_date, kind: r.kind, amount: Number(r.amount_inr) }));
  const life: LifeRow[] = (await q<any>("SELECT investor_id, event_date, event_type, status FROM app.life_events WHERE status <> 'DISMISSED'")).map((r) => ({ investorId: r.investor_id, date: r.event_date, type: r.event_type, status: r.status }));
  const offers: OfferRow[] = (await q<any>(
    "SELECT o.offer_id, o.investor_id, o.product_id, pc.category, o.action_type, o.channel, o.holdout, o.status, (o.created_at AT TIME ZONE 'Asia/Kolkata')::date::text AS created FROM app.offers o LEFT JOIN app.product_catalog pc ON pc.product_id = o.product_id",
  )).map((r) => ({ offerId: r.offer_id, investorId: r.investor_id, productId: r.product_id, category: r.category ?? null, actionType: r.action_type, channel: r.channel, holdout: r.holdout, status: r.status, createdAt: r.created }));
  const policies = new Map<string, PolicyRow>((await q<any>("SELECT investor_id, consent_marketing, channels, max_offers_per_month, do_not_contact_until FROM app.contact_policy")).map((r) => [
    r.investor_id, { investorId: r.investor_id, consentMarketing: r.consent_marketing, channels: r.channels ?? [], maxPerMonth: Number(r.max_offers_per_month), doNotContactUntil: r.do_not_contact_until },
  ]));

  const risk = new Map<string, { date: string; score: number; category: string }[]>();
  if (await tableExists("public.investor_risk_profile")) {
    for (const r of await q<any>("SELECT investor_id, assessment_date::text AS d, risk_category FROM investor_risk_profile ORDER BY investor_id, assessment_date")) {
      const list = risk.get(r.investor_id) ?? [];
      list.push({ date: r.d, score: riskScoreOf(r.risk_category), category: r.risk_category });
      risk.set(r.investor_id, list);
    }
  }
  const goals = new Map<string, { n: number; retirement: boolean; education: boolean }>();
  if (await tableExists("public.investor_goals")) {
    for (const r of await q<any>("SELECT investor_id, goal_type FROM investor_goals WHERE status = 'ACTIVE'")) {
      const g = goals.get(r.investor_id) ?? { n: 0, retirement: false, education: false };
      g.n += 1;
      const t = String(r.goal_type ?? "").toUpperCase();
      if (t.includes("RETIRE")) g.retirement = true;
      if (t.includes("EDUC") || t.includes("CHILD")) g.education = true;
      goals.set(r.investor_id, g);
    }
  }
  const ids = new Set<string>([...products.map((p) => p.investorId), ...sips.map((s) => s.investorId), ...cash.map((c) => c.investorId), ...offers.map((o) => o.investorId)]);
  if (await tableExists("public.investor_master")) for (const r of await q<any>("SELECT investor_id FROM investor_master")) ids.add(r.investor_id);

  const dates = [...products.map((p) => p.startDate), ...sips.map((s) => s.startDate), ...cash.map((c) => c.date), ...offers.map((o) => o.createdAt)].filter((d): d is string => !!d).sort();
  return { investors: [...ids].sort(), catalog, categories, products, sips, cash, life, offers, policies, risk, goals, minDate: dates[0] ?? null };
}

// ── Point-in-time features ─────────────────────────────────────────────────────────────────────────────────────────
/** Investor-level features shared by ML-11..ML-16. log_* features are log1p(INR); labels invert them for display. */
export const BASE_FEATURES = [
  "log_wallet", "n_categories", "log_mf_value", "log_sip_monthly", "log_bonus_90d", "log_large_credit_90d",
  "log_maturity_window", "log_salary_monthly", "risk_score", "n_goals", "accepted_offers_365d",
] as const;
assertNoProtectedLocal([...BASE_FEATURES, "cf_score", "eligible_pms", "has_pms", "mf_share"]);

function assertNoProtectedLocal(names: string[]) {
  assertNoProtected(names);
}

export interface InvestorSnapshot {
  investorId: string;
  asOf: string;
  held: Set<ProductCategory>;
  heldValue: Map<ProductCategory, number>;
  wallet: number;
  mfValue: number;
  sipMonthly: number;
  bonus90: number;
  largeCredit90: number;
  maturityWindow: number;
  salaryMonthly: number;
  riskScore: number;
  riskCategory: string | null;
  nGoals: number;
  familyEvent180: number;
  accepted365: number;
  /** Past lump-sum tickets (INR) on or before asOf. */
  pastLumpsums: number[];
  x: number[];
}

const lg = (v: number) => Math.log1p(Math.max(0, v));
const inWindow = (d: string | null, from: string, to: string) => !!d && d > from && d <= to;

/** Is this product row held at `asOf`? Historical dates use start/maturity only; today also requires status ACTIVE. */
export function heldAt(p: ProductRow, asOf: string): boolean {
  if (p.startDate && p.startDate > asOf) return false;
  if (p.maturityDate && p.maturityDate <= asOf) return false;
  if (asOf >= config.today) return p.status === "ACTIVE";
  return true;
}

/** Builds every investor's snapshot as of a date. Indexed per investor for speed. */
export function snapshotsAt(d: GrowthData, asOf: string, index = indexByInvestor(d)): Map<string, InvestorSnapshot> {
  const out = new Map<string, InvestorSnapshot>();
  const from90 = addDays(asOf, -90), from180 = addDays(asOf, -180), from365 = addDays(asOf, -365), to90 = addDays(asOf, 90);
  for (const inv of d.investors) {
    const ix = index.get(inv);
    const held = new Set<ProductCategory>(), heldValue = new Map<ProductCategory, number>();
    let wallet = 0, mf = 0, maturity = 0;
    const pastLumpsums: number[] = [];
    for (const p of ix?.products ?? []) {
      if (heldAt(p, asOf)) {
        held.add(p.category);
        heldValue.set(p.category, (heldValue.get(p.category) ?? 0) + p.value);
        wallet += p.value;
        if (MF_CATEGORIES.includes(p.category)) mf += p.value;
      }
      if (p.maturityDate && p.maturityDate > asOf && p.maturityDate <= to90) maturity += p.value;
      if (p.startDate && p.startDate <= asOf && LUMPSUM_CATEGORIES.includes(p.category) && p.amount >= LUMPSUM_MIN_INR) pastLumpsums.push(p.amount);
    }
    let sipMonthly = 0;
    for (const s of ix?.sips ?? []) {
      const live = s.startDate <= asOf && (!s.stoppedOn || s.stoppedOn > asOf) && (!s.endDate || s.endDate > asOf) && (asOf < config.today || s.status === "ACTIVE");
      if (live) sipMonthly += s.monthly;
    }
    if (sipMonthly > 0) held.add("MF_SIP");
    let bonus = 0, credit = 0, salary = 0;
    for (const c of ix?.cash ?? []) {
      if (c.kind === "BONUS" && inWindow(c.date, from90, asOf)) bonus += c.amount;
      else if (c.kind === "LARGE_CREDIT" && inWindow(c.date, from90, asOf)) credit += c.amount;
      else if (c.kind === "MATURITY_PROCEEDS" && inWindow(c.date, from90, asOf)) maturity += c.amount;
      else if (c.kind === "SALARY" && inWindow(c.date, from180, asOf)) salary += c.amount / 6;
    }
    const family = (ix?.life ?? []).some((l) => (l.type === "MARRIAGE" || l.type === "CHILD") && inWindow(l.date, from180, asOf)) ? 1 : 0;
    const accepted = (ix?.offers ?? []).filter((o) => o.status === "ACCEPTED" && inWindow(o.createdAt, from365, asOf)).length;
    const risks = d.risk.get(inv) ?? [];
    const r = [...risks].reverse().find((x) => x.date <= asOf) ?? risks[0];
    const nGoals = d.goals.get(inv)?.n ?? 0;
    const snap: InvestorSnapshot = {
      investorId: inv, asOf, held, heldValue, wallet, mfValue: mf, sipMonthly, bonus90: bonus, largeCredit90: credit, maturityWindow: maturity,
      salaryMonthly: salary, riskScore: r?.score ?? 3, riskCategory: r?.category ?? null, nGoals, familyEvent180: family, accepted365: accepted, pastLumpsums, x: [],
    };
    snap.x = [lg(wallet), held.size, lg(mf), lg(sipMonthly), lg(bonus), lg(credit), lg(maturity), lg(salary), snap.riskScore, nGoals, accepted]; // family-event signal (familyEvent180) stays on the snapshot for RMs, outside the model
    out.set(inv, snap);
  }
  return out;
}

export interface InvestorIndex { products: ProductRow[]; sips: SipRow[]; cash: CashRow[]; life: LifeRow[]; offers: OfferRow[] }
export function indexByInvestor(d: GrowthData): Map<string, InvestorIndex> {
  const m = new Map<string, InvestorIndex>();
  const get = (id: string) => {
    let v = m.get(id);
    if (!v) m.set(id, (v = { products: [], sips: [], cash: [], life: [], offers: [] }));
    return v;
  };
  for (const p of d.products) get(p.investorId).products.push(p);
  for (const s of d.sips) get(s.investorId).sips.push(s);
  for (const c of d.cash) get(c.investorId).cash.push(c);
  for (const l of d.life) get(l.investorId).life.push(l);
  for (const o of d.offers) get(o.investorId).offers.push(o);
  return m;
}

// ── Item-item collaborative filtering on co-holding ────────────────────────────────────────────────────────────────
/** Cosine similarity between categories over the investors holding them at a date. */
export function coHoldingSimilarity(snaps: Map<string, InvestorSnapshot>): Map<string, number> {
  const holders = new Map<ProductCategory, number>(), both = new Map<string, number>();
  for (const s of snaps.values()) {
    const cats = [...s.held];
    for (const a of cats) {
      holders.set(a, (holders.get(a) ?? 0) + 1);
      for (const b of cats) if (a < b) both.set(`${a}|${b}`, (both.get(`${a}|${b}`) ?? 0) + 1);
    }
  }
  const sim = new Map<string, number>();
  for (const [k, n] of both) {
    const [a, b] = k.split("|") as ProductCategory[];
    const v = n / Math.sqrt((holders.get(a) ?? 1) * (holders.get(b) ?? 1));
    sim.set(`${a}|${b}`, v);
    sim.set(`${b}|${a}`, v);
  }
  return sim;
}

/** Mean similarity between a target category and the categories the investor holds ("clients like you also hold"). */
export function cfScore(snap: InvestorSnapshot, target: ProductCategory, sim: Map<string, number>): { score: number; via: ProductCategory | null } {
  let sum = 0, best = 0, via: ProductCategory | null = null;
  for (const h of snap.held) {
    if (h === target) continue;
    const v = sim.get(`${target}|${h}`) ?? 0;
    sum += v;
    if (v > best) (best = v), (via = h);
  }
  return { score: snap.held.size ? sum / snap.held.size : 0, via };
}

// ── Display labels ─────────────────────────────────────────────────────────────────────────────────────────────────
import { inr } from "../../format.js";
const money = (v: number) => inr(Math.expm1(v));
/** Plain-language reason for a feature value (x is the model input, so log features are inverted). */
export function featureLabel(name: string, x: number): string {
  switch (name) {
    case "log_wallet": return `Total holdings ${money(x)}`;
    case "n_categories": return `Holds ${x} product categories`;
    case "log_mf_value": return `Mutual fund wallet ${money(x)}`;
    case "log_sip_monthly": return x > 0 ? `Running SIPs of ${money(x)} a month` : "No running SIP";
    case "log_bonus_90d": return x > 0 ? `Bonus of ${money(x)} credited in the last 90 days` : "No bonus in the last 90 days";
    case "log_large_credit_90d": return x > 0 ? `Large credits of ${money(x)} in the last 90 days` : "No large credits in the last 90 days";
    case "log_maturity_window": return x > 0 ? `${money(x)} maturing or recently matured (90-day window)` : "Nothing maturing in the 90-day window";
    case "log_salary_monthly": return x > 0 ? `Salary about ${money(x)} a month` : "No salary credits seen";
    case "risk_score": return `Risk profile score ${x} of 5`;
    case "n_goals": return `${x} active goal${x === 1 ? "" : "s"}`;
    case "family_event_180d": return x ? "Marriage or new child in the last 6 months" : "No recent family event";
    case "accepted_offers_365d": return `${x} offer${x === 1 ? "" : "s"} accepted in the last year`;
    case "cf_score": return `Similar clients' co-holding score ${(x * 100).toFixed(0)}%`;
    case "eligible_pms": return x ? "Wallet meets the Rs 50 lakh PMS minimum" : "Wallet below the Rs 50 lakh PMS minimum";
    case "has_pms": return x ? "Already holds a PMS strategy" : "No PMS strategy yet";
    case "mf_share": return `Mutual funds are ${(x * 100).toFixed(0)}% of the wallet`;
    default: return `${name} = ${Math.round(x * 100) / 100}`;
  }
}
