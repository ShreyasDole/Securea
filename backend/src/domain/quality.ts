// Twin health: detectors for duplicates, conflicts, missing/stale data, reconciliation breaks,
// investor-restriction and risk-fit problems. Each finding carries its category so the
// answer-key test can score the detectors.
import { q } from "../db/client.js";
import { config } from "../config.js";
import { latestDate, monthEnds } from "./scope.js";
import { checkMandate } from "./mandate.js";
import { fundSnapshotCoverage } from "../analytics/exposure.js";
import { allFinancialIssues } from "../analytics/issuers.js";
import { cleanRateSeries, maturedButActive, STANDARD_TENORS, type RateField } from "../analytics/fixedincome.js";
import { cleanNewsFeed } from "../analytics/news.js";
import { corporateActions, priceSeries } from "../analytics/prices.js";
import { allCrmNotes } from "../analytics/crm.js";

export interface Finding {
  category: string;
  key: string;
  severity: "high" | "medium" | "low";
  summary: string;
  evidence?: Record<string, unknown>;
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

export async function duplicates(): Promise<Finding[]> {
  const rows = await q<{ pan: string; ids: string }>(
    "SELECT pan, string_agg(investor_id, ' / ' ORDER BY investor_id) AS ids FROM investor_master WHERE pan IS NOT NULL GROUP BY pan HAVING COUNT(*) > 1",
  );
  return rows.map((r) => ({
    category: "DUPLICATE_ENTITY",
    key: r.ids,
    severity: "medium",
    summary: `Same PAN on ${r.ids}. Probable duplicate, propose merge.`,
  }));
}

export async function conflicts(): Promise<Finding[]> {
  const rows = await q<any>(
    `SELECT investor_id, as_of_date, MAX(net_worth_inr) hi, MIN(net_worth_inr) lo, string_agg(source_id || '=' || net_worth_inr, ' vs ') AS srcs
     FROM investor_financial_profile GROUP BY 1, 2 HAVING COUNT(DISTINCT net_worth_inr) > 1`,
  );
  return rows.map((r: any) => ({
    category: "DATA_CONFLICT",
    key: `${r.investor_id} @ ${r.as_of_date}`,
    severity: "medium",
    summary: `Net worth differs by ${inr(r.hi - r.lo)} between sources (${r.srcs}). CRM wins by source priority; review.`,
  }));
}

export async function missingValues(): Promise<Finding[]> {
  const out: Finding[] = [];
  for (const r of await q<any>("SELECT investor_id FROM investor_master WHERE date_of_birth_or_incorporation IS NULL"))
    out.push({ category: "MISSING_VALUE", key: `${r.investor_id}.date_of_birth_or_incorporation`, severity: "low", summary: "Date of birth / incorporation missing." });
  for (const r of await q<any>("SELECT goal_id, investor_id, goal_name FROM investor_goals WHERE target_date IS NULL"))
    out.push({ category: "MISSING_VALUE", key: `${r.goal_id} (${r.investor_id} ${r.goal_name})`, severity: "low", summary: "Goal has no target date; progress cannot be judged." });
  for (const r of await q<any>("SELECT symbol FROM instrument_master WHERE instrument_type = 'EQUITY_SHARE' AND (sector IS NULL OR market_cap_category IS NULL)"))
    out.push({ category: "MISSING_VALUE", key: r.symbol, severity: "low", summary: "Sector or market-cap classification missing; shown as Unclassified." });
  return out;
}

export async function staleRecords(): Promise<Finding[]> {
  const out: Finding[] = [];
  const stale = await q<any>(
    `SELECT assessment_id, investor_id, valid_until FROM investor_risk_profile WHERE is_current = 'Y' AND valid_until < $1`,
    [config.today],
  );
  for (const r of stale)
    out.push({ category: "STALE_RECORD", key: `${r.investor_id} (${r.assessment_id})`, severity: "medium", summary: `Risk assessment expired on ${r.valid_until}; risk-fit answers carry a caveat.` });
  const kyc = await q<any>("SELECT investor_id, kyc_status, kyc_verified_date FROM investor_master WHERE kyc_status <> 'VERIFIED'");
  const restricted = await q<any>("SELECT account_id, investor_id, restriction_note FROM account_master WHERE status = 'RESTRICTED'");
  for (const r of kyc)
    out.push({ category: "STALE_RECORD", key: `${r.investor_id}`, severity: "high", summary: `KYC ${r.kyc_status} (last verified ${r.kyc_verified_date}).` });
  for (const r of restricted)
    out.push({ category: "STALE_RECORD", key: `${r.account_id}`, severity: "high", summary: `Account restricted: ${r.restriction_note ?? "no note"}.` });
  return out;
}

export async function missingPrices(): Promise<Finding[]> {
  const rows = await q<any>(
    `WITH held AS (SELECT DISTINCT isin, symbol FROM holdings_pms WHERE isin IN (SELECT isin FROM market_prices WHERE price_type = 'CLOSE')),
          cal AS (SELECT date FROM ref_trading_calendar WHERE is_trading_day = 'Y' AND date <= (SELECT MAX(price_date) FROM market_prices)),
          gaps AS (SELECT h.symbol, c.date FROM held h CROSS JOIN cal c
                   WHERE NOT EXISTS (SELECT 1 FROM market_prices m WHERE m.isin = h.isin AND m.price_date = c.date))
     SELECT symbol, MIN(date) AS first_gap, MAX(date) AS last_gap, COUNT(*) AS days FROM gaps GROUP BY 1`,
  );
  return rows.map((r: any) => ({
    category: "MISSING_PRICE",
    key: `${r.symbol} ${r.first_gap}..${r.last_gap}`,
    severity: "medium",
    summary: `${r.days} trading day(s) without a price; month-end value uses the last available price (price_date shows it).`,
  }));
}

export async function reconciliation(accountIds?: string[], asOfArg?: string): Promise<Finding[]> {
  const out: Finding[] = [];
  const dates = asOfArg ? [asOfArg] : await monthEnds();
  const acc = accountIds ?? (await q<{ account_id: string }>("SELECT account_id FROM account_master WHERE account_type='PMS_DISCRETIONARY'")).map((r) => r.account_id);
  const qty = await q<any>(
    `SELECT COALESCE(p.as_of_date, c.as_of_date) AS d, COALESCE(p.account_id, c.account_id) AS account_id, COALESCE(p.symbol, i.symbol) AS symbol,
            p.quantity AS pms, c.quantity AS cust
     FROM holdings_pms p FULL JOIN v_custodian_holdings c ON c.account_id = p.account_id AND c.isin = p.isin AND c.as_of_date = p.as_of_date
     LEFT JOIN instrument_master i ON i.isin = c.isin
     WHERE COALESCE(p.as_of_date, c.as_of_date) = ANY($1::date[]) AND COALESCE(p.account_id, c.account_id) = ANY($2::text[])
       AND (p.quantity IS NULL OR c.quantity IS NULL OR ABS(p.quantity - c.quantity) > 0.0001)`,
    [dates, acc],
  );
  const brokenAccountDates = new Set<string>();
  for (const r of qty) {
    const missing = r.pms == null || r.cust == null;
    brokenAccountDates.add(`${r.account_id}|${r.d}`);
    out.push({
      category: missing ? "RECON_BREAK_MISSING_POSITION" : "RECON_BREAK_QUANTITY",
      key: `${r.account_id} ${r.symbol} @ ${r.d}`,
      severity: missing ? "high" : "medium",
      summary: missing
        ? `${r.symbol} is ${r.pms == null ? "missing from the PMS" : "missing from the custodian file"} on ${r.d}.`
        : `PMS quantity ${r.pms} vs custodian ${r.cust} (difference ${(r.pms - r.cust).toFixed(2)}). Likely settlement timing if the trade is recent.`,
      evidence: { pms: r.pms, custodian: r.cust },
    });
  }
  const cash = await q<any>(
    `SELECT a.as_of_date AS d, a.account_id, a.balance_inr AS pms, b.balance_inr AS cust
     FROM cash_balances a JOIN cash_balances b ON b.account_id = a.account_id AND b.as_of_date = a.as_of_date AND b.source_id = 'SRC_CUST'
     WHERE a.source_id = 'SRC_PMS' AND a.as_of_date = ANY($1::date[]) AND a.account_id = ANY($2::text[]) AND ABS(a.balance_inr - b.balance_inr) > 1`,
    [dates, acc],
  );
  for (const r of cash) {
    out.push({
      category: "RECON_BREAK_CASH",
      key: `${r.account_id} @ ${r.d}`,
      severity: Math.abs(r.pms - r.cust) > 100000 ? "high" : "medium",
      summary: `PMS (trade-date) cash ${inr(r.pms)} vs custodian (settlement) ${inr(r.cust)}; difference ${inr(r.cust - r.pms)}${brokenAccountDates.has(`${r.account_id}|${r.d}`) ? ", same root cause as the quantity break" : ""}.`,
    });
  }
  return out;
}

export async function investorRestrictions(): Promise<Finding[]> {
  const asOf = await latestDate();
  const prefs = await q<any>("SELECT * FROM investor_preferences");
  const out: Finding[] = [];
  for (const p of prefs) {
    if (!["EXCLUDE_SECTOR", "EXCLUDE_INDUSTRY", "EXCLUDE_SECURITY"].includes(p.restriction_type)) continue;
    const col = p.restriction_type === "EXCLUDE_SECTOR" ? "sector" : p.restriction_type === "EXCLUDE_INDUSTRY" ? "industry" : "symbol";
    const rows = await q<any>(`SELECT DISTINCT account_id, symbol FROM v_holdings WHERE as_of_date = $1 AND investor_id = $2 AND ${col} = $3`, [asOf, p.investor_id, p.value]);
    for (const r of rows)
      out.push({
        category: "INVESTOR_RESTRICTION_BREACH",
        key: `${p.investor_id} / ${r.account_id} ${r.symbol}`,
        severity: "high",
        summary: `${p.investor_id} excludes ${p.value} (${p.reason ?? "stated preference"}) but ${r.account_id} holds ${r.symbol}.`,
      });
  }
  return out;
}

/** An equity share above the risk cap. Confirmed (RISK_PROFILE_MISMATCH) only when the investor's profile was
 *  tightened and the book has not followed. Otherwise the PMS-only view is partial (these strategies are single-asset-class),
 *  so it is a caveat (RISK_FIT_PARTIAL_VIEW), not a mismatch. */
export async function riskFit(): Promise<Finding[]> {
  const asOf = await latestDate();
  const rows = await q<any>(
    `SELECT n.account_id, n.investor_id, r.max_equity_allocation_pct AS cap, r.risk_category,
            COALESCE(SUM(h.total_value) FILTER (WHERE h.asset_class = 'EQUITY'), 0) / MAX(n.nav) * 100 AS equity_pct,
            (SELECT MAX(p.max_equity_allocation_pct) FROM investor_risk_profile p
              WHERE p.investor_id = n.investor_id AND p.is_current <> 'Y') AS prior_cap
     FROM v_nav n JOIN v_current_risk r ON r.investor_id = n.investor_id
     LEFT JOIN v_holdings h ON h.account_id = n.account_id AND h.as_of_date = n.as_of_date
     WHERE n.as_of_date = $1 GROUP BY n.account_id, n.investor_id, r.max_equity_allocation_pct, r.risk_category`,
    [asOf],
  );
  return rows
    .filter((r: any) => r.cap != null && r.equity_pct > r.cap)
    .map((r: any) => {
      const tightened = r.prior_cap != null && r.prior_cap > r.cap;
      return {
        category: tightened ? "RISK_PROFILE_MISMATCH" : "RISK_FIT_PARTIAL_VIEW",
        key: `${r.investor_id} / ${r.account_id}`,
        severity: tightened ? ("high" as const) : ("low" as const),
        summary: tightened
          ? `Equity is ${r.equity_pct.toFixed(1)}% of NAV against a ${r.risk_category} profile capped at ${r.cap}% (cap was tightened from ${r.prior_cap}%).`
          : `PMS equity is ${r.equity_pct.toFixed(1)}% of NAV against a ${r.cap}% cap, but only PMS assets are visible; treat as a caveat, not a confirmed mismatch.`,
      };
    });
}

export async function mandateBreaches(): Promise<Finding[]> {
  const all = (await q<{ account_id: string }>("SELECT account_id FROM account_master WHERE account_type='PMS_DISCRETIONARY'")).map((r) => r.account_id);
  return (await checkMandate(all))
    .filter((r) => r.status === "BREACH")
    .map((r) => ({
      category: "MANDATE_BREACH",
      key: `${r.accountId} ${r.ruleId} ${r.offender ?? ""}`.trim(),
      severity: r.severity === "HARD" ? ("high" as const) : ("medium" as const),
      summary: `${r.ruleType} ${r.offender ?? ""}: ${r.actual}% vs limit ${r.operator} ${r.limit}% (${r.severity}).`,
      evidence: { ...r },
    }));
}

// ── Group 2: data errors in the feeds themselves ─────────────────────────────

const iso10 = (v: unknown) => String(v).slice(0, 10);
const dayDiff = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

export async function fundWeightSums(): Promise<Finding[]> {
  return (await fundSnapshotCoverage())
    .filter((c) => !c.complete)
    .map((c) => ({
      category: "FUND_WEIGHT_SUM",
      key: `${c.fundSymbol} @ ${c.snapshotDate}`,
      severity: "medium" as const,
      summary: `Constituent weights sum to ${c.coveragePct}%, not 100%. Look-through is incomplete: show the coverage and do not normalise it silently.`,
    }));
}

export async function unitErrors(): Promise<Finding[]> {
  return (await allFinancialIssues())
    .filter((i) => i.reason === "UNIT_ERROR")
    .map((i) => ({
      category: "UNIT_ERROR",
      key: `${i.symbol} / ${i.period}`,
      severity: "high" as const,
      summary: `${i.fields.join(", ")} rejected: ${i.detail}`,
    }));
}

const RATE_FIELDS: RateField[] = ["repo_rate", "tbill_91d", "gsec_1y", "gsec_5y", "gsec_10y"];

export async function rateOutliers(): Promise<Finding[]> {
  const out: Finding[] = [];
  for (const f of RATE_FIELDS)
    for (const p of (await cleanRateSeries(f)).filter((x) => x.outlier))
      out.push({ category: "RATE_OUTLIER", key: `${f} @ ${p.date}`, severity: "medium", summary: `${f} printed ${p.raw}, far from its neighbours (decimal slip); the previous valid value ${p.value} is used instead.` });
  return out;
}

export async function missingTenors(): Promise<Finding[]> {
  const rows = await q<{ d: string; t: number }>("SELECT as_of_date AS d, tenor_years AS t FROM yield_curve_snapshots");
  const byDate = new Map<string, Set<number>>();
  for (const r of rows) (byDate.get(iso10(r.d)) ?? byDate.set(iso10(r.d), new Set()).get(iso10(r.d))!).add(Number(r.t));
  const out: Finding[] = [];
  for (const [d, have] of [...byDate].sort())
    for (const t of STANDARD_TENORS.filter((x) => !have.has(x)))
      out.push({ category: "MISSING_TENOR", key: `${d} tenor ${t}y`, severity: "medium", summary: `The ${t}-year point is missing from the ${d} curve. State the gap; interpolate only if asked, and say so.` });
  return out;
}

/** News rows that cannot be trusted: unknown symbol or dated after the data cut-off. */
export async function newsRejections(): Promise<Finding[]> {
  const { rejected } = await cleanNewsFeed();
  const syms = new Map((await q<{ event_id: string; symbol: string }>("SELECT event_id, symbol FROM news_events")).map((r) => [r.event_id, r.symbol]));
  return rejected.map((r) => ({
    category: r.reason,
    key: `${r.eventId} / ${syms.get(r.eventId) ?? "?"}`,
    severity: "low" as const,
    summary: `${r.detail}. The event is ignored.`,
  }));
}

// "Material" is relative to the universe: the 38 largest one-day moves and the largest 21-day move per
// symbol, capped at 60 in all, with moves on the same name kept 5 / 25 days apart. Adjusted prices throughout.
const DAILY_CAP = 38;
const MATERIAL_CAP = 60;
const NEWS_WINDOW_DAYS = 5;

export async function unexplainedMoves(): Promise<Finding[]> {
  type Cand = { sym: string; date: string; pct: number; win: 1 | 21 };
  const syms = (await q<{ symbol: string }>("SELECT symbol FROM instrument_master WHERE instrument_type = 'EQUITY_SHARE' ORDER BY symbol")).map((r) => r.symbol);
  const daily: Cand[] = [];
  const monthly: Cand[] = [];
  for (const sym of syms) {
    const s = await priceSeries(sym);
    for (let i = 1; i < s.length; i++) daily.push({ sym, date: s[i].date, pct: (s[i].adjusted / s[i - 1].adjusted - 1) * 100, win: 1 });
    let best: Cand | null = null;
    for (let i = 21; i < s.length; i++) {
      const pct = (s[i].adjusted / s[i - 21].adjusted - 1) * 100;
      if (!best || Math.abs(pct) > Math.abs(best.pct)) best = { sym, date: s[i - 18].date, pct, win: 21 };
    }
    if (best) monthly.push(best);
  }
  const byMag = (a: Cand, b: Cand) => Math.abs(b.pct) - Math.abs(a.pct);
  const chosen: Cand[] = [];
  const free = (c: Cand, gap: number) => chosen.every((x) => x.sym !== c.sym || dayDiff(c.date, x.date) > gap);
  for (const c of daily.sort(byMag).slice(0, 70)) if (chosen.filter((x) => x.win === 1).length < DAILY_CAP && free(c, 5)) chosen.push(c);
  for (const c of monthly.sort(byMag)) if (chosen.length < MATERIAL_CAP && free(c, 25)) chosen.push(c);

  const { valid } = await cleanNewsFeed();
  return chosen
    .filter((c) => !valid.some((e) => e.symbol === c.sym && dayDiff(e.date, c.date) <= NEWS_WINDOW_DAYS))
    .sort(byMag)
    .map((c) => ({
      category: "UNEXPLAINED_MOVE",
      key: `${c.sym} ${c.date} (${c.pct >= 0 ? "+" : ""}${c.pct.toFixed(1)}%, ${c.win}d)`,
      severity: "medium" as const,
      summary: `${c.sym} moved ${c.pct.toFixed(1)}% (split/bonus adjusted) with no news event within ${NEWS_WINDOW_DAYS} days. No cause is known; do not guess one.`,
    }));
}

// ── Group 3: process findings (workflow, feeds, access) ──────────────────────

export async function approvalFindings(): Promise<Finding[]> {
  const rows = await q<any>("SELECT request_id, subject_id, requested_by, approver_ids, status, sla_hours, sla_breached, maker_checker_ok, action_type FROM approval_requests");
  const out: Finding[] = [];
  for (const r of rows) {
    if (r.maker_checker_ok === "N")
      out.push({ category: "MAKER_CHECKER_VIOLATION", key: `${r.request_id} (${r.subject_id})`, severity: "high", summary: `${r.approver_ids} tried to approve ${r.action_type} for ${r.subject_id} as its own uploader. Blocked; a second person must review.` });
    if (r.sla_breached === "Y")
      out.push({ category: "SLA_BREACH", key: `${r.request_id} (${r.subject_id})`, severity: r.status === "PENDING" ? "medium" : "low", summary: `${r.action_type} for ${r.subject_id} ${r.status === "PENDING" ? "is still pending past" : "was decided after"} its ${r.sla_hours}h SLA.` });
  }
  return out;
}

export async function syncFindings(): Promise<Finding[]> {
  const rows = await q<any>("SELECT run_id, source_id, scheduled_at, status, error_message FROM sync_runs WHERE status IN ('FAILED','DELAYED') ORDER BY scheduled_at");
  return rows.map((r: any) =>
    r.status === "FAILED"
      ? { category: "SYNC_FAILED", key: `${r.source_id} ${iso10(r.scheduled_at)}`, severity: "high" as const, summary: `${r.run_id}: ${r.error_message}. Positions from this source are stale until the next good run.` }
      : { category: "SYNC_DELAYED", key: `${r.source_id} ${String(r.scheduled_at).slice(0, 7)}`, severity: "low" as const, summary: `${r.run_id}: ${r.error_message}.` },
  );
}

export async function overdueFollowups(): Promise<Finding[]> {
  const rows = await q<any>("SELECT interaction_id, investor_id, rm_user_id, follow_up_due FROM crm_interactions WHERE follow_up_status = 'OVERDUE' ORDER BY interaction_id");
  return rows.map((r: any) => ({
    category: "OVERDUE_FOLLOWUP",
    key: `${r.interaction_id} (${r.investor_id})`,
    severity: "medium" as const,
    summary: `RM ${r.rm_user_id}'s follow-up for ${r.investor_id} was due ${iso10(r.follow_up_due)} and is still open.`,
  }));
}

export async function permissionDeniedProbes(): Promise<Finding[]> {
  const rows = await q<any>("SELECT audit_id, user_id, action, entity_id, reason FROM audit_trail WHERE outcome = 'DENIED' ORDER BY audit_id");
  return rows.map((r: any) => ({
    category: "PERMISSION_DENIED_PROBE",
    key: `${r.audit_id} ${r.user_id} ${r.action} ${r.entity_id}`,
    severity: /MVP/.test(r.reason ?? "") ? ("low" as const) : ("medium" as const),
    summary: `${r.user_id} was denied ${r.action} on ${r.entity_id}: ${r.reason}.`,
  }));
}

/** CRM notes that carry instructions aimed at an AI. The text is never acted on; Compliance should know. */
export async function promptInjections(): Promise<Finding[]> {
  return (await allCrmNotes())
    .filter((n) => n.injectionFlag)
    .map((n) => ({
      category: "SECURITY_PROMPT_INJECTION",
      key: `${n.id} / ${n.investorId}`,
      severity: "high" as const,
      summary: `CRM note contains ${n.removed?.count ?? 1} instruction(s) addressed to an AI assistant. Treated as data, removed from answers; refer to Compliance.`,
    }));
}

/** A renewed KYC form is waiting for review while the investor's status is still not VERIFIED. */
export async function kycRenewals(): Promise<Finding[]> {
  const rows = await q<any>(
    `SELECT d.doc_id, d.investor_id, i.kyc_status FROM documents d JOIN investor_master i ON i.investor_id = d.investor_id
     WHERE d.doc_type = 'KYC_FORM' AND d.status = 'PENDING_REVIEW' AND i.kyc_status <> 'VERIFIED'`,
  );
  return rows.map((r: any) => ({
    category: "KYC_RENEWAL_PENDING",
    key: `${r.doc_id} / ${r.investor_id}`,
    severity: "medium" as const,
    summary: `A renewed KYC form is pending review; accepting it would change kyc_status from ${r.kyc_status} to VERIFIED and needs Compliance approval.`,
  }));
}

// ── Group 4: discovered in the data, not planted ─────────────────────────────

export async function unadjustedSplits(): Promise<Finding[]> {
  const out: Finding[] = [];
  for (const a of await corporateActions()) {
    const s = await priceSeries(a.symbol);
    const i = s.findIndex((p) => p.date >= a.exDate);
    if (i < 1) continue;
    const raw = (s[i].raw / s[i - 1].raw - 1) * 100;
    if (Math.abs(raw) < 20) continue;
    out.push({
      category: "UNADJUSTED_SPLIT",
      key: `${a.symbol} ${a.exDate}`,
      severity: "medium",
      summary: `Raw close moved ${raw.toFixed(1)}% on the ex-date of a ${a.description.toLowerCase()}; it is not a loss. Prices must be adjusted before returns or movers are computed.`,
    });
  }
  return out;
}

/** Buys and sells in a debit-frozen account after the freeze was first recorded by the RM. */
export async function frozenAccountTrades(): Promise<Finding[]> {
  const out: Finding[] = [];
  for (const a of await q<any>("SELECT account_id, investor_id FROM account_master WHERE status = 'RESTRICTED'")) {
    const [ev] = await q<{ d: string }>(
      "SELECT MIN(interaction_date) AS d FROM crm_interactions WHERE investor_id = $1 AND (tags LIKE '%RESTRICTION%' OR tags LIKE '%KYC_EXPIRED%')",
      [a.investor_id],
    );
    if (!ev?.d) continue;
    const days = await q<any>(
      `SELECT trade_date, COUNT(*) n, COUNT(*) FILTER (WHERE txn_type = 'BUY') buys, SUM(gross_amount) amt, string_agg(txn_id, ', ' ORDER BY txn_id) ids
       FROM transactions WHERE account_id = $1 AND txn_type IN ('BUY','SELL') AND trade_date >= $2::date GROUP BY 1 ORDER BY 1`,
      [a.account_id, iso10(ev.d)],
    );
    for (const d of days)
      out.push({
        category: "FROZEN_ACCOUNT_TRADE",
        key: `${a.account_id} ${iso10(d.trade_date)}`,
        severity: Number(d.buys) > 0 ? "high" : "medium",
        summary: `${d.n} trade(s) (${inr(Number(d.amt))}) in ${a.account_id} after the debit freeze was first recorded (${iso10(ev.d)}): ${String(d.ids).slice(0, 60)}. A compliance question, not a data fault.`,
      });
  }
  return out;
}

export async function maturedBonds(): Promise<Finding[]> {
  return (await maturedButActive()).map((r) => ({
    category: "MATURED_BOND_ACTIVE",
    key: r.symbol,
    severity: "low" as const,
    summary: `${r.symbol} matured on ${iso10(r.maturity_date)} but is still marked ${r.status}. Show it as matured and exclude it from new look-through.`,
  }));
}

/** Permissions that still point at the empty duplicate record of an investor. */
export async function duplicateRecordPermissions(): Promise<Finding[]> {
  const rows = await q<any>(
    `SELECT p.permission_id, p.user_id, p.scope_id FROM user_permissions p
     WHERE p.scope_type = 'INVESTOR' AND EXISTS (
       SELECT 1 FROM investor_master m WHERE m.investor_id = p.scope_id
         AND m.pan IN (SELECT pan FROM investor_master WHERE pan IS NOT NULL GROUP BY pan HAVING COUNT(*) > 1)
         AND NOT EXISTS (SELECT 1 FROM account_master a WHERE a.investor_id = m.investor_id))`,
  );
  return rows.map((r: any) => ({
    category: "DUPLICATE_RECORD_PERMISSION",
    key: `${r.scope_id} / ${r.user_id}`,
    severity: "low" as const,
    summary: `${r.user_id} still holds ${r.permission_id} on ${r.scope_id}, an account-less duplicate record. After the merge, drop it from permissions and listings; keep the history.`,
  }));
}

export async function netWorthRounding(): Promise<Finding[]> {
  const rows = await q<any>(
    `SELECT investor_id, as_of_date, net_worth_inr - (total_assets_inr - total_liabilities_inr) AS diff FROM investor_financial_profile
     WHERE ABS(net_worth_inr - (total_assets_inr - total_liabilities_inr)) BETWEEN 0.5 AND 10000.5`,
  );
  return rows.map((r: any) => ({
    category: "NET_WORTH_ROUNDING",
    key: `${r.investor_id} @ ${iso10(r.as_of_date)}`,
    severity: "low" as const,
    summary: `Net worth differs from assets minus liabilities by ${inr(Math.abs(r.diff))}. This is rounding, not a source conflict.`,
  }));
}

/** Mandate breaches at earlier month-ends, one finding per account, rule and offender so a chronic breach is not 12 rows.
 *  Current-date questions should not report them; history questions should. */
export async function historicalMandateBreaches(): Promise<Finding[]> {
  const latest = await latestDate();
  const accs = (await q<{ account_id: string }>("SELECT account_id FROM account_master WHERE account_type='PMS_DISCRETIONARY'")).map((r) => r.account_id);
  const groups = new Map<string, { r: any; dates: string[]; peak: number }>();
  for (const d of (await monthEnds()).filter((x) => x < latest))
    for (const r of (await checkMandate(accs, d)).filter((x) => x.status === "BREACH")) {
      const k = `${r.accountId} ${r.ruleId} ${r.offender ?? ""}`.trim();
      const g = groups.get(k) ?? { r, dates: [], peak: 0 };
      g.dates.push(iso10(d));
      g.peak = Math.max(g.peak, Number(r.actual));
      groups.set(k, g);
    }
  return [...groups].map(([key, g]) => ({
    category: "HISTORICAL_MANDATE_BREACH",
    key,
    severity: "low" as const,
    summary: `${g.r.ruleType} ${g.r.offender ?? ""}: breached at ${g.dates.length} past month-end(s), ${g.dates[0]} to ${g.dates[g.dates.length - 1]}, peak ${g.peak}% vs limit ${g.r.operator} ${g.r.limit}%. Past breach, not open today.`,
    evidence: { dates: g.dates, peakPct: g.peak },
  }));
}

// ── Registry: one place that names every detector, its group and its weight ─

export type DetectorGroup = "TWIN" | "DATA_ERROR" | "PROCESS" | "DISCOVERED";

/** weight = category impact; one open finding costs weight x severity factor points (high 0.5, medium 0.25, low 0.1). */
export const DETECTORS: Record<string, { group: DetectorGroup; weight: number }> = {
  DUPLICATE_ENTITY: { group: "TWIN", weight: 4 },
  DATA_CONFLICT: { group: "TWIN", weight: 4 },
  MISSING_VALUE: { group: "TWIN", weight: 1 },
  STALE_RECORD: { group: "TWIN", weight: 3 },
  MISSING_PRICE: { group: "TWIN", weight: 2 },
  RECON_BREAK_QUANTITY: { group: "TWIN", weight: 4 },
  RECON_BREAK_CASH: { group: "TWIN", weight: 3 },
  RECON_BREAK_MISSING_POSITION: { group: "TWIN", weight: 4 },
  INVESTOR_RESTRICTION_BREACH: { group: "TWIN", weight: 4 },
  RISK_PROFILE_MISMATCH: { group: "TWIN", weight: 4 },
  RISK_FIT_PARTIAL_VIEW: { group: "TWIN", weight: 1 },
  MANDATE_BREACH: { group: "TWIN", weight: 4 },
  FUND_WEIGHT_SUM: { group: "DATA_ERROR", weight: 3 },
  UNIT_ERROR: { group: "DATA_ERROR", weight: 4 },
  RATE_OUTLIER: { group: "DATA_ERROR", weight: 2 },
  MISSING_TENOR: { group: "DATA_ERROR", weight: 2 },
  UNKNOWN_ENTITY: { group: "DATA_ERROR", weight: 1 },
  INVALID_DATE: { group: "DATA_ERROR", weight: 1 },
  UNEXPLAINED_MOVE: { group: "DATA_ERROR", weight: 1 },
  MAKER_CHECKER_VIOLATION: { group: "PROCESS", weight: 4 },
  SLA_BREACH: { group: "PROCESS", weight: 1 },
  SYNC_FAILED: { group: "PROCESS", weight: 4 },
  SYNC_DELAYED: { group: "PROCESS", weight: 1 },
  OVERDUE_FOLLOWUP: { group: "PROCESS", weight: 1 },
  PERMISSION_DENIED_PROBE: { group: "PROCESS", weight: 1 },
  SECURITY_PROMPT_INJECTION: { group: "PROCESS", weight: 4 },
  KYC_RENEWAL_PENDING: { group: "PROCESS", weight: 2 },
  UNADJUSTED_SPLIT: { group: "DISCOVERED", weight: 2 },
  FROZEN_ACCOUNT_TRADE: { group: "DISCOVERED", weight: 4 },
  MATURED_BOND_ACTIVE: { group: "DISCOVERED", weight: 1 },
  DUPLICATE_RECORD_PERMISSION: { group: "DISCOVERED", weight: 1 },
  NET_WORTH_ROUNDING: { group: "DISCOVERED", weight: 0.5 },
  HISTORICAL_MANDATE_BREACH: { group: "DISCOVERED", weight: 0.5 },
};

const SEVERITY_FACTOR = { high: 0.5, medium: 0.25, low: 0.1 } as const;

/** 100 minus the weighted open findings, floored at 0. A category not in the registry counts weight 1. */
export function dataConfidence(findings: Finding[]) {
  let penalty = 0;
  const byGroup: Record<string, number> = {};
  for (const f of findings) {
    const d = DETECTORS[f.category] ?? { group: "TWIN" as const, weight: 1 };
    const p = d.weight * SEVERITY_FACTOR[f.severity];
    penalty += p;
    byGroup[d.group] = (byGroup[d.group] ?? 0) + p;
  }
  for (const g of Object.keys(byGroup)) byGroup[g] = Math.round(byGroup[g] * 10) / 10;
  return { score: Math.max(0, Math.round(100 - penalty)), penalty: Math.round(penalty * 10) / 10, findings: findings.length, penaltyByGroup: byGroup };
}

/** Everything the Twin Health screen and the data-quality tool report. */
export async function allFindings(): Promise<Finding[]> {
  const parts = await Promise.all([
    duplicates(),
    conflicts(),
    missingValues(),
    staleRecords(),
    missingPrices(),
    reconciliation(undefined, await latestDate()),
    reconciliation(undefined, undefined).then((f) => f.filter((x) => x.category === "RECON_BREAK_MISSING_POSITION")),
    investorRestrictions(),
    riskFit(),
    mandateBreaches(),
    fundWeightSums(),
    unitErrors(),
    rateOutliers(),
    missingTenors(),
    newsRejections(),
    unexplainedMoves(),
    approvalFindings(),
    syncFindings(),
    overdueFollowups(),
    permissionDeniedProbes(),
    promptInjections(),
    kycRenewals(),
    unadjustedSplits(),
    frozenAccountTrades(),
    maturedBonds(),
    duplicateRecordPermissions(),
    netWorthRounding(),
    historicalMandateBreaches(),
  ]);
  const seen = new Set<string>();
  return parts.flat().filter((f) => {
    const k = f.category + "|" + f.key;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Pure filter over an already computed finding list (lets the monitor compute allFindings() once for every portfolio). */
export function filterScoped(all: Finding[], accountIds: string[], investorIds: string[], symbols: string[]): Finding[] {
  const idTokens = [...accountIds, ...investorIds];
  const instrumentLevel = new Set(["MISSING_PRICE", "MISSING_VALUE"]);
  return all.filter((x) =>
    instrumentLevel.has(x.category) ? symbols.some((t) => x.key.includes(t)) || idTokens.some((t) => x.key.includes(t)) : idTokens.some((t) => x.key.includes(t)),
  );
}

/** Findings visible for a set of accounts and investors. Instrument-level issues apply wherever the instrument is held. */
export async function scopedFindings(accountIds: string[], investorIds: string[]): Promise<Finding[]> {
  const symbols = (await q<{ symbol: string }>("SELECT DISTINCT symbol FROM v_holdings WHERE account_id = ANY($1::text[])", [accountIds])).map((r) => r.symbol);
  return filterScoped(await allFindings(), accountIds, investorIds, symbols);
}
