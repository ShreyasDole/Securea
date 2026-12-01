// The whole wallet of one investor: what they hold with us (the PMS) plus everything held elsewhere (client_products), with
//   DI-25  whole-wallet reconciliation: a held-away record that is the same security as a PMS holding is counted once, and records
//          that contradict each other or the declared profile are flagged as conflicts;
//   DI-26  freshness: every held-away value carries its source document and as-of date, and is stale once it is older than its
//          category's limit (wallet/settings.ts).
// Also the SIP view (instalment calendar, bounces, streaks, mandate) and the cash-flow view. Everything is computed here from the
// stored rows; nothing is estimated. Access checks are the caller's (routes/wallet.ts and tools/wallet.ts).
import { config } from "../config.js";
import { q } from "../db/client.js";
import { overview } from "../domain/portfolio.js";
import type { CashflowKind, ProductCategory } from "../documents/types.js";
import { inHouseIsins } from "./compare.js";
import { largeMovementInr, staleAfterDays } from "./settings.js";

const DAY = 86_400_000;
const days = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY);
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const num = (v: unknown): number | null => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const r2 = (n: number) => Math.round(n * 100) / 100;

export const CATEGORY_LABEL: Record<ProductCategory, string> = {
  MUTUAL_FUND: "Mutual funds", BOND: "Bonds", NCD: "NCDs", SGB: "Sovereign gold bonds", FD: "Fixed deposits", INSURANCE: "Insurance",
};
const ORDER: ProductCategory[] = ["MUTUAL_FUND", "BOND", "NCD", "SGB", "FD", "INSURANCE"];

export interface Source { kind: "DOCUMENT" | "DECLARED" | "UPLOAD" | "OTHER"; label: string; docId: string | null; fileName: string | null }

export interface WalletItem {
  productId: string; category: ProductCategory; name: string; heldAt: string; identifier: string; isin: string | null;
  units: number | null; valueInr: number | null; valueBasis: "market value" | "principal" | "cover (sum assured)" | "n/a";
  interestRatePct: number | null; maturityDate: string | null; daysToMaturity: number | null; sumAssuredInr: number | null; premiumInr: number | null; nominee: string | null;
  status: string; source: Source; asOf: string | null; ageDays: number | null; stale: boolean; staleAfterDays: number;
}
export interface WalletConflict { kind: "DUPLICATE_RECORD" | "MATURED_BUT_ACTIVE" | "ABOVE_DECLARED_ASSETS" | "SIP_WITHOUT_PRODUCT" | "UNDATED_VALUE"; detail: string; ref: string }
export interface WalletView {
  investorId: string; name: string; asOf: string;
  inHouse: { navInr: number; accounts: string[] };
  heldAway: { totalInr: number; categories: { category: ProductCategory; label: string; totalInr: number; count: number; items: WalletItem[] }[] };
  protection: { items: WalletItem[]; totalCoverInr: number; annualPremiumInr: number; withoutNominee: number };
  /** Held-away records that are the same security as a PMS holding: shown, but not counted. */
  duplicates: (WalletItem & { inAccount: string })[];
  conflicts: WalletConflict[];
  totals: { walletInr: number; inHouseSharePct: number | null };
  freshness: { staleCount: number; oldestAsOf: string | null; thresholds: Record<string, number> };
  method: string;
}

async function sourceFor(sourceId: string | null, docId: string | null, names: Map<string, string>): Promise<Source> {
  if (docId) return { kind: "DOCUMENT", label: names.get(docId) ?? docId, docId, fileName: names.get(docId) ?? null };
  if (sourceId === "SRC_CRM") return { kind: "DECLARED", label: "Client360 CRM (declared by the client or RM)", docId: null, fileName: null };
  if (sourceId === "SRC_UPLOAD") return { kind: "UPLOAD", label: "Uploaded record", docId: null, fileName: null };
  return { kind: "OTHER", label: sourceId ?? "unknown", docId: null, fileName: null };
}

