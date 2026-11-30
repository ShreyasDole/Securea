"""issuer_financials.csv, fund_constituents.csv, market_rates.csv, yield_curve_snapshots.csv"""
import os, sys, math, collections, datetime as dt
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *

REALBASE = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "realdata", "base"))
ins = {r["isin"]: r for r in rd("instrument_master.csv")}
by_sym = {r["symbol"]: r for r in ins.values()}
issuers = {r["issuer_id"]: r for r in rd("issuer_master.csv")}
px = load_prices()
LASTD = LAST

# ---------------------------------------------------------------- split adjustment
# The real-data price series (Yahoo closes) are ALREADY split/bonus adjusted (restated to today's share basis), so no further
# adjustment is applied: adj_events stays empty and adj_price() is the identity.  The splits / bonuses are still listed in
# corporate_actions for information.
CA = rd("corporate_actions.csv")
adj_events = collections.defaultdict(list)  # symbol -> [(ex_date, factor)]; intentionally empty (see above)


def adj_price(sym, date):
    """Price at `date` expressed on today's share basis (split/bonus adjusted)."""
    ds = sorted(px[sym])
    prior = [x for x in ds if x <= date]
    p = px[sym][prior[-1]] if prior else px[sym][ds[0]]
    f = 1.0
    for ex, fac in adj_events.get(sym, []):
        if ex > date:
            f *= fac
    return p / f


# ================================================================= 1. issuer_financials
def gen_financials():
    """REAL statements (Yahoo Finance via yfinance, cached by tools/realdata/fetch.py and converted by realdata/fundamentals.py into
    realdata/base/issuer_financials.csv).  Nothing is drawn at random: fields Yahoo does not provide stay blank.
    One planted exception is applied on top: the Q1FY27 revenue/EBITDA of the first small-cap with such a quarter is 100x (lakh vs crore)."""
    rows = rd("issuer_financials.csv", REALBASE)
    for row in rows:
        row["issuer_id"] = row["issuer_id"]
    cand = [r for r in rows if r["period"] == "Q1FY27" and r["revenue_cr"] and ins_by_symbol(r["symbol"])["industry"] == "Other Textile Products"] or            [r for r in rows if r["period"] == "Q1FY27" and r["revenue_cr"] and ins_by_symbol(r["symbol"])["market_cap_category"] == "SMALL"]
    if cand:
        t = cand[0]
        t["revenue_cr"] = round(float(t["revenue_cr"]) * 100, 1)
        if t["ebitda_cr"]:
            t["ebitda_cr"] = round(float(t["ebitda_cr"]) * 100, 1)
        PLANTED["unit_error"] = t["symbol"]
    return rows


def ins_by_symbol(sym):
    return by_sym[sym]


PLANTED = {}


# ================================================================= 2. fund_constituents
QE = quarter_ends()


def lognorm_weights(rn, n, sigma=0.6):
    w = [math.exp(rn.gauss(0, sigma)) for _ in range(n)]
    s = sum(w)
    return [x / s for x in w]


def norm_to(ws, total):
    s = sum(ws)
    out = [round(w / s * total, 3) for w in ws]
    out[out.index(max(out))] = round(out[out.index(max(out))] + (total - sum(out)), 3)
    return out


def symset(cap=None, sector=None, itype="EQUITY_SHARE"):
    return sorted(i["symbol"] for i in ins.values() if i["instrument_type"] == itype and (cap is None or i["market_cap_category"] == cap) and (sector is None or i["sector"] == sector))


LARGE, MID, SMALL = symset("LARGE"), symset("MID"), symset("SMALL")
NON_CASH_DEBT = {i["symbol"]: i["instrument_type"] for i in sorted(ins.values(), key=lambda x: (x["instrument_type"], x["maturity_date"])) if i["instrument_type"] in ("CORPORATE_BOND", "GSEC")}
_cat = {i["scheme_category"]: i["symbol"] for i in ins.values() if i["instrument_type"] == "MUTUAL_FUND"}
ROLE = dict(LIQ=_cat["Liquid Fund"], SHD=_cat["Short Duration Fund"], CBF=_cat["Corporate Bond Fund"], GLT=_cat["Gilt Fund"], LCF=_cat["Large Cap Fund"], FLX=_cat["Flexi Cap Fund"],
            MID=_cat["Mid Cap Fund"], BAF=_cat["Balanced Advantage Fund"], LCETF="NIFTYBEES", BNKETF="BANKBEES", GOLDETF="GOLDBEES", LIQETF="LIQUIDBEES")
