// Mandate engine (FA-14): evaluates every rule of a strategy against each account's positions.
// Weights are % of NAV (holdings + trade-date cash).
import { q } from "../db/client.js";
import { latestDate } from "./scope.js";

export interface RuleResult {
  ruleId: string;
  portfolioId: string;
  accountId: string;
  ruleType: string;
  scope: string;
  operator: string;
  limit: number | null;
  actual: number | null;
  status: "PASS" | "NEAR" | "BREACH";
  severity: "HARD" | "SOFT";
  offender?: string;
  detail: string;
}

const RATING_RANK: Record<string, number> = { SOV: 0, AAA: 1, "AA+": 2, AA: 3, "AA-": 4, "A+": 5, A: 6 };

export async function checkMandate(accountIds: string[], asOfArg?: string): Promise<RuleResult[]> {
  const asOf = asOfArg ?? (await latestDate());
  const accounts = await q<{ account_id: string; portfolio_id: string }>(
    "SELECT account_id, portfolio_id FROM account_master WHERE account_id = ANY($1::text[]) AND portfolio_id IS NOT NULL",
    [accountIds],
  );
  const rules = await q<any>("SELECT * FROM portfolio_mandate_rules ORDER BY rule_id");
  const issuerTypes = await q<{ issuer_id: string; issuer_type: string }>("SELECT issuer_id, issuer_type FROM issuer_master");
  const sovereign = new Set(issuerTypes.filter((i) => /GOVERNMENT|SOVEREIGN/i.test(i.issuer_type)).map((i) => i.issuer_id));
  const out: RuleResult[] = [];

  for (const acc of accounts) {
    const [nv] = await q<{ nav: number; cash: number }>("SELECT nav, cash FROM v_nav WHERE account_id = $1 AND as_of_date = $2", [acc.account_id, asOf]);
    if (!nv) continue;
    const pos = await q<any>("SELECT * FROM v_holdings WHERE account_id = $1 AND as_of_date = $2", [acc.account_id, asOf]);
    const w = (v: number) => (v / nv.nav) * 100;
    const sumW = (pred: (p: any) => boolean) => w(pos.filter(pred).reduce((s, p) => s + p.total_value, 0));
    const maxBy = (key: (p: any) => string | null, pred: (p: any) => boolean = () => true) => {
      const m = new Map<string, number>();
      for (const p of pos.filter(pred)) {
        const k = key(p);
        if (k) m.set(k, (m.get(k) ?? 0) + p.total_value);
      }
      let best: [string, number] | null = null;
      for (const e of m) if (!best || e[1] > best[1]) best = e;
      return best ? { key: best[0], pct: w(best[1]) } : null;
    };

    for (const r of rules.filter((x: any) => x.portfolio_id === acc.portfolio_id)) {
      const limit = r.limit_pct as number | null;
      let actual: number | null = null;
      let offender: string | undefined;
      let detail = "";
      let breach = false;
      let near = false;
      const max = r.operator === "<=";

      switch (r.rule_type) {
        case "MAX_SINGLE_SECURITY_PCT": {
          const b = maxBy((p) => p.symbol);
          actual = b?.pct ?? 0;
          offender = b?.key;
          detail = `Largest position ${offender} is ${actual.toFixed(2)}% of NAV`;
          break;
        }
        case "MAX_SECTOR_PCT": {
          const b = maxBy((p) => p.sector, (p) => p.instrument_type === "EQUITY_SHARE");
          actual = b?.pct ?? 0;
          offender = b?.key;
          detail = `Largest sector ${offender} is ${actual.toFixed(2)}% of NAV (direct equity only)`;
          break;
        }
        case "MIN_MARKET_CAP_BUCKET_PCT":
        case "MAX_MARKET_CAP_BUCKET_PCT": {
          actual = sumW((p) => p.market_cap_category === r.scope_value);
          detail = `${r.scope_value}-cap exposure is ${actual.toFixed(2)}% of NAV`;
          break;
        }
        case "MAX_CASH_PCT":
        case "MIN_CASH_PCT": {
          actual = w(nv.cash);
          detail = `Cash is ${actual.toFixed(2)}% of NAV`;
          break;
        }
        case "MIN_ASSET_CLASS_PCT":
        case "MAX_ASSET_CLASS_PCT": {
          actual = sumW((p) => p.asset_class === r.scope_value);
          detail = `${r.scope_value} is ${actual.toFixed(2)}% of NAV`;
          break;
        }
        case "MAX_SINGLE_ISSUER_PCT": {
          const b = maxBy((p) => p.issuer_id, (p) => p.credit_rating !== "SOV" && !sovereign.has(p.issuer_id) && !["MUTUAL_FUND", "ETF"].includes(p.instrument_type));
          actual = b?.pct ?? 0;
          offender = b?.key;
          detail = `Largest non-sovereign issuer ${offender} is ${actual.toFixed(2)}% of NAV (direct securities; fund units are not issuer exposure)`;
          break;
        }
        case "MIN_CREDIT_RATING": {
          const floor = RATING_RANK[r.scope_value] ?? 99;
          const bad = pos.filter((p) => p.credit_rating && (RATING_RANK[p.credit_rating] ?? 99) > floor);
          breach = bad.length > 0;
          offender = bad[0]?.symbol;
          detail = breach ? `${offender} is rated ${bad[0].credit_rating}, below ${r.scope_value}` : `All rated holdings are ${r.scope_value} or better`;
          break;
        }
        default:
          detail = "Rule type not evaluated";
      }

      if (actual != null && limit != null) {
        breach = max ? actual > limit : actual < limit;
        near = !breach && max && actual >= limit * 0.9;
      }
      out.push({
        ruleId: r.rule_id,
        portfolioId: r.portfolio_id,
        accountId: acc.account_id,
        ruleType: r.rule_type,
        scope: r.scope_value,
        operator: r.operator,
        limit,
        actual: actual == null ? null : Math.round(actual * 100) / 100,
        status: breach ? "BREACH" : near ? "NEAR" : "PASS",
        severity: r.severity,
        offender,
        detail,
      });
    }
  }
  return out;
}
