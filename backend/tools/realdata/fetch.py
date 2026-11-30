"""Downloads raw market data once and caches it under backend/tools/realdata/cache/ (committed, so build.py
is reproducible offline).

  cache/chart/<ticker>.json   Yahoo chart API (daily, with dividend + split events), window 2024-11-29 .. 2026-11-27
  cache/yf/<ticker>.json      yfinance: ISIN, info subset, annual/quarterly income statement and balance sheet
  cache/nse/*.csv             NSE archive lists (EQUITY_L: symbol, legal name, ISIN; DEBT: listed bonds/G-secs with ISIN, coupon, maturity; index constituent lists)
  cache/mf/<code>.json        api.mfapi.in NAV history + scheme meta (incl. ISIN)

Usage:  python fetch.py            (skips anything already cached)
        python fetch.py --refresh  (re-download everything)
Needs `pip install yfinance` only for the yf/ part.  No credentials are used.
"""
import json, os, sys, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import mapping

CACHE = os.path.join(HERE, "cache")
P1, P2 = 1732838400, 1796000000   # 2024-11-29 .. beyond 2026-11-27
REFRESH = "--refresh" in sys.argv


def http_json(url):
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except Exception as e:
            if attempt == 3:
                raise
            time.sleep(2 + attempt * 2)


def save(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf8") as f:
        json.dump(obj, f, separators=(",", ":"), sort_keys=True)


def need(path):
    return REFRESH or not os.path.exists(path)


def chart(ticker):
    p = os.path.join(CACHE, "chart", ticker.replace("^", "_") + ".json")
    if need(p):
        j = http_json(f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}?period1={P1}&period2={P2}&interval=1d&events=div%2Csplit")
        res = j["chart"]["result"][0]
        save(p, {"meta": {k: res["meta"].get(k) for k in ("symbol", "longName", "shortName", "currency", "instrumentType", "exchangeName")},
                 "timestamp": res["timestamp"], "close": res["indicators"]["quote"][0]["close"], "volume": res["indicators"]["quote"][0].get("volume"),
                 "events": res.get("events", {})})
        print("chart", ticker, len(res["timestamp"]))
        time.sleep(0.4)


def yf_fund(ticker):
    p = os.path.join(CACHE, "yf", ticker.replace("^", "_") + ".json")
    if not need(p):
        return
    import yfinance as yf
    t = yf.Ticker(ticker)
    out = {"info": {}, "annual": {}, "quarterly": {}, "balance_annual": {}, "balance_quarterly": {}}
    try:
        info = t.info
        for k in ("longName", "sector", "industry", "marketCap", "trailingPE", "priceToBook", "dividendYield", "trailingEps", "bookValue",
                  "sharesOutstanding", "returnOnEquity", "debtToEquity", "totalDebt", "totalCash", "totalRevenue", "ebitda", "netIncomeToCommon", "trailingAnnualDividendRate"):
            if info.get(k) is not None:
                out["info"][k] = info[k]
    except Exception as e:
        print("  info fail", ticker, e)

    def frame(df, key):
        try:
            for col in df.columns:
                out[key][str(col)[:10]] = {str(i): (None if v != v else float(v)) for i, v in df[col].items() if v == v}
        except Exception as e:
            print("  frame fail", ticker, key, e)
    for key, attr in (("annual", "financials"), ("quarterly", "quarterly_financials"), ("balance_annual", "balance_sheet"), ("balance_quarterly", "quarterly_balance_sheet")):
        try:
            frame(getattr(t, attr), key)
        except Exception as e:
            print("  fail", ticker, attr, e)
    save(p, out)
    print("yf", ticker, len(out["annual"]), len(out["quarterly"]))
    time.sleep(0.6)


NSE_FILES = {
    "EQUITY_L.csv": "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv",
    "DEBT.csv": "https://nsearchives.nseindia.com/content/equities/DEBT.csv",
    "ind_nifty50list.csv": "https://nsearchives.nseindia.com/content/indices/ind_nifty50list.csv",
    "ind_nifty500list.csv": "https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv",
    "ind_niftymidcap150list.csv": "https://nsearchives.nseindia.com/content/indices/ind_niftymidcap150list.csv",
    "ind_niftysmallcap250list.csv": "https://nsearchives.nseindia.com/content/indices/ind_niftysmallcap250list.csv",
    "ind_niftybanklist.csv": "https://nsearchives.nseindia.com/content/indices/ind_niftybanklist.csv",
}


def nse():
    for name, url in NSE_FILES.items():
        p = os.path.join(CACHE, "nse", name)
        if need(p):
            try:
                req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
                data = urllib.request.urlopen(req, timeout=60).read()
                os.makedirs(os.path.dirname(p), exist_ok=True)
                with open(p, "wb") as f:
                    f.write(data)
                print("nse", name, len(data))
            except Exception as e:
                print("nse FAIL", name, e)


def mf(code):
    p = os.path.join(CACHE, "mf", f"{code}.json")
    if need(p):
        j = http_json(f"https://api.mfapi.in/mf/{code}")
        keep = [r for r in j["data"] if r["date"][6:] >= "2024" and (r["date"][6:] <= "2026")]
        save(p, {"meta": j["meta"], "data": keep})
        print("mf", code, len(keep))
        time.sleep(0.4)


if __name__ == "__main__":
    nse()
    for v in mapping.EQUITIES.values():
        chart(v["yahoo"]); yf_fund(v["yahoo"])
    for v in mapping.ETFS.values():
        chart(v["yahoo"]); yf_fund(v["yahoo"])
    for c in mapping.MACRO:
        chart(c)
    for cands in mapping.INDICES.values():
        for c in cands:
            chart(c)
    for code in list(mapping.FUNDS.values()) + [mapping.GILT_PROXY_CODE] + [v['mf'] for v in mapping.ETFS.values()]:
        mf(code)
    print("done")
