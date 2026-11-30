"""issuer_financials rows from REAL statements cached from Yahoo Finance (yfinance): annual FY2024-FY2026, whichever quarters Yahoo
provides, and a TTM row.  Nothing is estimated: a value Yahoo does not provide is left blank (NIM / GNPA are never available,
reported_date is not provided, quarters are partial).  Units: INR crore (Yahoo reports INR).
Derived-from-real-values columns: roe_pct = PAT / period-end net worth (quarters annualised x4), debt_equity = debt / net worth,
interest_cover = EBIT / interest expense, dividend_yield_pct = dividends in the 12 months to the period end / price at period end.
"""
import json, os, datetime as dt

CR = 1e7
HERE = os.path.dirname(os.path.abspath(__file__))


def lender_kind(industry):
    if "Life Insurance" in industry:
        return "INSURER"
    if "Bank" in industry:
        return "BANK"
    if "Non Banking" in industry or "Microfinance" in industry:
        return "NBFC"
    return None


def fy_label(period_end, quarter):
    d = dt.date.fromisoformat(period_end)
    fy = d.year + 1 if d.month > 3 else d.year          # FY ends in March
    if not quarter:
        return f"FY{fy}"
    q = {6: 1, 9: 2, 12: 3, 3: 4}[d.month]
    return f"Q{q}FY{str(fy)[2:]}"


def val(d, *keys):
    for k in keys:
        if k in d and d[k] is not None:
            return d[k]
    return None


def cr(x):
    return None if x is None else round(x / CR, 1)


def build_financials(instruments, issuer_of, prices, divs, last):
    """instruments: equity instrument dicts (symbol, _yahoo, industry, issuer_id); prices: {symbol: {date: (price, acc)}}; divs: {symbol: [(ex_date, dps)]}"""
    rows = []
    for i in instruments:
        sym = i["symbol"]
        p = os.path.join(HERE, "cache", "yf", i["_yahoo"].replace("^", "_") + ".json")
        if not os.path.exists(p):
            continue
        j = json.load(open(p, encoding="utf8"))
        kind = lender_kind(i["industry"])
        px = prices[sym]
        pds = sorted(px)

        def price_at(date):
            k = [d for d in pds if d <= date]
            return px[k[-1]][0] if k else None

        def div_yield(date):
            lo = (dt.date.fromisoformat(date) - dt.timedelta(days=365)).isoformat()
            s = sum(a for d, a in divs.get(sym, []) if lo < d <= date)
            pr = price_at(date)
            return round(s / pr * 100, 2) if pr and s else None

        bal = {**j.get("balance_annual", {}), **j.get("balance_quarterly", {})}
        for src, quarter in ((j.get("annual", {}), False), (j.get("quarterly", {}), True)):
            for pe_, fin in sorted(src.items()):
                if quarter and not ("2025-01-01" <= pe_ <= "2026-09-30"):
                    continue
                if not quarter and not ("2024-03-31" <= pe_ <= "2026-03-31"):
                    continue
                b = bal.get(pe_, {})
                rev = val(fin, "Total Revenue", "Operating Revenue")
                ebitda = None if kind else val(fin, "EBITDA", "Normalized EBITDA")
                pat = val(fin, "Net Income Common Stockholders", "Net Income")
                debt = val(b, "Total Debt")
                nw = val(b, "Stockholders Equity", "Common Stock Equity")
                cash = val(b, "Cash And Cash Equivalents")
                ebit, intexp = val(fin, "EBIT"), val(fin, "Interest Expense")
                rows.append(dict(
                    issuer_id=i["issuer_id"], symbol=sym, period=fy_label(pe_, quarter), period_type="QUARTER" if quarter else "ANNUAL", period_end=pe_,
                    revenue_cr=cr(rev), ebitda_cr=cr(ebitda), pat_cr=cr(pat), total_debt_cr=cr(debt), net_worth_cr=cr(nw), cash_cr=cr(cash),
                    roe_pct=round(pat / nw * 100 * (4 if quarter else 1), 2) if pat is not None and nw else None,
                    debt_equity=round(debt / nw, 2) if (not kind and debt is not None and nw) else None,
                    interest_cover=round(ebit / intexp, 2) if (not kind and ebit and intexp and intexp > 0) else None,
                    nim_pct=None, gnpa_pct=None, pe=None, pb=None, dividend_yield_pct=div_yield(pe_) if not quarter else None, reported_date=None, source_id="SRC_MKT"))
        inf = j.get("info", {})
        ev = []
        if inf:
            nw = (inf.get("bookValue") or 0) * (inf.get("sharesOutstanding") or 0)
            de = inf.get("debtToEquity")
            rows.append(dict(
                issuer_id=i["issuer_id"], symbol=sym, period="TTM", period_type="TTM", period_end=last,
                revenue_cr=cr(inf.get("totalRevenue")), ebitda_cr=None if kind else cr(inf.get("ebitda")), pat_cr=cr(inf.get("netIncomeToCommon")), total_debt_cr=cr(inf.get("totalDebt")),
                net_worth_cr=cr(nw) if nw else None, cash_cr=cr(inf.get("totalCash")), roe_pct=round(inf["returnOnEquity"] * 100, 2) if inf.get("returnOnEquity") is not None else None,
                debt_equity=round(de / 100, 2) if (not kind and de is not None) else None, interest_cover=None, nim_pct=None, gnpa_pct=None,
                pe=round(inf["trailingPE"], 2) if inf.get("trailingPE") else None, pb=round(inf["priceToBook"], 2) if inf.get("priceToBook") else None,
                dividend_yield_pct=div_yield(last), reported_date=None, source_id="SRC_MKT"))
    order = {"FY2024": 0, "FY2025": 1, "FY2026": 2}
    rows.sort(key=lambda r: (r["issuer_id"], {"ANNUAL": 0, "QUARTER": 1, "TTM": 2}[r["period_type"]], r["period_end"]))
    return rows
