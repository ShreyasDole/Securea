"""issuer_financials.csv, fund_constituents.csv, market_rates.csv, yield_curve_snapshots.csv"""
import os, sys, math, collections, datetime as dt
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *

ins = {r["isin"]: r for r in rd("instrument_master.csv")}
by_sym = {r["symbol"]: r for r in ins.values()}
issuers = {r["issuer_id"]: r for r in rd("issuer_master.csv")}
px = load_prices()
LASTD = LAST

# ---------------------------------------------------------------- split adjustment
CA = rd("corporate_actions.csv")
adj_events = collections.defaultdict(list)  # symbol -> [(ex_date, factor)] factor = shares multiplier
for c in CA:
    if c["action_type"] == "SPLIT":
        adj_events[c["symbol"]].append((c["ex_date"], float(c["ratio_new"]) / float(c["ratio_old"])))
    elif c["action_type"] == "BONUS":
        adj_events[c["symbol"]].append((c["ex_date"], (float(c["ratio_old"]) + float(c["ratio_new"])) / float(c["ratio_old"])))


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
SECTOR = {  # ebitda%, pe range, roe range, d/e range, growth range
    "Information Technology": ((22, 26), (22, 32), (22, 32), (0.0, 0.08), (8, 14)),
    "Fast Moving Consumer Goods": ((22, 28), (38, 55), (22, 35), (0.0, 0.15), (7, 12)),
    "Oil Gas & Consumable Fuels": ((12, 16), (10, 15), (12, 16), (0.4, 0.7), (4, 9)),
    "Power": ((28, 40), (12, 20), (10, 14), (1.0, 1.8), (6, 12)),
    "Healthcare": ((22, 28), (28, 42), (14, 20), (0.1, 0.4), (9, 15)),
    "Automobile and Auto Components": ((11, 15), (18, 28), (16, 22), (0.2, 0.5), (7, 13)),
    "Metals & Mining": ((16, 22), (8, 14), (12, 18), (0.6, 1.0), (3, 9)),
    "Telecommunication": ((45, 52), (25, 45), (8, 14), (1.5, 3.0), (8, 14)),
    "Capital Goods": ((11, 16), (28, 45), (14, 20), (0.1, 0.5), (12, 20)),
    "Construction Materials": ((17, 22), (20, 30), (11, 15), (0.3, 0.6), (6, 11)),
    "Chemicals": ((16, 22), (25, 40), (14, 20), (0.2, 0.6), (8, 14)),
    "Realty": ((25, 32), (22, 35), (10, 16), (0.5, 1.2), (10, 18)),
    "Consumer Durables": ((9, 13), (35, 55), (14, 22), (0.1, 0.4), (10, 16)),
    "Services": ((14, 20), (22, 35), (14, 20), (0.2, 0.6), (9, 15)),
    "Textiles": ((12, 16), (14, 22), (10, 14), (0.8, 1.4), (3, 8)),
    "": ((14, 18), (25, 38), (13, 18), (0.2, 0.5), (8, 12)),
}
MCAP = {"LARGE": (60000, 450000), "MID": (15000, 60000), "SMALL": (2000, 12000), "": (3000, 8000)}
PERIODS = [
    ("FY2024", "ANNUAL", "2024-03-31", "2024-05-24"), ("FY2025", "ANNUAL", "2025-03-31", "2025-05-23"),
    ("FY2026", "ANNUAL", "2026-03-31", "2026-05-22"), ("Q3FY26", "QUARTER", "2025-12-31", "2026-01-30"),
    ("Q4FY26", "QUARTER", "2026-03-31", "2026-05-22"), ("Q1FY27", "QUARTER", "2026-06-30", "2026-07-31"),
    ("Q2FY27", "QUARTER", "2026-09-30", "2026-10-30"),
]


def lender_kind(i):
    ind = i["industry"]
    if "Life Insurance" in ind:
        return "INSURER"
    if "Bank" in ind:
        return "PSU_BANK" if "Public" in ind else ("SFB" if "Small" in ind else "PVT_BANK")
    if "Non Banking" in ind:
        return "NBFC"
    if "Microfinance" in ind:
        return "MFI"
    return None


