"""Generates the fictional investor / platform base layer of backend/data (stdlib only, deterministic).

The original source drop (data_raw/) is not in the repository, so this rebuilds the base CSVs that
realdata/build.py and the gen_*.py enrichers read: users, roles, capabilities, permissions, investors
(profiles, goals, preferences, relationships), accounts, holders, portfolios, mandate rules, platform
policy tables and the bank-ledger cash rows. Account / portfolio / investor ids match
realdata/template/txn_template.csv. Access facts the tests rely on:
  U001 PM sees PF01, PF04, PF05;  U003 RM covers INV001;  U004 RM sees INV006 but not INV001;
  U006 analyst has no PII;  U010 admin lacks ASK_SECUREA.
Usage: python -I gen_base.py
"""
import os, sys, datetime as dt, calendar
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import wr, rng, NOW, DATA

R = rng("base")
GRANT = "2026-11-01T10:00:00+05:30"

# ---------------------------------------------------------------- roles and capabilities
ROLES = [
    ("ROLE_RM", "Relationship Manager", "Owns client relationships: profiles, goals, suitability, proposals and consent"),
    ("ROLE_PM", "Portfolio Manager", "Manages assigned portfolios: holdings, performance, allocation, mandate checks"),
    ("ROLE_ANALYST", "Research Analyst", "Market, issuer and portfolio analysis without investor PII"),
    ("ROLE_COMPLIANCE", "Compliance Officer", "Reviews proposals, breaches, audit trail and approvals"),
    ("ROLE_CIO", "Chief Investment Officer", "Oversees all strategies; final approval on investment decisions"),
    ("ROLE_OPS", "Operations", "Data uploads, reconciliation, sync and execution booking"),
    ("ROLE_ADMIN", "Administrator", "Users, roles and permissions; no investment data or AI questions"),
]
CAPS = ["ASK_SECUREA", "VIEW_PORTFOLIO_DATA", "VIEW_INVESTOR_PII", "RUN_ANALYSIS", "VIEW_AUDIT_TRAIL", "UPLOAD_DATA",
        "PREPARE_PROPOSAL", "REVIEW_PROPOSAL", "APPROVE_DECISION", "RECORD_CONSENT", "BOOK_EXECUTION", "ACTIVATE_TWIN",
        "APPROVE_DOCUMENT_EXTRACTION", "EXPORT_FILE", "EXPORT_FILES", "APPROVE_REQUESTS", "APPLY_TWIN_CHANGE",
        "PROPOSE_TWIN_CHANGE", "REQUEST_TWIN_ACTIVATION", "GENERATE_SUMMARY_OR_REPORT", "DRAFT_CLIENT_COMMUNICATION",
        "PREPARE_REBALANCE_PROPOSAL", "ALL_PORTFOLIOS", "ALL_DATA_OPERATIONS", "MANAGE_USERS"]
GRANTS = {
    "ROLE_RM": {"ASK_SECUREA", "VIEW_PORTFOLIO_DATA", "VIEW_INVESTOR_PII", "RUN_ANALYSIS", "UPLOAD_DATA", "PREPARE_PROPOSAL", "RECORD_CONSENT",
                "ACTIVATE_TWIN", "APPROVE_DOCUMENT_EXTRACTION", "EXPORT_FILE", "EXPORT_FILES", "PROPOSE_TWIN_CHANGE", "REQUEST_TWIN_ACTIVATION",
                "GENERATE_SUMMARY_OR_REPORT", "DRAFT_CLIENT_COMMUNICATION", "APPROVE_REQUESTS", "APPLY_TWIN_CHANGE"},
    "ROLE_PM": {"ASK_SECUREA", "VIEW_PORTFOLIO_DATA", "VIEW_INVESTOR_PII", "RUN_ANALYSIS", "PREPARE_PROPOSAL", "EXPORT_FILE", "EXPORT_FILES",
                "GENERATE_SUMMARY_OR_REPORT", "PREPARE_REBALANCE_PROPOSAL", "APPROVE_REQUESTS"},
    "ROLE_ANALYST": {"ASK_SECUREA", "VIEW_PORTFOLIO_DATA", "RUN_ANALYSIS", "EXPORT_FILE", "EXPORT_FILES", "GENERATE_SUMMARY_OR_REPORT", "ALL_PORTFOLIOS"},
    "ROLE_COMPLIANCE": {"ASK_SECUREA", "VIEW_PORTFOLIO_DATA", "VIEW_INVESTOR_PII", "RUN_ANALYSIS", "VIEW_AUDIT_TRAIL", "REVIEW_PROPOSAL", "APPROVE_DECISION",
                        "ACTIVATE_TWIN", "APPROVE_DOCUMENT_EXTRACTION", "EXPORT_FILE", "EXPORT_FILES", "APPROVE_REQUESTS", "APPLY_TWIN_CHANGE",
                        "GENERATE_SUMMARY_OR_REPORT", "ALL_PORTFOLIOS"},
    "ROLE_CIO": {"ASK_SECUREA", "VIEW_PORTFOLIO_DATA", "VIEW_INVESTOR_PII", "RUN_ANALYSIS", "VIEW_AUDIT_TRAIL", "PREPARE_PROPOSAL", "REVIEW_PROPOSAL",
                 "APPROVE_DECISION", "EXPORT_FILE", "EXPORT_FILES", "APPROVE_REQUESTS", "GENERATE_SUMMARY_OR_REPORT", "PREPARE_REBALANCE_PROPOSAL", "ALL_PORTFOLIOS"},
    "ROLE_OPS": {"ASK_SECUREA", "VIEW_PORTFOLIO_DATA", "UPLOAD_DATA", "BOOK_EXECUTION", "APPROVE_DOCUMENT_EXTRACTION", "EXPORT_FILE", "EXPORT_FILES",
                 "PROPOSE_TWIN_CHANGE", "REQUEST_TWIN_ACTIVATION", "ALL_DATA_OPERATIONS", "APPLY_TWIN_CHANGE"},
    "ROLE_ADMIN": {"VIEW_AUDIT_TRAIL", "MANAGE_USERS"},
}

