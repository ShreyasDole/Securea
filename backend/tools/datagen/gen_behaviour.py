"""Behaviour data generator for SECUREA predictive layer. Deterministic (seed "securea-behaviour"), stdlib only.
Usage: python -I tools/datagen/gen_behaviour.py [--verify]
Writes backend/data/behaviour/*.csv (one per app table) plus synthetic_* files and STORIES.md / expected_predictions.csv.
"""
import csv, datetime as dt, hashlib, json, math, os, sys

D = dt.date
SEED = "securea-behaviour"
ASOF = D(2026, 11, 29)
HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.normpath(os.path.join(HERE, "..", "..", "data"))
OUT = os.path.join(DATA, "behaviour")
N_RET = 330
MONTHS = [(2024 + (11 + m) // 12, (11 + m) % 12 + 1) for m in range(24)]  # Dec 2024 .. Nov 2026
import random


def R(key):
    return random.Random(SEED + "|" + key)


def hnum(key, mod):
    return int(hashlib.sha256((SEED + "|" + key).encode()).hexdigest(), 16) % mod


def dim(y, mo):
    return (D(y + (mo == 12), mo % 12 + 1, 1) - dt.timedelta(days=1)).day


def dd(y, mo, d):
    return D(y, mo, min(d, dim(y, mo)))


def mend(m):
    y, mo = MONTHS[m]
    return min(dd(y, mo, 31), ASOF)


def rd(name):
    with open(os.path.join(DATA, name), newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def wr(name, cols, rows):
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, name), "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(cols)
        for r in rows:
            w.writerow(["" if r.get(c) is None else r[c] for c in cols])


def arr(xs):
    return "{" + ",".join(xs) + "}"


def ts(day, hour=11, minute=0):
    return f"{day.isoformat()} {hour:02d}:{minute:02d}:00+05:30"


def fnum(x):
    return round(float(x), 2)


FIRST = ["Aarav", "Vivaan", "Aditya", "Rohan", "Karthik", "Sanjay", "Pooja", "Anita", "Deepak", "Neeraj", "Sneha", "Priya", "Rahul", "Amit", "Sunita", "Vijay", "Lata", "Manish", "Ritika", "Harsh", "Tanvi", "Gaurav", "Swati", "Arjun", "Nisha", "Kunal", "Divya", "Yogesh", "Shruti", "Naveen"]
LAST = ["Sharma", "Verma", "Gupta", "Iyer", "Nair", "Reddy", "Patel", "Shah", "Joshi", "Mishra", "Banerjee", "Das", "Kulkarni", "Menon", "Pillai", "Bhat", "Singh", "Chopra", "Malhotra", "Rao"]
PAYERS = ["Zenith Tech Services", "Brightpath Logistics", "Orbit Analytics", "Kestrel Pharma", "Lumen Retail", "Vantage Bank", "Northwind Infra", "Sapphire Health", "Meridian Motors", "Pioneer Education"]
SIP_PRODUCTS = ["MF-SIP-FLEXI", "MF-SIP-INDEX", "MF-SIP-HYBRID", "MF-SIP-ELSS"]
SCHEMES = {"MF-SIP-FLEXI": "Flexi Cap Growth Fund", "MF-SIP-INDEX": "Nifty 50 Index Fund", "MF-SIP-HYBRID": "Balanced Advantage Fund", "MF-SIP-ELSS": "Tax Saver ELSS Fund"}
BOUNCE_REASONS = ["INSUFFICIENT_FUNDS", "INSUFFICIENT_FUNDS", "INSUFFICIENT_FUNDS", "MANDATE_LIMIT_EXCEEDED", "BANK_TECHNICAL_FAILURE"]
NEG_NOTES = ["Client unhappy with portfolio performance versus benchmark; asking about alternatives.",
             "Client questioned fees after another quarter of underperformance and mentioned a competing advisor.",
             "Client upset about drawdown; said they may move money elsewhere.",
             "Client asked why returns trail the index; tone was frustrated."]
POS_NOTES = ["Routine check-in, client comfortable with progress toward goals.", "Reviewed SIP progress; client happy and asked about increasing contribution.", "Client thanked RM for the quarterly review."]


def load_catalog():
    """Product ids from predict/catalog.ts (source of truth)."""
    p = os.path.normpath(os.path.join(HERE, "..", "..", "src", "predict", "catalog.ts"))
    import re
    txt = open(p, encoding="utf-8").read()
    return set(re.findall(r"""['"]([A-Z0-9]+(?:-[A-Z0-9]+)+)['"]""", txt))


def build():
    users = rd("users.csv")
    rms = [u["user_id"] for u in users if u["role_id"] == "ROLE_RM"] or ["U003"]
    inv_real = rd("investor_master.csv")
    risk_rows = rd("investor_risk_profile.csv")
    risk_cats = sorted({r["risk_category"] for r in risk_rows})
    accts = rd("account_master.csv")
    portf = {r["portfolio_id"]: r["portfolio_name"] for r in rd("portfolio_master.csv")}
    crm = rd("crm_interactions.csv")

    # ---------------- retail cohort ----------------
    retail = []
    roles = {}
    for i in range(1, N_RET + 1):
        r = R(f"ret{i}")
        iid = f"RET{i:04d}"
        name = f"{r.choice(FIRST)} {r.choice(LAST)}"
        role = "BG"
        if i == 1: role, name = "RAVI", "Ravi Kumar"
        elif i == 2: role, name = "MEERA", "Meera Nair"
        elif i <= 47: role = "HEALTHY"
        elif i <= 53: role = "STOPPER"
        elif i <= 56: role = "REDEEMER"
        elif i == 57: role = "TRANSFER"
        elif i <= 59: role = "FDMAT"
        elif i == 60: role = "CHILD"
        elif i == 61: role = "TERMGAP"
        elif i == 62: role = "NONOMINEE"
        elif i <= 64: role = "BONUSTOPUP"
        elif i == 100: role = "JOBCHANGE"
        elif i == 101: role = "PROPERTY"
        else:
            x = r.random()
            role = "RISKY" if x < 0.18 else "DISENGAGED" if x < 0.24 else "BGREDEEM" if x < 0.36 else "BG"
        aum = round(math.exp(r.uniform(math.log(2.0e5), math.log(6.0e6))), -3)
        salary = round(r.uniform(35000, 250000), -2)
        sd = r.randint(1, 22)
        retail.append(dict(i=i, id=iid, name=name, role=role, rm=rms[i % len(rms)], aum=aum, salary=salary, sd=sd,
                           payer=r.choice(PAYERS), cls="Individual - Retail", risk=r.choice(risk_cats),
                           seg=["PERSUADABLE"] * 35 + ["SURE"] * 20 + ["LOST"] * 35 + ["DOG"] * 10))
        retail[-1]["seg"] = retail[-1]["seg"][r.randrange(100)]
        roles[iid] = role
    by = {r["id"]: r for r in retail}
    RAVI, MEERA = "RET0001", "RET0002"
    by[RAVI].update(aum=350000, salary=42000, sd=3, payer="Zenith Tech Services", seg="PERSUADABLE")
    by[MEERA].update(aum=900000, salary=58000, sd=1, payer="Brightpath Logistics", seg="PERSUADABLE")
    for iid in ("RET0048", "RET0049", "RET0050", "RET0051", "RET0052", "RET0053"):
        by[iid]["sd"] = 8 + hnum(iid, 3)
    by["RET0061"].update(salary=200000, aum=2500000)

    # ---------------- SIPs and instalments ----------------
    sips, insts = [], []
    amounts = [1000, 2000, 3000, 5000, 5000, 7500, 10000, 10000, 15000, 25000]
    risky_roles = {"RISKY", "STOPPER"}
    for rt in retail:
        r = R("sip" + rt["id"])
        role = rt["role"]
        specs = [dict(n=1, held_away=False)]
        if role in ("HEALTHY", "BG") and r.random() < 0.08:
            specs.append(dict(n=2, held_away=True))
        for sp in specs:
            sid = f"SIP-{rt['id']}-{sp['n']}"
            prod = r.choice(SIP_PRODUCTS)
            amt = r.choice(amounts)
            start = 0 if r.random() < 0.6 else r.randint(1, 12)
            sd = rt["sd"]
            d = min(28, sd + r.randint(2, 6)) if sd <= 22 else 28
            if role in risky_roles:
                d = max(1, sd - r.randint(0, 3)) if role == "RISKY" else (3 + hnum(rt["id"], 3))
                if role == "RISKY":
                    sd = rt["sd"] = r.randint(5, 22); d = max(1, sd - r.randint(0, 3))
            if role == "RAVI": amt, start, d, prod = 1000, 13, 5, "MF-SIP-INDEX"
            if role == "MEERA": amt, start, d, prod = 5000, 0, 5, "MF-SIP-FLEXI"
            if role in ("HEALTHY",): start = min(start, 12)
            if role == "STOPPER": start = min(start, 8); amt = max(amt, 3000)
            if role == "BONUSTOPUP": start = 0; amt = 5000
            step = 10 if (r.random() < 0.15 and role in ("HEALTHY", "BG")) else 0
            sip = dict(sip_id=sid, investor_id=rt["id"], product_id=prod, scheme_name=SCHEMES[prod], amount_inr=amt, frequency="MONTHLY",
                       debit_day=d, start_date=dd(*MONTHS[start], d).isoformat(), end_date=None, mandate_status="ACTIVE", mandate_expiry=None,
                       step_up_pct=step, status="ACTIVE", stopped_on=None, held_away=sp["held_away"], source_type="SYNTHETIC", source_ref=role)
            if r.random() < 0.05: sip["end_date"] = D(2027, 1, 15).isoformat()
            if r.random() < 0.05: sip["mandate_status"], sip["mandate_expiry"] = "EXPIRING", D(2026, 12, 20).isoformat()
            else: sip["mandate_expiry"] = D(2028, 6, 30).isoformat()
            # instalment loop
            prev_bounce = 0
            stopped = None
            cur_amt = amt
            for m in range(start, 24):
                y, mo = MONTHS[m]
                due = dd(y, mo, d)
                if due > ASOF: break
                if step and m > start and (m - start) % 12 == 0: cur_amt = round(cur_amt * 1.1, 0)
                if role == "BONUSTOPUP" and m >= 22: cur_amt = 7500
                status, paid, reason = "PAID", due, None
                if role == "RAVI":
                    pass
                elif role == "MEERA":
                    if m in (20, 21, 23): paid = dd(y, mo, 7)
                    if m == 22: status, paid, reason = "BOUNCED", None, "INSUFFICIENT_FUNDS"
                elif role == "STOPPER":
                    if m in (21, 22): status, paid, reason = "BOUNCED", None, "INSUFFICIENT_FUNDS"
                    elif m == 23: status, paid = "SKIPPED", None
                    if m == 23: stopped = dd(y, mo, 20)
                elif role in ("HEALTHY", "BONUSTOPUP", "FDMAT", "CHILD", "TERMGAP", "NONOMINEE", "JOBCHANGE", "PROPERTY", "TRANSFER", "REDEEMER"):
                    pass
                else:
                    pb = 0.01
                    if role == "RISKY": pb = 0.30 + 0.20 * prev_bounce
                    if role == "DISENGAGED" and m >= 8 and r.random() < 0.04 and m < 23:
                        status, paid = "SKIPPED", None
                        stopped = dd(y, mo, min(28, d + 5))
                    elif r.random() < pb:
                        status, paid, reason = "BOUNCED", None, r.choice(BOUNCE_REASONS)
                        if r.random() < 0.3: status, paid, reason = "PAID", dd(y, mo, d + 1), None
                    if status == "PAID" and r.random() < 0.03: paid = dd(y, mo, d + 1)
                prev_bounce = prev_bounce + 1 if status == "BOUNCED" else 0
                insts.append(dict(sip_id=sid, due_date=due.isoformat(), paid_date=paid.isoformat() if paid else None, amount_inr=cur_amt, status=status, bounce_reason=reason))
                if status == "BOUNCED" and prev_bounce >= 2 and role == "RISKY" and r.random() < 0.85:
                    stopped = min(ASOF, due + dt.timedelta(days=r.randint(5, 14)))
                if stopped: break
            if stopped and stopped <= ASOF:
                sip["status"], sip["stopped_on"], sip["mandate_status"] = "STOPPED", stopped.isoformat(), "CANCELLED"
                sip["end_date"] = stopped.isoformat()
            else:
                y, mo = 2026, 12
                insts.append(dict(sip_id=sid, due_date=dd(y, mo, d).isoformat(), paid_date=None, amount_inr=cur_amt, status="PENDING", bounce_reason=None))
            sips.append(sip)
    sipby = {s["sip_id"]: s for s in sips}

    # ---------------- redemption schedule, NAV and transactions ----------------
    ev = {}  # investor -> (event month, date, frac)
    for rt in retail:
        r = R("ev" + rt["id"])
        iid = rt["id"]
        if iid == "RET0054": ev[iid] = (22, D(2026, 10, 20), 0.95)
        elif iid == "RET0055": ev[iid] = (22, D(2026, 10, 28), 0.90)
        elif iid == "RET0056": ev[iid] = (23, D(2026, 11, 18), 0.97)
        elif rt["role"] == "BGREDEEM":
            m = r.randint(6, 22)
            y, mo = MONTHS[m]
            ev[iid] = (m, dd(y, mo, r.randint(3, 26)), r.uniform(0.6, 0.98))
    decl = {}  # investor -> set of months where performance/engagement sours
    for iid, (m, _, _) in ev.items(): decl[iid] = {m - 3, m - 2, m - 1}
    decl["RET0057"] = {21, 22, 23}
    decl[MEERA] = {20, 21, 22, 23}
    for rt in retail:
        if rt["role"] == "DISENGAGED":
            r = R("dis" + rt["id"]); m = r.randint(8, 21); decl[rt["id"]] = {m, m + 1, m + 2}
    txns, navs = [], []
    nav_end = {}
    for rt in retail:
        r = R("nav" + rt["id"])
        iid = rt["id"]
        nav = rt["aum"]
        inflow_months = {}
        if r.random() < 0.28:
            for _ in range(r.randint(1, 2)):
                inflow_months[r.randint(1, 23)] = r.uniform(0.08, 0.3)
        if rt["role"] == "BONUSTOPUP": inflow_months = {22: 0.1}
        small_out = {r.randint(2, 22): r.uniform(0.03, 0.08)} if (r.random() < 0.15 and iid not in ev) else {}
        txns.append(dict(investor_id=iid, trade_date="2024-12-02", txn_type="CAPITAL_INFLOW", net_amount=fnum(nav)))
        gone = False
        for m in range(24):
            if gone: break
            rr = r.gauss(0.009, 0.03)
            if m in decl.get(iid, set()): rr = r.gauss(-0.025, 0.008)
            nav *= (1 + rr)
            if m in inflow_months:
                amt = round(nav * inflow_months[m], -2)
                y, mo = MONTHS[m]
                day = dd(y, mo, 14) if iid != "RET0063" and iid != "RET0064" else D(2026, 10, 2)
                txns.append(dict(investor_id=iid, trade_date=day.isoformat(), txn_type="CAPITAL_INFLOW", net_amount=fnum(amt)))
                nav += amt
            if m in small_out:
                amt = round(nav * small_out[m], -2)
                y, mo = MONTHS[m]
                txns.append(dict(investor_id=iid, trade_date=dd(y, mo, 18).isoformat(), txn_type="CAPITAL_OUTFLOW", net_amount=-fnum(amt)))
                nav -= amt
            if iid in ev and ev[iid][0] == m:
                _, day, frac = ev[iid]
                amt = round(nav * frac, -2)
                txns.append(dict(investor_id=iid, trade_date=day.isoformat(), txn_type="REDEMPTION" if r.random() < 0.4 else "CAPITAL_OUTFLOW", net_amount=-fnum(amt)))
                nav -= amt
            navs.append(dict(investor_id=iid, as_of_date=mend(m).isoformat(), nav=fnum(nav)))
        nav_end[iid] = nav
    # ---------------- cashflow events ----------------
    cash = []
    for rt in retail:
        r = R("cf" + rt["id"])
        iid = rt["id"]
        payer = rt["payer"]
        salary = rt["salary"]
        job_m = 12 if rt["role"] == "JOBCHANGE" else None
        for m in range(24):
            y, mo = MONTHS[m]
            sday = rt["sd"]
            if iid == MEERA and m >= 20: sday = 7
            pay = payer if not (job_m and m >= job_m) else "Quantum Fintech Ltd"
            amt = salary * (1.0 if not (job_m and m >= job_m) else 1.25)
            day = dd(y, mo, sday)
            if day <= ASOF: cash.append(dict(investor_id=iid, event_date=day.isoformat(), kind="SALARY", amount_inr=fnum(amt), counterparty=pay))
        if r.random() < 0.4 or iid == RAVI:
            for m in range(24):
                if iid == RAVI: break
                y, mo = MONTHS[m]
                cash.append(dict(investor_id=iid, event_date=dd(y, mo, 8).isoformat(), kind="EMI", amount_inr=fnum(salary * r.uniform(0.15, 0.3)), counterparty="Housing loan"))
        for m in (3, 15):
            if r.random() < 0.3 and rt["role"] != "RAVI":
                y, mo = MONTHS[m]
                cash.append(dict(investor_id=iid, event_date=dd(y, mo, 28).isoformat(), kind="BONUS", amount_inr=fnum(salary * r.uniform(1.0, 3.0)), counterparty=payer))
        if r.random() < 0.25:
            for m in r.sample(range(24), 2):
                y, mo = MONTHS[m]
                cash.append(dict(investor_id=iid, event_date=dd(y, mo, r.randint(1, 28)).isoformat(), kind=r.choice(["LARGE_DEBIT", "LARGE_CREDIT"]), amount_inr=fnum(salary * r.uniform(2, 6)), counterparty="Bank transfer"))
        if r.random() < 0.2:
            y, mo = MONTHS[r.randint(5, 22)]
            cash.append(dict(investor_id=iid, event_date=dd(y, mo, 12).isoformat(), kind="DIVIDEND", amount_inr=fnum(rt["aum"] * 0.004), counterparty="Mutual fund dividend"))
        if rt["id"] in ("RET0058", "RET0059") or r.random() < 0.06:
            y, mo = MONTHS[r.randint(8, 22)]
            if rt["id"] in ("RET0058", "RET0059"): y, mo = 2026, 10
            cash.append(dict(investor_id=iid, event_date=dd(y, mo, 20).isoformat(), kind="MATURITY_PROCEEDS", amount_inr=fnum(r.uniform(100000, 600000)), counterparty="Fixed deposit"))
        if rt["role"] == "PROPERTY":
            cash.append(dict(investor_id=iid, event_date="2026-09-05", kind="LARGE_DEBIT", amount_inr=1800000, counterparty="Property registration"))
    # Ravi bonus (recent) and bonus-top-up stories
    cash.append(dict(investor_id=RAVI, event_date="2026-10-30", kind="BONUS", amount_inr=80000, counterparty="Zenith Tech Services"))
    for iid in ("RET0063", "RET0064"):
        cash.append(dict(investor_id=iid, event_date="2026-09-28", kind="BONUS", amount_inr=fnum(by[iid]["salary"] * 2), counterparty=by[iid]["payer"]))
    for c in cash:
        c["source_type"] = "SYNTHETIC"
        c["source_ref"] = None

    # ---------------- interactions ----------------
    ix = []

    def add(iid, day, hour, channel, direction, kind, summary, sent, topics, rm, resolved=None, src="SYNTHETIC", ref=None):
        ix.append(dict(investor_id=iid, ts=ts(day, hour), channel=channel, direction=direction, kind=kind, rm_user_id=rm, summary=summary,
                       sentiment=round(sent, 3) if sent is not None else None, topics=arr(topics), resolved=resolved, source=src, source_ref=ref))

    for rt in retail:
        r = R("ix" + rt["id"])
        iid = rt["id"]
        dm = decl.get(iid, set())
        for m in range(24):
            y, mo = MONTHS[m]
            sour = m in dm
            nc = (1 if r.random() < 0.45 else 0) + (1 if r.random() < 0.12 else 0)
            if sour and r.random() < 0.8: nc = 0
            for _ in range(nc):
                day = dd(y, mo, r.randint(2, 27))
                add(iid, day, r.randint(10, 17), r.choice(["CALL", "MEETING", "EMAIL", "WHATSAPP"]), r.choice(["OUTBOUND", "INBOUND"]), "CONTACT", r.choice(POS_NOTES), r.uniform(0.1, 0.8), ["review"], rt["rm"], True)
            nl = r.choice([0, 1, 1, 2, 3, 4]) if not sour else r.choice([0, 0, 1])
            for _ in range(nl):
                add(iid, dd(y, mo, r.randint(1, 28)), r.randint(7, 22), "PORTAL_LOGIN", "SYSTEM", "LOGIN", "Portal login", None, [], None)
            if sour:
                day = dd(y, mo, r.randint(8, 25))
                if day <= ASOF:
                    add(iid, day, 15, "CALL", "INBOUND", "CONTACT", r.choice(NEG_NOTES), r.uniform(-0.9, -0.4), ["performance", "fees"], rt["rm"], False)
                if iid in ev and r.random() < 0.35 and m == ev[iid][0] - 1:
                    add(iid, dd(y, mo, 27), 12, "EMAIL", "INBOUND", "COMPLAINT", "Formal complaint about portfolio performance and communication.", -0.85, ["complaint", "performance"], rt["rm"], False)
            elif r.random() < 0.012:
                add(iid, dd(y, mo, r.randint(2, 27)), 12, "EMAIL", "INBOUND", "COMPLAINT", "Statement discrepancy raised by client.", -0.5, ["complaint", "statement"], rt["rm"], True)
            if r.random() < 0.03:
                add(iid, dd(y, mo, r.randint(2, 27)), 13, "EMAIL", "INBOUND", "SERVICE_REQUEST", "Address or nominee update request.", 0.0, ["service"], rt["rm"], True)
        if iid in ev:  # transfer request before many redemptions, always for the named three
            m, day, _ = ev[iid]
            if iid in ("RET0054", "RET0055", "RET0056") or r.random() < 0.3:
                add(iid, day - dt.timedelta(days=12), 11, "EMAIL", "INBOUND", "STATEMENT_REQUEST", "Client requested consolidated statement and cost-basis report.", -0.3, ["statement"], rt["rm"], True)
                add(iid, day - dt.timedelta(days=6), 11, "EMAIL", "INBOUND", "TRANSFER_REQUEST", "Client asked about the process to transfer holdings to another provider.", -0.7, ["transfer"], rt["rm"], False)
    add("RET0057", D(2026, 11, 24), 11, "EMAIL", "INBOUND", "STATEMENT_REQUEST", "Client requested consolidated statement and holding certificates.", -0.3, ["statement"], by["RET0057"]["rm"], True)
    add("RET0057", D(2026, 11, 26), 15, "CALL", "INBOUND", "TRANSFER_REQUEST", "Client wants to transfer the portfolio to another distributor; unhappy with returns.", -0.8, ["transfer", "performance"], by["RET0057"]["rm"], False)
    add(MEERA, D(2026, 11, 12), 16, "CALL", "INBOUND", "CONTACT", "Client concerned: fund has trailed for four months and SIP debit failed because salary now credits on the 7th; asked to move debit date.", -0.6, ["performance", "sip", "debit-date"], by[MEERA]["rm"], False)
    add(RAVI, D(2026, 11, 5), 11, "MEETING", "OUTBOUND", "REVIEW", "Annual review: Ravi happy with SIP discipline and asked about topping up after his bonus.", 0.8, ["sip", "bonus"], by[RAVI]["rm"], True)
    # real investors: CRM rows + a few logins
    sm = {"POSITIVE": 0.6, "NEUTRAL": 0.0, "NEGATIVE": -0.6}
    for c in crm:
        tags = [t.lower() for t in (c["tags"] or "").split(";") if t]
        kind = "COMPLAINT" if "complaint" in tags else "CONTACT"
        ch = c["channel"] if c["channel"] in ("CALL", "MEETING", "EMAIL", "WHATSAPP", "BRANCH") else "OTHER"
        add(c["investor_id"], D.fromisoformat(c["interaction_date"]), 11, ch, "OUTBOUND", kind, c["summary"], sm.get(c["sentiment"], 0.0), tags, c["rm_user_id"], c.get("follow_up_status") == "DONE", "CRM", c["interaction_id"])
    for inv in inv_real:
        r = R("rl" + inv["investor_id"])
        for m in range(18, 24):
            y, mo = MONTHS[m]
            for _ in range(r.randint(0, 3)):
                add(inv["investor_id"], dd(y, mo, r.randint(1, 28)), r.randint(8, 21), "PORTAL_LOGIN", "SYSTEM", "LOGIN", "Portal login", None, [], None)
    ix = [x for x in ix if x["ts"][:10] <= ASOF.isoformat()]
    ix.sort(key=lambda x: (x["investor_id"], x["ts"]))

    # ---------------- client_products ----------------
    cp = []
    seen = set()

    def addp(iid, pid, provider, folio, held, value, cost, start, mat=None, sa=None, prem=None, rate=None, nom="REGISTERED", status="ACTIVE", src="SYNTHETIC", units=None):
        k = (iid, pid, folio)
        if k in seen: return
        seen.add(k)
        cp.append(dict(investor_id=iid, product_id=pid, provider=provider, folio_or_policy_no=folio, held_away=held, units=units, value_inr=fnum(value), cost_inr=fnum(cost) if cost is not None else None,
                       start_date=start, maturity_date=mat, sum_assured_inr=sa, premium_inr=prem, rate_pct=rate, nominee_status=nom, status=status, source_type=src, source_ref="behaviour-gen", as_of=ASOF.isoformat()))

    hold = {}
    for h in rd("holdings_pms.csv"):
        k = h["account_id"]
        if k not in hold or h["as_of_date"] > hold[k][0]: hold[k] = [h["as_of_date"], 0.0, 0.0]
        if h["as_of_date"] == hold[k][0]:
            hold[k][1] += float(h["total_value"] or 0); hold[k][2] += float(h["cost_value"] or 0)
    for a in accts:
        if a["account_id"] in hold and a["account_type"] == "PMS_DISCRETIONARY":
            nm = portf.get(a["portfolio_id"], "")
            pid = "PMS-MIDSMALL" if any(w in nm for w in ("Mid", "Small")) else "PMS-LARGECAP"
            _, v, c = hold[a["account_id"]]
            addp(a["investor_id"], pid, "Securea PMS", a["account_id"], False, v, c, a["open_date"], src="TWIN", nom="REGISTERED")
    for inv in inv_real:
        r = R("rcp" + inv["investor_id"])
        iid = inv["investor_id"]
        addp(iid, "MF-LS-EQUITY", "HDFC Mutual Fund", f"FOLIO-{iid}-1", True, r.uniform(2e6, 2e7), r.uniform(1.5e6, 1.5e7), "2021-04-01", nom=r.choice(["REGISTERED", "REGISTERED", "MISSING"]))
        if r.random() < 0.7: addp(iid, "FD-BANK-1Y", "HDFC Bank", f"FD-{iid}-1", True, r.uniform(1e6, 1e7), r.uniform(1e6, 1e7), "2026-03-15", mat=D(2027, r.randint(1, 4), r.randint(1, 28)).isoformat(), rate=7.1)
        if r.random() < 0.6: addp(iid, "INS-TERM", "HDFC Life", f"POL-{iid}-T", True, 0, 0, "2020-06-01", sa=r.choice([2e7, 3e7, 5e7, 1e8]), prem=r.uniform(25000, 90000), nom=r.choice(["REGISTERED", "REGISTERED", "UNKNOWN"]))
        if r.random() < 0.5: addp(iid, "INS-HEALTH", "Niva Bupa", f"POL-{iid}-H", True, 0, 0, "2022-01-01", sa=r.choice([1e6, 2.5e6, 5e6]), prem=r.uniform(15000, 60000))
        if r.random() < 0.4: addp(iid, "NPS-TIER1", "NPS Trust", f"PRAN-{iid}", True, r.uniform(5e5, 3e6), r.uniform(4e5, 2e6), "2018-04-01")
        if r.random() < 0.3: addp(iid, "BOND-PSU-AAA", "NSE Debt", f"BOND-{iid}", True, r.uniform(1e6, 5e6), r.uniform(1e6, 5e6), "2024-02-01", mat="2030-02-01", rate=7.6)
    for rt in retail:
        r = R("cp" + rt["id"])
        iid = rt["id"]
        for s in [x for x in sips if x["investor_id"] == iid]:
            paid = sum(float(i["amount_inr"]) for i in insts if i["sip_id"] == s["sip_id"] and i["status"] == "PAID")
            nom = "MISSING" if iid == "RET0062" else "REGISTERED"
            addp(iid, s["product_id"], "Securea Distribution" if not s["held_away"] else "Other AMC", f"FOLIO-{s['sip_id']}", s["held_away"], paid * 1.07, paid, s["start_date"], nom=nom,
                 status="ACTIVE" if s["status"] == "ACTIVE" else "CLOSED")
        if iid in ("RET0058", "RET0059"):
            addp(iid, "FD-BANK-1Y", "HDFC Bank", f"FD-{iid}-1", True, 400000 + 100000 * (int(iid[-1]) % 3), 380000, "2025-12-10", mat="2026-12-10" if iid == "RET0058" else "2026-12-18", rate=7.0)
        elif r.random() < 0.3:
            addp(iid, "FD-BANK-1Y", "SBI", f"FD-{iid}-1", True, r.uniform(1e5, 8e5), r.uniform(1e5, 8e5), "2026-01-10", mat=D(2027, r.randint(1, 9), r.randint(1, 28)).isoformat(), rate=6.9)
        ann = rt["salary"] * 12
        if iid == "RET0061": addp(iid, "INS-TERM", "LIC", "POL-RET0061-T", True, 0, 0, "2022-04-01", sa=15000000, prem=14000, nom="REGISTERED")
        elif r.random() < 0.45: addp(iid, "INS-TERM", "HDFC Life", f"POL-{iid}-T", True, 0, 0, "2023-04-01", sa=round(ann * r.uniform(10, 16), -5), prem=r.uniform(8000, 30000), nom=r.choice(["REGISTERED"] * 9 + ["UNKNOWN"]))
        if r.random() < 0.5: addp(iid, "INS-HEALTH", "Star Health", f"POL-{iid}-H", True, 0, 0, "2023-06-01", sa=r.choice([5e5, 1e6, 2.5e6]), prem=r.uniform(8000, 25000))
        if r.random() < 0.25: addp(iid, "NPS-TIER1", "NPS Trust", f"PRAN-{iid}", True, r.uniform(5e4, 5e5), r.uniform(4e4, 4e5), "2022-04-01")
        if r.random() < 0.3: addp(iid, r.choice(["MF-LS-EQUITY", "ETF-NIFTY", "BOND-PSU-AAA"]), "Other", f"HA-{iid}", True, r.uniform(1e5, 1.5e6), r.uniform(1e5, 1.5e6), "2024-05-01")
        if iid == "RET0062": addp(iid, "MF-LS-EQUITY", "Other AMC", "HA-RET0062-NOM", True, 600000, 500000, "2023-05-01", nom="MISSING")

    # ---------------- life events ----------------
    life = [
        dict(investor_id="RET0060", event_type="CHILD", event_date="2026-10-20", confidence=0.82, evidence=json.dumps({"signals": ["nominee added: child", "school fee query"]}), source="INTERACTION", status="DETECTED", confirmed_by=None),
        dict(investor_id="RET0100", event_type="JOB_CHANGE", event_date="2025-12-01", confidence=0.74, evidence=json.dumps({"signals": ["salary payer changed", "salary up 25%"]}), source="CASHFLOW", status="DETECTED", confirmed_by=None),
        dict(investor_id="RET0101", event_type="PROPERTY", event_date="2026-09-05", confidence=0.9, evidence=json.dumps({"signals": ["large debit 18L", "EMI begins"]}), source="CASHFLOW", status="CONFIRMED", confirmed_by="U003"),
        dict(investor_id="INV004", event_type="EDUCATION", event_date="2026-06-15", confidence=0.6, evidence=json.dumps({"signals": ["tuition payment"]}), source="CRM", status="DETECTED", confirmed_by=None),
    ]

    # ---------------- contact policy ----------------
    cpol = []
    allinv = [i["investor_id"] for i in inv_real] + [r["id"] for r in retail]
    prof_off = {"INV019", "RET0070", "RET0071", "RET0072", "RET0073", "RET0074"}
    mkt_off = {"INV020", "RET0075", "RET0076", "RET0077", "RET0078", "RET0079", "RET0080", "RET0081", "RET0082"}
    for iid in allinv:
        h = hnum("cp" + iid, 10)
        cpol.append(dict(investor_id=iid, consent_marketing=iid not in mkt_off, consent_profiling=iid not in prof_off,
                         channels=arr(["RM", "EMAIL"] if h < 6 else ["RM", "EMAIL", "WHATSAPP"] if h < 9 else ["RM"]), quiet_hours="21:00-09:00",
                         max_offers_per_month=2 if h < 8 else 1, do_not_contact_until=None, updated_by="U010"))

    # ---------------- offers ----------------
    camps = [("CMP-2025-12-SIPSTEP", D(2025, 12, 5), "MF-SIP-FLEXI", "SIP_STEP_UP"), ("CMP-2026-03-LUMPSUM", D(2026, 3, 10), "MF-LS-EQUITY", "PRODUCT_PROPOSAL"),
             ("CMP-2026-06-PMS", D(2026, 6, 12), "PMS-LARGECAP", "PRODUCT_PROPOSAL"), ("CMP-2026-09-REINVEST", D(2026, 9, 15), "FD-BANK-1Y", "REINVESTMENT")]
    opt_m = {c["investor_id"]: c["consent_marketing"] for c in cpol}
    offers, outs = [], []
    n = 0
    for cid, cday, pid, act in camps:
        for rt in retail:
            iid = rt["id"]
            if not opt_m[iid] or hnum(cid + iid, 100) >= 55: continue
            if iid in (RAVI, MEERA) and cid != "CMP-2025-12-SIPSTEP": continue
            n += 1
            oid = f"OFH{n:06d}"
            hold_out = hnum("holdout" + cid + iid, 10) == 0
            r = R("of" + oid)
            seg = rt["seg"]
            p_t = {"PERSUADABLE": 0.45, "SURE": 0.30, "LOST": 0.03, "DOG": 0.02}[seg]
            p_c = {"PERSUADABLE": 0.08, "SURE": 0.28, "LOST": 0.03, "DOG": 0.10}[seg]
            ch = ["RM", "EMAIL", "WHATSAPP", "CALL"][hnum("ch" + oid, 4)]
            created = cday + dt.timedelta(days=hnum("d" + oid, 5))
            if hold_out:
                conv = r.random() < p_c
                status = "ACCEPTED" if conv else "EXPIRED"
                outs.append(dict(offer_id=oid, status=status, at=ts(created + dt.timedelta(days=30), 10), reason="holdout: organic conversion" if conv else "holdout: no conversion", actor="system"))
            else:
                x = r.random()
                status = "ACCEPTED" if x < p_t else ("DECLINED" if x < p_t + (1 - p_t) * 0.4 else "IGNORED")
                outs.append(dict(offer_id=oid, status="SENT", at=ts(created, 10), reason=None, actor=rt["rm"]))
                outs.append(dict(offer_id=oid, status=status, at=ts(created + dt.timedelta(days=r.randint(2, 9)), 14), reason=None, actor=iid))
            offers.append(dict(offer_id=oid, investor_id=iid, product_id=pid, action_type=act, nba_id=None, decision_id=None, campaign_id=cid, channel=ch, holdout=hold_out,
                               status=status, created_by=rt["rm"], created_at=ts(created, 9), updated_at=ts(created + dt.timedelta(days=3), 9)))

    # ---------------- expected answer key ----------------
    exp = [
        (f"SIP-{RAVI}-1", "SIP_NEXT_INSTALMENT", "HIGH", "11 of 11 instalments paid on time; salary 2 days before debit"),
        (f"SIP-{RAVI}-1", "SIP_BOUNCE_NEXT", "LOW", "clean history and salary lands 2 days before debit"),
        (f"SIP-{RAVI}-1", "SIP_STOP_90D", "LOW", "perfect record, positive review"),
        (f"SIP-{RAVI}-1", "SIP_STEP_UP", "HIGH", "recent Rs 80,000 bonus and Rs 1,000 SIP is tiny against Rs 42,000 salary"),
        (f"SIP-{MEERA}-1", "SIP_BOUNCE_NEXT", "HIGH", "salary moved from the 1st to the 7th but debit day is 5; recent bounce and two late recoveries; recommended debit day 8"),
        (f"SIP-{MEERA}-1", "SIP_NEXT_INSTALMENT", "LOW", "next debit on 5th precedes salary on 7th"),
        (f"SIP-{MEERA}-1", "SIP_STOP_90D", "MEDIUM", "recent bounce plus negative sentiment"),
        (MEERA, "ATTRITION_90D", "MEDIUM", "4 months of underperformance and a negative note"),
        (MEERA, "RELATIONSHIP_HEALTH", "DOWN", "sentiment and performance deteriorating (expected_band is the trend label)"),
        ("RET0057", "TRANSFER_OUT_90D", "HIGH", "statement request followed by transfer request, negative sentiment"),
        ("RET0057", "ATTRITION_90D", "HIGH", "transfer request pending, 3 months of underperformance"),
        ("RET0054", "ATTRITION_90D", "HIGH", "redeemed 95% on 2026-10-20 after underperformance and negative notes"),
        ("RET0055", "ATTRITION_90D", "HIGH", "redeemed 90% on 2026-10-28 after underperformance and negative notes"),
        ("RET0056", "ATTRITION_90D", "HIGH", "redeemed 97% on 2026-11-18 after underperformance and negative notes"),
        ("RET0060", "PRODUCT_PROPOSAL_NOTE", "HIGH", "new child: protection and education goal proposal expected (signal LIFE_EVENT)"),
        ("RET0063", "SIP_STEP_UP", "HIGH", "bonus-driven top-up already accepted: SIP stepped to 7,500 after Sep 2026 bonus"),
        ("RET0064", "SIP_STEP_UP", "HIGH", "bonus-driven top-up already accepted: SIP stepped to 7,500 after Sep 2026 bonus"),
    ]
    for i in range(48, 54):
        exp.append((f"SIP-RET{i:04d}-1", "SIP_STOP_90D", "HIGH", "two consecutive bounces then stopped on 2026-11-20"))
    for i in range(3, 13):
        exp.append((f"SIP-RET{i:04d}-1", "SIP_BOUNCE_NEXT", "LOW", "healthy SIP, at least 11 clean months"))
    exp = [e for e in exp if e[1] != "PRODUCT_PROPOSAL_NOTE"]
    exp.append(("RET0060", "LIFE_EVENT_SIGNAL", "HIGH", "new child detected on 2026-10-20 (signals layer, not a model target)"))
    exp.append(("RET0058", "MATURITY_SIGNAL", "HIGH", "FD matures 2026-12-10, 11 days after as-of (signals layer)"))
    exp.append(("RET0059", "MATURITY_SIGNAL", "HIGH", "FD matures 2026-12-18, 19 days after as-of (signals layer)"))
    exp.append(("RET0061", "PROTECTION_GAP_SIGNAL", "HIGH", "term cover Rs 1.5 crore is 6.25x annual income of Rs 24 lakh, below 10x (signals layer)"))
    exp.append(("RET0062", "NOMINATION_GAP_SIGNAL", "HIGH", "nominee missing on in-house MF folio (signals layer)"))

    retail_out = [dict(investor_id=r["id"], name=r["name"], rm_user_id=r["rm"], aum_inr=r["aum"], classification=r["cls"], risk_category=r["risk"]) for r in retail]
    wr("synthetic_investors.csv", ["investor_id", "name", "rm_user_id", "aum_inr", "classification", "risk_category"], retail_out)
    wr("synthetic_transactions.csv", ["investor_id", "trade_date", "txn_type", "net_amount"], txns)
    wr("synthetic_nav.csv", ["investor_id", "as_of_date", "nav"], navs)
    wr("client_products.csv", ["investor_id", "product_id", "provider", "folio_or_policy_no", "held_away", "units", "value_inr", "cost_inr", "start_date", "maturity_date", "sum_assured_inr", "premium_inr", "rate_pct", "nominee_status", "status", "source_type", "source_ref", "as_of"], cp)
    wr("sip_registry.csv", ["sip_id", "investor_id", "product_id", "scheme_name", "amount_inr", "frequency", "debit_day", "start_date", "end_date", "mandate_status", "mandate_expiry", "step_up_pct", "status", "stopped_on", "held_away", "source_type", "source_ref"], sips)
    wr("sip_instalments.csv", ["sip_id", "due_date", "paid_date", "amount_inr", "status", "bounce_reason"], insts)
    wr("cashflow_events.csv", ["investor_id", "event_date", "kind", "amount_inr", "counterparty", "source_type", "source_ref"], cash)
    wr("life_events.csv", ["investor_id", "event_type", "event_date", "confidence", "evidence", "source", "status", "confirmed_by"], life)
    wr("interactions.csv", ["investor_id", "ts", "channel", "direction", "kind", "rm_user_id", "summary", "sentiment", "topics", "resolved", "source", "source_ref"], ix)
    wr("offers.csv", ["offer_id", "investor_id", "product_id", "action_type", "nba_id", "decision_id", "campaign_id", "channel", "holdout", "status", "created_by", "created_at", "updated_at"], offers)
    wr("offer_outcomes.csv", ["offer_id", "status", "at", "reason", "actor"], outs)
    wr("contact_policy.csv", ["investor_id", "consent_marketing", "consent_profiling", "channels", "quiet_hours", "max_offers_per_month", "do_not_contact_until", "updated_by"], cpol)
    wr("expected_predictions.csv", ["subject", "target", "expected_band", "reason"], [dict(subject=a, target=b, expected_band=c, reason=d) for a, b, c, d in exp])
    with open(os.path.join(OUT, "STORIES.md"), "w", encoding="utf-8", newline="\n") as f:
        f.write(STORIES)
    print("generated:", {k: len(v) for k, v in dict(investors=retail, sips=sips, instalments=insts, cashflow=cash, interactions=ix, client_products=cp, offers=offers, outcomes=outs, policy=cpol, txns=txns, nav=navs).items()})


STORIES = """# Planted stories (stable ids)

As-of date 2026-11-29. Retail investors RET0001..RET0330 are synthetic (flagged source SYNTHETIC; investor_master.source_id = SYNTHETIC_RET).
PENDING instalments for 2026-12 are the only rows dated after the as-of date.

| Story | Investor | SIP id | What is planted |
|---|---|---|---|
| Ravi | RET0001 (Ravi Kumar) | SIP-RET0001-1 | SIP Rs 1,000 (MF-SIP-INDEX), debit day 5, 11/11 instalments PAID on time (Jan-Nov 2026), salary day 3 (2 days before debit), Rs 80,000 bonus on 2026-10-30 |
| Meera | RET0002 (Meera Nair) | SIP-RET0002-1 | Salary day moved 1st to 7th from Aug 2026 (debit day 5); Aug/Sep paid late on the 7th (near-bounce), Oct BOUNCED, Nov paid late; 4 months underperformance (Aug-Nov); negative call note 2026-11-12 |
| Healthy SIPs | RET0003..RET0047 | SIP-RETnnnn-1 | 45 SIPs with all instalments PAID, at least 11 clean months |
| Bounce-twice-then-stop | RET0048..RET0053 | SIP-RETnnnn-1 | Sep and Oct 2026 BOUNCED, Nov SKIPPED, STOPPED on 2026-11-20; salary on 8-10 after debit day 3-5 |
| Redeemers | RET0054, RET0055, RET0056 | | 90-97% redemption on 2026-10-20 / 10-28 / 11-18 after 3 months underperformance, negative notes, statement + transfer requests |
| Transfer-out request | RET0057 | | STATEMENT_REQUEST 2026-11-24 and TRANSFER_REQUEST 2026-11-26, negative sentiment, 3 months underperformance, no outflow yet |
| FD maturities | RET0058, RET0059 | | FD-BANK-1Y maturing 2026-12-10 and 2026-12-18 |
| New child | RET0060 | | life_events CHILD 2026-10-20 |
| Term cover gap | RET0061 | | INS-TERM sum assured Rs 1.5 crore vs annual income Rs 24 lakh (6.25x, below 10x) |
| Missing nominee | RET0062 | | MF folio and held-away MF with nominee_status MISSING |
| Bonus-driven top-ups | RET0063, RET0064 | SIP-RET0063-1, SIP-RET0064-1 | Bonus 2026-09-28, lump-sum CAPITAL_INFLOW 2026-10-02, SIP raised from 5,000 to 7,500 from Oct 2026 |
| Job change / property | RET0100 / RET0101 | | JOB_CHANGE (payer change) and PROPERTY (Rs 18 lakh debit) life events |

Background: RISKY (18%) SIPs bounce often and many stop after two consecutive bounces; DISENGAGED (6%) SKIP then stop;
BGREDEEM (12%) redeem after three months of underperformance and negative notes; 10% deterministic holdout per campaign
(holdout=true, never contacted; outcome rows hold organic conversion). Offer segments: PERSUADABLE 45% vs 8%, SURE 30% vs 28%, LOST 3% vs 3%, DOG 2% vs 10%.
Real investors INV001..INV022 get PMS products from holdings, held-away products, CRM-derived interactions and contact policy.
Opt-outs: profiling RET0070-RET0074 and INV019; marketing RET0075-RET0082 and INV020.
Extra files: synthetic_nav.csv (month-end NAV per retail investor, loaded into holdings_pms so v_nav sees them), synthetic_transactions.csv, expected_predictions.csv.
"""


def verify():
    errs = []
    cat = load_catalog()

    def rows(n):
        with open(os.path.join(OUT, n), newline="", encoding="utf-8") as f:
            return list(csv.DictReader(f))
    try:
        cp, sips, ins, cash, ix, offers, outs, pol, tx, nav, invs, life, exp = [rows(n) for n in (
            "client_products.csv", "sip_registry.csv", "sip_instalments.csv", "cashflow_events.csv", "interactions.csv", "offers.csv", "offer_outcomes.csv", "contact_policy.csv",
            "synthetic_transactions.csv", "synthetic_nav.csv", "synthetic_investors.csv", "life_events.csv", "expected_predictions.csv")]
    except FileNotFoundError as e:
        print("missing file", e); return 1
    for r in cp + sips + offers:
        if r.get("product_id") and r["product_id"] not in cat: errs.append("unknown product " + r["product_id"])
    if len({s["sip_id"] for s in sips}) != len(sips): errs.append("duplicate sip_id")
    if len({(i["sip_id"], i["due_date"]) for i in ins}) != len(ins): errs.append("duplicate instalment key")
    if len({(c["investor_id"], c["product_id"], c["folio_or_policy_no"], c["as_of"]) for c in cp}) != len(cp): errs.append("duplicate client_products key")
    if len({o["offer_id"] for o in offers}) != len(offers): errs.append("duplicate offer_id")
    if len({p["investor_id"] for p in pol}) != len(pol): errs.append("duplicate contact_policy")
    sipids = {s["sip_id"] for s in sips}
    for i in ins:
        if i["sip_id"] not in sipids: errs.append("instalment FK " + i["sip_id"]); break
    oids = {o["offer_id"] for o in offers}
    for o in outs:
        if o["offer_id"] not in oids: errs.append("outcome FK"); break
    lim = ASOF.isoformat()
    for name, lst, col, pending_ok in (("instalments", ins, "due_date", True), ("cashflow", cash, "event_date", False), ("interactions", ix, "ts", False), ("transactions", tx, "trade_date", False), ("nav", nav, "as_of_date", False), ("client_products as_of", cp, "as_of", False)):
        for r in lst:
            if r[col][:10] > lim and not (pending_ok and r.get("status") == "PENDING"):
                errs.append(f"{name}: date after as-of {r[col]}"); break
    if len(sips) < 300: errs.append(f"only {len(sips)} sips")
    stopped = [s for s in sips if s["status"] == "STOPPED"]
    if len(stopped) < 30: errs.append(f"only {len(stopped)} stopped sips")
    if len([t for t in tx if t["txn_type"] != "CAPITAL_INFLOW" and float(t["net_amount"]) < -1e5]) < 30: errs.append("too few large outflows")
    if len([i for i in ins if i["status"] == "BOUNCED"]) < 30: errs.append("too few bounces")
    if len([o for o in offers if o["holdout"] == "True"]) < 20: errs.append("too few holdout offers")
    byinst = {}
    for i in ins: byinst.setdefault(i["sip_id"], []).append(i)
    ravi = [i for i in byinst.get("SIP-RET0001-1", []) if i["status"] == "PAID"]
    if len(ravi) != 11 or any(i["paid_date"] != i["due_date"] for i in ravi): errs.append("Ravi story missing")
    me = {i["due_date"]: i for i in byinst.get("SIP-RET0002-1", [])}
    if me.get("2026-10-05", {}).get("status") != "BOUNCED": errs.append("Meera bounce missing")
    if not any(c["investor_id"] == "RET0002" and c["event_date"] == "2026-11-07" and c["kind"] == "SALARY" for c in cash): errs.append("Meera salary day 7 missing")
    for k in range(48, 54):
        sid = f"SIP-RET{k:04d}-1"
        b = [i for i in byinst.get(sid, []) if i["status"] == "BOUNCED"]
        s = next((x for x in sips if x["sip_id"] == sid), None)
        if len(b) < 2 or not s or s["status"] != "STOPPED": errs.append("stopper story " + sid)
    healthy = sum(1 for k in range(3, 48) if sum(1 for i in byinst.get(f"SIP-RET{k:04d}-1", []) if i["status"] == "PAID") >= 11 and not any(i["status"] == "BOUNCED" for i in byinst[f"SIP-RET{k:04d}-1"]))
    if healthy < 40: errs.append(f"healthy sips {healthy}")
    for k in (54, 55, 56):
        if not any(t["investor_id"] == f"RET{k:04d}" and float(t["net_amount"]) < 0 and t["txn_type"] in ("CAPITAL_OUTFLOW", "REDEMPTION") for t in tx): errs.append(f"redeemer RET{k:04d}")
    if not any(x["investor_id"] == "RET0057" and x["kind"] == "TRANSFER_REQUEST" for x in ix): errs.append("transfer request story")
    if not any(x["investor_id"] == "RET0057" and x["kind"] == "STATEMENT_REQUEST" for x in ix): errs.append("statement request story")
    fd = [c for c in cp if c["investor_id"] in ("RET0058", "RET0059") and c["product_id"] == "FD-BANK-1Y" and "2026-12-01" <= c["maturity_date"] <= "2026-12-29"]
    if len(fd) != 2: errs.append("FD maturity story")
    if not any(l["event_type"] == "CHILD" and l["investor_id"] == "RET0060" for l in life): errs.append("child story")
    t = [c for c in cp if c["investor_id"] == "RET0061" and c["product_id"] == "INS-TERM"]
    if not t or float(t[0]["sum_assured_inr"]) >= 10 * 2400000: errs.append("term gap story")
    if not any(c["investor_id"] == "RET0062" and c["nominee_status"] == "MISSING" for c in cp): errs.append("missing nominee story")
    for iid in ("RET0063", "RET0064"):
        if not any(c["investor_id"] == iid and c["kind"] == "BONUS" for c in cash): errs.append("bonus top-up " + iid)
    if len(invs) != N_RET: errs.append("retail count")
    if not any(p["consent_profiling"] == "False" for p in pol): errs.append("no profiling opt-out")
    if not any(p["consent_marketing"] == "False" for p in pol): errs.append("no marketing opt-out")
    for e in exp:
        if not e["target"]: errs.append("expected row without target")
    if errs:
        print("VERIFY FAILED"); [print(" -", e) for e in errs]; return 1
    print(f"VERIFY OK: sips={len(sips)} stopped={len(stopped)} healthy={healthy} instalments={len(ins)} interactions={len(ix)} offers={len(offers)}")
    return 0


if __name__ == "__main__":
    if "--verify" in sys.argv:
        sys.exit(verify())
    build()