def gen_financials():
    r = rng("financials")
    rows = []
    div_ttm = collections.defaultdict(float)
    for c in CA:
        if c["action_type"] == "DIVIDEND" and "2025-11-28" < c["ex_date"] <= LASTD:
            div_ttm[c["symbol"]] += float(c["dividend_per_share"])
    for iid in sorted(issuers):
        iss = issuers[iid]
        if iss["issuer_type"] != "LISTED_COMPANY":
            continue
        inst = [i for i in ins.values() if i["issuer_id"] == iid and i["instrument_type"] == "EQUITY_SHARE"][0]
        sym = inst["symbol"]
        sec = inst["sector"]
        kind = lender_kind(iss)
        lo, hi = MCAP[inst["market_cap_category"]]
        mcap = r.uniform(lo, hi)  # Cr
        price = px[sym][LASTD]
        if kind:
            pe_rng = {"PVT_BANK": (14, 22), "PSU_BANK": (7, 11), "SFB": (10, 16), "NBFC": (15, 25), "MFI": (9, 15), "INSURER": (55, 75)}[kind]
            roe_rng = {"PVT_BANK": (13, 17), "PSU_BANK": (11, 14), "SFB": (11, 15), "NBFC": (13, 18), "MFI": (13, 19), "INSURER": (10, 14)}[kind]
            gr = (10, 18) if kind != "PSU_BANK" else (6, 11)
            ebm, de_rng = None, None
        else:
            ebm, pe_rng, roe_rng, de_rng, gr = SECTOR[sec]
            ebm = r.uniform(*ebm)
        pe = r.uniform(*pe_rng)
        roe = r.uniform(*roe_rng)
        dps = div_ttm.get(sym, 0.0)
        if dps:  # keep payout <= 85%
            pe = min(pe, price / (dps / 0.85))
            pe = max(pe, 6.0)
        pb = pe * roe / 100.0
        pat_ttm = mcap / pe
        nw_ttm = mcap / pb
        g = r.uniform(*gr) / 100.0
        shares = mcap * 1e7 / price
        # quarterly PAT: sums to TTM, mild growth + noise
        w = [1.0, 1.02, 1.04, 1.06]
        w = [x * r.uniform(0.96, 1.04) for x in w]
        s = sum(w)
        q_pat = [pat_ttm * x / s for x in w]  # Q3FY26..Q2FY27
        pat = {"Q3FY26": q_pat[0], "Q4FY26": q_pat[1], "Q1FY27": q_pat[2], "Q2FY27": q_pat[3]}
        pat["FY2026"] = pat_ttm / (1 + g / 2)
        pat["FY2025"] = pat["FY2026"] / (1 + r.uniform(*gr) / 100)
        pat["FY2024"] = pat["FY2025"] / (1 + r.uniform(*gr) / 100)
        margin = r.uniform(0.07, 0.19) if not kind else {"PVT_BANK": 0.16, "PSU_BANK": 0.12, "SFB": 0.13, "NBFC": 0.22, "MFI": 0.15, "INSURER": 0.025}[kind] * r.uniform(0.9, 1.1)
        if not kind:  # PAT margin tied to EBITDA margin
            margin = ebm * r.uniform(0.40, 0.65) / 100.0
        nim = {"PVT_BANK": (3.3, 4.2), "PSU_BANK": (2.6, 3.2), "SFB": (5.5, 7.0), "NBFC": (6.5, 9.0), "MFI": (8.5, 11.0)}.get(kind)
        gnpa = {"PVT_BANK": (1.2, 2.2), "PSU_BANK": (3.0, 5.0), "SFB": (2.0, 3.5), "NBFC": (1.5, 3.2), "MFI": (2.0, 4.0)}.get(kind)
        de = r.uniform(*de_rng) if de_rng else None
        nim_v = r.uniform(*nim) if nim else None
        gnpa_v = r.uniform(*gnpa) if gnpa else None
        cash_pct = r.uniform(0.05, 0.18)
        ttm_rev = pat_ttm / margin
        for per, ptype, pend, rep in PERIODS:
            p = pat[per]
            if ptype == "ANNUAL":
                revenue = p / margin
                if per == "FY2026":
                    revenue = ttm_rev / (1 + g / 2)
                if per == "FY2025":
                    revenue = pat["FY2025"] / margin * 0.98
                if per == "FY2024":
                    revenue = pat["FY2024"] / margin * 0.97
                nw = nw_ttm - pat_ttm * 0.6 * {"FY2026": 0.5, "FY2025": 1.5, "FY2024": 2.5}[per]
            else:
                revenue = ttm_rev * (p / pat_ttm)
                nw = nw_ttm - pat_ttm * 0.6 * {"Q3FY26": 0.75, "Q4FY26": 0.5, "Q1FY27": 0.25, "Q2FY27": 0.0}[per]
            nw = max(nw, nw_ttm * 0.45)
            ebitda = revenue * ebm / 100 if ebm else None
            debt = nw * (de * r.uniform(0.95, 1.05) if de is not None else {"PVT_BANK": 1.1, "PSU_BANK": 1.3, "SFB": 1.5, "NBFC": 4.5, "MFI": 3.2, "INSURER": 0.15}[kind] * r.uniform(0.95, 1.05))
            cash = revenue * cash_pct
            roe_p = p / nw * 100 * (4 if ptype == "QUARTER" else 1)
            row = dict(issuer_id=iid, symbol=sym, period=per, period_type=ptype, period_end=pend,
                       revenue_cr=round(revenue, 1), ebitda_cr=round(ebitda, 1) if ebitda else None, pat_cr=round(p, 1),
                       total_debt_cr=round(debt, 1), net_worth_cr=round(nw, 1), cash_cr=round(cash, 1),
                       roe_pct=round(roe_p, 2),
                       debt_equity=round(debt / nw, 2) if not kind else None,
                       interest_cover=round(ebitda / (debt * min(0.085, 0.55 * ebitda / debt)), 2) if (ebitda and debt > 1 and not kind) else None,
                       nim_pct=round(nim_v * r.uniform(0.97, 1.03), 2) if nim_v else None,
                       gnpa_pct=round(gnpa_v * r.uniform(0.9, 1.1), 2) if gnpa_v else None,
                       pe=None, pb=None, dividend_yield_pct=None, reported_date=rep, source_id="SRC_MKT")
            if ptype == "ANNUAL":
                n_ex = [c for c in CA if c["symbol"] == sym and c["action_type"] == "DIVIDEND" and
                        (dt.date.fromisoformat(pend) - dt.timedelta(days=365)).isoformat() < c["ex_date"] <= pend]
                eps = p * 1e7 / shares
                ap = adj_price(sym, pend)
                row["pe"] = round(ap / eps, 2)
                row["pb"] = round(ap * shares / (nw * 1e7), 2)
                dy = sum(float(c["dividend_per_share"]) / px[sym][max(x for x in px[sym] if x <= c["ex_date"])] for c in n_ex) * 100
                row["dividend_yield_pct"] = round(dy, 2)
            rows.append(row)
        rows.append(dict(issuer_id=iid, symbol=sym, period="TTM", period_type="TTM", period_end=LASTD,
                         revenue_cr=round(ttm_rev, 1), ebitda_cr=round(ttm_rev * ebm / 100, 1) if ebm else None, pat_cr=round(pat_ttm, 1),
                         total_debt_cr=rows[-1]["total_debt_cr"], net_worth_cr=round(nw_ttm, 1), cash_cr=rows[-1]["cash_cr"],
                         roe_pct=round(pat_ttm / nw_ttm * 100, 2), debt_equity=round(rows[-1]["total_debt_cr"] / nw_ttm, 2) if not kind else None,
                         interest_cover=rows[-1]["interest_cover"], nim_pct=rows[-1]["nim_pct"], gnpa_pct=rows[-1]["gnpa_pct"],
                         pe=round(pe, 2), pb=round(pb, 2), dividend_yield_pct=round(dps / price * 100, 2), reported_date=LASTD, source_id="SRC_MKT"))
    # planted unit error: GANGTEX Q1FY27 revenue reported in lakh instead of crore (x100)
    for row in rows:
        if row["symbol"] == "GANGTEX" and row["period"] == "Q1FY27":
            row["revenue_cr"] = round(row["revenue_cr"] * 100, 1)
            if row["ebitda_cr"]:
                row["ebitda_cr"] = round(row["ebitda_cr"] * 100, 1)
    return rows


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
NON_CASH_DEBT = {"ARUN76030": "CORPORATE_BOND", "UJJW74529": "CORPORATE_BOND", "KAVE81027": "CORPORATE_BOND", "PRIT92526": "CORPORATE_BOND",
                 "GOI70628": "GSEC", "GOI67931": "GSEC", "GOI71034": "GSEC", "GOI71837": "GSEC"}