async function documentNames(ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  try {
    const r = await q<{ id: string; file_name: string }>("SELECT id, file_name FROM app.documents WHERE id = ANY($1::text[])", [ids]);
    return new Map(r.map((x) => [x.id, x.file_name]));
  } catch {
    return new Map();
  }
}

export async function accountsOf(investorId: string): Promise<string[]> {
  return (await q<{ account_id: string }>("SELECT account_id FROM account_master WHERE investor_id = $1 AND account_type = 'PMS_DISCRETIONARY' ORDER BY 1", [investorId])).map((r) => r.account_id);
}

/**
 * Held-away products. The wallet contract tables (client_products with category, held_at, identifier ...) win when they exist; this
 * deployment loads the behaviour tables instead (app.client_products + app.product_catalog), so fall back to those, mapped to the same shape.
 */
async function productRows(investorId: string): Promise<any[]> {
  try {
    return await q<any>("SELECT * FROM client_products WHERE investor_id = $1 ORDER BY category, product_id", [investorId]);
  } catch {
    /* wallet contract tables not loaded */
  }
  try {
    return await q<any>(
      `SELECT * FROM (
         SELECT cp.product_id, pc.name AS product_name,
                CASE WHEN pc.category IN ('MF_SIP','MF_LUMPSUM','ETF') THEN 'MUTUAL_FUND' WHEN pc.category IN ('BOND','GSEC') THEN 'BOND' WHEN pc.category = 'NCD' THEN 'NCD'
                     WHEN pc.category = 'SGB' THEN 'SGB' WHEN pc.category = 'FD' THEN 'FD' WHEN pc.category IN ('TERM_INSURANCE','HEALTH_INSURANCE') THEN 'INSURANCE' END AS category,
                cp.provider AS held_at, COALESCE(cp.folio_or_policy_no, cp.product_id) AS identifier, NULL::text AS isin, cp.units, cp.value_inr, cp.value_inr AS invested_inr,
                cp.rate_pct AS interest_rate_pct, cp.maturity_date, cp.sum_assured_inr, cp.premium_inr,
                CASE WHEN cp.nominee_status = 'REGISTERED' THEN 'Registered' END AS nominee, cp.status, cp.as_of AS as_of_date,
                NULL::text AS source_id, NULL::text AS source_doc_id, cp.held_away
         FROM app.client_products cp JOIN app.product_catalog pc ON pc.product_id = cp.product_id WHERE cp.investor_id = $1
       ) x WHERE category IS NOT NULL AND (held_away OR category = 'INSURANCE') ORDER BY category, product_id`,
      [investorId],
    );
  } catch {
    return [];
  }
}

/** SIPs and their instalments, same idea: contract tables first, then app.sip_registry mapped to the shape the view reads. */
async function sipRows(investorId: string): Promise<{ sips: any[]; inst: any[] }> {
  try {
    const sips = await q<any>("SELECT * FROM sip_registry WHERE investor_id = $1 ORDER BY sip_id", [investorId]);
    const inst = await q<any>("SELECT i.* FROM sip_instalments i JOIN sip_registry s ON s.sip_id = i.sip_id WHERE s.investor_id = $1 ORDER BY i.due_date", [investorId]);
    return { sips, inst };
  } catch {
    /* wallet contract tables not loaded */
  }
  try {
    const sips = await q<any>(
      `SELECT s.sip_id, s.investor_id, s.product_id, s.scheme_name, s.amount_inr, s.frequency, s.debit_day, s.start_date, s.end_date, s.mandate_expiry, s.status,
              COALESCE((SELECT cp.folio_or_policy_no FROM app.client_products cp WHERE cp.investor_id = s.investor_id AND cp.product_id = s.product_id LIMIT 1), 'n/a') AS folio,
              NULL::text AS mandate_ref, $2::date AS as_of_date, NULL::text AS source_id, NULL::text AS source_doc_id
       FROM app.sip_registry s WHERE s.investor_id = $1 ORDER BY s.sip_id`,
      [investorId, config.today],
    );
    const inst = await q<any>(
      `SELECT i.sip_id, i.due_date, i.amount_inr, CASE WHEN i.status = 'PAID' THEN 'SUCCESS' ELSE i.status END AS status, i.bounce_reason AS reason, NULL::numeric AS units_allotted
       FROM app.sip_instalments i JOIN app.sip_registry s ON s.sip_id = i.sip_id WHERE s.investor_id = $1 ORDER BY i.due_date`,
      [investorId],
    );
    return { sips, inst };
  } catch {
    return { sips: [], inst: [] };
  }
}