FUNDS = {s: by_sym[s] for s in ROLE.values()}
BANKS = ["HDFCBANK", "ICICIBANK", "SBIN", "AUBANK"]   # financial-services names present in the instrument master


def gen_funds():
    r = rng("funds")
    rows = []
    bm = collections.defaultdict(dict)
    for c in rd("benchmark_constituents.csv"):
        if c["benchmark_id"] == "BM_LC":
            bm[c["as_of_date"]][c["symbol"]] = float(c["weight_pct"])
    bm_dates = sorted(bm)
    state = {}

    def emit(fund, date, comp):
        """comp: list of (symbol, isin, name, asset_type, weight)"""
        f = FUNDS[fund]
        for sym, isin, name, at, w in comp:
            sector = ins[isin]["sector"] if isin in ins else ""
            rows.append(dict(as_of_date=date, fund_isin=f["isin"], fund_symbol=fund, constituent_isin=isin, constituent_symbol=sym,
                             constituent_name=name, asset_type=at, weight_pct=w, sector=sector, source_id="SRC_ILLUSTRATIVE"))

    def instr(sym):
        i = by_sym[sym]
        return sym, i["isin"], i["instrument_name"], i["instrument_type"].replace("_SHARE", "").replace("EQUITY", "EQUITY"), i

    def equity_comp(fund, date, pool, n, total, sigma=0.55):
        key = fund
        if key not in state:
            picks = r.sample(pool, n)
            state[key] = {s: math.exp(r.gauss(0, sigma)) for s in picks}
        else:  # drift + occasional turnover
            for s in list(state[key]):
                state[key][s] *= math.exp(r.gauss(0, 0.09))
            if r.random() < 0.5 and len(state[key]) > n - 2:
                out = min(state[key], key=state[key].get)
                del state[key][out]
                cand = [x for x in pool if x not in state[key]]
                state[key][r.choice(cand)] = math.exp(r.gauss(-0.4, 0.3))
        syms = sorted(state[key])
        ws = norm_to([state[key][s] for s in syms], total)
        return [(s, by_sym[s]["isin"], by_sym[s]["instrument_name"], "EQUITY", w) for s, w in zip(syms, ws)]

    def treps(total, name="TREPS / Cash & equivalents"):
        return [("TREPS", "NA-TREPS", name, "TREPS", total)]

    for date in QE:
        # --- equity funds
        emit(ROLE["LCF"], date, equity_comp(ROLE["LCF"], date, LARGE, 17, 97.6) + treps(2.4))
        emit(ROLE["FLX"], date, equity_comp(ROLE["FLX"], date, LARGE + MID + SMALL, 24, 95.4) + treps(4.6))
        emit(ROLE["MID"], date, equity_comp(ROLE["MID"], date, MID + SMALL[:3], 15, 96.8) + treps(3.2))
        # --- bank ETF (financial services only)
        bk = BANKS
        base = [38, 30, 22, 8]
        ws = norm_to([b * math.exp(r.gauss(0, 0.04)) for b in base], 98.1)
        emit(ROLE["BNKETF"], date, [(s, by_sym[s]["isin"], by_sym[s]["instrument_name"], "EQUITY", w) for s, w in zip(bk, ws)] + treps(1.9))
        # --- large cap index ETF = benchmark weights at nearest benchmark date
        bd = max(x for x in bm_dates if x <= date)
        syms = sorted(bm[bd])
        ws = norm_to([bm[bd][s] for s in syms], 100.0)
        emit(ROLE["LCETF"], date, [(s, by_sym[s]["isin"], by_sym[s]["instrument_name"], "EQUITY", w) for s, w in zip(syms, ws)])
        # --- hybrid BAF
        eq = equity_comp(ROLE["BAF"], date, LARGE, 12, 54.0)
        debt_names = list(NON_CASH_DEBT)
        dw = norm_to([r.uniform(0.5, 1.5) for _ in debt_names], 41.0)
        debt = [(s, by_sym[s]["isin"], by_sym[s]["instrument_name"], NON_CASH_DEBT[s], w) for s, w in zip(debt_names, dw)]
        emit(ROLE["BAF"], date, eq + debt + treps(5.0))
        # --- debt funds
        names = list(NON_CASH_DEBT)
        bonds = [n for n in names if NON_CASH_DEBT[n] == "CORPORATE_BOND"]
        gsecs = [n for n in names if NON_CASH_DEBT[n] == "GSEC"]
        bw = norm_to([r.uniform(0.6, 1.4) for _ in bonds], 58.0)
        gw = norm_to([r.uniform(0.6, 1.4) for _ in gsecs], 38.0)
        emit(ROLE["SHD"], date, [(s, by_sym[s]["isin"], by_sym[s]["instrument_name"], "CORPORATE_BOND", w) for s, w in zip(bonds, bw)] +
             [(s, by_sym[s]["isin"], by_sym[s]["instrument_name"], "GSEC", w) for s, w in zip(gsecs, gw)] + treps(4.0))
        bw = norm_to([r.uniform(0.6, 1.4) for _ in bonds], 84.0)
        gw = norm_to([r.uniform(0.6, 1.4) for _ in gsecs], 9.0)
        emit(ROLE["CBF"], date, [(s, by_sym[s]["isin"], by_sym[s]["instrument_name"], "CORPORATE_BOND", w) for s, w in zip(bonds, bw)] +
             [(s, by_sym[s]["isin"], by_sym[s]["instrument_name"], "GSEC", w) for s, w in zip(gsecs, gw)] + treps(7.0))
        gw = norm_to([r.uniform(0.7, 1.3) for _ in gsecs], 96.5)
        emit(ROLE["GLT"], date, [(s, by_sym[s]["isin"], by_sym[s]["instrument_name"], "GSEC", w) for s, w in zip(gsecs, gw)] + treps(3.5))
        # --- liquid / gold
        emit(ROLE["LIQ"], date, treps(71.0) + [("TBILL91", "NA-TBILL91", "91-day Treasury Bill (rolling)", "TBILL", 29.0)])
        emit(ROLE["LIQETF"], date, treps(100.0))
        emit(ROLE["GOLDETF"], date, [("GOLD", "NA-GOLD", "Physical gold (99.5% purity)", "COMMODITY", 98.6)] + treps(1.4))
    # planted: SPFLX 2026-06-30 weights sum to 97.8 (drop 2.2 off the cash line)
    for row in rows:
        if row["fund_symbol"] == ROLE["FLX"] and row["as_of_date"] == "2026-06-30" and row["asset_type"] == "TREPS":
            row["weight_pct"] = round(row["weight_pct"] - 2.2, 3)
    return rows