USERS = [  # user_id, name, role, department
    ("U001", "Ananya Rao", "ROLE_PM", "Investments"), ("U002", "Vikram Malhotra", "ROLE_PM", "Investments"),
    ("U003", "Priya Menon", "ROLE_RM", "Private Wealth"), ("U004", "Rohan Kulkarni", "ROLE_RM", "Private Wealth"),
    ("U005", "Sneha Iyer", "ROLE_RM", "Private Wealth"), ("U006", "Karthik Subramanian", "ROLE_ANALYST", "Research"),
    ("U007", "Farah Qureshi", "ROLE_COMPLIANCE", "Compliance"), ("U008", "Rajesh Bhatia", "ROLE_OPS", "Operations"),
    ("U009", "Deepa Nair", "ROLE_OPS", "Operations"), ("U010", "Amit Joshi", "ROLE_ADMIN", "Technology"),
    ("U011", "Sunita Kapoor", "ROLE_CIO", "Investments"),
]

# ---------------------------------------------------------------- investors (ids/accounts fixed by txn_template.csv)
# id, name, type, residency, city, state, pin, rm, onboarding, dob, risk category, max equity
INV = [
    ("INV001", "Arvind Raghunathan", "INDIVIDUAL", "RESIDENT", "Chennai", "Tamil Nadu", "600051", "U003", "2022-03-14", "1968-06-18", "MODERATE", 60),
    ("INV002", "Meera Raghunathan", "INDIVIDUAL", "RESIDENT", "Chennai", "Tamil Nadu", "600051", "U003", "2022-03-14", "1971-02-09", "CONSERVATIVE", 35),
    ("INV003", "Rajesh Kumar Menon", "INDIVIDUAL", "RESIDENT", "New Delhi", "Delhi", "110017", "U003", "2021-07-02", "1975-11-30", "MODERATE", 60),
    ("INV004", "Kavita Deshpande", "INDIVIDUAL", "RESIDENT", "Pune", "Maharashtra", "411004", "U003", "2020-01-20", "1980-04-12", "MODERATE", 65),
    ("INV005", "Mehta Family HUF", "HUF", "RESIDENT", "Mumbai", "Maharashtra", "400006", "U003", "2019-09-05", "1998-05-01", "BALANCED", 55),
    ("INV006", "Harpreet Singh Sandhu", "INDIVIDUAL", "RESIDENT", "Chandigarh", "Punjab", "160022", "U004", "2020-08-17", "1977-08-23", "AGGRESSIVE", 90),
    ("INV007", "Nikhil Varma", "INDIVIDUAL", "NRI", "Dubai", "Dubai", "", "U004", "2021-04-11", "1983-01-15", "AGGRESSIVE", 85),
    ("INV008", "Gopal Krishnan", "INDIVIDUAL", "RESIDENT", "Bengaluru", "Karnataka", "560034", "U004", "2016-11-21", "1960-03-03", "MODERATE", 60),
    ("INV009", "Lakshmi Iyer", "INDIVIDUAL", "RESIDENT", "Coimbatore", "Tamil Nadu", "641018", "U004", "2018-06-30", "1956-07-14", "CONSERVATIVE", 40),
    ("INV010", "Vikram Sethi", "INDIVIDUAL", "RESIDENT", "Hyderabad", "Telangana", "500034", "U004", "2019-02-25", "1979-12-05", "AGGRESSIVE", 90),
    ("INV011", "Nivaan Textiles Pvt Ltd", "CORPORATE", "RESIDENT", "Mysuru", "Karnataka", "570001", "U005", "2017-10-10", "1995-03-21", "CONSERVATIVE", 30),
    ("INV012", "Sharada Education Trust", "TRUST", "RESIDENT", "Jaipur", "Rajasthan", "302001", "U005", "2022-11-01", "1986-09-09", "BALANCED", 55),
    ("INV013", "Anjali Chatterjee", "INDIVIDUAL", "RESIDENT", "Kolkata", "West Bengal", "700019", "U005", "2025-05-20", "", "MODERATE", 60),
    ("INV014", "Kiran Reddy", "INDIVIDUAL", "RESIDENT", "Hyderabad", "Telangana", "500081", "U005", "2025-09-15", "1990-10-28", "AGGRESSIVE", 85),
    ("INV015", "Devika Kurian", "INDIVIDUAL", "RESIDENT", "Kochi", "Kerala", "682016", "U005", "2021-12-01", "1958-07-07", "CONSERVATIVE", 20),
    ("INV016", "Rajesh K Menon", "INDIVIDUAL", "RESIDENT", "Gurugram", "Haryana", "122002", "U003", "2023-02-14", "1975-11-30", "MODERATE", 60),  # planted duplicate of INV003 (EX001)
    ("INV017", "Neha Agarwal", "INDIVIDUAL", "RESIDENT", "Lucknow", "Uttar Pradesh", "226010", "U004", "2024-02-12", "1992-05-17", "BALANCED", 55),
    ("INV018", "Suresh Patil", "INDIVIDUAL", "RESIDENT", "Nashik", "Maharashtra", "422005", "U004", "2023-08-08", "1965-01-29", "CONSERVATIVE", 30),
    ("INV019", "Divya Pillai", "INDIVIDUAL", "NRI", "Singapore", "Singapore", "", "U005", "2024-05-03", "1988-11-11", "AGGRESSIVE", 80),
    ("INV020", "Manoj Tiwari", "INDIVIDUAL", "RESIDENT", "Bhopal", "Madhya Pradesh", "462016", "U003", "2023-12-19", "1973-06-06", "MODERATE", 60),
    ("INV021", "Ritu Saxena", "INDIVIDUAL", "RESIDENT", "Noida", "Uttar Pradesh", "201301", "U004", "2024-09-25", "1995-02-14", "AGGRESSIVE", 85),
    ("INV022", "Venkatesh Rao", "INDIVIDUAL", "RESIDENT", "Visakhapatnam", "Andhra Pradesh", "530017", "U005", "2022-06-15", "1955-09-19", "CONSERVATIVE", 25),
]
# PMS accounts from the template: account -> (portfolio, investor, funding bank account)
PMS = {"ACC001": ("PF01", "INV001", "BNK001"), "ACC002": ("PF02", "INV001", "BNK001"), "ACC003": ("PF04", "INV002", "BNK002"),
       "ACC004": ("PF02", "INV003", "BNK003"), "ACC005": ("PF01", "INV004", "BNK004"), "ACC006": ("PF02", "INV005", "BNK005"),
       "ACC007": ("PF05", "INV005", "BNK005"), "ACC008": ("PF03", "INV006", "BNK006"), "ACC009": ("PF01", "INV007", "BNK007"),
       "ACC010": ("PF02", "INV008", "BNK008"), "ACC011": ("PF03", "INV008", "BNK008"), "ACC012": ("PF05", "INV009", "BNK009"),
       "ACC013": ("PF03", "INV010", "BNK010"), "ACC014": ("PF02", "INV010", "BNK010"), "ACC015": ("PF05", "INV011", "BNK011"),
       "ACC016": ("PF05", "INV012", "BNK012"), "ACC017": ("PF04", "INV012", "BNK012"), "ACC018": ("PF04", "INV013", "BNK013"),
       "ACC019": ("PF01", "INV014", "BNK014"), "ACC020": ("PF03", "INV015", "BNK015")}
