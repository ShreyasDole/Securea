"""Independent integrity audit of the ORIGINAL dataset (reads the pristine copy)."""
import collections, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *

P = PRISTINE
inv = {r["investor_id"]: r for r in rd("investor_master.csv", P)}
acc = {r["account_id"]: r for r in rd("account_master.csv", P)}
ins = {r["isin"]: r for r in rd("instrument_master.csv", P)}
H = rd("holdings_pms.csv", P)
C = rd("custodian_holdings_raw.csv", P)
T = rd("transactions.csv", P)
px = collections.defaultdict(dict)
for r in rd("market_prices.csv", P):
    px[r["symbol"]][r["price_date"]] = float(r["price"])


def note(s):
    print(s)


ws = collections.defaultdict(float)
for h in H:
    ws[(h["account_id"], h["as_of_date"])] += float(h["weight_pct"])
bad = [(k, round(v, 2)) for k, v in ws.items() if abs(v - 100) > 1.0]
note(f"weight_pct sums off 100 by >1: {len(bad)} e.g. {bad[:3]}")

n = 0
for h in H:
    i = ins[h["isin"]]
    if i["maturity_date"] and h["as_of_date"] > i["maturity_date"] and float(h["quantity"]) > 0:
        n += 1
        if n == 1:
            note(f"held after maturity: {h['account_id']} {h['symbol']} {h['as_of_date']} (matures {i['maturity_date']})")
note(f"holdings rows after bond maturity: {n}")

q = collections.defaultdict(float)
for t in T:
    if t["isin"] and t["quantity"]:
        s = {"BUY": 1, "SELL": -1, "CA_SPLIT": 1, "CA_BONUS": 1, "REDEMPTION": -1}.get(t["txn_type"], 0)
        q[(t["account_id"], t["isin"])] += s * float(t["quantity"])
mism = []
for h in H:
    if h["as_of_date"] == LAST:
        k = (h["account_id"], h["isin"])
        if abs(q.get(k, 0) - float(h["quantity"])) > 0.5:
            mism.append((k, q.get(k, 0), h["quantity"]))
note(f"ledger-vs-holdings qty mismatches at {LAST}: {len(mism)} {mism[:4]}")

rp = collections.Counter(r["investor_id"] for r in rd("investor_risk_profile.csv", P) if r["is_current"] == "Y")
note(f"investors without exactly 1 current risk profile: {[i for i in inv if rp[i] != 1]}")

hp = collections.defaultdict(float)
for r in rd("account_holders.csv", P):
    if r["holder_role"] in ("PRIMARY", "JOINT"):
        hp[r["account_id"]] += float(r["holding_pct"])
note(f"accounts with holder pct != 100: {[(a, v) for a, v in hp.items() if abs(v - 100) > 0.01]}")

owners = {a["investor_id"] for a in acc.values()}
note(f"investors with no account: {[i for i in inv if i not in owners]}")

for g in rd("investor_goals.csv", P):
    if g["target_date"] and g["target_date"] < LAST and g["status"] == "ACTIVE":
        note(f"active goal past target date: {g['goal_id']} {g['target_date']}")

rules = rd("portfolio_mandate_rules.csv", P)
RANK = {"SOV": 99, "AAA": 9, "AA+": 8, "AA": 7, "AA-": 6, "A+": 5, "A": 4}
cashrows = rd("cash_balances.csv", P)
PMSCASH = {(r["as_of_date"], r["account_id"]): float(r["balance_inr"]) for r in cashrows if r["balance_basis"] == "TRADE_DATE" and r["source_id"] == "SRC_PMS"}


def check(date):
    res = []
    for a in acc.values():
        if not a["portfolio_id"] or a["account_type"].startswith("BANK"):
            continue
        rows = [h for h in H if h["as_of_date"] == date and h["account_id"] == a["account_id"]]
        tot = sum(float(h["total_value"]) for h in rows) + PMSCASH.get((date, a["account_id"]), 0.0)
        if tot == 0:
            continue
        for r in rules:
            if r["portfolio_id"] != a["portfolio_id"]:
                continue
            t, sv, lim = r["rule_type"], r["scope_value"], r["limit_pct"]
            if t == "MAX_SINGLE_SECURITY_PCT":
                val = max((float(h["total_value"]) / tot * 100 for h in rows), default=0)
                if val > float(lim):
                    res.append((date, a["account_id"], r["rule_id"], round(val, 2)))
            elif t == "MAX_SECTOR_PCT":
                s = collections.defaultdict(float)
                for h in rows:
                    s[ins[h["isin"]]["sector"] or "Unclassified"] += float(h["total_value"]) / tot * 100
                m = max(s.items(), key=lambda x: x[1])
                if m[1] > float(lim):
                    res.append((date, a["account_id"], r["rule_id"], f"{m[0]}={m[1]:.2f}"))
            elif t.startswith(("MIN_MARKET_CAP", "MAX_MARKET_CAP")):
                v = sum(float(h["total_value"]) for h in rows if ins[h["isin"]]["market_cap_category"] == sv) / tot * 100
                ok = v >= float(lim) if t.startswith("MIN") else v <= float(lim)
                if not ok:
                    res.append((date, a["account_id"], r["rule_id"], round(v, 2)))
            elif t.endswith("ASSET_CLASS_PCT"):
                v = sum(float(h["total_value"]) for h in rows if ins[h["isin"]]["asset_class"] == sv) / tot * 100
                ok = v >= float(lim) if t.startswith("MIN") else v <= float(lim)
                if not ok:
                    res.append((date, a["account_id"], r["rule_id"], round(v, 2)))
            elif t == "MAX_SINGLE_ISSUER_PCT":
                s = collections.defaultdict(float)
                for h in rows:
                    i = ins[h["isin"]]
                    if i["issuer_id"] != "ISS041":
                        s[i["issuer_id"]] += float(h["total_value"]) / tot * 100
                if s:
                    m = max(s.items(), key=lambda x: x[1])
                    if m[1] > float(lim):
                        res.append((date, a["account_id"], r["rule_id"], f"{m[0]}={m[1]:.2f}"))
            elif t == "MIN_CREDIT_RATING":
                for h in rows:
                    cr = ins[h["isin"]]["credit_rating"]
                    if cr and RANK.get(cr, 0) < RANK.get(sv, 0):
                        res.append((date, a["account_id"], r["rule_id"], f"{h['symbol']} {cr} < {sv}"))
    return res


