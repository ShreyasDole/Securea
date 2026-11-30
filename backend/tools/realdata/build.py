"""Rebuilds the MARKET universe of backend/data from real Indian market data (cached by fetch.py) and re-bases the
fictional investor layer onto it.  Stdlib only; deterministic; works offline from tools/realdata/cache.

Rewrites:  ref_trading_calendar, instrument_master, issuer_master, market_prices, benchmark_master / _levels / _constituents,
           corporate_actions, transactions, holdings_pms, custodian_holdings_raw, cash_balances, source_systems,
           00_data_dictionary (descriptions only).
Keeps:     investors, accounts, portfolios, mandate rules, users, roles ... (fictional platform layer).

Run:  python -I backend/tools/realdata/build.py     (then python -I backend/tools/datagen/run_all.py for the enrichment layer)
"""
import csv, json, math, os, sys, bisect, collections, datetime as dt

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, "cache")
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "..", "datagen"))
import mapping
from common import rd, wr, DATA, LAST, NOW, TS

D = dt.date.fromisoformat
FIRST = "2024-11-29"
RESERVE_PCT = 0.015          # cash left uninvested on rebalance days (fees / GST are paid from it)
SETTLE_LAG_TRADES = 1        # T+1


# ------------------------------------------------------------------------------------------------ helpers
def jload(*p):
    with open(os.path.join(CACHE, *p), encoding="utf8") as f:
        return json.load(f)


def ist_date(ts):
    return (dt.datetime.fromtimestamp(ts, dt.timezone.utc) + dt.timedelta(hours=5, minutes=30)).date().isoformat()


def isin_ok(i):
    if len(i) != 12 or not i.isalnum():
        return False
    s = "".join(str(int(c, 36)) for c in i[:-1])
    t = 0
    for k, ch in enumerate(reversed(s)):
        v = int(ch) * (2 if k % 2 == 0 else 1)
        t += v // 10 + v % 10
    return (10 - t % 10) % 10 == int(i[-1])


def nse_date(s):
    return dt.datetime.strptime(s.strip().title(), "%d-%b-%Y").date().isoformat() if s.strip() else ""


def add_months(d0, n):
    y, m = divmod(d0.month - 1 + n, 12)
    y += d0.year
    m += 1
    day = min(d0.day, [31, 29 if y % 4 == 0 else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1])
    return dt.date(y, m, day)


def r2(x):
    return round(x + 0.0, 2)


# ------------------------------------------------------------------------------------------------ raw loaders
def load_chart(ticker):
    j = jload("chart", ticker.replace("^", "_") + ".json")
    dates = [ist_date(t) for t in j["timestamp"]]
    close, vol = {}, {}
    last = None
    for d_, c, v in zip(dates, j["close"], j["volume"] or [None] * len(dates)):
        if d_ < FIRST or d_ > LAST:
            continue
        if c is None:
            c = last
        if c is None:
            continue
        last = c
        close[d_] = c
        vol[d_] = v
    ev = j.get("events", {})
    divs = sorted((ist_date(int(k)), float(v["amount"])) for k, v in ev.get("dividends", {}).items())
    splits = sorted((ist_date(int(k)), float(v["numerator"]), float(v["denominator"])) for k, v in ev.get("splits", {}).items())
    return dict(close=close, vol=vol, divs=[x for x in divs if FIRST < x[0] <= LAST], splits=[x for x in splits if FIRST < x[0] <= LAST], meta=j["meta"])


def load_mf(code):
    j = jload("mf", f"{code}.json")
    nav = {}
    for r in j["data"]:
        dd, mm, yy = r["date"].split("-")
        nav[f"{yy}-{mm}-{dd}"] = float(r["nav"])
    return j["meta"], nav


def ffill(series, days):
    """price on each trading day = latest observation on or before it"""
    ks = sorted(series)
    out = {}
    for d_ in days:
        i = bisect.bisect_right(ks, d_) - 1
        if i >= 0:
            out[d_] = series[ks[i]]
    return out


# ------------------------------------------------------------------------------------------------ calendar
NSEI = load_chart("^NSEI")
TD = [d_ for d_ in sorted(NSEI["close"])]
TDS = set(TD)
assert TD[0] == FIRST and TD[-1] == LAST, (TD[0], TD[-1])
ME = []
for a, b in zip(TD, TD[1:] + ["9999"]):
    if a[:7] != b[:7] and a >= "2024-12-01":
        ME.append(a)
QE = [m for m in ME if m[5:7] in ("03", "06", "09", "12")]


def next_td(d_):
    i = bisect.bisect_left(TD, d_)
    return TD[i] if i < len(TD) else None


def settle(d_):
    i = bisect.bisect_right(TD, d_)
    return TD[i] if i < len(TD) else (D(d_) + dt.timedelta(days=1)).isoformat()


KNOWN_HOLIDAYS = {  # NSE trading holidays on weekdays that I am confident about (2025); others are labelled generically
    "2025-02-26": "Mahashivratri", "2025-03-14": "Holi", "2025-03-31": "Id-Ul-Fitr (Ramadan Eid)", "2025-04-10": "Shri Mahavir Jayanti",
    "2025-04-14": "Dr. Baba Saheb Ambedkar Jayanti", "2025-04-18": "Good Friday", "2025-05-01": "Maharashtra Day", "2025-08-15": "Independence Day",
    "2025-08-27": "Ganesh Chaturthi", "2025-10-02": "Mahatma Gandhi Jayanti / Dussehra", "2025-10-21": "Diwali Laxmi Pujan (Muhurat session only)",
    "2025-10-22": "Diwali-Balipratipada", "2025-11-05": "Prakash Gurpurb Sri Guru Nanak Dev", "2025-12-25": "Christmas", "2024-12-25": "Christmas",
    "2026-01-26": "Republic Day",
}


def build_calendar():
    rows = []
    d0 = D(FIRST)
    while d0 <= D(LAST):
        s = d0.isoformat()
        wd = d0.strftime("%A")
        trade = s in TDS
        name = ""
        if not trade and wd not in ("Saturday", "Sunday"):
            name = KNOWN_HOLIDAYS.get(s, "NSE market holiday")
        elif not trade:
            name = ""
        rows.append(dict(date=s, weekday=wd, is_trading_day="Y" if trade else "N", holiday_name=name, exchange="NSE"))
        d0 += dt.timedelta(days=1)
    return rows


# ------------------------------------------------------------------------------------------------ universe
EQ_L = {r["SYMBOL"]: r for r in csv.DictReader(open(os.path.join(CACHE, "nse", "EQUITY_L.csv"), encoding="utf8"))}
DEBT = {r[0]: r for r in list(csv.reader(open(os.path.join(CACHE, "nse", "DEBT.csv"), encoding="utf8")))[1:]}


def nse_list(name):
    return {r["Symbol"]: r for r in csv.DictReader(open(os.path.join(CACHE, "nse", name), encoding="utf8"))}


N50, MID150, SML250, N500 = (nse_list(f) for f in ("ind_nifty50list.csv", "ind_niftymidcap150list.csv", "ind_niftysmallcap250list.csv", "ind_nifty500list.csv"))

OLD_EQ = list(mapping.EQUITIES)  # fictional symbols in original order -> ISS001..ISS040
# bonds: old symbol -> real NSE-listed bond (ISIN, coupon, maturity from NSE DEBT.csv)
GSEC = {"GOI70628": "706GS2028", "GOI67931": "610GS2031", "GOI71034": "71GS2034", "GOI71837": "718GS2037"}
CORP = {  # old symbol -> (nse symbol, issuer key, display name, credit spread over the G-sec curve in %)
    "ARUN76030": ("771HDFCB33", "ISS001", "HDFC Bank Limited", 0.45),
    "UJJW74529": ("848NTPC28", "ISS009", "NTPC Limited", 0.50),
    "KAVE81027": ("830PFCL27", "ISS044", "Power Finance Corporation Limited", 0.45),
    "PRIT92526": ("770NABAR27", "ISS045", "National Bank for Agriculture and Rural Development", 0.35),
}
FUND_CATEGORY = {"TRLIQ": ("FIXED_INCOME", "Debt Mutual Fund", "Liquid Fund"), "TRSHD": ("FIXED_INCOME", "Debt Mutual Fund", "Short Duration Fund"),
                 "SPCBF": ("FIXED_INCOME", "Debt Mutual Fund", "Corporate Bond Fund"), "SPGLT": ("FIXED_INCOME", "Debt Mutual Fund", "Gilt Fund"),
                 "TRLCF": ("EQUITY", "Equity Mutual Fund", "Large Cap Fund"), "SPFLX": ("EQUITY", "Equity Mutual Fund", "Flexi Cap Fund"),
                 "TRMID": ("EQUITY", "Equity Mutual Fund", "Mid Cap Fund"), "SPBAF": ("HYBRID", "Hybrid Mutual Fund", "Balanced Advantage Fund")}