FUNDS = {s: by_sym[s] for s in ["TRLIQ", "TRSHD", "SPCBF", "SPGLT", "TRLCF", "SPFLX", "TRMID", "SPBAF", "TRLCETF", "TRBNKETF", "SPGOLDETF", "SPLIQETF"]}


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
                             constituent_name=name, asset_type=at, weight_pct=w, sector=sector, source_id="SRC_MKT"))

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
        emit("TRLCF", date, equity_comp("TRLCF", date, LARGE, 17, 97.6) + treps(2.4))
        emit("SPFLX", date, equity_comp("SPFLX", date, LARGE + MID + SMALL, 24, 95.4) + treps(4.6))
        emit("TRMID", date, equity_comp("TRMID", date, MID + SMALL[:3], 15, 96.8) + treps(3.2))
        # --- bank ETF (financial services only)
        bk = ["ARUNBANK", "SAHYBANK", "NARMBANK", "GODSFB", "KAVFIN"]
        base = [34, 27, 20, 9, 8]
        ws = norm_to([b * math.exp(r.gauss(0, 0.04)) for b in base], 98.1)
        emit("TRBNKETF", date, [(s, by_sym[s]["isin"], by_sym[s]["instrument_name"], "EQUITY", w) for s, w in zip(bk, ws)] + treps(1.9))
        # --- large cap index ETF = benchmark weights at nearest benchmark date
        bd = max(x for x in bm_dates if x <= date)
        syms = sorted(bm[bd])
        ws = norm_to([bm[bd][s] for s in syms], 100.0)
        emit("TRLCETF", date, [(s, by_sym[s]["isin"], by_sym[s]["instrument_name"], "EQUITY", w) for s, w in zip(syms, ws)])
        # --- hybrid BAF
        eq = equity_comp("SPBAF", date, LARGE, 12, 54.0)
        debt_names = [d for d in NON_CASH_DEBT if not (d == "PRIT92526" and date > "2026-06-15")]
        dw = norm_to([r.uniform(0.5, 1.5) for _ in debt_names], 41.0)
        debt = [(s, by_sym[s]["isin"], by_sym[s]["instrument_name"], NON_CASH_DEBT[s], w) for s, w in zip(debt_names, dw)]
        emit("SPBAF", date, eq + debt + treps(5.0))
        # --- debt funds
        names = [d for d in NON_CASH_DEBT if not (d == "PRIT92526" and date > "2026-06-15")]
        bonds = [n for n in names if NON_CASH_DEBT[n] == "CORPORATE_BOND"]
        gsecs = [n for n in names if NON_CASH_DEBT[n] == "GSEC"]
        bw = norm_to([r.uniform(0.6, 1.4) for _ in bonds], 58.0)
        gw = norm_to([r.uniform(0.6, 1.4) for _ in gsecs], 38.0)
        emit("TRSHD", date, [(s, by_sym[s]["isin"], by_sym[s]["instrument_name"], "CORPORATE_BOND", w) for s, w in zip(bonds, bw)] +
             [(s, by_sym[s]["isin"], by_sym[s]["instrument_name"], "GSEC", w) for s, w in zip(gsecs, gw)] + treps(4.0))
        bw = norm_to([r.uniform(0.6, 1.4) for _ in bonds], 84.0)
        gw = norm_to([r.uniform(0.6, 1.4) for _ in gsecs], 9.0)
        emit("SPCBF", date, [(s, by_sym[s]["isin"], by_sym[s]["instrument_name"], "CORPORATE_BOND", w) for s, w in zip(bonds, bw)] +
             [(s, by_sym[s]["isin"], by_sym[s]["instrument_name"], "GSEC", w) for s, w in zip(gsecs, gw)] + treps(7.0))
        gw = norm_to([r.uniform(0.7, 1.3) for _ in gsecs], 96.5)
        emit("SPGLT", date, [(s, by_sym[s]["isin"], by_sym[s]["instrument_name"], "GSEC", w) for s, w in zip(gsecs, gw)] + treps(3.5))
        # --- liquid / gold
        emit("TRLIQ", date, treps(71.0) + [("TBILL91", "NA-TBILL91", "91-day Treasury Bill (rolling)", "TBILL", 29.0)])
        emit("SPLIQETF", date, treps(100.0))
        emit("SPGOLDETF", date, [("GOLD", "NA-GOLD", "Physical gold (99.5% purity)", "COMMODITY", 98.6)] + treps(1.4))
    # planted: SPFLX 2026-06-30 weights sum to 97.8 (drop 2.2 off the cash line)
    for row in rows:
        if row["fund_symbol"] == "SPFLX" and row["as_of_date"] == "2026-06-30" and row["asset_type"] == "TREPS":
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
        if p["price_type"] == "CLEAN_PRICE" and p["symbol"].startswith("GOI"):
            acc[(p["symbol"], p["price_date"])] = (float(p["price"]), float(p["accrued_interest_per_100"] or 0))
    pts = {}
    gs = [by_sym[s] for s in ["GOI70628", "GOI67931", "GOI71034", "GOI71837"]]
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