last = check(LAST)
note(f"mandate findings at {LAST} (all rule types): {len(last)}")
for x in last:
    note("   " + str(x))
hist = collections.Counter()
for m in sorted({h["as_of_date"] for h in H}):
    for x in check(m):
        hist[(x[1], x[2])] += 1
note(f"historical findings by (acct,rule), month-ends: {dict(hist)}")

cust = {}
for r in C:
    dd = r["Valuation Date"]
    iso = f"{dd[6:]}-{dd[3:5]}-{dd[:2]}"
    cust[(iso, r["Client Code"], r["ISIN Code"])] = float(r["Holding Qty"])
brk = []
for h in H:
    c = cust.get((h["as_of_date"], acc[h["account_id"]]["custodian_client_code"], h["isin"]))
    if c is None:
        brk.append((h["as_of_date"], h["account_id"], h["symbol"], "MISSING"))
    elif abs(c - float(h["quantity"])) > 0.5:
        brk.append((h["as_of_date"], h["account_id"], h["symbol"], round(c - float(h["quantity"]), 2)))
note(f"PMS vs custodian breaks (all dates): {len(brk)} -> {brk}")

spikes = []
for s, dct in px.items():
    ds = sorted(dct)
    for a, b in zip(ds, ds[1:]):
        r = dct[b] / dct[a] - 1
        if abs(r) > 0.12:
            spikes.append((s, b, round(r * 100, 1)))
note(f"daily moves >12%: {len(spikes)} -> {spikes[:14]}")

ids = collections.Counter(t["txn_id"] for t in T)
note(f"duplicate txn ids: {[k for k, v in ids.items() if v > 1]}")
neg = [(r["as_of_date"], r["account_id"], r["balance_basis"], r["balance_inr"]) for r in cashrows if float(r["balance_inr"]) < 0]
note(f"negative cash balances: {len(neg)} {neg[:5]}")

bw = collections.defaultdict(float)
for r in rd("benchmark_constituents.csv", P):
    bw[(r["benchmark_id"], r["as_of_date"])] += float(r["weight_pct"])
off = {k: round(v, 2) for k, v in bw.items() if abs(v - 100) > 0.5}
note(f"benchmark constituent weight sums off 100: {off}")

iss = {r["issuer_id"] for r in rd("issuer_master.csv", P)}
note(f"instruments with unknown issuer: {[i['symbol'] for i in ins.values() if i['issuer_id'] not in iss]}")

perm = collections.defaultdict(set)
for r in rd("user_permissions.csv", P):
    if r["scope_type"] == "INVESTOR":
        perm[r["user_id"]].add(r["scope_id"])
mm = [(i, v["rm_user_id"]) for i, v in inv.items() if i not in perm.get(v["rm_user_id"], set())]
note(f"investors whose RM lacks permission: {mm}")

# split handling: price continuity around splits
for c in rd("corporate_actions.csv", P):
    if c["action_type"] in ("SPLIT", "BONUS"):
        dct = px[c["symbol"]]
        ds = sorted(dct)
        prev = [x for x in ds if x < c["ex_date"]][-1]
        nxt = [x for x in ds if x >= c["ex_date"]][0]
        note(f"{c['action_type']} {c['symbol']} ex {c['ex_date']} ratio {c['ratio_old']}:{c['ratio_new']} px {dct[prev]} -> {dct[nxt]}")

# cash: PMS vs custodian on settled basis, last date
cb = [r for r in cashrows if r["as_of_date"] == LAST]
note("cash rows at last date by basis: " + str(collections.Counter(r["balance_basis"] for r in cb)))