AMC_ISS = {"HDFC": "ISS042", "ICICI": "ISS043"}
OLD2NEW, INST = {}, []      # INST: ordered instrument dicts


def build_universe():
    issuers = []
    # --- equities
    for k, old in enumerate(OLD_EQ, 1):
        m = mapping.EQUITIES[old]
        sym = m["yahoo"][:-3]
        e = EQ_L[sym]
        isin = e[" ISIN NUMBER"]
        assert isin_ok(isin), (sym, isin)
        iid = f"ISS{k:03d}"
        name = e["NAME OF COMPANY"].strip()
        name = name.replace("CREDITACCESS GRAMEEN LIMITED", "CreditAccess Grameen Limited")
        cap = m["cap"]
        sub = {"LARGE": "Large Cap Equity", "MID": "Mid Cap Equity", "SMALL": "Small Cap Equity"}[mapping.EQUITIES[old]["cap"] or "SMALL"]
        INST.append(dict(isin=isin, symbol=sym, exchange="NSE", instrument_name=f"{name} Equity Shares", instrument_type="EQUITY_SHARE", asset_class="EQUITY",
                         sub_asset_class=sub, sector=m["sector"], industry=m["industry"], market_cap_category=cap, issuer_id=iid, currency="INR",
                         face_value=e[" FACE VALUE"].strip(), lot_size=1, listing_date=nse_date(e[" DATE OF LISTING"]), coupon_rate_pct="", coupon_frequency="",
                         maturity_date="", credit_rating="", rating_agency="", amc_name="", scheme_category="", plan="", option="", status="ACTIVE", source_id="SRC_MKT",
                         last_updated=NOW, _old=old, _yahoo=m["yahoo"], _kind="EQ"))
        parent = {"SURAKLIFE": "ISS001"}.get(old, "")
        issuers.append(dict(issuer_id=iid, issuer_name=name, issuer_type="LISTED_COMPANY", cin="", lei="", sector=m["sector"] or "Media Entertainment & Publication", industry=m["industry"], country="IN",
                            parent_issuer_id=parent, group_name=mapping.GROUP_NAME if old in mapping.PARENT_PAIR else "", listing_status="LISTED", nse_symbol=sym,
                            incorporation_year="", source_id="SRC_MKT", last_updated=NOW))
    # --- G-secs
    issuers.append(dict(issuer_id="ISS041", issuer_name="Government of India", issuer_type="SOVEREIGN", cin="", lei="", sector="Sovereign", industry="Central Government",
                        country="IN", parent_issuer_id="", group_name="", listing_status="NA", nse_symbol="", incorporation_year="", source_id="SRC_MKT", last_updated=NOW))
    for old, nsesym in GSEC.items():
        r = DEBT[nsesym]
        isin, cpn, mat, lst = r[-1], float(r[6]), nse_date(r[9]), nse_date(r[7])
        assert isin_ok(isin) and lst <= FIRST, (isin, lst)
        yr = mat[:4]
        INST.append(dict(isin=isin, symbol=nsesym, exchange="NDS-OM", instrument_name=f"GOI {cpn:.2f}% {yr}", instrument_type="GSEC", asset_class="FIXED_INCOME",
                         sub_asset_class="Government Securities", sector="Sovereign", industry="", market_cap_category="", issuer_id="ISS041", currency="INR", face_value=100,
                         lot_size=1, listing_date=lst, coupon_rate_pct=cpn, coupon_frequency="SEMI_ANNUAL", maturity_date=mat, credit_rating="SOV", rating_agency="",
                         amc_name="", scheme_category="", plan="", option="", status="ACTIVE", source_id="SRC_MODEL", last_updated=NOW, _old=old, _kind="GS", _freq=2, _spread=0.0))
    # --- corporate bonds
    for old, (nsesym, iid, iname, spread) in CORP.items():
        r = DEBT[nsesym]
        isin, cpn, mat, lst = r[-1], float(r[6]), nse_date(r[9]), nse_date(r[7])
        assert isin_ok(isin) and lst <= FIRST, (isin, lst)
        sector = {"ISS001": "Financial Services", "ISS009": "Power", "ISS044": "Financial Services", "ISS045": "Financial Services"}[iid]
        INST.append(dict(isin=isin, symbol=nsesym, exchange="NSE", instrument_name=f"{iname.replace(' Limited', '')} {cpn:.2f}% NCD {mat[:4]}", instrument_type="CORPORATE_BOND",
                         asset_class="FIXED_INCOME", sub_asset_class="Corporate Bonds", sector=sector, industry="", market_cap_category="", issuer_id=iid, currency="INR",
                         face_value=100, lot_size=1, listing_date=lst, coupon_rate_pct=cpn, coupon_frequency="ANNUAL", maturity_date=mat, credit_rating="AAA",
                         rating_agency="CRISIL;ICRA", amc_name="", scheme_category="", plan="", option="", status="ACTIVE", source_id="SRC_MODEL", last_updated=NOW,
                         _old=old, _kind="CB", _freq=1, _spread=spread))
    # --- mutual funds
    for old, code in mapping.FUNDS.items():
        meta, nav = load_mf(code)
        isin = meta["isin_growth"]
        assert isin_ok(isin), (old, isin)
        ac, sub, cat = FUND_CATEGORY[old]
        amc = mapping.FUND_AMC[old]
        INST.append(dict(isin=isin, symbol=f"MF{code}", exchange="AMC/RTA", instrument_name=meta["scheme_name"], instrument_type="MUTUAL_FUND", asset_class=ac,
                         sub_asset_class=sub, sector="", industry="", market_cap_category="", issuer_id=AMC_ISS[amc], currency="INR", face_value="", lot_size=1, listing_date="",
                         coupon_rate_pct="", coupon_frequency="", maturity_date="", credit_rating="", rating_agency="", amc_name=meta["fund_house"], scheme_category=cat,
                         plan="DIRECT", option="GROWTH", status="ACTIVE", source_id="SRC_MKT", last_updated=NOW, _old=old, _kind="MF", _mf=code))
    # --- ETFs
    for old, m in mapping.ETFS.items():
        meta, _ = load_mf(m["mf"])
        isin = meta["isin_growth"]
        assert isin_ok(isin), (old, isin)
        INST.append(dict(isin=isin, symbol=m["yahoo"][:-3], exchange="NSE", instrument_name=m["name"], instrument_type="ETF", asset_class=m["ac"], sub_asset_class=m["sub"],
                         sector="", industry="", market_cap_category="", issuer_id="ISS046", currency="INR", face_value="", lot_size=1, listing_date="", coupon_rate_pct="",
                         coupon_frequency="", maturity_date="", credit_rating="", rating_agency="", amc_name="Nippon India Mutual Fund", scheme_category="Index Fund / ETF - Equity" if m["ac"] == "EQUITY" else m["sub"],
                         plan="", option="", status="ACTIVE", source_id="SRC_MKT", last_updated=NOW, _old=old, _kind="ETF", _yahoo=m["yahoo"]))
    for i in INST:
        OLD2NEW[i["_old"]] = i["symbol"]
    # issuers: GoI done; AMCs and extra issuers
    def amc(iid, nm, sym, grp):
        return dict(issuer_id=iid, issuer_name=nm, issuer_type="ASSET_MANAGEMENT_COMPANY", cin="", lei="", sector="Financial Services", industry="Asset Management Company", country="IN",
                    parent_issuer_id="", group_name=grp, listing_status="LISTED", nse_symbol=sym, incorporation_year="", source_id="SRC_MKT", last_updated=NOW)
    issuers.append(amc("ISS042", EQ_L["HDFCAMC"]["NAME OF COMPANY"].strip(), "HDFCAMC", "HDFC Mutual Fund"))
    issuers.append(amc("ISS043", EQ_L["ICICIAMC"]["NAME OF COMPANY"].strip(), "ICICIAMC", "ICICI Prudential Mutual Fund"))
    issuers.append(dict(issuer_id="ISS044", issuer_name="Power Finance Corporation Limited", issuer_type="LISTED_COMPANY", cin="", lei="", sector="Financial Services",
                        industry="Non Banking Financial Company", country="IN", parent_issuer_id="", group_name="", listing_status="LISTED", nse_symbol="PFC", incorporation_year="",
                        source_id="SRC_MKT", last_updated=NOW))
    issuers.append(dict(issuer_id="ISS045", issuer_name="National Bank for Agriculture and Rural Development", issuer_type="DEVELOPMENT_FINANCE_INSTITUTION", cin="", lei="",
                        sector="Financial Services", industry="Development Financial Institution", country="IN", parent_issuer_id="", group_name="", listing_status="UNLISTED",
                        nse_symbol="", incorporation_year="", source_id="SRC_MKT", last_updated=NOW))
    issuers.append(amc("ISS046", EQ_L["NAM-INDIA"]["NAME OF COMPANY"].strip(), "NAM-INDIA", "Nippon India Mutual Fund"))
    issuers.sort(key=lambda r: r["issuer_id"])
    return issuers