# ================================================================= 3. rates
def add_months(d0, n):
    y, m = divmod(d0.month - 1 + n, 12)
    y += d0.year
    m += 1
    day = min(d0.day, [31, 29 if y % 4 == 0 else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1])
    return dt.date(y, m, day)


def ytm(dirty, coupon, mat, settle):
    cp = []
    c = mat
    k = 0
    while c > settle:
        cp.append(c)
        k += 1
        c = add_months(mat, -6 * k)
    cp = sorted(cp)
    nxt = cp[0]
    f = (nxt - settle).days / 182.5
    n = len(cp)

    def pv(y):
        tot = sum((coupon / 2) / (1 + y / 2) ** (f + i) for i in range(n))
        return tot + 100 / (1 + y / 2) ** (f + n - 1)
    lo, hi = 0.0, 0.3
    for _ in range(60):
        mid = (lo + hi) / 2
        if pv(mid) > dirty:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2 * 100


def gsec_curve_by_date():
    acc = {}
    for p in rd("market_prices.csv"):
        if p["price_type"] == "CLEAN_PRICE" and by_sym[p["symbol"]]["instrument_type"] == "GSEC":
            acc[(p["symbol"], p["price_date"])] = (float(p["price"]), float(p["accrued_interest_per_100"] or 0))
    pts = {}
    gs = sorted((i for i in ins.values() if i["instrument_type"] == "GSEC"), key=lambda i: i["maturity_date"])
    for dte in trading_days():
        cur = []
        for g in gs:
            if (g["symbol"], dte) in acc:
                cl, ai = acc[(g["symbol"], dte)]
                mat = d(g["maturity_date"])
                T = (mat - d(dte)).days / 365.25
                cur.append((T, ytm(cl + ai, float(g["coupon_rate_pct"]), mat, d(dte))))
        pts[dte] = cur
    return pts


def interp(pts, T):
    pts = sorted(pts)
    if T <= pts[0][0]:
        slope = (pts[1][1] - pts[0][1]) / (pts[1][0] - pts[0][0])
        return pts[0][1] + max(-0.05, min(0.05, slope)) * (T - pts[0][0])
    if T >= pts[-1][0]:
        return pts[-1][1] + 0.02 * (T - pts[-1][0])
    for (t0, y0), (t1, y1) in zip(pts, pts[1:]):
        if t0 <= T <= t1:
            return y0 + (y1 - y0) * (T - t0) / (t1 - t0)


REPO = [("2024-11-29", 6.50), ("2025-02-07", 6.25), ("2025-04-09", 6.00), ("2025-06-06", 5.50), ("2025-12-05", 5.25)]   # RBI policy repo; no change assumed after 2025-12-05 (not verified)