# ---- second pass ----
print("\n--- second pass ---")
cal = {r["date"]: r["is_trading_day"] for r in rd("ref_trading_calendar.csv", P)}
offdays = sorted({p for s in px.values() for p in s if cal.get(p) != "Y"})
print("price dates on non-trading days:", len(offdays), offdays[:5])
tdays = [d for d, v in cal.items() if v == "Y"]
allp = {p for s in px.values() for p in s}
print("trading days without any price:", [d for d in tdays if d not in allp][:5], "| trading days:", len(tdays), "price dates:", len(allp))
# dividends: txn vs holdings qty at record date
ca = {c["ca_id"]: c for c in rd("corporate_actions.csv", P)}
bad = 0
for t in T:
    if t["txn_type"] == "DIVIDEND" and t["ca_id"]:
        c = ca[t["ca_id"]]
        exp = float(c["dividend_per_share"]) * float(t["quantity"] or 0)
        if abs(exp - float(t["gross_amount"])) > 1: bad += 1
print("dividend txns whose gross != dps*qty:", bad)
# risk: current profile stale at today + equity vs max_equity
rp = [r for r in rd("investor_risk_profile.csv", P) if r["is_current"] == "Y"]
for r in rp:
    if r["valid_until"] < "2026-11-29": print("stale current risk profile:", r["investor_id"], r["valid_until"])
eq = collections.defaultdict(lambda: [0.0, 0.0])
for h in H:
    if h["as_of_date"] == LAST:
        e = eq[h["investor_id"]]
        e[1] += float(h["total_value"])
        if ins[h["isin"]]["asset_class"] == "EQUITY": e[0] += float(h["total_value"])
for r in rp:
    e = eq.get(r["investor_id"])
    if e and e[1] and e[0] / e[1] * 100 > float(r["max_equity_allocation_pct"]) + 0.5:
        print(f"equity {e[0]/e[1]*100:.1f}% > max {r['max_equity_allocation_pct']}% :", r["investor_id"], r["risk_category"])
# KYC ages
for v in inv.values():
    if v["kyc_verified_date"] and v["kyc_verified_date"] < "2021-11-29": print("old KYC (>5y):", v["investor_id"], v["kyc_verified_date"], v["kyc_status"])
# transactions on restricted accounts after restriction (no date given) / dates on holidays
holi = [t["txn_id"] for t in T if t["trade_date"] in cal and cal[t["trade_date"]] != "Y" and t["txn_type"] in ("BUY", "SELL")]
print("BUY/SELL trades on non-trading days:", len(holi), holi[:4])
# txn dates beyond last
print("txns after LAST:", [t["txn_id"] for t in T if t["trade_date"] > LAST][:3])
# instruments with no price on LAST that are held
held = {h["symbol"] for h in H if h["as_of_date"] == LAST}
print("held symbols without LAST price:", [s for s in held if LAST not in px[s]])
# investor_financial_profile conflicts / duplicates
fp = collections.Counter((r["investor_id"], r["as_of_date"]) for r in rd("investor_financial_profile.csv", P))
print("fin profile dup keys:", [k for k, v in fp.items() if v > 1])
# net worth identity
for r in rd("investor_financial_profile.csv", P):
    if abs(float(r["total_assets_inr"]) - float(r["total_liabilities_inr"]) - float(r["net_worth_inr"])) > 1: print("net worth != assets-liab:", r["investor_id"], r["as_of_date"], r["net_worth_inr"])
# AUM vs financial profile liquid assets (sanity)
aum = collections.defaultdict(float)
for h in H:
    if h["as_of_date"] == LAST: aum[h["investor_id"]] += float(h["total_value"])
print("AUM by investor (Cr):", {k: round(v / 1e7, 2) for k, v in sorted(aum.items())})

# ---- investor restriction check (all preference types) ----
print("\n--- investor restrictions at LAST ---")
prefs = rd("investor_preferences.csv", P)
for p in prefs:
    rows = [h for h in H if h["as_of_date"] == LAST and h["investor_id"] == p["investor_id"]]
    tot = sum(float(h["total_value"]) for h in rows)
    for h in rows:
        i = ins[h["isin"]]
        hit = ((p["restriction_type"] == "EXCLUDE_INDUSTRY" and i["industry"] == p["value"]) or
               (p["restriction_type"] == "EXCLUDE_SECTOR" and i["sector"] == p["value"]) or
               (p["restriction_type"] == "EXCLUDE_SECURITY" and i["isin"] == p["value"]))
        if hit:
            print("RESTRICTION HIT", p["investor_id"], p["restriction_type"], p["value"], h["account_id"], h["symbol"], h["weight_pct"])
    if p["restriction_type"].endswith("ASSET_CLASS_PCT") and tot:
        sub = sum(float(h["total_value"]) for h in rows if ins[h["isin"]]["asset_class"] == p["value"] or (p["value"] == "FIXED_INCOME" and ins[h["isin"]]["asset_class"] in ("FIXED_INCOME", "DEBT")))
        print("ASSET LIMIT", p["investor_id"], p["restriction_type"], p["value"], p["limit_pct"], "actual %.1f" % (sub / tot * 100))
print("asset classes:", collections.Counter(i["asset_class"] for i in ins.values()))