export async function buildWallet(investorId: string): Promise<WalletView | null> {
  const [inv] = await q<{ investor_name: string }>("SELECT investor_name FROM investor_master WHERE investor_id = $1", [investorId]);
  if (!inv) return null;
  const today = config.today;
  const limits = staleAfterDays();
  const accounts = await accountsOf(investorId);
  const navInr = accounts.length ? (await overview(accounts)).nav : 0;
  const inHouse = await inHouseIsins(investorId);

  const raw = await productRows(investorId);
  const names = await documentNames([...new Set(raw.map((r) => r.source_doc_id).filter(Boolean))]);

  const items: WalletItem[] = [];
  for (const r of raw) {
    if (String(r.status ?? "ACTIVE") !== "ACTIVE") continue;
    const cat = r.category as ProductCategory;
    const value = cat === "FD" ? num(r.invested_inr) ?? num(r.value_inr) : cat === "INSURANCE" ? num(r.sum_assured_inr) : num(r.value_inr);
    const basis: WalletItem["valueBasis"] = value == null ? "n/a" : cat === "FD" ? "principal" : cat === "INSURANCE" ? "cover (sum assured)" : "market value";
    const asOf = r.as_of_date ? String(r.as_of_date).slice(0, 10) : null;
    const age = asOf ? days(today, asOf) : null;
    const limit = limits[cat] ?? 90;
    const mat = r.maturity_date ? String(r.maturity_date).slice(0, 10) : null;
    items.push({
      productId: r.product_id, category: cat, name: r.product_name, heldAt: r.held_at, identifier: r.identifier, isin: r.isin || null, units: num(r.units), valueInr: value, valueBasis: basis,
      interestRatePct: num(r.interest_rate_pct), maturityDate: mat, daysToMaturity: mat ? days(mat, today) : null, sumAssuredInr: num(r.sum_assured_inr), premiumInr: num(r.premium_inr), nominee: r.nominee || null,
      status: r.status ?? "ACTIVE", source: await sourceFor(r.source_id ?? null, r.source_doc_id || null, names), asOf, ageDays: age, stale: age == null || age > limit, staleAfterDays: limit,
    });
  }

  const duplicates: WalletView["duplicates"] = [];
  const counted: WalletItem[] = [];
  for (const it of items) {
    const acc = it.isin ? inHouse.get(it.isin) : undefined;
    if (acc && it.category !== "INSURANCE") duplicates.push({ ...it, inAccount: acc });
    else counted.push(it);
  }

  const assets = counted.filter((i) => i.category !== "INSURANCE");
  const categories = ORDER.filter((c) => c !== "INSURANCE").map((c) => {
    const list = assets.filter((i) => i.category === c);
    return { category: c, label: CATEGORY_LABEL[c], totalInr: r2(list.reduce((s, i) => s + (i.valueInr ?? 0), 0)), count: list.length, items: list };
  }).filter((c) => c.count > 0);
  const heldAwayTotal = r2(categories.reduce((s, c) => s + c.totalInr, 0));
  const policies = counted.filter((i) => i.category === "INSURANCE");

  const conflicts: WalletConflict[] = [];
  const seen = new Map<string, string>();
  for (const it of items) {
    if (seen.has(it.identifier)) conflicts.push({ kind: "DUPLICATE_RECORD", detail: `${it.identifier} is recorded twice (${seen.get(it.identifier)} and ${it.productId}). Keep one.`, ref: it.productId });
    seen.set(it.identifier, it.productId);
    if (it.category !== "INSURANCE" && it.daysToMaturity != null && it.daysToMaturity < 0) conflicts.push({ kind: "MATURED_BUT_ACTIVE", detail: `${it.name} matured on ${it.maturityDate} but is still marked active. Its proceeds should have landed in cash.`, ref: it.productId });
    if (it.asOf == null) conflicts.push({ kind: "UNDATED_VALUE", detail: `${it.name} has no as-of date, so its freshness cannot be judged.`, ref: it.productId });
  }
  const [profile] = await q<any>("SELECT total_assets_inr, as_of_date FROM investor_financial_profile WHERE investor_id = $1 ORDER BY as_of_date DESC LIMIT 1", [investorId]).catch(() => []);
  const walletInr = r2(navInr + heldAwayTotal);
  if (profile && num(profile.total_assets_inr) != null && walletInr > Number(profile.total_assets_inr)) {
    conflicts.push({ kind: "ABOVE_DECLARED_ASSETS", detail: `We can see ${walletInr.toLocaleString("en-IN")} in total but the profile dated ${String(profile.as_of_date).slice(0, 10)} declares ${Number(profile.total_assets_inr).toLocaleString("en-IN")}. The profile may be out of date.`, ref: "investor_financial_profile" });
  }
  const sips = await q<any>("SELECT sip_id, product_id FROM sip_registry WHERE investor_id = $1", [investorId]).catch(() => []);
  for (const s of sips) if (!raw.some((r) => r.product_id === s.product_id)) conflicts.push({ kind: "SIP_WITHOUT_PRODUCT", detail: `SIP ${s.sip_id} points at ${s.product_id}, which is not in the wallet.`, ref: s.sip_id });

  const dated = items.filter((i) => i.asOf).map((i) => i.asOf!).sort();
  return {
    investorId, name: inv.investor_name, asOf: today,
    inHouse: { navInr: r2(navInr), accounts },
    heldAway: { totalInr: heldAwayTotal, categories },
    protection: { items: policies, totalCoverInr: r2(policies.reduce((s, i) => s + (i.sumAssuredInr ?? 0), 0)), annualPremiumInr: r2(policies.reduce((s, i) => s + (i.premiumInr ?? 0), 0)), withoutNominee: policies.filter((i) => !i.nominee).length },
    duplicates, conflicts,
    totals: { walletInr, inHouseSharePct: walletInr > 0 ? r2((navInr / walletInr) * 100) : null },
    freshness: { staleCount: items.filter((i) => i.stale).length, oldestAsOf: dated[0] ?? null, thresholds: limits },
    method: "In-house value is the PMS NAV on the latest holdings date. Held-away values are the last recorded figure with its source and date: market value for funds, bonds, NCDs and SGBs, principal for fixed deposits. Insurance cover is shown separately and not added to wealth. A held-away record that is the same security as a PMS holding is counted once.",
  };
}