def gen_rates():
    """repo: real RBI decisions (to 2025-12); gsec_*: solved from the MODEL-priced G-secs (see market_prices SRC_MODEL); tbill: modelled off repo and the
    10y yield (no deterministic noise); usdinr and india_vix: REAL (Yahoo Finance, realdata/base/macro_daily.csv); india_cpi_yoy: blank (no verified source)."""
    days = trading_days()
    pts = gsec_curve_by_date()
    macro = {r["date"]: r for r in rd("macro_daily.csv", REALBASE)}
    lc = {x["level_date"]: float(x["index_level"]) for x in rd("benchmark_levels.csv") if x["benchmark_id"] == "BM_LC"}
    br = {x["level_date"]: float(x["index_level"]) for x in rd("benchmark_levels.csv") if x["benchmark_id"] == "BM_BROAD"}
    rows = []
    for dte in days:
        repo = [r for d0, r in REPO if d0 <= dte][-1]
        g1 = round(interp(pts[dte], 1.0), 3)
        g5 = round(interp(pts[dte], 5.0), 3)
        g10 = round(interp(pts[dte], 10.0), 3)
        tb = round(repo - 0.10 + 0.08 * (g10 - 6.6), 3)
        rows.append(dict(rate_date=dte, repo_rate=repo, tbill_91d=tb, gsec_1y=g1, gsec_5y=g5, gsec_10y=g10, usdinr=macro[dte]["usdinr"],
                         india_cpi_yoy=None, bm_lc_level=lc[dte], bm_broad_level=br[dte], india_vix=macro[dte]["india_vix"], source_id="SRC_MKT"))
    for row in rows:  # planted decimal slip
        if row["rate_date"] == "2026-03-12":
            row["gsec_5y"] = round(row["gsec_5y"] * 10, 3)
    return rows, pts


def gen_curves(rates, pts):
    rows = []
    byd = {x["rate_date"]: x for x in rates}
    dates = QE + [LAST]
    for dte in dates:
        x = byd[dte]
        T = [0.25, 0.5, 1, 2, 3, 5, 7, 10, 15, 20, 30]
        base = {0.25: float(x["tbill_91d"]), 1: float(x["gsec_1y"]), 5: pts and interp(pts[dte], 5.0), 10: interp(pts[dte], 10.0)}
        for t in T:
            if t == 0.25:
                y = base[0.25]
            elif t == 0.5:
                y = (base[0.25] + base[1]) / 2
            elif t in (2, 3):
                y = interp(pts[dte], t)
            elif t == 7:
                y = interp(pts[dte], 7.0)
            elif t == 15:
                y = interp(pts[dte], 10.0) + 0.10
            elif t == 20:
                y = interp(pts[dte], 10.0) + 0.17
            elif t == 30:
                y = interp(pts[dte], 10.0) + 0.22
            else:
                y = interp(pts[dte], float(t))
            if dte == "2025-09-30" and t == 10:  # planted gap
                continue
            rows.append(dict(as_of_date=dte, curve_name="INR_GSEC", tenor_years=t, yield_pct=round(y, 3), source_id="SRC_MKT"))
    return rows


if __name__ == "__main__":
    fin = gen_financials()
    import json
    n1 = wr("issuer_financials.csv", fin, ["issuer_id", "symbol", "period", "period_type", "period_end", "revenue_cr", "ebitda_cr", "pat_cr", "total_debt_cr", "net_worth_cr", "cash_cr", "roe_pct", "debt_equity", "interest_cover", "nim_pct", "gnpa_pct", "pe", "pb", "dividend_yield_pct", "reported_date", "source_id"])
    fc = gen_funds()
    n2 = wr("fund_constituents.csv", fc, ["as_of_date", "fund_isin", "fund_symbol", "constituent_isin", "constituent_symbol", "constituent_name", "asset_type", "weight_pct", "sector", "source_id"])
    rates, pts = gen_rates()
    n3 = wr("market_rates.csv", rates)
    n4 = wr("yield_curve_snapshots.csv", gen_curves(rates, pts))
    json.dump(PLANTED, open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "planted_ref.json"), "w"), indent=1)
    print("issuer_financials", n1, "fund_constituents", n2, "market_rates", n3, "yield_curve_snapshots", n4)
    g10 = [float(x["gsec_10y"]) for x in rates]
    g5 = sorted(float(x["gsec_5y"]) for x in rates)
    print("gsec_10y range", min(g10), max(g10), "gsec_5y median", g5[len(g5) // 2], "usdinr last", rates[-1]["usdinr"], "vix last", rates[-1]["india_vix"])
