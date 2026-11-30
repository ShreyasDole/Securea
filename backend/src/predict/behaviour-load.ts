// Loads backend/data/behaviour/*.csv (made by tools/datagen/gen_behaviour.py) into the app.* behaviour tables, and
// makes the synthetic retail investors visible to the models by writing a minimal footprint into the public tables
// (investor_master, account_master, holdings_pms for v_nav, transactions), all flagged source_id = SYNTHETIC_RET.
// Idempotent: skips when behaviour rows already exist unless reload is true. Never touches app.product_catalog.
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getDb, type Tx } from "../db/client.js";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "data", "behaviour");
export const SYNTHETIC_SOURCE = "SYNTHETIC_RET";

/** Minimal RFC 4180 parser (quotes, embedded commas and newlines). */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], cur = "", inQ = false;
  const t = text.replace(/^﻿/, "");
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inQ) {
      if (c === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else inQ = false; } else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i++;
      row.push(cur); cur = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else cur += c;
  }
  if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

function read(name: string): Record<string, string>[] {
  const p = join(DIR, name);
  if (!existsSync(p)) throw new Error(`Missing ${p}. Run: python -I tools/datagen/gen_behaviour.py`);
  return parseCsv(readFileSync(p, "utf8"));
}

/** Multi-row INSERT in batches; empty strings become NULL. `fixed` adds constant SQL expressions as extra columns. */
async function bulk(tx: Tx, table: string, cols: string[], rows: unknown[][], suffix = ""): Promise<number> {
  const per = Math.max(1, Math.floor(30000 / cols.length));
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    const params: unknown[] = [];
    const vals = chunk.map((r) => `(${r.map((v) => { params.push(v === "" ? null : v); return `$${params.length}`; }).join(",")})`);
    await tx.query(`INSERT INTO ${table} (${cols.join(",")}) VALUES ${vals.join(",")} ${suffix}`, params);
  }
  return rows.length;
}

const pick = (rows: Record<string, string>[], cols: string[]) => rows.map((r) => cols.map((c) => r[c] ?? ""));
const COLS = {
  client_products: ["investor_id", "product_id", "provider", "folio_or_policy_no", "held_away", "units", "value_inr", "cost_inr", "start_date", "maturity_date", "sum_assured_inr", "premium_inr", "rate_pct", "nominee_status", "status", "source_type", "source_ref", "as_of"],
  sip_registry: ["sip_id", "investor_id", "product_id", "scheme_name", "amount_inr", "frequency", "debit_day", "start_date", "end_date", "mandate_status", "mandate_expiry", "step_up_pct", "status", "stopped_on", "held_away", "source_type", "source_ref"],
  sip_instalments: ["sip_id", "due_date", "paid_date", "amount_inr", "status", "bounce_reason"],
  cashflow_events: ["investor_id", "event_date", "kind", "amount_inr", "counterparty", "source_type", "source_ref"],
  life_events: ["investor_id", "event_type", "event_date", "confidence", "evidence", "source", "status", "confirmed_by"],
  interactions: ["investor_id", "ts", "channel", "direction", "kind", "rm_user_id", "summary", "sentiment", "topics", "resolved", "source", "source_ref"],
  offers: ["offer_id", "investor_id", "product_id", "action_type", "nba_id", "decision_id", "campaign_id", "channel", "holdout", "status", "created_by", "created_at", "updated_at"],
  offer_outcomes: ["offer_id", "status", "at", "reason", "actor"],
  contact_policy: ["investor_id", "consent_marketing", "consent_profiling", "channels", "quiet_hours", "max_offers_per_month", "do_not_contact_until", "updated_by"],
} as const;

async function tableExists(tx: Tx, name: string): Promise<boolean> {
  const r = await tx.query<{ x: string | null }>("SELECT to_regclass($1)::text AS x", [name]);
  return !!r.rows[0]?.x;
}

export interface BehaviourLoadResult { skipped: boolean; counts: Record<string, number>; publicFootprint: boolean }