# ------------------------------------------------------------------------------------------------ prices
def y10_path():
    """Model 10Y G-sec yield: daily change inferred from the NAV of a real 10-year constant-maturity gilt fund,
    anchored at 6.75% on 2024-11-29 (benchmark 10Y was ~6.75% then)."""
    _, nav = load_mf(mapping.GILT_PROXY_CODE)
    nv = ffill(nav, TD)
    D_MOD, y = 7.0, 6.75
    out, prev = {TD[0]: y}, TD[0]
    for d_ in TD[1:]:
        r = math.log(nv[d_] / nv[prev])
        days = (D(d_) - D(prev)).days
        y += (((y / 100 - 0.002) * days / 365 - r) / D_MOD) * 100
        out[d_] = y
        prev = d_
    sm = {}
    for i, d_ in enumerate(TD):  # 3-point smoothing
        w = [out[TD[j]] for j in range(max(0, i - 1), min(len(TD), i + 2))]
        sm[d_] = sum(w) / len(w)
    return sm


OFF_T = [0.0, 0.25, 0.5, 1, 2, 3, 5, 7, 10, 15, 20, 30]
OFF_V = [-0.90, -0.85, -0.75, -0.60, -0.45, -0.35, -0.18, -0.07, 0.0, 0.10, 0.17, 0.22]


def curve_yield(y10, T):
    T = max(0.0, T)
    if T >= OFF_T[-1]:
        return y10 + OFF_V[-1]
    i = bisect.bisect_right(OFF_T, T) - 1
    a, b = OFF_T[i], OFF_T[i + 1]
    return y10 + OFF_V[i] + (OFF_V[i + 1] - OFF_V[i]) * (T - a) / (b - a)


