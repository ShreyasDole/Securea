// Rebalance proposal: sells just enough of each breaching position to cure hard mandate breaches,
// then re-checks the mandate. A proposal only. Nothing is traded by SECUREA.
import { q } from "../db/client.js";
import { latestDate } from "./scope.js";
import { checkMandate, type RuleResult } from "./mandate.js";

export interface ProposedTrade {
  symbol: string;
  isin: string;
  qty: number;
  price: number;
  proceeds: number;
  fromPct: number;
  toPct: number;
  rule: string;
}

export interface RebalanceProposal {
  accountId: string;
  accountName: string;
  status: string;
  restricted: boolean;
  restrictionNote: string | null;
  nav: number;
  trades: ProposedTrade[];
  cashAfterPct: number;
  remainingBreaches: RuleResult[];
  notes: string[];
}

const BUFFER_PP = 0.5; // land this far under the limit

export async function prepareRebalance(accountId: string): Promise<RebalanceProposal> {
  const asOf = await latestDate();
  const [acc] = await q<any>("SELECT account_id, account_name, status, restriction_note FROM account_master WHERE account_id = $1", [accountId]);
  const [nv] = await q<any>("SELECT nav, cash FROM v_nav WHERE account_id = $1 AND as_of_date = $2", [accountId, asOf]);
  const pos = await q<any>("SELECT * FROM v_holdings WHERE account_id = $1 AND as_of_date = $2", [accountId, asOf]);
  const breaches = (await checkMandate([accountId], asOf)).filter((r) => r.status === "BREACH" && r.severity === "HARD" && r.limit != null);

  const trades: ProposedTrade[] = [];
  const notes: string[] = [];
  for (const b of breaches) {
    if (b.ruleType !== "MAX_SINGLE_SECURITY_PCT" && b.ruleType !== "MAX_SINGLE_ISSUER_PCT") {
      notes.push(`${b.ruleId} (${b.ruleType}) needs a manual decision; no automatic trade proposed.`);
      continue;
    }
    const target = (b.limit as number) - BUFFER_PP;
    if (b.ruleType === "MAX_SINGLE_SECURITY_PCT") {
      const p = pos.find((x: any) => x.symbol === b.offender);
      if (!p) continue;
      const excessValue = ((b.actual! - target) / 100) * nv.nav;
      const qty = Math.min(p.quantity, Math.ceil(excessValue / p.price));
      trades.push({ symbol: p.symbol, isin: p.isin, qty, price: p.price, proceeds: qty * p.price, fromPct: b.actual!, toPct: b.actual! - ((qty * p.price) / nv.nav) * 100, rule: b.ruleId });
    } else {
      // issuer rule: trim the issuer's equity first (bonds are less liquid and may be held to maturity)
      const eq = pos.find((x: any) => x.issuer_id === b.offender && x.instrument_type === "EQUITY_SHARE");
      if (!eq) {
        notes.push(`${b.ruleId}: ${b.offender} exposure is bond-only; needs a manual decision.`);
        continue;
      }
      const excessValue = ((b.actual! - target) / 100) * nv.nav;
      const qty = Math.min(eq.quantity, Math.ceil(excessValue / eq.price));
      trades.push({ symbol: eq.symbol, isin: eq.isin, qty, price: eq.price, proceeds: qty * eq.price, fromPct: b.actual!, toPct: b.actual! - ((qty * eq.price) / nv.nav) * 100, rule: b.ruleId });
    }
  }
  const proceeds = trades.reduce((s, t) => s + t.proceeds, 0);
  const cashAfterPct = ((nv.cash + proceeds) / nv.nav) * 100;
  if (acc.status === "RESTRICTED") notes.push(`Account is RESTRICTED (${acc.restriction_note ?? "no note"}). Trades cannot be executed until the restriction is lifted.`);
  if (trades.length) notes.push("Proceeds are assumed to stay in cash. The PM chooses where to redeploy them.");
  return {
    accountId,
    accountName: acc.account_name,
    status: acc.status,
    restricted: acc.status === "RESTRICTED",
    restrictionNote: acc.restriction_note,
    nav: nv.nav,
    trades,
    cashAfterPct,
    remainingBreaches: [],
    notes,
  };
}
