"""Independent reference calculations used for golden answers (pure Python, no shared code with the TS engine).

Method (agreed with the backend):
  NAV(account, d)  = sum(holdings_pms.total_value at d) + PMS trade-date cash (cash_balances, TRADE_DATE, SRC_PMS)
  weights          = total_value / NAV (so cash is part of the denominator)
  external flows   = transactions CAPITAL_INFLOW (+) / CAPITAL_OUTFLOW (-) using net_amount
  period return    = monthly Modified Dietz between consecutive month-ends, geometrically linked;
                     w_i = (days_in_month - day_of_flow) / days_in_month of the flow date's month
  benchmark return = index level(end) / level(start) - 1, nearest prior trading day
"""
import os, sys, calendar, collections
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *

ACC = {r["account_id"]: r for r in rd("account_master.csv")}
INV = {r["investor_id"]: r for r in rd("investor_master.csv")}
INS = {r["isin"]: r for r in rd("instrument_master.csv")}
ISS = {r["issuer_id"]: r for r in rd("issuer_master.csv")}
PF = {r["portfolio_id"]: r for r in rd("portfolio_master.csv")}
RULES = rd("portfolio_mandate_rules.csv")
RISK = {r["investor_id"]: r for r in rd("investor_risk_profile.csv") if r["is_current"] == "Y"}
GOALS = rd("investor_goals.csv")
ME = month_ends()

HOLD = collections.defaultdict(list)  # (date, account) -> rows
for h in rd("holdings_pms.csv"):
    HOLD[(h["as_of_date"], h["account_id"])].append(h)
CASH = {(r["as_of_date"], r["account_id"]): float(r["balance_inr"]) for r in rd("cash_balances.csv")
        if r["balance_basis"] == "TRADE_DATE" and r["source_id"] == "SRC_PMS"}
CASH_CUST = {(r["as_of_date"], r["account_id"]): float(r["balance_inr"]) for r in rd("cash_balances.csv") if r["balance_basis"] == "SETTLEMENT_DATE"}
TX = rd("transactions.csv")
BM = collections.defaultdict(dict)
for r in rd("benchmark_levels.csv"):
    BM[r["benchmark_id"]][r["level_date"]] = float(r["index_level"])

PMS_ACCOUNTS = [a for a, r in ACC.items() if r["portfolio_id"]]


def accounts_of(scope_type, scope_id):
    if scope_type == "portfolio":
        return [a for a in PMS_ACCOUNTS if ACC[a]["portfolio_id"] == scope_id]
    if scope_type == "investor":
        return [a for a in PMS_ACCOUNTS if ACC[a]["investor_id"] == scope_id]
    if scope_type == "account":
        return [scope_id]
    return list(PMS_ACCOUNTS)


def holdings_value(accts, date):
    return sum(float(h["total_value"]) for a in accts for h in HOLD[(date, a)])


def cash(accts, date):
    return sum(CASH.get((date, a), 0.0) for a in accts)


def nav(accts, date=LAST):
    return holdings_value(accts, date) + cash(accts, date)


def weight_rows(accts, date=LAST):
    n = nav(accts, date)
    rows = []
    for a in accts:
        for h in HOLD[(date, a)]:
            rows.append((h, float(h["total_value"]) / n * 100.0 if n else 0.0))
    return rows


def top_holdings(accts, k=5, date=LAST):
    agg = collections.defaultdict(float)
    for h, w in weight_rows(accts, date):
        agg[h["symbol"]] += w
    return sorted(agg.items(), key=lambda x: -x[1])[:k]


def allocation(accts, date=LAST, key="asset_class"):
    agg = collections.defaultdict(float)
    for h, w in weight_rows(accts, date):
        agg[INS[h["isin"]][key] or "Unclassified"] += w
    agg["CASH"] = cash(accts, date) / nav(accts, date) * 100.0
    return dict(sorted(agg.items(), key=lambda x: -x[1]))


def unrealised(accts, date=LAST):
    return sum(float(h["market_value"]) - float(h["cost_value"]) for a in accts for h in HOLD[(date, a)])


def flows(accts, start, end):
    """[(date, amount)] external flows in (start, end]."""
    out = []
    for t in TX:
        if t["account_id"] in accts and t["txn_type"] in ("CAPITAL_INFLOW", "CAPITAL_OUTFLOW") and start < t["trade_date"] <= end:
            out.append((t["trade_date"], float(t["net_amount"])))
    return out


def dietz(accts, start, end):
    n0, n1 = nav(accts, start), nav(accts, end)
    fl = flows(accts, start, end)
    F = sum(a for _, a in fl)
    wsum = 0.0
    for dte, a in fl:
        dd = d(dte)
        dim = calendar.monthrange(dd.year, dd.month)[1]
        wsum += a * max(0.0, min(1.0, (dim - dd.day) / dim))
    return (n1 - n0 - F) / (n0 + wsum)


