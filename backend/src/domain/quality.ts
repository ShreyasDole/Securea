// Twin health: detectors for duplicates, conflicts, missing/stale data, reconciliation breaks,
// investor-restriction and risk-fit problems. Each finding carries its category so the
// answer-key test can score the detectors.
import { q } from "../db/client.js";
import { config } from "../config.js";
import { latestDate, monthEnds } from "./scope.js";
import { checkMandate } from "./mandate.js";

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

export async function riskFit(): Promise<Finding[]> {
  const asOf = await latestDate();
  const rows = await q<any>(
    `SELECT n.account_id, n.investor_id, r.max_equity_allocation_pct AS cap, r.risk_category,
            COALESCE(SUM(h.total_value) FILTER (WHERE h.asset_class = 'EQUITY'), 0) / MAX(n.nav) * 100 AS equity_pct
     FROM v_nav n JOIN v_current_risk r ON r.investor_id = n.investor_id
     LEFT JOIN v_holdings h ON h.account_id = n.account_id AND h.as_of_date = n.as_of_date
     WHERE n.as_of_date = $1 GROUP BY n.account_id, n.investor_id, r.max_equity_allocation_pct, r.risk_category`,
    [asOf],
  );
  return rows
    .filter((r: any) => r.cap != null && r.equity_pct > r.cap)
    .map((r: any) => ({
      category: "RISK_PROFILE_MISMATCH",
      key: `${r.investor_id} / ${r.account_id}`,
      severity: "high" as const,
      summary: `Equity is ${r.equity_pct.toFixed(1)}% of NAV against a ${r.risk_category} profile capped at ${r.cap}%.`,
    }));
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
  ]);
  const seen = new Set<string>();
  return parts.flat().filter((f) => {
    const k = f.category + "|" + f.key;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Findings visible for a set of accounts and investors. Instrument-level issues apply wherever the instrument is held. */
export async function scopedFindings(accountIds: string[], investorIds: string[]): Promise<Finding[]> {
  const symbols = (await q<{ symbol: string }>("SELECT DISTINCT symbol FROM v_holdings WHERE account_id = ANY($1::text[])", [accountIds])).map((r) => r.symbol);
  const idTokens = [...accountIds, ...investorIds];
  const instrumentLevel = new Set(["MISSING_PRICE", "MISSING_VALUE"]);
  return (await allFindings()).filter((x) =>
    instrumentLevel.has(x.category) ? symbols.some((t) => x.key.includes(t)) || idTokens.some((t) => x.key.includes(t)) : idTokens.some((t) => x.key.includes(t)),
  );
}