// ── SIPs ─────────────────────────────────────────────────────────────────────

export interface SipView {
  sipId: string; productId: string; scheme: string; folio: string; amountInr: number; frequency: string; debitDay: number; startDate: string; endDate: string | null; status: string;
  mandate: { ref: string | null; expiry: string | null; daysLeft: number | null };
  nextDebit: string | null; daysToEnd: number | null;
  instalments: { dueDate: string; amountInr: number; status: string; reason: string | null; units: number | null }[];
  stats: { total: number; successes: number; bounces12: number; streak: number; lastBounce: string | null; sinceStartMonths: number };
  attention: string[];
  source: Source; asOf: string | null; ageDays: number | null; stale: boolean;
}

/** The next date on or after `from` that falls on the SIP's debit day (clamped to month length), or null once the SIP has ended. */
export function nextDebitDate(from: string, debitDay: number, endDate: string | null): string | null {
  const d = new Date(`${from}T00:00:00Z`);
  for (let k = 0; k < 14; k++) {
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + k;
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const cand = new Date(Date.UTC(y, m, Math.min(debitDay, last))).toISOString().slice(0, 10);
    if (cand >= from) return endDate && cand > endDate ? null : cand;
  }
  return null;
}

export async function buildSips(investorId: string): Promise<{ investorId: string; asOf: string; sips: SipView[]; method: string }> {
  const today = config.today;
  const stale = staleAfterDays().SIP;
  const { sips, inst } = await sipRows(investorId);
  const names = await documentNames([...new Set(sips.map((s) => s.source_doc_id).filter(Boolean))]);
  const out: SipView[] = [];
  for (const s of sips) {
    const mine = inst.filter((i) => i.sip_id === s.sip_id).sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)));
    const asOf = s.as_of_date ? String(s.as_of_date).slice(0, 10) : null;
    const age = asOf ? days(today, asOf) : null;
    const end = s.end_date ? String(s.end_date).slice(0, 10) : null;
    const expiry = s.mandate_expiry ? String(s.mandate_expiry).slice(0, 10) : null;
    const last12 = mine.slice(-12);
    let streak = 0;
    // a streak counts settled instalments only; one that is not due yet must not break it
    const settled = mine.filter((i) => i.status !== "PENDING");
    for (let i = settled.length - 1; i >= 0 && settled[i].status === "SUCCESS"; i--) streak++;
    const bounces = mine.filter((i) => i.status === "BOUNCED");
    const daysToEnd = end ? days(end, today) : null;
    const daysLeft = expiry ? days(expiry, today) : null;
    const attention: string[] = [];
    if (s.status === "ACTIVE" && daysLeft != null && daysLeft <= 60) attention.push(daysLeft < 0 ? `The auto-debit mandate expired on ${expiry}.` : `The auto-debit mandate expires in ${daysLeft} days (${expiry}).`);
    if (s.status === "ACTIVE" && daysToEnd != null && daysToEnd >= 0 && daysToEnd <= 60) attention.push(`The SIP ends in ${daysToEnd} days (${end}).`);
    const b12 = last12.filter((i) => i.status === "BOUNCED").length;
    if (b12) attention.push(`${b12} bounced instalment${b12 === 1 ? "" : "s"} in the last ${last12.length}${bounces.length ? `, the latest on ${String(bounces[bounces.length - 1].due_date).slice(0, 10)}` : ""}.`);
    if (age != null && age > stale) attention.push(`Last updated ${age} days ago (older than ${stale}); upload a fresh statement.`);
    out.push({
      sipId: s.sip_id, productId: s.product_id, scheme: s.scheme_name, folio: s.folio, amountInr: Number(s.amount_inr), frequency: s.frequency, debitDay: Number(s.debit_day), startDate: String(s.start_date).slice(0, 10), endDate: end, status: s.status,
      mandate: { ref: s.mandate_ref || null, expiry, daysLeft },
      nextDebit: s.status === "ACTIVE" ? nextDebitDate(today, Number(s.debit_day), end) : null, daysToEnd,
      instalments: [...last12].reverse().map((i) => ({ dueDate: String(i.due_date).slice(0, 10), amountInr: Number(i.amount_inr), status: i.status, reason: i.reason || null, units: num(i.units_allotted) })),
      stats: { total: mine.length, successes: mine.filter((i) => i.status === "SUCCESS").length, bounces12: b12, streak, lastBounce: bounces.length ? String(bounces[bounces.length - 1].due_date).slice(0, 10) : null, sinceStartMonths: Math.max(0, Math.round(days(today, String(s.start_date).slice(0, 10)) / 30.4)) },
      attention, source: await sourceFor(s.source_id ?? null, s.source_doc_id || null, names), asOf, ageDays: age, stale: age == null || age > stale,
    });
  }
  return { investorId, asOf: today, sips: out, method: "Counts come from the recorded instalments of each SIP. The next debit is the next occurrence of the debit day on or after today, until the SIP's end date. No prediction is made here." };
}