def period_return(accts, start, end=LAST):
    ds = [m for m in ME if start <= m <= end]
    g = 1.0
    for a, b in zip(ds, ds[1:]):
        g *= 1 + dietz(accts, a, b)
    return (g - 1) * 100.0


def level(bm, date):
    ds = [x for x in BM[bm] if x <= date]
    return BM[bm][max(ds)]


def bench_return(bm, start, end=LAST):
    return (level(bm, end) / level(bm, start) - 1) * 100.0


PERIOD_START = {"1M": ME[-2], "3M": ME[-4], "6M": ME[-7], "12M": ME[-13], "YTD": "2025-12-31", "SI": ME[0]}


def txn_sum(accts, types, start, end, field="net_amount"):
    return sum(float(t[field]) for t in TX if t["account_id"] in accts and t["txn_type"] in types and start <= t["trade_date"] <= end)


def mandate(accts, date=LAST):
    """Per-account rule evaluation: [(account, rule_id, rule_type, scope, actual, limit, severity, breached)] using % of NAV."""
    RANK = {"SOV": 99, "AAA": 9, "AA+": 8, "AA": 7, "AA-": 6, "A+": 5, "A": 4}
    out = []
    for a in accts:
        pf = ACC[a]["portfolio_id"]
        n = nav([a], date)
        rows = HOLD[(date, a)]
        if not n:
            continue
        for r in RULES:
            if r["portfolio_id"] != pf:
                continue
            t, sv, lim = r["rule_type"], r["scope_value"], (float(r["limit_pct"]) if r["limit_pct"] else None)
            act, br = None, False
            if t == "MAX_SINGLE_SECURITY_PCT":
                act = max((float(h["total_value"]) / n * 100 for h in rows), default=0.0)
                br = act > lim
            elif t == "MAX_SECTOR_PCT":
                s = collections.defaultdict(float)
                for h in rows:
                    s[INS[h["isin"]]["sector"] or "Unclassified"] += float(h["total_value"]) / n * 100
                sv, act = max(s.items(), key=lambda x: x[1])
                br = act > lim
            elif t in ("MIN_MARKET_CAP_BUCKET_PCT", "MAX_MARKET_CAP_BUCKET_PCT"):
                act = sum(float(h["total_value"]) for h in rows if INS[h["isin"]]["market_cap_category"] == sv) / n * 100
                br = act < lim if t.startswith("MIN") else act > lim
            elif t in ("MIN_ASSET_CLASS_PCT", "MAX_ASSET_CLASS_PCT"):
                act = sum(float(h["total_value"]) for h in rows if INS[h["isin"]]["asset_class"] == sv) / n * 100
                br = act < lim if t.startswith("MIN") else act > lim
            elif t in ("MAX_CASH_PCT", "MIN_CASH_PCT"):
                act = CASH.get((date, a), 0.0) / n * 100
                br = act > lim if t.startswith("MAX") else act < lim
            elif t == "MAX_SINGLE_ISSUER_PCT":
                s = collections.defaultdict(float)
                for h in rows:
                    i = INS[h["isin"]]
                    if ISS[i["issuer_id"]]["issuer_type"] == "LISTED_COMPANY":
                        s[i["issuer_id"]] += float(h["total_value"]) / n * 100
                if s:
                    sv, act = max(s.items(), key=lambda x: x[1])
                    br = act > lim
            elif t == "MIN_CREDIT_RATING":
                bad = [h["symbol"] for h in rows if INS[h["isin"]]["credit_rating"] and RANK.get(INS[h["isin"]]["credit_rating"], 0) < RANK[sv]]
                act, br = (0.0 if not bad else 1.0), bool(bad)
            out.append((a, r["rule_id"], t, sv, act, lim, r["severity"], br))
    return out


def breaches(accts, date=LAST):
    return [x for x in mandate(accts, date) if x[7]]


def equity_pct(accts, date=LAST):
    return allocation(accts, date).get("EQUITY", 0.0)


def investor_nav(inv, date=LAST):
    return nav(accounts_of("investor", inv), date)


if __name__ == "__main__":
    print("firm NAV (Cr)", round(nav(PMS_ACCOUNTS) / 1e7, 3))
    for p in PF:
        ac = accounts_of("portfolio", p)
        print(p, "NAV Cr", round(nav(ac) / 1e7, 3), "12M", round(period_return(ac, PERIOD_START["12M"]), 2), "bm", round(bench_return(PF[p]["benchmark_id"], PERIOD_START["12M"]), 2))
    print([(b[0], b[1], round(b[4], 2)) for b in breaches(PMS_ACCOUNTS)])