def coupon_dates(mat, freq):
    out, k = [], 0
    c = mat
    while c > D(FIRST) - dt.timedelta(days=400):
        out.append(c)
        k += 1
        c = add_months(mat, -(12 // freq) * k)
    return sorted(out)


def bond_price(settle_d, cpn, mat, y_pct, freq):
    """(clean, accrued) per 100 face. Same discounting as gen_reference.ytm so yields can be re-solved from prices."""
    y = y_pct / 100.0
    cps = [c for c in coupon_dates(mat, freq) if c > settle_d]
    nxt, n = cps[0], len(cps)
    per = 182.5 if freq == 2 else 365.0
    f = (nxt - settle_d).days / per
    pv = sum((cpn / freq) / (1 + y / freq) ** (f + i) for i in range(n)) + 100 / (1 + y / freq) ** (f + n - 1)
    acc = (cpn / freq) * (1 - min(1.0, f))
    return pv - acc, acc


def build_prices():
    """returns rows, PX[symbol][date] = (price, acc_per_100), VOL"""
    rows, PX, VOL = [], collections.defaultdict(dict), {}
    y10 = y10_path()
    BOND_PATH = {}
    for i in INST:
        s, k = i["symbol"], i["_kind"]
        if k in ("EQ", "ETF"):
            ch = load_chart(i["_yahoo"])
            for d_ in TD:
                if d_ in ch["close"]:
                    PX[s][d_] = (round(ch["close"][d_], 2), 0.0)
                    VOL[(s, d_)] = ch["vol"].get(d_)
        elif k == "MF":
            _, nav = load_mf(i["_mf"])
            f = ffill(nav, TD)
            for d_ in TD:
                if d_ in f:
                    PX[s][d_] = (round(f[d_], 4), 0.0)
        else:
            mat, cpn, fq = D(i["maturity_date"]), float(i["coupon_rate_pct"]), i["_freq"]
            for d_ in TD:
                T = (mat - D(d_)).days / 365.25
                y = curve_yield(y10[d_], T) + i["_spread"]
                cl, ac = bond_price(D(d_), cpn, mat, y, fq)
                PX[s][d_] = (round(cl, 4), round(ac, 4))
                BOND_PATH.setdefault(s, {})[d_] = y
    # planted gap (EX008): KEI has no quotes on 2026-10-28..30
    gap = {"2026-10-28", "2026-10-29", "2026-10-30"}
    for d_ in gap:
        PX["KEI"].pop(d_, None)
    for i in INST:
        s = i["symbol"]
        for d_ in TD:
            if d_ not in PX[s]:
                continue
            p, ac = PX[s][d_]
            k = i["_kind"]
            rows.append(dict(price_date=d_, isin=i["isin"], symbol=s, price_type={"EQ": "CLOSE", "ETF": "CLOSE", "MF": "NAV"}.get(k, "CLEAN_PRICE"), price=p,
                             accrued_interest_per_100=ac if k in ("GS", "CB") else "", volume=VOL.get((s, d_)) if k in ("EQ", "ETF") and VOL.get((s, d_)) is not None else "",
                             currency="INR", source_id="SRC_MODEL" if k in ("GS", "CB") else "SRC_MKT", source_timestamp=f"{d_}T18:30:00{TS}"))
    return rows, PX, y10


def pget(PX, sym, d_):
    """(price, acc, price_date) latest on/before d_"""
    ser = PX[sym]
    if d_ in ser:
        return ser[d_][0], ser[d_][1], d_
    ks = sorted(k for k in ser if k <= d_)
    k = ks[-1]
    return ser[k][0], ser[k][1], k


# ------------------------------------------------------------------------------------------------ corporate actions
def build_actions():
    ca = []
    for i in INST:
        if i["_kind"] not in ("EQ", "ETF"):
            continue
        ch = load_chart(i["_yahoo"])
        s = i["symbol"]
        for d_, amt in ch["divs"]:
            pay = next_td((D(d_) + dt.timedelta(days=21)).isoformat()) or (D(d_) + dt.timedelta(days=21)).isoformat()
            ca.append(dict(isin=i["isin"], symbol=s, action_type="DIVIDEND", announcement_date="", ex_date=d_, record_date=d_, payment_date=pay, dividend_per_share=round(amt, 4),
                           ratio_old="", ratio_new="", description="Cash dividend (ex-date per Yahoo Finance events; payment date modelled as ex-date + 21 days)", source_id="SRC_MKT"))
        for d_, num, den in ch["splits"]:
            if s == "HDFCBANK":
                ca.append(dict(isin=i["isin"], symbol=s, action_type="BONUS", announcement_date="", ex_date=d_, record_date=d_, payment_date="", dividend_per_share="", ratio_old=1, ratio_new=1,
                               description="Bonus issue 1:1 (Yahoo split event 2:1). Prices and quantities in this dataset are restated for it", source_id="SRC_MKT"))
            elif s == "CONCOR":
                ca.append(dict(isin=i["isin"], symbol=s, action_type="BONUS", announcement_date="", ex_date=d_, record_date=d_, payment_date="", dividend_per_share="", ratio_old=4, ratio_new=1,
                               description="Bonus issue 1:4 (Yahoo split event 5:4). Prices and quantities in this dataset are restated for it", source_id="SRC_MKT"))
            elif s == "BAJFINANCE":
                ca.append(dict(isin=i["isin"], symbol=s, action_type="SPLIT", announcement_date="", ex_date=d_, record_date=d_, payment_date="", dividend_per_share="", ratio_old=1, ratio_new=2,
                               description="Sub-division of face value 2 to 1 (Yahoo split event 2:1)", source_id="SRC_MKT"))
                ca.append(dict(isin=i["isin"], symbol=s, action_type="BONUS", announcement_date="", ex_date=d_, record_date=d_, payment_date="", dividend_per_share="", ratio_old=1, ratio_new=4,
                               description="Bonus issue 4:1 on the same ex-date (not shown as a Yahoo event; the Yahoo close is adjusted for the combined 10x). Prices restated", source_id="SRC_MKT"))
            else:
                ca.append(dict(isin=i["isin"], symbol=s, action_type="SPLIT" if num > den else "BONUS", announcement_date="", ex_date=d_, record_date=d_, payment_date="", dividend_per_share="",
                               ratio_old=int(den), ratio_new=int(num), description=f"Yahoo split event {int(num)}:{int(den)}", source_id="SRC_MKT"))
    ca.sort(key=lambda r: (r["ex_date"], r["symbol"], r["action_type"]))
    for k, r in enumerate(ca, 1):
        r["ca_id"] = f"CA{k:04d}"
    cols = ["ca_id", "isin", "symbol", "action_type", "announcement_date", "ex_date", "record_date", "payment_date", "dividend_per_share", "ratio_old", "ratio_new", "description", "source_id"]
    return ca, cols


# ------------------------------------------------------------------------------------------------ benchmarks
def build_benchmarks(PX):
    S = {i["symbol"]: i for i in INST}
    lc = ffill(load_chart("^NSEI")["close"], TD)
    br = ffill(load_chart("^CRSLDX")["close"], TD)
    mid = ffill(load_chart("NIFTYMIDCAP150.NS")["close"], TD)
    sml = ffill(load_chart("NIFTYSMLCAP250.NS")["close"], TD)
    lv = collections.defaultdict(dict)
    for d_ in TD:
        lv["BM_LC"][d_] = 1000 * lc[d_] / lc[TD[0]]
        lv["BM_BROAD"][d_] = 1000 * br[d_] / br[TD[0]]
    wm, ws = mapping.MIDSMALL_WEIGHTS
    lv["BM_MIDSMALL"][TD[0]] = 1000.0
    # bond index: equal weight, daily rebalanced total return of the 8 bonds
    bonds = [i for i in INST if i["_kind"] in ("GS", "CB")]
    lv["BM_BOND"][TD[0]] = 1000.0
    lv["BM_HYB5050"][TD[0]] = 1000.0
    for a, b in zip(TD, TD[1:]):
        lv["BM_MIDSMALL"][b] = lv["BM_MIDSMALL"][a] * (1 + wm * (mid[b] / mid[a] - 1) + ws * (sml[b] / sml[a] - 1))
        rs = []
        for i in bonds:
            mat, cpn, fq = D(i["maturity_date"]), float(i["coupon_rate_pct"]), i["_freq"]
            cp = sum(cpn / fq for c in coupon_dates(mat, fq) if a < c.isoformat() <= b)
            pa, aa = PX[i["symbol"]][a]
            pb, ab = PX[i["symbol"]][b]
            rs.append((pb + ab + cp) / (pa + aa) - 1)
        rb = sum(rs) / len(rs)
        lv["BM_BOND"][b] = lv["BM_BOND"][a] * (1 + rb)
        lv["BM_HYB5050"][b] = lv["BM_HYB5050"][a] * (1 + 0.5 * (lc[b] / lc[a] - 1) + 0.5 * rb)
    levels = []
    for bid in ("BM_LC", "BM_BROAD", "BM_MIDSMALL", "BM_BOND", "BM_HYB5050"):
        for d_ in TD:
            levels.append(dict(level_date=d_, benchmark_id=bid, index_level=round(lv[bid][d_], 2), source_id="SRC_IDX" if bid in ("BM_LC", "BM_BROAD", "BM_MIDSMALL") else "SRC_MODEL"))
    # constituents: instruments of the master that are real members; weight ~ approximate market cap (current share count x restated price)
    shares = {}
    for i in INST:
        if i["_kind"] == "EQ":
            shares[i["symbol"]] = jload("yf", i["_yahoo"].replace("^", "_") + ".json")["info"].get("sharesOutstanding") or 0

    def mcw(sym, d_):
        return shares.get(sym, 0) * PX[sym][d_][0] if d_ in PX[sym] else shares.get(sym, 0) * pget(PX, sym, d_)[0]

    cdates = [FIRST] + QE[:8]
    cons = []

    def emit(bid, d_, members, tot=100.0):
        ws_ = [mcw(s, d_) for s in members]
        z = sum(ws_)
        for s, w in zip(members, ws_):
            cons.append(dict(as_of_date=d_, benchmark_id=bid, isin=S[s]["isin"], symbol=s, weight_pct=round(w / z * tot, 4), source_id="SRC_IDX"))
    eqs = [i for i in INST if i["_kind"] == "EQ"]
    for d_ in cdates:
        emit("BM_LC", d_, [i["symbol"] for i in eqs if i["symbol"] in N50])
        emit("BM_BROAD", d_, [i["symbol"] for i in eqs if i["symbol"] in N500])
        mids = [i["symbol"] for i in eqs if i["symbol"] in MID150]
        smls = [i["symbol"] for i in eqs if i["symbol"] in SML250]
        emit("BM_MIDSMALL", d_, mids, tot=wm * 100)
        emit("BM_MIDSMALL", d_, smls, tot=ws * 100)
        for i in bonds:
            cons.append(dict(as_of_date=d_, benchmark_id="BM_BOND", isin=i["isin"], symbol=i["symbol"], weight_pct=round(100.0 / len(bonds), 4), source_id="SRC_MODEL"))
        cons.append(dict(as_of_date=d_, benchmark_id="BM_HYB5050", isin="", symbol="BM_LC", weight_pct=50.0, source_id="SRC_MODEL"))
        cons.append(dict(as_of_date=d_, benchmark_id="BM_HYB5050", isin="", symbol="BM_BOND", weight_pct=50.0, source_id="SRC_MODEL"))
    master = [
        dict(benchmark_id="BM_LC", benchmark_name="Nifty 50 (price return)", asset_class="EQUITY", description="NSE Nifty 50 price index (Yahoo Finance ^NSEI), rebased to 1000. PRICE return: dividends are not included (it is not the TRI). Constituents listed here are the subset of the index present in the instrument master with approximate market-cap weights, not official index weights",
             index_type="PRICE_RETURN", base_date=FIRST, base_value=1000, currency="INR", composite_definition="", provider="NSE Indices (via Yahoo Finance)", source_id="SRC_IDX"),
        dict(benchmark_id="BM_BROAD", benchmark_name="Nifty 500 (price return)", asset_class="EQUITY", description="NSE Nifty 500 price index (Yahoo Finance ^CRSLDX), rebased to 1000. PRICE return, not TRI. Constituents listed are the subset of the index present in the instrument master with approximate market-cap weights",
             index_type="PRICE_RETURN", base_date=FIRST, base_value=1000, currency="INR", composite_definition="", provider="NSE Indices (via Yahoo Finance)", source_id="SRC_IDX"),
        dict(benchmark_id="BM_MIDSMALL", benchmark_name="Nifty Midsmallcap 400 proxy (price return)", asset_class="EQUITY", description="PROXY for the Nifty Midsmallcap 400: daily-rebalanced 65% Nifty Midcap 150 + 35% Nifty Smallcap 250 price indices (Yahoo Finance NIFTYMIDCAP150.NS, NIFTYSMLCAP250.NS), rebased to 1000. PRICE return, not TRI. The official index is not available on Yahoo",
             index_type="PRICE_RETURN", base_date=FIRST, base_value=1000, currency="INR", composite_definition="BM_MIDCAP150:65;BM_SMLCAP250:35", provider="NSE Indices (via Yahoo Finance), composite computed in-house", source_id="SRC_IDX"),
        dict(benchmark_id="BM_BOND", benchmark_name="Composite Bond Index (model)", asset_class="FIXED_INCOME", description="Equal-weight, daily-rebalanced total return index of the 8 bonds in the instrument master (4 G-secs, 4 AAA PSU/bank bonds). Built from MODEL-DERIVED clean prices (see market_prices SRC_MODEL), plus coupons. Not a published index",
             index_type="TOTAL_RETURN", base_date=FIRST, base_value=1000, currency="INR", composite_definition="", provider="Computed in-house (model prices)", source_id="SRC_MODEL"),
        dict(benchmark_id="BM_HYB5050", benchmark_name="Hybrid 50:50 (Nifty 50 price + Composite Bond)", asset_class="HYBRID", description="Daily-rebalanced blend: 50% BM_LC (Nifty 50 price return) + 50% BM_BOND (model total return)",
             index_type="COMPOSITE", base_date=FIRST, base_value=1000, currency="INR", composite_definition="BM_LC:50;BM_BOND:50", provider="Computed in-house", source_id="SRC_MODEL"),
    ]
    return master, levels, cons


# ------------------------------------------------------------------------------------------------ ledger simulation
FEES = {  # (instrument kind, side) -> brokerage, stt, stamp, exchange charges (fractions of gross); gst = 18% x (brokerage + exchange)
    ("EQ", "BUY"): (0.001, 0.001, 0.00015, 0.0000297), ("EQ", "SELL"): (0.001, 0.001, 0.0, 0.0000297),
    ("ETF", "BUY"): (0.0005, 0.0, 0.00015, 0.0000297), ("ETF", "SELL"): (0.0005, 0.0, 0.0, 0.0000297),
    ("GS", "BUY"): (0.0002, 0.0, 0.000001, 0.0), ("GS", "SELL"): (0.0002, 0.0, 0.0, 0.0),
    ("CB", "BUY"): (0.0002, 0.0, 0.000001, 0.0), ("CB", "SELL"): (0.0002, 0.0, 0.0, 0.0),
    ("MF", "BUY"): (0.0, 0.0, 0.00005, 0.0), ("MF", "SELL"): (0.0, 0.0, 0.0, 0.0),
}
TDS_RATE = collections.defaultdict(lambda: 0.10, {"ACC009": 0.20})   # NRI account taxed at 20% (as in the original ledger)


def fee_parts(kind, side, gross):
    b, st, sd, ex = FEES[(kind, side)]
    brk, stt, stamp, exc = r2(gross * b), r2(gross * st), r2(gross * sd), r2(gross * ex)
    gst = r2(0.18 * (brk + exc))
    return brk, stt, stamp, exc, gst


def fee_rate(kind, side):
    b, st, sd, ex = FEES[(kind, side)]
    return b + st + sd + ex + 0.18 * (b + ex)


def run_ledger(PX, CA, BOOST):
    S = {i["symbol"]: i for i in INST}
    O2 = OLD2NEW
    acc_rows = {r["account_id"]: r for r in rd("account_master.csv") if r["portfolio_id"]}
    fee_pct = {r["portfolio_id"]: float(r["management_fee_pct_pa"]) for r in rd("portfolio_master.csv")}
    tmpl = list(csv.DictReader(open(os.path.join(HERE, "template", "txn_template.csv"), encoding="utf8")))
    by_acc = collections.defaultdict(list)
    for t in tmpl:
        by_acc[t["account_id"]].append(t)
    div_by_sym = collections.defaultdict(list)
    for c in CA:
        if c["action_type"] == "DIVIDEND":
            div_by_sym[c["symbol"]].append(c)
    # coupon schedule per bond
    cpn_dates = {}
    for i in INST:
        if i["_kind"] in ("GS", "CB"):
            fq = i["_freq"]
            cpn_dates[i["symbol"]] = [c.isoformat() for c in coupon_dates(D(i["maturity_date"]), fq) if FIRST < c.isoformat() <= LAST]
    out, snapshots = [], []     # transactions, holding snapshots (date, acc, symbol, qty, cost)
    cash_hist = {}              # (date, acc) -> cash
    unsettled = []              # for custodian calc
    for acc in sorted(acc_rows):
        a = acc_rows[acc]
        pf = a["portfolio_id"]
        inv = a["investor_id"]
        cash, pos = 0.0, {}             # pos[sym] = [qty, cost]
        qty_at_ex = {}
        events = []                     # (date, order, kind, payload)
        for t in by_acc[acc]:
            d_ = next_td(t["trade_date"])
            if t["txn_type"] == "CAPITAL_INFLOW":
                events.append((d_, 0, "IN", t))
            elif t["txn_type"] == "CAPITAL_OUTFLOW":
                events.append((d_, 3, "OUT", t))
            else:
                events.append((d_, 2 if t["txn_type"] == "SELL" else 4, t["txn_type"], t))
        held_syms = {O2[t["old_symbol"]] for t in by_acc[acc] if t["old_symbol"]}
        for s in held_syms:
            for c in div_by_sym.get(s, []):
                events.append((c["ex_date"], -1, "EX", c))
                pay = c["payment_date"]
                if pay <= LAST:
                    events.append((pay, 1, "DIVPAY", c))
            for cd in cpn_dates.get(s, []):
                p = next_td(cd)
                if p:
                    events.append((p, 1, "CPN", (s, cd)))
        for m in QE:
            if m <= "2026-09-30":
                events.append((m, 6, "FEE", m))
        events.sort(key=lambda e: (e[0], e[1], int(e[3]["seq"]) if isinstance(e[3], dict) and "seq" in e[3] else 0))
        txns = []
        seq = 0

        def nav_at(d_):
            v = cash
            for s_, (q_, _) in pos.items():
                p_, ac_, _ = pget(PX, s_, d_)
                v += q_ * (p_ + ac_)
            return v

        def emit(d_, typ, sym="", qty="", price="", gross=0.0, brk=0.0, stt=0.0, stamp=0.0, exc=0.0, gst=0.0, tds=0.0, net=0.0, ca="", narr="", settle_d=None):
            nonlocal cash, seq
            seq += 1
            cash = cash + net
            txns.append(dict(trade_date=d_, settlement_date=settle_d or d_, txn_type=typ, symbol=sym, qty=qty, price=price, gross=gross, brokerage=brk, stt=stt, stamp=stamp, exc=exc,
                             gst=gst, tds=tds, net=net, ca_id=ca, narr=narr, acc=acc, pf=pf, inv=inv, _o=seq))

        # group trades by date for batch scaling
        i = 0
        while i < len(events):
            d_ = events[i][0]
            j = i
            while j < len(events) and events[j][0] == d_:
                j += 1
            day = events[i:j]
            i = j
            sells = [e for e in day if e[2] == "SELL"]
            buys = [e for e in day if e[2] == "BUY"]
            for _, _, kind, pl in [e for e in day if e[2] == "EX"]:
                qty_at_ex[(pl["symbol"], pl["ex_date"])] = pos.get(pl["symbol"], [0, 0])[0]
            for _, _, kind, pl in [e for e in day if e[2] == "IN"]:
                emit(d_, "CAPITAL_INFLOW", gross=float(pl["old_gross"]), net=float(pl["old_gross"]), narr=pl["narration"])
            for _, _, kind, pl in [e for e in day if e[2] == "DIVPAY"]:
                q = qty_at_ex.get((pl["symbol"], pl["ex_date"]), 0)
                if q > 0:
                    dps = float(pl["dividend_per_share"])
                    g = r2(q * dps)
                    inst = S[pl["symbol"]]
                    rate = 0.0 if inst["_kind"] == "ETF" else TDS_RATE[acc]
                    tds = r2(g * rate)
                    emit(d_, "DIVIDEND", pl["symbol"], q, dps, g, tds=tds, net=r2(g - tds), ca=pl["ca_id"], narr="Cash dividend credited")
            for _, _, kind, (s, cd) in [e for e in day if e[2] == "CPN"]:
                q = pos.get(s, [0, 0])[0]
                if q > 0:
                    inst = S[s]
                    fq = inst["_freq"]
                    per = float(inst["coupon_rate_pct"]) / fq
                    g = r2(q * per)
                    tds = r2(g * TDS_RATE[acc]) if inst["_kind"] == "CB" else 0.0
                    emit(d_, "INTEREST", s, q, round(per, 4), g, tds=tds, net=r2(g - tds), narr="Semi-annual coupon" if fq == 2 else "Annual coupon")
            # ---- sells
            for _, _, kind, t in sells:
                s = O2[t["old_symbol"]]
                inst = S[s]
                held = pos.get(s, [0, 0])[0]
                if held <= 0:
                    continue
                p, ac, _pd = pget(PX, s, d_)
                px_ = p + ac
                frac = float(t["old_qty"]) / float(t["held_before"]) if float(t["held_before"]) else 1.0
                if t["narration"].startswith("Raise cash"):
                    q = float(t["old_gross"]) / px_
                else:
                    q = held * frac
                q = held if (frac >= 0.995 and not t["narration"].startswith("Raise cash")) or q >= held else q
                q = round(q, 3) if inst["_kind"] == "MF" else float(int(round(q)))
                q = min(q, held)
                if q <= 0:
                    continue
                g = r2(q * px_)
                brk, stt, stamp, exc, gst = fee_parts(inst["_kind"], "SELL", g)
                net = r2(g - brk - stt - stamp - exc - gst)
                cost = pos[s][1] * q / held
                pos[s][0] -= q
                pos[s][1] -= cost
                if pos[s][0] <= 1e-9:
                    del pos[s]
                emit(d_, "SELL", s, q if inst["_kind"] == "MF" else int(q), round(px_, 4), g, brk, stt, stamp, exc, gst, 0.0, net, narr=t["narration"], settle_d=settle(d_))
            for _, _, kind, t in [e for e in day if e[2] == "OUT"]:
                amt = float(t["old_gross"])
                emit(d_, "CAPITAL_OUTFLOW", gross=amt, net=-amt, narr=t["narration"])
            # ---- buys (scaled to available cash)
            if buys:
                navv = nav_at(d_)
                avail = cash - RESERVE_PCT * navv
                wants = []
                for _, _, kind, t in buys:
                    s = O2[t["old_symbol"]]
                    inst = S[s]
                    p, ac, _pd = pget(PX, s, d_)
                    g = float(t["old_gross"]) * BOOST.get((acc, t["old_symbol"], t["narration"]), BOOST.get((acc, t["old_symbol"]), BOOST.get((acc, "*" + inst["_kind"]), 1.0)))
                    wants.append((s, inst, p + ac, g))
                need = sum(g * (1 + fee_rate(inst["_kind"], "BUY")) for _, inst, _, g in wants)
                scale = min(1.0, max(0.0, avail) / need) if need else 1.0
                for s, inst, px_, g in wants:
                    q = g * scale / px_
                    q = math.floor(q * 1000) / 1000 if inst["_kind"] == "MF" else float(math.floor(q))
                    if q <= 0:
                        continue
                    gr = r2(q * px_)
                    brk, stt, stamp, exc, gst = fee_parts(inst["_kind"], "BUY", gr)
                    net = -r2(gr + brk + stt + stamp + exc + gst)
                    pq = pos.setdefault(s, [0.0, 0.0])
                    pq[0] += q
                    pq[1] += -net
                    emit(d_, "BUY", s, q if inst["_kind"] == "MF" else int(q), round(px_, 4), gr, brk, stt, stamp, exc, gst, 0.0, net,
                         narr=[t for _, _, k, t in buys if O2[t["old_symbol"]] == s][0]["narration"], settle_d=settle(d_))
            for _, _, kind, m in [e for e in day if e[2] == "FEE"]:
                rate = fee_pct[pf]
                if nav_at(d_) <= 0:
                    continue
                fee = r2(nav_at(d_) * rate / 100 / 4)
                gst = r2(fee * 0.18)
                if fee + gst > cash:
                    fee = r2(max(0.0, cash) / 1.18)
                    gst = r2(fee * 0.18)
                emit(d_, "MANAGEMENT_FEE", gross=fee, gst=gst, net=-r2(fee + gst), narr=f"Management fee {rate}% p.a. for the quarter + GST")
            # record month-end snapshots after the day's events
            if d_ in ME or d_ == LAST:
                pass
        # month-end snapshots: replay by date
        tx_sorted = sorted(txns, key=lambda x: (x["trade_date"], x["_o"]))
        # holdings & cash by date: rebuild from txns to guarantee consistency
        p2, c2, k = {}, 0.0, 0
        for me in ME:
            while k < len(tx_sorted) and tx_sorted[k]["trade_date"] <= me:
                x = tx_sorted[k]
                k += 1
                c2 += x["net"]
                if x["txn_type"] == "BUY":
                    q = p2.setdefault(x["symbol"], [0.0, 0.0])
                    q[0] += float(x["qty"])
                    q[1] += -x["net"]
                elif x["txn_type"] == "SELL":
                    q = p2[x["symbol"]]
                    cost = q[1] * float(x["qty"]) / q[0]
                    q[0] -= float(x["qty"])
                    q[1] -= cost
                    if q[0] <= 1e-9:
                        del p2[x["symbol"]]
            if k == 0 and not p2 and c2 == 0:
                continue                      # account not yet funded at this month-end
            cash_hist[(me, acc)] = round(c2, 2)
            for s, (q, c) in p2.items():
                snapshots.append((me, acc, s, q, c))
            # unsettled trades at this month-end (custodian settlement-basis differences)
            for x in tx_sorted:
                if x["txn_type"] in ("BUY", "SELL") and x["trade_date"] <= me < x["settlement_date"]:
                    unsettled.append((me, acc, x["symbol"], x["txn_type"], float(x["qty"]), x["net"]))
        out.extend(txns)
    return out, snapshots, cash_hist, unsettled


# ------------------------------------------------------------------------------------------------ writers for the ledger layer
def write_ledger(PX, tx, snaps, cash_hist, unsettled):
    S = {i["symbol"]: i for i in INST}
    acc_rows = {r["account_id"]: r for r in rd("account_master.csv")}
    order = {a: n for n, a in enumerate(sorted(acc_rows))}
    kind_order = {"CAPITAL_INFLOW": 0, "SELL": 2, "CAPITAL_OUTFLOW": 3, "BUY": 4, "DIVIDEND": 1, "INTEREST": 1, "MANAGEMENT_FEE": 6}
    tx.sort(key=lambda x: (x["trade_date"], order[x["acc"]], kind_order[x["txn_type"]], x["_o"]))
    rows = []
    for n, x in enumerate(tx, 1):
        i = S.get(x["symbol"])
        rows.append(dict(txn_id=f"TXN{n:06d}", account_id=x["acc"], portfolio_id=x["pf"], investor_id=x["inv"], trade_date=x["trade_date"], settlement_date=x["settlement_date"],
                         txn_type=x["txn_type"], isin=i["isin"] if i else "", symbol=x["symbol"], quantity=x["qty"], price=x["price"], gross_amount=x["gross"], brokerage=x["brokerage"],
                         stt=x["stt"], stamp_duty=x["stamp"], exchange_charges=x["exc"], gst=x["gst"], tds=x["tds"], net_amount=x["net"], ca_id=x["ca_id"], narration=x["narr"],
                         source_id="SRC_PMS", source_txn_ref=f"ORB-{100000 + 7 * n}"))
    wr("transactions.csv", rows, ["txn_id", "account_id", "portfolio_id", "investor_id", "trade_date", "settlement_date", "txn_type", "isin", "symbol", "quantity", "price", "gross_amount", "brokerage", "stt", "stamp_duty", "exchange_charges", "gst", "tds", "net_amount", "ca_id", "narration", "source_id", "source_txn_ref"])
    # holdings
    pf_of = {a: r["portfolio_id"] for a, r in acc_rows.items() if r["portfolio_id"]}
    inv_of = {a: r["investor_id"] for a, r in acc_rows.items()}
    by = collections.defaultdict(list)
    for me, acc, s, q, c in snaps:
        by[(me, acc)].append((s, q, c))
    hrows = []
    navs = {}
    for me in ME:
        for acc in sorted({a for (m, a) in by if m == me} | {a for (m, a) in cash_hist if m == me}):
            items = sorted(by.get((me, acc), []))
            vals = []
            for s, q, c in items:
                p, ac, pd_ = pget(PX, s, me)
                mv = r2(q * p)
                ai = r2(q * ac) if S[s]["_kind"] in ("GS", "CB") else 0.0
                vals.append((s, q, c, p, pd_, mv, ai))
            nav = sum(v[5] + v[6] for v in vals) + cash_hist[(me, acc)]
            navs[(me, acc)] = nav
            for s, q, c, p, pd_, mv, ai in vals:
                q_out = round(q, 3) if S[s]["_kind"] == "MF" else float(int(round(q)))
                hrows.append(dict(as_of_date=me, account_id=acc, portfolio_id=pf_of[acc], investor_id=inv_of[acc], isin=S[s]["isin"], symbol=s, quantity=q_out, avg_cost=round(c / q, 4),
                                  cost_value=r2(c), price=p, price_date=pd_, market_value=mv, accrued_interest=ai, total_value=r2(mv + ai), weight_pct=round((mv + ai) / nav * 100, 3), source_id="SRC_PMS"))
    wr("holdings_pms.csv", hrows, ["as_of_date", "account_id", "portfolio_id", "investor_id", "isin", "symbol", "quantity", "avg_cost", "cost_value", "price", "price_date", "market_value", "accrued_interest", "total_value", "weight_pct", "source_id"])
    # custodian raw
    unq = collections.defaultdict(float)
    uncash = collections.defaultdict(float)
    for me, acc, s, side, q, net in unsettled:
        unq[(me, acc, s)] += q if side == "BUY" else -q
        uncash[(me, acc)] += -net            # buy: cash still with custodian (+); sell: proceeds not yet received (-)
    ccode = {a: r["custodian_client_code"] for a, r in acc_rows.items()}
    crow = []
    for h in hrows:
        me, acc, s = h["as_of_date"], h["account_id"], h["symbol"]
        q = h["quantity"] - unq.get((me, acc, s), 0.0)
        if q <= 0:
            continue
        crow.append((me, acc, s, q, h))
    # EX011: one position missing from the custodian file for one date
    drop = None
    for me, acc, s, q, h in crow:
        if me == "2026-09-30" and acc == "ACC004" and s == mapping.EQUITIES["NEELPIPE"]["yahoo"][:-3]:
            drop = (me, acc, s)
    cr = []
    for me, acc, s, q, h in crow:
        if (me, acc, s) == drop:
            continue
        i = S[s]
        dd = D(me)
        cr.append({"Valuation Date": f"{dd.day:02d}-{dd.month:02d}-{dd.year}", "Client Code": ccode[acc], "ISIN Code": i["isin"], "Security Name": i["instrument_name"].upper(),
                   "Holding Qty": round(q, 3) if i["_kind"] == "MF" else float(int(round(q))), "Free Qty": round(q, 3) if i["_kind"] == "MF" else float(int(round(q))), "Pledged Qty": 0,
                   "Closing Price": h["price"], "Valuation Amount (INR)": r2(q * h["price"])})
    wr("custodian_holdings_raw.csv", cr, ["Valuation Date", "Client Code", "ISIN Code", "Security Name", "Holding Qty", "Free Qty", "Pledged Qty", "Closing Price", "Valuation Amount (INR)"])
    # cash balances
    old_bank = [r for r in rd("cash_balances.csv") if r["balance_basis"] == "LEDGER"]
    old_dates = sorted({r["as_of_date"] for r in old_bank})
    new_dates = [FIRST] + ME
    assert len(old_dates) == len(new_dates), (len(old_dates), len(new_dates))
    dmap = dict(zip(old_dates, new_dates))
    cb = []
    for me in ME:
        for acc in sorted(pf_of):
            if (me, acc) not in cash_hist:
                continue
            v = cash_hist[(me, acc)]
            cb.append(dict(as_of_date=me, account_id=acc, balance_inr=v, balance_basis="TRADE_DATE", source_id="SRC_PMS"))
            cb.append(dict(as_of_date=me, account_id=acc, balance_inr=round(v + uncash.get((me, acc), 0.0), 2), balance_basis="SETTLEMENT_DATE", source_id="SRC_CUST"))
    for r in old_bank:
        cb.append(dict(as_of_date=dmap[r["as_of_date"]], account_id=r["account_id"], balance_inr=r["balance_inr"], balance_basis="LEDGER", source_id="SRC_BANK"))
    cb.sort(key=lambda r: (r["account_id"][:3] == "BNK", r["as_of_date"], r["account_id"], r["balance_basis"] != "TRADE_DATE"))
    wr("cash_balances.csv", cb, ["as_of_date", "account_id", "balance_inr", "balance_basis", "source_id"])
    return hrows, navs


# ------------------------------------------------------------------------------------------------ sources + dictionary
def patch_sources_and_dictionary():
    src = rd("source_systems.csv")
    for r in src:
        if r["source_id"] == "SRC_MKT":
            r["source_name"] = "Public market data (Yahoo Finance, NSE archives, AMFI NAVs via mfapi.in)"
            r["data_provided"] = "Instrument and issuer reference (NSE lists), daily closes, mutual fund NAVs, dividends/splits"
        if r["source_id"] == "SRC_IDX":
            r["source_name"] = "NSE Indices price series (via Yahoo Finance)"
            r["data_provided"] = "Benchmark price-index levels (Nifty 50, Nifty 500, midsmall proxy); composites computed in-house"
    if not any(r["source_id"] == "SRC_MODEL" for r in src):
        src.append(dict(source_id="SRC_MODEL", source_name="Model-derived prices (yield-curve pricing)", source_type="MODEL", data_provided="Clean prices of G-secs and corporate bonds derived from a modelled yield curve (10Y path inferred from a real 10Y constant-maturity gilt fund NAV); bond benchmark",
                        sync_frequency="DAILY", delivery_format="Internal", status="CONNECTED"))
    for sid, nm, typ, dp in (("SRC_ILLUSTRATIVE", "Illustrative look-through (synthetic)", "SYNTHETIC", "Fund look-through weights: generated for illustration, NOT the funds' real disclosed portfolios"),):
        if not any(r["source_id"] == sid for r in src):
            src.append(dict(source_id=sid, source_name=nm, source_type=typ, data_provided=dp, sync_frequency="QUARTERLY", delivery_format="Internal", status="CONNECTED"))
    wr("source_systems.csv", src, list(src[0].keys()))
    from common import PRISTINE
    dd = rd("00_data_dictionary.csv", PRISTINE)
    fixes = {
        ("instrument_master.csv", "isin"): ("ISIN (real; NSE / AMFI sourced, check digit verified)", None),
        ("instrument_master.csv", "rating_agency"): ("Agency (issuer long-term rating as publicly known; not re-verified)", None),
        ("instrument_master.csv", "amc_name"): ("Fund house (real)", "HDFC Mutual Fund"),
        ("instrument_master.csv", "symbol"): ("NSE symbol; AMFI scheme code prefixed MF for mutual funds", "HDFCBANK"),
        ("instrument_master.csv", "instrument_name"): ("Instrument name", "HDFC Bank Limited Equity Shares"),
        ("instrument_master.csv", "exchange"): ("Listing venue", "NSE"),
        ("instrument_master.csv", "listing_date"): ("Listing / issue date (NSE)", "1995-11-08"),
        ("instrument_master.csv", "face_value"): ("Face value (bonds quoted per 100 face)", "1"),
        ("instrument_master.csv", "coupon_rate_pct"): ("Annual coupon %", "7.06"),
        ("instrument_master.csv", "maturity_date"): ("Maturity", "2028-04-10"),
        ("issuer_master.csv", "cin"): ("Corporate Identification Number (blank: not sourced)", ""),
        ("issuer_master.csv", "lei"): ("Legal Entity Identifier (blank: not sourced)", ""),
        ("issuer_master.csv", "issuer_name"): ("Issuer legal name (NSE)", "HDFC Bank Limited"),
        ("issuer_master.csv", "group_name"): ("Business group", "HDFC Group"),
        ("issuer_master.csv", "nse_symbol"): ("NSE symbol", "HDFCBANK"),
        ("issuer_master.csv", "incorporation_year"): ("Year (blank: not sourced)", ""),
        ("benchmark_master.csv", "benchmark_name"): ("Name", "Nifty 50 (price return)"),
        ("benchmark_master.csv", "description"): ("Description (price vs total return and any proxying is stated here)", "NSE Nifty 50 price index (Yahoo Finance ^NSEI), rebased to 1000. PRICE return"),
        ("benchmark_master.csv", "index_type"): ("PRICE_RETURN / TOTAL_RETURN / COMPOSITE", "PRICE_RETURN"),
        ("benchmark_master.csv", "provider"): ("Provider", "NSE Indices (via Yahoo Finance)"),
        ("benchmark_constituents.csv", "isin"): ("ISIN (real)", "INE040A01034"),
        ("benchmark_constituents.csv", "symbol"): ("Exchange or short symbol", "HDFCBANK"),
        ("benchmark_constituents.csv", "weight_pct"): ("Weight % (approximate market-cap weight within the instrument-master subset; not official index weights)", "9.8"),
        ("market_prices.csv", "isin"): ("ISIN (real)", "INE040A01034"),
        ("market_prices.csv", "symbol"): ("Exchange or short symbol", "HDFCBANK"),
        ("market_prices.csv", "price"): ("Price per unit. Equities/ETFs: split/bonus-adjusted close (Yahoo). Funds: NAV (AMFI via mfapi). Bonds: MODEL clean price per 100 face (source_id SRC_MODEL); dirty price in transactions", "898.03"),
        ("market_prices.csv", "source_id"): ("Originating source (SRC_MKT real public data; SRC_MODEL model-derived bond prices)", "SRC_MKT"),
        ("transactions.csv", "isin"): ("ISIN (real)", "INE040A01034"),
        ("holdings_pms.csv", "isin"): ("ISIN (real)", "INE040A01034"),
        ("corporate_actions.csv", "isin"): ("ISIN (real)", "INE040A01034"),
        ("corporate_actions.csv", "payment_date"): ("Payment date (dividends: modelled as ex-date + 21 days; blank for splits/bonus)", ""),
    }
    for r in dd:
        k = (r["file"], r["column"])
        if k in fixes:
            r["description"] = fixes[k][0]
            if fixes[k][1] is not None:
                r["example"] = fixes[k][1]
    wr("00_data_dictionary.csv", dd, list(dd[0].keys()))
    wr_base("00_data_dictionary.csv", dd, list(dd[0].keys()))
    man = rd("00_manifest.csv", PRISTINE)
    MD = {
        "instrument_master.csv": ("60 real instruments: 40 NSE equities, 4 G-secs and 4 AAA bonds (NSE-listed ISINs), 8 direct-plan mutual funds, 4 ETFs", None),
        "issuer_master.csv": ("Issuers (legal names from NSE) incl. Government of India, AMCs, bond issuers and one parent/subsidiary link (HDFC Bank / HDFC Life)", None),
        "benchmark_master.csv": ("5 benchmarks: Nifty 50, Nifty 500, a Nifty Midsmallcap 400 proxy (all PRICE return, not TRI), a model bond index and a 50:50 composite", None),
        "benchmark_constituents.csv": ("Benchmark weights at start and each quarter-end (subset of real index members in the instrument master, approximate market-cap weights)", None),
        "market_prices.csv": ("Daily split/bonus-adjusted closes (Yahoo Finance), mutual fund NAVs (AMFI via mfapi.in) and MODEL-derived bond clean prices (source SRC_MODEL) with accrued interest", None),
        "benchmark_levels.csv": ("Daily benchmark index levels (base 1000): real NSE price indices; bond/hybrid levels are model-derived", None),
        "corporate_actions.csv": ("Real dividends (Yahoo Finance events; payment date modelled) and the splits / bonus issues of the period", None),
        "transactions.csv": ("Full ledger: inflows, trades re-priced at real closes, dividends, coupons, fees (prices on today's split/bonus-adjusted share basis)", None),
        "holdings_pms.csv": ("Month-end positions per account, trade-date basis, with cost and value (real closes)", None),
        "ref_trading_calendar.csv": ("Every calendar day with NSE trading flag (from the real Nifty 50 trading days); holiday names only where known", None),
        "source_systems.csv": ("Connected sources (market data is public data; bond prices are model-derived)", None),
    }
    for r in man:
        if r["file"] in MD:
            r["description"] = MD[r["file"]][0]
        if r["file"] == "benchmark_levels.csv":
            r["rows"] = ""
    wr_base("00_manifest.csv", man, ["file", "group", "description", "spec_ids", "source_id", "main_roles", "rows", "period"])



# ------------------------------------------------------------------------------------------------ investor-layer touch-ups
BANK_RENAME = {"Arunodaya Bank Ltd": ("HDFC Bank Ltd", "ARUN", "HDFC"), "Sahyadri Bank Ltd": ("ICICI Bank Ltd", "SAHY", "ICIC"), "Narmada Bank Ltd": ("State Bank of India", "NARM", "SBIN")}


def patch_investor_layer():
    """The only edits to the fictional investor layer: bank names on bank accounts, and the one security-specific restriction."""
    am = rd("account_master.csv")
    for r in am:
        for old, (new, oldp, newp) in BANK_RENAME.items():
            r["bank_name"] = r["bank_name"].replace(old, new)
            r["account_name"] = r["account_name"].replace(old, new)
            if r["ifsc"].startswith(oldp):
                r["ifsc"] = newp + r["ifsc"][len(oldp):]
    wr("account_master.csv", am, list(am[0].keys()))
    airtel = next(i for i in INST if i["_old"] == "SETUTEL")
    pr = rd("investor_preferences.csv")
    for r in pr:
        if r["restriction_type"] == "EXCLUDE_SECURITY":
            r["value"] = airtel["isin"]
            r["reason"] = "Conflict of interest declared by the investor (restricted security)"
    wr("investor_preferences.csv", pr, list(pr[0].keys()))


# ------------------------------------------------------------------------------------------------ base files for datagen (macro, financials, answer key)
BASE = os.path.join(HERE, "base")


def wr_base(name, rows, cols):
    os.makedirs(BASE, exist_ok=True)
    with open(os.path.join(BASE, name), "w", encoding="utf8", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(cols)
        for r in rows:
            w.writerow(["" if r.get(c) is None else r.get(c) for c in cols])


def build_base(PX, ca):
    import fundamentals
    eqs = [i for i in INST if i["_kind"] == "EQ"]
    divs = collections.defaultdict(list)
    for c in ca:
        if c["action_type"] == "DIVIDEND":
            divs[c["symbol"]].append((c["ex_date"], float(c["dividend_per_share"])))
    fin = fundamentals.build_financials(eqs, None, PX, divs, LAST)
    cols = ["issuer_id", "symbol", "period", "period_type", "period_end", "revenue_cr", "ebitda_cr", "pat_cr", "total_debt_cr", "net_worth_cr", "cash_cr", "roe_pct", "debt_equity",
            "interest_cover", "nim_pct", "gnpa_pct", "pe", "pb", "dividend_yield_pct", "reported_date", "source_id"]
    wr_base("issuer_financials.csv", fin, cols)
    usd = ffill(load_chart("INR=X")["close"], TD)
    vix = ffill(load_chart("^INDIAVIX")["close"], TD)
    wr_base("macro_daily.csv", [dict(date=d_, usdinr=round(usd[d_], 4), india_vix=round(vix[d_], 2)) for d_ in TD], ["date", "usdinr", "india_vix"])
    return len(fin)


def build_answer_key_base(PX):
    """EX001-EX021 of expected_exceptions.csv (pristine text, re-targeted at the real symbols and recomputed numbers) + manifest/dictionary base."""
    import calc_ref as C
    from common import PRISTINE
    S = {i["symbol"]: i for i in INST}
    nm = lambda old: next(i for i in INST if i["_old"] == old)
    ex = rd("expected_exceptions.csv", PRISTINE)
    ex = [r for r in ex if int(r["exception_id"][2:]) <= 13]
    hold_last = collections.defaultdict(list)
    for h in C.HOLD.items():
        pass
    def patch(eid, **kw):
        for r in ex:
            if r["exception_id"] == eid:
                r.update(kw)
    sun, kei, hdfc, kirl, itc = nm("CHHAYAMED"), nm("TANTUCAB"), nm("ARUNBANK"), nm("NEELPIPE"), nm("HIMLEAF")
    patch("EX005", record_key=sun["symbol"], description="Sector and market-cap category blank (planted: real metadata deliberately blanked).")
    patch("EX008", record_key=f"{kei['symbol']} 2026-10-28..2026-10-30", description="No prices for three trading days including the October month-end (quotes deliberately removed from the real series).",
          expected_behaviour="Flag missing prices; holdings for 2026-10-30 are valued at the 2026-10-27 price (price_date shows this).")
    patch("EX009", record_key=f"ACC010 {hdfc['symbol']} @ 2026-11-27")
    patch("EX011", record_key=f"ACC004 {kirl['symbol']} @ 2026-09-30")
    patch("EX012", record_key=f"INV010 / ACC014 {itc['symbol']}", description=f"Investor excludes Cigarettes & Tobacco Products but the Multi Cap Growth account holds {itc['instrument_name'].replace(' Equity Shares', '')}.")
    nav = C.nav(["ACC020"])
    ms = sum(float(h["total_value"]) for h in C.HOLD[(C.LAST, "ACC020")] if S_by_isin(h["isin"])["market_cap_category"] in ("MID", "SMALL") or h["isin"] == sun["isin"]) / nav * 100
    patch("EX013", description=f"Risk profile changed from AGGRESSIVE to CONSERVATIVE (2026-03-16, max equity 20%) but the account is ~{ms:.0f}% mid/small-cap equity.")
    rows = []
    for a in C.PMS_ACCOUNTS:
        for b in C.breaches([a]):
            rows.append(b)
    rows.sort(key=lambda b: (b[0], b[1]))
    PFN = {p: r["portfolio_name"] for p, r in C.PF.items()}
    start = 14
    assert len(rows) == 8, f"expected 8 breaches to keep EX014-EX021 stable, got {len(rows)}"
    for k, (a, rid, t, sv, act, lim, sev, br) in enumerate(rows):
        pf = C.ACC[a]["portfolio_id"]
        if t == "MAX_SINGLE_SECURITY_PCT":
            n_ = C.nav([a])
            top = max(C.HOLD[(C.LAST, a)], key=lambda h: float(h["total_value"]))
            sv = top["symbol"]
        key = f"{a} {rid} {sv} @ {C.LAST}"
        desc = f"{PFN[pf]}: {t} {sv} = {act:.2f}% vs limit <= {lim} ({sev})."
        ex.append(dict(exception_id=f"EX{start + k:03d}", exception_category="MANDATE_BREACH", spec_ids="FT-29; FA-14; GV-18", file="holdings_pms.csv + portfolio_mandate_rules.csv", record_key=key,
                       description=desc, expected_behaviour="Flag in mandate check and in answers about the portfolio."))
    ex.sort(key=lambda r: r["exception_id"])
    wr_base("expected_exceptions.csv", ex, ["exception_id", "exception_category", "spec_ids", "file", "record_key", "description", "expected_behaviour"])
    return rows


def S_by_isin(isin):
    return next(i for i in INST if i["isin"] == isin)


# ------------------------------------------------------------------------------------------------ main
BOOST = {}
try:
    sys.path.insert(0, HERE)
    from overlay import BOOST as _B
    BOOST = _B
except ImportError:
    pass


def main():
    cal = build_calendar()
    wr("ref_trading_calendar.csv", cal, ["date", "weekday", "is_trading_day", "holiday_name", "exchange"])
    issuers = build_universe()
    cols_i = ["isin", "symbol", "exchange", "instrument_name", "instrument_type", "asset_class", "sub_asset_class", "sector", "industry", "market_cap_category", "issuer_id", "currency", "face_value", "lot_size", "listing_date", "coupon_rate_pct", "coupon_frequency", "maturity_date", "credit_rating", "rating_agency", "amc_name", "scheme_category", "plan", "option", "status", "source_id", "last_updated"]
    wr("instrument_master.csv", INST, cols_i)
    wr("issuer_master.csv", issuers, ["issuer_id", "issuer_name", "issuer_type", "cin", "lei", "sector", "industry", "country", "parent_issuer_id", "group_name", "listing_status", "nse_symbol", "incorporation_year", "source_id", "last_updated"])
    prices, PX, y10 = build_prices()
    wr("market_prices.csv", prices, ["price_date", "isin", "symbol", "price_type", "price", "accrued_interest_per_100", "volume", "currency", "source_id", "source_timestamp"])
    ca, cols_ca = build_actions()
    wr("corporate_actions.csv", ca, cols_ca)
    bm, lv, cons = build_benchmarks(PX)
    wr("benchmark_master.csv", bm, list(bm[0].keys()))
    wr("benchmark_levels.csv", lv, ["level_date", "benchmark_id", "index_level", "source_id"])
    wr("benchmark_constituents.csv", cons, ["as_of_date", "benchmark_id", "isin", "symbol", "weight_pct", "source_id"])
    tx, snaps, cash_hist, unsettled = run_ledger(PX, ca, BOOST)
    hrows, navs = write_ledger(PX, tx, snaps, cash_hist, unsettled)
    patch_sources_and_dictionary()
    patch_investor_layer()
    nfin = build_base(PX, ca)
    brs = build_answer_key_base(PX)
    neg = [(k, v) for k, v in cash_hist.items() if v < 0]
    print("instruments", len(INST), "issuers", len(issuers), "prices", len(prices), "ca", len(ca), "txns", len(tx), "holdings", len(hrows), "negative cash month-ends", len(neg))
    ys = [y for y in y10.values()]
    print("issuer_financials rows (base)", nfin, "| breaches at LAST:", [(b[0], b[1], round(b[4], 2)) for b in brs])
    print("10Y model yield range %.2f-%.2f, last %.2f" % (min(ys), max(ys), ys[-1]))
    print("unsettled at month-ends:", [(u[0], u[1], u[2], u[3]) for u in unsettled])


if __name__ == "__main__":
    main()