BANK_OWNER = {b: inv for (_, inv, b) in PMS.values()}
BANK_OWNER.update({"BNK016": "INV016", "BNK017": "INV017", "BNK018": "INV018", "BNK019": "INV019", "BNK020": "INV020", "BNK021": "INV021", "BNK022": "INV022"})
BANKS = ["Arunodaya Bank Ltd", "Sahyadri Bank Ltd", "Narmada Bank Ltd"]   # renamed to real banks by realdata/build.py
IFSCP = {"Arunodaya Bank Ltd": "ARUN", "Sahyadri Bank Ltd": "SAHY", "Narmada Bank Ltd": "NARM"}

PORTF = [  # id, name, description, focus, pm, benchmark, fee, perf fee, hurdle, cash
    ("PF01", "Large Cap Core", "Concentrated large-cap equity, buy and hold", "EQUITY", "U001", "BM_LC", 1.5, 0, 0, 3.0),
    ("PF02", "Multi Cap Growth", "Diversified growth equity across market caps", "EQUITY", "U002", "BM_BROAD", 2.0, 15, 10, 3.0),
    ("PF03", "Mid & Small Opportunities", "High-conviction mid and small-cap equity", "EQUITY", "U002", "BM_MIDSMALL", 2.5, 20, 12, 4.0),
    ("PF04", "Balanced Income", "Hybrid: high-quality bonds, G-secs and large-cap equity", "HYBRID", "U001", "BM_HYB5050", 1.25, 0, 0, 5.0),
    ("PF05", "Conservative Debt Plus", "Debt-oriented: G-secs, AAA bonds, debt funds, small equity sleeve", "FIXED_INCOME", "U001", "BM_BOND", 1.0, 0, 0, 5.0),
]
RULES = [  # portfolio, type, scope_type, scope_value, op, limit, severity
    ("PF01", "MAX_SINGLE_SECURITY_PCT", "SECURITY", "*", "<=", 12.0, "HARD"), ("PF01", "MAX_SECTOR_PCT", "SECTOR", "*", "<=", 40.0, "HARD"),
    ("PF01", "MIN_MARKET_CAP_BUCKET_PCT", "MARKET_CAP", "LARGE", ">=", 80.0, "SOFT"), ("PF01", "MAX_CASH_PCT", "ASSET_CLASS", "CASH", "<=", 10.0, "SOFT"),
    ("PF02", "MAX_SINGLE_SECURITY_PCT", "SECURITY", "*", "<=", 10.0, "HARD"), ("PF02", "MAX_SECTOR_PCT", "SECTOR", "*", "<=", 30.0, "HARD"),
    ("PF02", "MAX_CASH_PCT", "ASSET_CLASS", "CASH", "<=", 10.0, "SOFT"),
    ("PF03", "MAX_SINGLE_SECURITY_PCT", "SECURITY", "*", "<=", 8.0, "HARD"), ("PF03", "MAX_CASH_PCT", "ASSET_CLASS", "CASH", "<=", 10.0, "SOFT"),
    ("PF03", "MAX_SECTOR_PCT", "SECTOR", "*", "<=", 30.0, "HARD"),
    ("PF04", "MAX_ASSET_CLASS_PCT", "ASSET_CLASS", "EQUITY", "<=", 50.0, "HARD"), ("PF04", "MIN_ASSET_CLASS_PCT", "ASSET_CLASS", "FIXED_INCOME", ">=", 40.0, "HARD"),
    ("PF04", "MIN_CREDIT_RATING", "ASSET_CLASS", "FIXED_INCOME", ">=", None, "HARD"), ("PF04", "MAX_SINGLE_SECURITY_PCT", "SECURITY", "*", "<=", 12.0, "HARD"),
    ("PF04", "MAX_SINGLE_ISSUER_PCT", "ISSUER", "*", "<=", 15.0, "HARD"),
    ("PF05", "MAX_ASSET_CLASS_PCT", "ASSET_CLASS", "EQUITY", "<=", 20.0, "HARD"), ("PF05", "MIN_ASSET_CLASS_PCT", "ASSET_CLASS", "FIXED_INCOME", ">=", 70.0, "HARD"),
    ("PF05", "MIN_CREDIT_RATING", "ASSET_CLASS", "FIXED_INCOME", ">=", None, "HARD"), ("PF05", "MAX_SINGLE_ISSUER_PCT", "ISSUER", "*", "<=", 20.0, "HARD"),
]


