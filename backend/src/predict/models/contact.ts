// Contact models ML-16..ML-18 (docs/SECUREA_PREDICTIVE_ONE_STOP_SHOP.md): who to contact, how, and how often.
// Pure scoring functions first (unit-tested without a database), then the loader that reads app.offers.
// None of these contact anyone: they only shape the next-best-action score an RM reviews.
import { q } from "../../db/client.js";
import { config } from "../../config.js";
import type { Driver } from "../types.js";

export type UpliftSegment = "PERSUADABLE" | "SURE_THING" | "LOST_CAUSE" | "DO_NOT_DISTURB";

export interface OfferRow {
  investorId: string;
  channel: string;
  holdout: boolean;
  status: string;
  createdAt: string; // ISO date
}

const RESPONDED = new Set(["ACCEPTED"]);
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;

/** Laplace-smoothed response rate so a single offer does not read as 0% or 100%. */
export const smoothedRate = (hits: number, n: number, prior = 0.2, strength = 2) => (hits + prior * strength) / (n + strength);

/**
 * ML-16 uplift, T-learner form: one response model on treated (contacted) offers and one on holdout offers.
 * The "models" are smoothed response rates within the client's own history, shrunk toward the book-wide rates
 * (empirical Bayes), so a client with no holdout history borrows the population control rate.
 */
export function upliftFor(own: OfferRow[], book: { treatedRate: number; controlRate: number }) {
  const t = own.filter((o) => !o.holdout && o.status !== "DRAFTED");
  const c = own.filter((o) => o.holdout);
  const pt = smoothedRate(t.filter((o) => RESPONDED.has(o.status)).length, t.length, book.treatedRate, 4);
  const pc = smoothedRate(c.filter((o) => RESPONDED.has(o.status)).length, c.length, book.controlRate, 4);
  const uplift = pt - pc;
  return { uplift, treatedRate: pt, controlRate: pc, segment: segmentOf(pt, pc), nTreated: t.length, nControl: c.length };
}

/** Classic four-quadrant uplift segmentation. Thresholds are absolute probability points. */
export function segmentOf(pt: number, pc: number): UpliftSegment {
  const u = pt - pc;
  if (u <= -0.05) return "DO_NOT_DISTURB"; // contact makes a response less likely
  if (u >= 0.05) return "PERSUADABLE";
  return pc >= 0.4 ? "SURE_THING" : "LOST_CAUSE";
}

/** ML-17 best channel: highest smoothed response rate among channels the client consented to. */
export function bestChannel(own: OfferRow[], allowed: string[] | null) {
  const by = new Map<string, { n: number; hits: number }>();
  for (const o of own) {
    if (o.holdout || o.status === "DRAFTED") continue;
    const s = by.get(o.channel) ?? { n: 0, hits: 0 };
    s.n++;
    if (RESPONDED.has(o.status)) s.hits++;
    by.set(o.channel, s);
  }
  const candidates = (allowed && allowed.length ? allowed : ["RM"]).map((ch) => {
    const s = by.get(ch) ?? { n: 0, hits: 0 };
    return { channel: ch, rate: smoothedRate(s.hits, s.n), n: s.n, hits: s.hits };
  });
  candidates.sort((a, b) => b.rate - a.rate || b.n - a.n);
  return { best: candidates[0], ranked: candidates };
}

/**
 * ML-18 fatigue 0..1: the higher of the 30-day load against max_offers_per_month and the 90-day load against
 * three months of allowance. 1 means the client is at or over the agreed cap; a cap of 0 means fully fatigued.
 */
export function fatigue(own: OfferRow[], maxPerMonth: number, asOf: string) {
  const sent = own.filter((o) => o.status !== "DRAFTED" && !o.holdout);
  const n30 = sent.filter((o) => { const d = days(o.createdAt, asOf); return d >= 0 && d <= 30; }).length;
  const n90 = sent.filter((o) => { const d = days(o.createdAt, asOf); return d >= 0 && d <= 90; }).length;
  if (maxPerMonth <= 0) return { value: 1, n30, n90 };
  const value = Math.min(1, Math.max(n30 / maxPerMonth, n90 / (3 * maxPerMonth)));
  return { value: Math.round(value * 1000) / 1000, n30, n90 };
}