export async function loadBehaviour(opts: { reload?: boolean } = {}): Promise<BehaviourLoadResult> {
  const db = await getDb();
  const existing = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM app.sip_registry WHERE source_type = 'SYNTHETIC'");
  if (existing.rows[0].n > 0 && !opts.reload) return { skipped: true, counts: {}, publicFootprint: false };
  const data: Record<string, Record<string, string>[]> = {};
  for (const t of Object.keys(COLS)) data[t] = read(`${t}.csv`);
  const retail = read("synthetic_investors.csv");
  const stx = read("synthetic_transactions.csv");
  const snav = read("synthetic_nav.csv");
  const counts: Record<string, number> = {};
  let footprint = false;

  await db.transaction(async (tx) => {
    // Behaviour-sourced rows only; the catalog is never touched.
    await tx.query("DELETE FROM app.offers WHERE offer_id LIKE 'OFH%'"); // outcomes cascade
    await tx.query("DELETE FROM app.sip_registry WHERE source_type = 'SYNTHETIC'"); // instalments cascade
    await tx.query("DELETE FROM app.client_products WHERE source_ref = 'behaviour-gen'");
    await tx.query("DELETE FROM app.cashflow_events WHERE source_type = 'SYNTHETIC'");
    await tx.query("DELETE FROM app.interactions WHERE source IN ('SYNTHETIC','CRM')");
    await tx.query("DELETE FROM app.life_events WHERE investor_id = ANY($1::text[])", [data.life_events.map((r) => r.investor_id)]);
    await tx.query("DELETE FROM app.contact_policy WHERE investor_id = ANY($1::text[])", [data.contact_policy.map((r) => r.investor_id)]);
    // FK order: sip_registry before instalments, offers before outcomes.
    for (const t of ["client_products", "sip_registry", "sip_instalments", "cashflow_events", "life_events", "interactions", "offers", "offer_outcomes", "contact_policy"] as const) {
      counts[t] = await bulk(tx, `app.${t}`, [...COLS[t]], pick(data[t], [...COLS[t]]));
    }
    // Public footprint so v_nav / transactions / investor_master see the retail cohort.
    if ((await tableExists(tx, "public.investor_master")) && (await tableExists(tx, "public.account_master")) && (await tableExists(tx, "public.holdings_pms")) && (await tableExists(tx, "public.transactions"))) {
      footprint = true;
      for (const t of ["investor_master", "account_master", "holdings_pms", "transactions"]) await tx.query(`DELETE FROM public.${t} WHERE source_id = $1`, [SYNTHETIC_SOURCE]);
      counts.public_investor_master = await bulk(tx, "public.investor_master",
        ["investor_id", "investor_name", "investor_type", "residential_status", "country_of_residence", "investor_classification", "kyc_status", "rm_user_id", "onboarding_date", "status", "source_id", "source_record_id", "last_updated"],
        retail.map((r) => [r.investor_id, r.name, "INDIVIDUAL", "RESIDENT", "IN", r.classification, "VERIFIED", r.rm_user_id, "2024-12-02", "ACTIVE", SYNTHETIC_SOURCE, r.investor_id, "2026-11-29T09:00:00+05:30"]));
      counts.public_account_master = await bulk(tx, "public.account_master",
        ["account_id", "investor_id", "account_type", "account_name", "portfolio_id", "open_date", "status", "base_currency", "source_id", "last_updated"],
        retail.map((r) => [`ACC${r.investor_id}`, r.investor_id, "PMS_DISCRETIONARY", `${r.name} - synthetic retail`, "PF01", "2024-12-02", "ACTIVE", "INR", SYNTHETIC_SOURCE, "2026-11-29T09:00:00+05:30"]));
      counts.public_holdings_pms = await bulk(tx, "public.holdings_pms",
        ["as_of_date", "account_id", "portfolio_id", "investor_id", "isin", "symbol", "quantity", "avg_cost", "cost_value", "price", "price_date", "market_value", "accrued_interest", "total_value", "weight_pct", "source_id"],
        snav.map((r) => [r.as_of_date, `ACC${r.investor_id}`, "PF01", r.investor_id, "SYNRET000001", "SYNRET", 1, r.nav, r.nav, r.nav, r.as_of_date, r.nav, 0, r.nav, 100, SYNTHETIC_SOURCE]));
      counts.public_transactions = await bulk(tx, "public.transactions",
        ["txn_id", "account_id", "portfolio_id", "investor_id", "trade_date", "settlement_date", "txn_type", "gross_amount", "net_amount", "narration", "source_id", "source_txn_ref"],
        stx.map((r, i) => [`SYNRET${String(i + 1).padStart(6, "0")}`, `ACC${r.investor_id}`, "PF01", r.investor_id, r.trade_date, r.trade_date,
          r.txn_type === "REDEMPTION" ? "CAPITAL_OUTFLOW" : r.txn_type, r.net_amount, r.net_amount, r.txn_type === "REDEMPTION" ? "Redemption (synthetic)" : "Synthetic retail flow", SYNTHETIC_SOURCE, `${r.investor_id}-${i}`]));
    }
  });
  writeFileSync(join(DIR, ".loaded"), new Date().toISOString() + "\n");
  return { skipped: false, counts, publicFootprint: footprint };
}