def pan(name, kind, i):
    letter = {"INDIVIDUAL": "P", "HUF": "H", "CORPORATE": "C", "TRUST": "T"}[kind]
    surname = name.split()[-1][0].upper()
    return "%s%s%s%04d%s" % ("".join(chr(65 + (i * 7 + k * 3) % 26) for k in range(3)), letter, surname, 1000 + i * 373 % 9000, chr(65 + i * 5 % 26))


def month_ends():
    out = ["2024-11-29"]
    y, m = 2024, 12
    while (y, m) <= (2026, 11):
        out.append(dt.date(y, m, calendar.monthrange(y, m)[1]).isoformat())
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


def main():
    wr("roles.csv", [dict(role_id=r, role_name=n, description=d) for r, n, d in ROLES])
    wr("role_capabilities.csv", [dict(role_id=r, capability=c, allowed="Y" if c in GRANTS[r] else "N") for r, _, _ in ROLES for c in CAPS])
    wr("users.csv", [dict(user_id=u, full_name=n, email=n.lower().replace(" ", ".") + "@demo-am.example", role_id=r, department=dp, status="ACTIVE",
                          mfa_enabled="Y", created_at=GRANT, source_id="SRC_ADMIN") for u, n, r, dp in USERS])

    # permissions: RMs per investor, PMs per portfolio, oversight roles everything
    perms, n = [], 0
    def perm(u, st, sid, lvl, pii):
        nonlocal n
        n += 1
        perms.append(dict(permission_id=f"PM{n:03d}", user_id=u, scope_type=st, scope_id=sid, access_level=lvl, pii_visible=pii, granted_by="U010", granted_at=GRANT))
    for p in PORTF:
        perm(p[4], "PORTFOLIO", p[0], "READ_WRITE", "Y")
    for i in INV:
        perm(i[7], "INVESTOR", i[0], "READ_WRITE", "Y")
    perm("U006", "ALL_PORTFOLIOS", "*", "READ", "N")
    perm("U007", "ALL", "*", "READ_APPROVE", "Y")
    perm("U007", "INVESTOR", "*", "READ_APPROVE", "Y")
    perm("U011", "ALL", "*", "READ_APPROVE", "Y")
    perm("U011", "INVESTOR", "*", "READ_APPROVE", "Y")
    perm("U009", "ALL_DATA_OPERATIONS", "*", "READ_WRITE", "N")
    perm("U008", "ALL_DATA_OPERATIONS", "*", "READ_WRITE", "N")
    perm("U010", "PORTFOLIO", "*", "ADMIN", "N")
    wr("user_permissions.csv", perms)

    im, rp, fp, goals, rel = [], [], [], [], []
    for k, (iid, name, kind, res, city, state, pin, rm, onb, dob, cat, eq) in enumerate(INV, 1):
        first, last = name.split()[0].lower(), name.split()[-1].lower()
        kyc = "2016-11-21" if iid == "INV008" else (dt.date.fromisoformat(onb) + dt.timedelta(days=30 + k * 11)).isoformat()
        p = pan(name, kind, k)
        if iid == "INV016":
            p = im[2]["pan"]          # EX001: same PAN as INV003
        im.append(dict(investor_id=iid, investor_name=name, investor_type=kind, residential_status=res, country_of_residence={"Dubai": "AE", "Singapore": "SG"}.get(city, "IN"),
                       investor_classification={"INDIVIDUAL": "Individual - HNI", "HUF": "HUF", "CORPORATE": "Body Corporate", "TRUST": "Private Trust"}[kind] if res == "RESIDENT" else "NRI - HNI",
                       pan=p, kyc_status="EXPIRED" if iid == "INV008" else "VERIFIED", kyc_verified_date=kyc, date_of_birth_or_incorporation=dob,
                       email=f"{first}.{last}@inbox.example" if iid != "INV016" else "rk.menon@mail.example", mobile="+91 9%05d %05d" % (R.randrange(10000, 99999), R.randrange(10000, 99999)),
                       address_city=city, address_state=state, address_pincode=pin, correspondence_city_india=city if res == "RESIDENT" else "Mumbai",
                       tax_status={"INDIVIDUAL": "Resident Individual" if res == "RESIDENT" else "Non-Resident Individual", "HUF": "HUF", "CORPORATE": "Domestic Company", "TRUST": "Trust"}[kind],
                       rm_user_id=rm, onboarding_date=onb, status="ACTIVE", source_id="SRC_CRM_LEGACY" if iid == "INV016" else "SRC_CRM",
                       source_record_id=f"CRM-{311000 + k * 97}", last_updated=NOW))
        # risk profile: INV007 stale only, INV015 changed to CONSERVATIVE in 2026
        tol = {"CONSERVATIVE": "LOW", "BALANCED": "MEDIUM", "MODERATE": "MEDIUM", "AGGRESSIVE": "HIGH"}
        score = {"CONSERVATIVE": 28, "BALANCED": 48, "MODERATE": 55, "AGGRESSIVE": 78}
        if iid == "INV007":
            hist = [("2023-08-10", cat, eq, "Y")]
        elif iid == "INV015":
            hist = [("2024-02-20", "AGGRESSIVE", 90, "N"), ("2026-03-16", "CONSERVATIVE", 20, "Y")]
        else:
            first_d = max(dt.date.fromisoformat(onb), dt.date(2023, 1, 1)) + dt.timedelta(days=k * 9)
            hist = [(first_d.isoformat(), cat, eq, "N" if k % 3 == 0 else "Y")]
            if k % 3 == 0:
                hist.append(((first_d + dt.timedelta(days=700)).isoformat(), cat, eq, "Y"))
        for ad, c, e, cur in hist:
            rp.append(dict(assessment_id=f"RA{len(rp) + 1:03d}", investor_id=iid, assessment_date=ad, questionnaire_score=score[c] + k % 5, risk_tolerance=tol[c],
                           risk_capacity=tol[c], risk_category=c, max_equity_allocation_pct=e,
                           valid_until=(dt.date.fromisoformat(ad).replace(year=int(ad[:4]) + 2)).isoformat(), is_current=cur, assessed_by_user_id=rm, source_id="SRC_CRM"))
        # financial profile, two as-of dates; EX002: INV005 conflicting upload
        inc = R.randrange(80, 900) * 100000
        for asof in ("2025-03-31", "2026-03-31"):
            ta = inc * R.randrange(8, 14)
            tl = int(ta * R.uniform(0.05, 0.25))
            fp.append(dict(investor_id=iid, as_of_date=asof, annual_income_inr=inc, total_assets_inr=ta, total_liabilities_inr=tl, net_worth_inr=ta - tl,
                           liquid_assets_inr=int(ta * 0.3), real_estate_inr=int(ta * 0.2), source_id="SRC_CRM", last_updated=NOW))
            if iid == "INV005" and asof == "2026-03-31":
                fp.append(dict(fp[-1], total_assets_inr=ta + 24000000, net_worth_inr=ta + 24000000 - tl, source_id="SRC_UPLOAD"))
    wr("investor_master.csv", im)
    wr("investor_risk_profile.csv", rp)
    wr("investor_financial_profile.csv", fp)

    G = [("INV001", "RETIREMENT", "Retire at 60", 250000000, "2034-03-31", 250000), ("INV001", "EDUCATION", "Daughter's postgraduate studies abroad", 15000000, "2028-07-31", ""),
         ("INV002", "INCOME", "Regular monthly income", 60000000, "2030-03-31", 150000), ("INV003", "HOME", "Second home in Goa", 40000000, "2029-12-31", ""),
         ("INV004", "RETIREMENT", "Early retirement at 52", 120000000, "2032-04-30", 200000), ("INV005", "WEALTH", "Family corpus for next generation", 300000000, "2040-03-31", ""),
         ("INV006", "WEALTH", "Grow business exit proceeds", 200000000, "2035-03-31", ""), ("INV007", "HOME", "Return to India and buy home", 50000000, "2028-12-31", ""),
         ("INV008", "RETIREMENT", "Retirement income", 80000000, "2027-03-31", 300000), ("INV009", "WEALTH", "Treasury surplus deployment", 100000000, "2027-12-31", ""),
         ("INV010", "EDUCATION", "Children's education corpus", 30000000, "2031-06-30", ""), ("INV008", "EDUCATION", "Son's MBA", 6000000, "", ""),
         ("INV011", "INCOME", "Charitable programme funding", 50000000, "2030-03-31", 400000), ("INV012", "HOME", "Home purchase in Jaipur", 25000000, "2027-06-30", ""),
         ("INV013", "WEALTH", "Build long-term portfolio", 20000000, "2040-12-31", ""), ("INV014", "WEALTH", "Financial independence by 45", 100000000, "2035-10-31", ""),
         ("INV015", "RETIREMENT", "Comfortable retirement income", 40000000, "2027-01-31", 200000), ("INV017", "MARRIAGE", "Wedding expenses", 3000000, "2027-11-30", ""),
         ("INV018", "INCOME", "Pension top-up", 20000000, "2028-03-31", 80000), ("INV019", "HOME", "Flat in Kochi", 18000000, "2029-03-31", ""),
         ("INV020", "EDUCATION", "Twins' engineering studies", 8000000, "2030-06-30", ""), ("INV021", "WEALTH", "First crore", 10000000, "2032-12-31", ""),
         ("INV022", "INCOME", "Retirement cash flow", 30000000, "2027-03-31", 120000)]
    onb = {i[0]: i[8] for i in INV}
    goals = [dict(goal_id=f"GL{n:03d}", investor_id=i, goal_type=t, goal_name=nm, target_amount_inr=amt, target_date=td, priority=1 + sum(1 for g in G[:n - 1] if g[0] == i),
                  horizon="" if not td else ("SHORT" if td < "2029" else "MEDIUM" if td < "2034" else "LONG"), required_monthly_income_inr=inc,
                  status="ACTIVE", created_date=onb[i], source_id="SRC_CRM") for n, (i, t, nm, amt, td, inc) in enumerate(G, 1)]
    wr("investor_goals.csv", goals)

    P = [("INV006", "EXCLUDE_INDUSTRY", "Breweries & Distilleries", "", "Personal values", "2020-08-17"),
         ("INV010", "EXCLUDE_INDUSTRY", "Cigarettes & Tobacco Products", "", "Personal values", "2019-02-25"),
         ("INV011", "EXCLUDE_INDUSTRY", "Cigarettes & Tobacco Products", "", "Trust deed restriction", "2017-10-10"),
         ("INV011", "EXCLUDE_INDUSTRY", "Breweries & Distilleries", "", "Trust deed restriction", "2017-10-10"),
         ("INV002", "MAX_ASSET_CLASS", "EQUITY", 40.0, "Income focus", "2022-03-14"),
         ("INV015", "MAX_ASSET_CLASS", "EQUITY", 20.0, "Reduced risk appetite near retirement", "2026-03-16"),
         ("INV004", "ESG_PREFERENCE", "Prefer companies with strong governance scores", "", "Investor preference", "2020-01-20"),
         ("INV009", "MAX_ASSET_CLASS", "EQUITY", 25.0, "Board-approved treasury policy", "2018-06-30"),
         ("INV001", "EXCLUDE_SECURITY", "INE397D01024", "", "Conflict of interest declared by the investor (restricted security)", "2023-05-01"),
         ("INV012", "EXCLUDE_SECTOR", "Metals & Mining", "", "Volatility concern", "2022-11-01"),
         ("INV007", "MIN_ASSET_CLASS", "CASH", 5.0, "Liquidity for relocation", "2021-04-11"),
         ("INV014", "MAX_SECTOR", "Information Technology", 25.0, "Already employed in IT sector", "2025-09-15")]
    wr("investor_preferences.csv", [dict(preference_id=f"PR{n:03d}", investor_id=i, restriction_type=t, value=v, limit_pct=l, reason=r, effective_date=e, source_id="SRC_CRM")
                                     for n, (i, t, v, l, r, e) in enumerate(P, 1)])

    RL = [("INV001", "Meera Raghunathan", "INV002", "SPOUSE", ""), ("INV002", "Arvind Raghunathan", "INV001", "SPOUSE", ""),
          ("INV001", "Meera Raghunathan", "INV002", "NOMINEE", 100.0), ("INV002", "Arvind Raghunathan", "INV001", "NOMINEE", 100.0),
          ("INV005", "Rakesh Mehta", "", "KARTA", ""), ("INV005", "Rakesh Mehta", "", "SIGNATORY", ""), ("INV009", "Lakshmi Narayanan", "", "SIGNATORY", ""),
          ("INV009", "Venu Gopal", "", "SIGNATORY", ""), ("INV012", "Shankar Bhat", "", "TRUSTEE", ""), ("INV007", "Anita Varma", "", "POA", ""),
          ("INV008", "Saraswati Krishnan", "", "NOMINEE", 50.0), ("INV008", "Aditya Krishnan", "", "NOMINEE", 50.0), ("INV010", "Nisha Sethi", "", "SPOUSE", ""),
          ("INV014", "Pooja Reddy", "", "NOMINEE", 100.0), ("INV015", "Devika Kurian", "", "NOMINEE", 100.0), ("INV003", "Rajesh K Menon", "INV016", "PROBABLE_DUPLICATE", "")]
    wr("investor_relationships.csv", [dict(relationship_id=f"RL{n:03d}", investor_id=i, related_party_name=nm, related_investor_id=ri, relationship_type=t,
                                           nominee_share_pct=s, effective_date=onb[i], source_id="SRC_CRM") for n, (i, nm, ri, t, s) in enumerate(RL, 1)])

    # accounts and holders
    name = {i[0]: i[1] for i in INV}
    pfn = {p[0]: p[1] for p in PORTF}
    am, ah = [], []
    for n, (acc, (pf, inv, bnk)) in enumerate(sorted(PMS.items()), 1):
        restricted = inv == "INV008"
        am.append(dict(account_id=acc, investor_id=inv, account_type="PMS_DISCRETIONARY", account_name=f"{name[inv]} - {pfn[pf]}", portfolio_id=pf,
                       custodian_name="Trident Custodial Services Ltd", custodian_client_code=f"TCS{1397000 + n * 677}", dp_id="IN302646", demat_client_id=str(53397000 + n * 931),
                       bank_name="", bank_account_masked="", ifsc="", open_date=[t for t in ("2025-04-02", "2025-06-02", "2025-10-06") if (acc, t) in
                       {("ACC017", "2025-04-02"), ("ACC018", "2025-06-02"), ("ACC019", "2025-10-06")}][0] if acc in ("ACC017", "ACC018", "ACC019") else "2024-11-29",
                       status="RESTRICTED" if restricted else "ACTIVE", restriction_note="Debit freeze: periodic KYC update overdue" if restricted else "",
                       base_currency="INR", source_id="SRC_PMS", last_updated=NOW))
        ah.append(dict(account_id=acc, investor_id=inv, holder_role="PRIMARY", holding_pct=100.0, effective_date=am[-1]["open_date"]))
        if inv == "INV001" and acc == "ACC002":
            ah.append(dict(account_id=acc, investor_id="INV002", holder_role="JOINT", holding_pct=0.0, effective_date=am[-1]["open_date"]))
    for n, (bnk, inv) in enumerate(sorted(BANK_OWNER.items()), 1):
        bank = BANKS[n % 3]
        am.append(dict(account_id=bnk, investor_id=inv, account_type="BANK_SAVINGS" if n % 4 else "BANK_CURRENT", account_name=f"{name[inv]} - {bank}", portfolio_id="",
                       custodian_name="", custodian_client_code="", dp_id="", demat_client_id="", bank_name=bank, bank_account_masked="XXXXXXXX%04d" % (1000 + n * 389 % 9000),
                       ifsc="%s0%06d" % (IFSCP[bank], 100000 + n * 4321), open_date=onb[inv], status="ACTIVE", restriction_note="", base_currency="INR", source_id="SRC_BANK", last_updated=NOW))
        ah.append(dict(account_id=bnk, investor_id=inv, holder_role="PRIMARY", holding_pct=100.0, effective_date=onb[inv]))
    wr("account_master.csv", am)
    wr("account_holders.csv", ah)

    wr("portfolio_master.csv", [dict(portfolio_id=p, portfolio_name=nm, portfolio_type="PMS_STRATEGY", strategy_description=ds, asset_class_focus=f, pm_user_id=pm, benchmark_id=bm,
                                     inception_date=["2019-04-01", "2018-01-15", "2020-07-01", "2017-10-02", "2016-04-01"][k], base_currency="INR", management_fee_pct_pa=fee,
                                     performance_fee_pct=pf_, hurdle_rate_pct=h, min_investment_inr=5000000, target_cash_pct=c, status="ACTIVE", sebi_strategy_type="Discretionary", source_id="SRC_PMS")
                                for k, (p, nm, ds, f, pm, bm, fee, pf_, h, c) in enumerate(PORTF)])
    wr("portfolio_mandate_rules.csv", [dict(rule_id=f"MR{n:03d}", portfolio_id=p, rule_type=t, scope_type=st, scope_value="AA" if t == "MIN_CREDIT_RATING" else sv, operator=op,
                                            limit_pct=l, severity=s, effective_date="2024-04-01", source_document=f"{pfn[p]} - Disclosure Document & PMS Agreement Schedule")
                                       for n, (p, t, st, sv, op, l, s) in enumerate(RULES, 1)])

    # bank ledger balances (realdata/build.py maps these 25 dates onto FIRST + trading month-ends)
    cb = []
    for bnk, inv in sorted(BANK_OWNER.items()):
        bal = R.randrange(20, 400) * 100000
        for me in month_ends():
            bal = max(100000, bal + R.randrange(-30, 40) * 10000)
            cb.append(dict(as_of_date=me, account_id=bnk, balance_inr=float(bal), balance_basis="LEDGER", source_id="SRC_BANK"))
    wr("cash_balances.csv", cb)

    wr("source_systems.csv", [dict(source_id=s, source_name=n, source_type=t, data_provided=d, sync_frequency=f, delivery_format=fm, status="CONNECTED") for s, n, t, d, f, fm in [
        ("SRC_PMS", "Orbit PMS", "PMS", "Portfolios, accounts, transactions, holdings (trade-date basis)", "DAILY", "CSV via SFTP"),
        ("SRC_CUST", "Trident Custodial Services", "CUSTODIAN", "Settled holdings and cash (settlement basis)", "DAILY", "CSV via SFTP"),
        ("SRC_BANK", "Bank statement feed", "BANK", "Bank account ledger balances", "DAILY", "MT940 / CSV"),
        ("SRC_CRM", "Relationship CRM", "CRM", "Investor master, profiles, goals, preferences, interactions", "HOURLY", "REST API"),
        ("SRC_CRM_LEGACY", "Legacy CRM (migrated)", "CRM", "Historical investor records from the previous CRM", "ONE_OFF", "CSV export"),
        ("SRC_MKT", "Market data", "MARKET_DATA", "Instrument reference, prices, NAVs, corporate actions", "DAILY", "REST API"),
        ("SRC_IDX", "Index provider", "MARKET_DATA", "Benchmark index levels", "DAILY", "REST API"),
        ("SRC_UPLOAD", "Manual uploads", "UPLOAD", "Documents and spreadsheets uploaded by staff", "AD_HOC", "PDF / XLSX"),
        ("SRC_ADMIN", "Platform administration", "INTERNAL", "Users, roles, permissions, policies", "AD_HOC", "Internal")]])
    wr("source_priority.csv", [dict(data_domain=d, priority_rank=r, source_id=s, note=n) for d, r, s, n in [
        ("POSITIONS", 1, "SRC_CUST", "Custodian is the book of record for settled positions; PMS used for trade-date views"), ("POSITIONS", 2, "SRC_PMS", "Trade-date positions"),
        ("CASH", 1, "SRC_CUST", "Settled cash"), ("CASH", 2, "SRC_PMS", "Trade-date cash"), ("BANK_CASH", 1, "SRC_BANK", "Bank ledger"),
        ("TRANSACTIONS", 1, "SRC_PMS", "PMS ledger"), ("INVESTOR_PROFILE", 1, "SRC_CRM", "CRM wins"), ("INVESTOR_PROFILE", 2, "SRC_UPLOAD", "Uploads are evidence"),
        ("INVESTOR_PROFILE", 3, "SRC_CRM_LEGACY", "History only"), ("FINANCIAL_PROFILE", 1, "SRC_CRM", "CRM wins"), ("FINANCIAL_PROFILE", 2, "SRC_UPLOAD", "Raise conflict"),
        ("PRICES", 1, "SRC_MKT", "Public market data"), ("PRICES", 2, "SRC_CUST", "Custodian closing price as fallback"), ("BENCHMARKS", 1, "SRC_IDX", "Index provider"),
        ("REFERENCE", 1, "SRC_MKT", "Instrument and issuer reference")]])
    FM = [("Valuation Date", "holding.as_of_date", "Parse DD-MM-YYYY to ISO date"), ("Client Code", "holding.account_id", "Look up account_master.custodian_client_code"),
          ("ISIN Code", "holding.isin", "Direct"), ("Security Name", "holding.security_name", "Informational"), ("Holding Qty", "holding.quantity", "Number"),
          ("Free Qty", "holding.free_quantity", "Number"), ("Pledged Qty", "holding.pledged_quantity", "Number"), ("Closing Price", "holding.price", "Number"),
          ("Valuation Amount (INR)", "holding.market_value", "Number")]
    wr("field_mappings.csv", [dict(mapping_id=f"FMAP{n:03d}", source_id="SRC_CUST", source_file="custodian_holdings_raw.csv", source_field=s, twin_entity="holding", twin_field=t,
                                   transform_rule=r, required="N" if s in ("Security Name", "Pledged Qty") else "Y") for n, (s, t, r) in enumerate(FM, 1)])
    AP = [("ANSWER_QUESTION", "Y", "N", "All roles with ASK_SECUREA"), ("GENERATE_SUMMARY_OR_REPORT", "Y", "N", "ROLE_RM;ROLE_PM;ROLE_ANALYST;ROLE_COMPLIANCE;ROLE_CIO"),
          ("EXPORT_FILE", "Y", "N", "All roles with EXPORT_FILE"), ("SUMMARISE_AND_FLAG", "Y", "N", "All roles with ASK_SECUREA"),
          ("DRAFT_CLIENT_COMMUNICATION", "Y", "Y", "ROLE_RM"), ("CLIENT_COMMUNICATION_SEND", "N", "Y", "ROLE_RM"),
          ("PROPOSE_TWIN_CHANGE", "Y", "Y", "ROLE_RM;ROLE_OPS"), ("APPLY_TWIN_CHANGE", "N", "Y", "ROLE_RM;ROLE_COMPLIANCE;ROLE_OPS"),
          ("REQUEST_TWIN_ACTIVATION", "Y", "Y", "ROLE_RM;ROLE_OPS"), ("ACTIVATE_TWIN", "N", "Y", "ROLE_RM;ROLE_COMPLIANCE"),
          ("PREPARE_REBALANCE_PROPOSAL", "Y", "Y", "ROLE_PM;ROLE_CIO"), ("PREPARE_PROPOSAL", "Y", "Y", "ROLE_RM;ROLE_PM;ROLE_CIO"),
          ("APPROVE_DECISION", "N", "Y", "ROLE_COMPLIANCE;ROLE_CIO"), ("PLACE_TRADE", "N", "Y", "ROLE_OPS"), ("MOVE_MONEY", "N", "Y", "ROLE_OPS"),
          ("REQUEST_APPROVAL", "Y", "Y", "ROLE_RM;ROLE_PM;ROLE_OPS")]
    wr("action_permissions.csv", [dict(action=a, ai_may_initiate=i, requires_human_approval=h, allowed_roles=r, in_mvp="N" if a in ("PLACE_TRADE", "MOVE_MONEY") else "Y") for a, i, h, r in AP])
    POL = [("AP01", "TWIN_ACTIVATION", "Activate a newly built or rebuilt investor Financial Twin", "ROLE_OPS;ROLE_RM", "ROLE_RM;ROLE_COMPLIANCE", 1, "Approver must differ from uploader (maker-checker)", 24),
           ("AP02", "TWIN_CHANGE", "Apply a document-driven change to the Financial Twin", "ROLE_OPS;ROLE_RM", "ROLE_OPS;ROLE_RM;ROLE_COMPLIANCE", 1, "Maker-checker", 24),
           ("AP03", "CLIENT_COMMUNICATION_SEND", "Send an AI-drafted communication to a client", "ROLE_RM", "ROLE_COMPLIANCE", 1, "Compliance reviews wording", 8),
           ("AP04", "CONFLICT_RESOLUTION", "Resolve a source conflict on investor data", "ROLE_OPS;ROLE_RM", "ROLE_OPS;ROLE_COMPLIANCE", 1, "Approver differs from requester", 48),
           ("AP05", "CONFIRM_RECONCILED", "Close a reconciliation break", "ROLE_OPS", "ROLE_OPS", 1, "Second Ops user; Compliance also for breaks above INR 1,00,000", 24),
           ("AP06", "EXPORT", "Export investor-level data outside the platform", "ROLE_RM;ROLE_PM;ROLE_ANALYST;ROLE_OPS", "ROLE_COMPLIANCE", 1, "PII exports only", 8),
           ("AP07", "PRODUCT_PROPOSAL", "Recommend a product to a client", "ROLE_RM;ROLE_PM", "ROLE_COMPLIANCE", 1, "Suitability and consent required", 24),
           ("AP08", "SOURCE_PRIORITY_CHANGE", "Change which source wins for a data domain", "ROLE_OPS", "ROLE_ADMIN;ROLE_COMPLIANCE", 2, "Admin and Compliance", 48),
           ("AP09", "ROLE_REASSIGNMENT", "Change a user's role or scope", "ROLE_ADMIN", "ROLE_COMPLIANCE", 1, "Maker-checker", 24)]
    wr("approval_policies.csv", [dict(policy_id=p, action_type=a, description=d, requester_roles=rq, approver_roles=ap, min_approvers=m, condition=c, sla_hours=s, in_mvp="Y")
                                 for p, a, d, rq, ap, m, c, s in POL])
    print("base layer written to", DATA, "-", len(INV), "investors,", len(am), "accounts,", len(USERS), "users")


if __name__ == "__main__":
    main()