export interface ContactView {
  asOf: string;
  uplift: { value: number; segment: UpliftSegment; treatedRate: number; controlRate: number; drivers: Driver[] };
  bestChannel: { channel: string; responseRate: number; offers: number };
  fatigue: { value: number; offersLast30: number; offersLast90: number; maxOffersPerMonth: number; doNotContactUntil: string | null };
  method: string;
}

/** Book-wide treated/control response rates (the population priors of the T-learner). */
export async function bookRates(): Promise<{ treatedRate: number; controlRate: number; nTreated: number; nControl: number }> {
  const [r] = await q<any>(
    `SELECT COUNT(*) FILTER (WHERE NOT holdout AND status <> 'DRAFTED') AS nt,
            COUNT(*) FILTER (WHERE NOT holdout AND status = 'ACCEPTED') AS ht,
            COUNT(*) FILTER (WHERE holdout) AS nc,
            COUNT(*) FILTER (WHERE holdout AND status = 'ACCEPTED') AS hc
     FROM app.offers WHERE created_at::date <= $1::date`,
    [config.today],
  );
  return { treatedRate: smoothedRate(Number(r.ht), Number(r.nt)), controlRate: smoothedRate(Number(r.hc), Number(r.nc), 0.1), nTreated: Number(r.nt), nControl: Number(r.nc) };
}

export async function loadOffers(investorId: string): Promise<OfferRow[]> {
  const rows = await q<any>(
    "SELECT investor_id, channel, holdout, status, created_at::date::text AS d FROM app.offers WHERE investor_id = $1 AND created_at::date <= $2::date",
    [investorId, config.today],
  );
  return rows.map((r) => ({ investorId: r.investor_id, channel: r.channel, holdout: r.holdout, status: r.status, createdAt: r.d }));
}

/** Contact view for one investor (caller has already checked access). */
export async function contactView(investorId: string, book?: Awaited<ReturnType<typeof bookRates>>): Promise<ContactView> {
  const asOf = config.today;
  const b = book ?? (await bookRates());
  const own = await loadOffers(investorId);
  const [pol] = await q<any>("SELECT channels, max_offers_per_month, do_not_contact_until FROM app.contact_policy WHERE investor_id = $1", [investorId]);
  const maxPm = pol ? Number(pol.max_offers_per_month) : 2;
  const u = upliftFor(own, b);
  const ch = bestChannel(own, pol?.channels ?? ["RM", "EMAIL"]);
  const f = fatigue(own, maxPm, asOf);
  const drivers: Driver[] = [
    { feature: "treated_rate", label: `Responds to ${Math.round(u.treatedRate * 100)}% of offers when contacted (${u.nTreated} offers)`, value: u.treatedRate, contribution: u.treatedRate },
    { feature: "control_rate", label: `Acts on their own ${Math.round(u.controlRate * 100)}% of the time without contact (${u.nControl} holdout offers, shrunk to the book rate)`, value: u.controlRate, contribution: -u.controlRate },
  ];
  return {
    asOf,
    uplift: { value: Math.round(u.uplift * 1000) / 1000, segment: u.segment, treatedRate: u.treatedRate, controlRate: u.controlRate, drivers },
    bestChannel: { channel: ch.best.channel, responseRate: Math.round(ch.best.rate * 1000) / 1000, offers: ch.best.n },
    fatigue: { value: f.value, offersLast30: f.n30, offersLast90: f.n90, maxOffersPerMonth: maxPm, doNotContactUntil: pol?.do_not_contact_until ?? null },
    method: "T-learner on smoothed response rates (treated vs holdout), empirical-Bayes shrinkage to book rates",
  };
}