// ── cash flows ───────────────────────────────────────────────────────────────

export interface CashflowView {
  investorId: string; asOf: string; from: string; to: string;
  events: { eventId: string; date: string; kind: CashflowKind; direction: string; amountInr: number; counterparty: string; narration: string; source: Source }[];
  monthly: { month: string; creditsInr: number; debitsInr: number; salaryInr: number; emiInr: number; netInr: number }[];
  totals: { creditsInr: number; debitsInr: number; averageMonthlySalaryInr: number | null; averageMonthlyEmiInr: number | null; largeMovements: number };
  method: string;
}

export async function buildCashflows(investorId: string, opts: { months?: number; kind?: string } = {}): Promise<CashflowView> {
  const today = config.today;
  const months = Math.min(Math.max(opts.months ?? 12, 1), 60);
  const from = addDays(today, -Math.round(months * 30.4));
  let rows: any[] = [];
  try {
    rows = await q<any>("SELECT * FROM cashflow_events WHERE investor_id = $1 AND event_date >= $2::date AND event_date <= $3::date ORDER BY event_date DESC, event_id DESC", [investorId, from, today]);
  } catch {
    /* wallet tables not loaded */
  }
  if (opts.kind) rows = rows.filter((r) => r.kind === opts.kind);
  const names = await documentNames([...new Set(rows.map((r) => r.source_doc_id).filter(Boolean))]);
  const events = [];
  for (const r of rows) events.push({ eventId: r.event_id, date: String(r.event_date).slice(0, 10), kind: r.kind as CashflowKind, direction: r.direction, amountInr: Number(r.amount_inr), counterparty: r.counterparty ?? "", narration: r.narration ?? "", source: await sourceFor(r.source_id ?? null, r.source_doc_id || null, names) });
  const byMonth = new Map<string, { creditsInr: number; debitsInr: number; salaryInr: number; emiInr: number }>();
  for (const e of events) {
    const m = e.date.slice(0, 7);
    const b = byMonth.get(m) ?? { creditsInr: 0, debitsInr: 0, salaryInr: 0, emiInr: 0 };
    if (e.direction === "CREDIT") b.creditsInr += e.amountInr; else b.debitsInr += e.amountInr;
    if (e.kind === "SALARY") b.salaryInr += e.amountInr;
    if (e.kind === "EMI") b.emiInr += e.amountInr;
    byMonth.set(m, b);
  }
  const monthly = [...byMonth.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([month, b]) => ({ month, ...b, netInr: r2(b.creditsInr - b.debitsInr) }));
  const salaryMonths = monthly.filter((m) => m.salaryInr > 0);
  const emiMonths = monthly.filter((m) => m.emiInr > 0);
  return {
    investorId, asOf: today, from, to: today, events, monthly,
    totals: {
      creditsInr: r2(events.filter((e) => e.direction === "CREDIT").reduce((s, e) => s + e.amountInr, 0)), debitsInr: r2(events.filter((e) => e.direction === "DEBIT").reduce((s, e) => s + e.amountInr, 0)),
      averageMonthlySalaryInr: salaryMonths.length ? r2(salaryMonths.reduce((s, m) => s + m.salaryInr, 0) / salaryMonths.length) : null,
      averageMonthlyEmiInr: emiMonths.length ? r2(emiMonths.reduce((s, m) => s + m.emiInr, 0) / emiMonths.length) : null,
      largeMovements: events.filter((e) => e.kind === "LARGE_CREDIT" || e.kind === "LARGE_DEBIT").length,
    },
    method: `Events read from bank statements and the Twin: salary, bonus, EMI, FD maturity proceeds, dividends, and any other credit or debit of ${largeMovementInr().toLocaleString("en-IN")} or more. Small routine lines are not kept. Averages are over the months that have such an event.`,
  };
}
