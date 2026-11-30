"""Sanity report on the rebuilt dataset (uses datagen/calc_ref.py, the independent reference calculator).
Prints per-strategy and per-account 1Y / since-inception returns vs benchmark, mandate breaches at LAST, and cash/weight checks.
Run after build.py:  python -I backend/tools/realdata/report.py
"""
import os, sys, collections
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "datagen"))
import calc_ref as C

print("last", C.LAST, "month-ends", len(C.ME), "firm NAV Cr", round(C.nav(C.PMS_ACCOUNTS) / 1e7, 2))
print("\nPortfolio returns (monthly Modified Dietz, from month-end", C.ME[0], "SI / ", C.PERIOD_START["12M"], "1Y)")
print("%-5s %-26s %-12s %8s %8s %8s | %8s %8s %8s" % ("pf", "name", "benchmark", "1Y", "bm 1Y", "diff", "SI", "bm SI", "diff"))
for p, r in C.PF.items():
    ac = C.accounts_of("portfolio", p)
    bm = r["benchmark_id"]
    a1, b1 = C.period_return(ac, C.PERIOD_START["12M"]), C.bench_return(bm, C.PERIOD_START["12M"])
    a2, b2 = C.period_return(ac, C.PERIOD_START["SI"]), C.bench_return(bm, C.PERIOD_START["SI"])
    print("%-5s %-26s %-12s %8.2f %8.2f %8.2f | %8.2f %8.2f %8.2f" % (p, r["portfolio_name"][:26], bm, a1, b1, a1 - b1, a2, b2, a2 - b2))
print("\nPer account:")
for a in C.PMS_ACCOUNTS:
    pf = C.ACC[a]["portfolio_id"]
    bm = C.PF[pf]["benchmark_id"]
    a1, b1 = C.period_return([a], C.PERIOD_START["12M"]), C.bench_return(bm, C.PERIOD_START["12M"])
    first = next(m for m in C.ME if C.nav([a], m) > 0)   # accounts funded later start at their first funded month-end
    a2, b2 = C.period_return([a], first), C.bench_return(bm, first)
    cash = C.cash([a], C.LAST) / C.nav([a]) * 100
    print("%s %s %-5s since %s 1Y %7.2f (bm %6.2f, %+6.2f)  SI %7.2f (bm %6.2f, %+6.2f)  NAV Cr %6.2f  cash %4.1f%%  top: %s" % (
        a, C.ACC[a]["investor_id"], pf, first, a1, b1, a1 - b1, a2, b2, a2 - b2, C.nav([a]) / 1e7, cash,
        ", ".join(f"{s} {w:.1f}" for s, w in C.top_holdings([a], 2))))
print("\nMandate breaches at", C.LAST)
for b in C.breaches(C.PMS_ACCOUNTS):
    print("  ", b[0], b[1], b[2], b[3], round(b[4], 2), "limit", b[5], b[6])
print("\nNear-breaches (>=85% of single-name / issuer limit) at", C.LAST)
for x in C.mandate(C.PMS_ACCOUNTS):
    if x[2] in ("MAX_SINGLE_SECURITY_PCT", "MAX_SINGLE_ISSUER_PCT", "MAX_SECTOR_PCT") and not x[7] and x[4] >= 0.85 * x[5]:
        print("  ", x[0], x[1], x[2], x[3], round(x[4], 2), "limit", x[5])
hist = collections.Counter()
for m in C.ME:
    for b in C.breaches(C.PMS_ACCOUNTS, m):
        hist[m] += 1
print("\nbreach count by month-end:", dict(hist))
neg = [(k, v) for k, v in C.CASH.items() if v < 0]
print("negative PMS cash month-ends:", neg)
print("weights sum per account at LAST:", {a: round(sum(w for _, w in C.weight_rows([a])), 1) for a in C.PMS_ACCOUNTS})