def gen_rates():
    r = rng("rates")
    days = trading_days()
    pts = gsec_curve_by_date()
    lc = {x["level_date"]: float(x["index_level"]) for x in rd("benchmark_levels.csv") if x["benchmark_id"] == "BM_LC"}
    br = {x["level_date"]: float(x["index_level"]) for x in rd("benchmark_levels.csv") if x["benchmark_id"] == "BM_BROAD"}
    cpi_m = {}
    v = 5.0
    for y in range(2024, 2027):
        for m in range(1, 13):
            v = max(2.4, min(6.0, v + r.gauss(-0.05, 0.35)))
            cpi_m[f"{y}-{m:02d}"] = round(v, 2)
    usd = 84.4
    rows = []
    lvl = []
    for dte in days:
        repo = 6.75 if dte < "2025-02-07" else (6.50 if dte < "2025-06-06" else 6.25)
        g1 = round(interp(pts[dte], 1.0), 3)
        g5 = round(interp(pts[dte], 5.0), 3)
        g10 = round(interp(pts[dte], 10.0), 3)
        tb = round(repo + r.uniform(-0.12, 0.08), 3)
        usd = max(83.0, usd * (1 + r.gauss(0.00010, 0.0011)))
        lv = lc[dte]
        lvl.append(lv)
        if len(lvl) > 21:
            rets = [math.log(lvl[i] / lvl[i - 1]) for i in range(len(lvl) - 20, len(lvl))]
            m = sum(rets) / 20
            vol = math.sqrt(sum((x - m) ** 2 for x in rets) / 19) * math.sqrt(252) * 100
            vix = round(min(30.0, max(11.0, vol * 1.25 + 2)), 2)
        else:
            vix = 15.0
        rows.append(dict(rate_date=dte, repo_rate=repo, tbill_91d=tb, gsec_1y=g1, gsec_5y=g5, gsec_10y=g10, usdinr=round(usd, 4),
                         india_cpi_yoy=cpi_m[dte[:7]], bm_lc_level=lc[dte], bm_broad_level=br[dte], india_vix=vix, source_id="SRC_MKT"))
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
    n1 = wr("issuer_financials.csv", fin, ["issuer_id", "symbol", "period", "period_type", "period_end", "revenue_cr", "ebitda_cr", "pat_cr", "total_debt_cr", "net_worth_cr", "cash_cr", "roe_pct", "debt_equity", "interest_cover", "nim_pct", "gnpa_pct", "pe", "pb", "dividend_yield_pct", "reported_date", "source_id"])
    fc = gen_funds()
    n2 = wr("fund_constituents.csv", fc, ["as_of_date", "fund_isin", "fund_symbol", "constituent_isin", "constituent_symbol", "constituent_name", "asset_type", "weight_pct", "sector", "source_id"])
    rates, pts = gen_rates()
    n3 = wr("market_rates.csv", rates)
    n4 = wr("yield_curve_snapshots.csv", gen_curves(rates, pts))
    print("issuer_financials", n1, "fund_constituents", n2, "market_rates", n3, "yield_curve_snapshots", n4)
    g10 = [float(x["gsec_10y"]) for x in rates]
    g5 = sorted(float(x["gsec_5y"]) for x in rates)
    print("gsec_10y range", min(g10), max(g10), "gsec_5y median", g5[len(g5) // 2], "usdinr last", rates[-1]["usdinr"], "vix last", rates[-1]["india_vix"])
