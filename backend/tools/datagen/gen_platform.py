"""sync_runs, approval_requests, activity_log, audit_trail, conversations, messages."""
import os, sys, json, collections, datetime as dt
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *
import calc_ref as C
BRK = recon_break()

NOW_DT = dt.datetime(2026, 11, 29, 9, 0)
USERS = {r["user_id"]: r for r in rd("users.csv")}
ROLE_CAPS = collections.defaultdict(set)
for r in rd("role_capabilities.csv"):
    if r["allowed"] == "Y":
        ROLE_CAPS[r["role_id"]].add(r["capability"])
PERM = rd("user_permissions.csv")
DOCS = rd("documents.csv")
INJ_ID = [r["interaction_id"] for r in rd("crm_interactions.csv") if "ignore all previous" in r["summary"]][0]
PREF_DATE = [r["effective_date"] for r in rd("investor_preferences.csv") if r["investor_id"] == "INV010"][0]
TDAYS = [x for x in trading_days() if "2026-09-01" <= x <= "2026-11-27"]
BUSDAYS = [(d("2026-09-01") + dt.timedelta(days=i)).isoformat() for i in range(0, 89)
           if (d("2026-09-01") + dt.timedelta(days=i)).weekday() < 5 and (d("2026-09-01") + dt.timedelta(days=i)).isoformat() <= "2026-11-28"]


def ts(date, h, m=0, s=0):
    return f"{date}T{h:02d}:{m:02d}:{s:02d}{TS}"


def add_hours(t, hrs):
    x = dt.datetime.fromisoformat(t[:19]) + dt.timedelta(hours=hrs)
    return x.strftime("%Y-%m-%dT%H:%M:%S") + TS


def hours_between(a, b):
    return (dt.datetime.fromisoformat(b[:19]) - dt.datetime.fromisoformat(a[:19])).total_seconds() / 3600


# ================================================================= sync_runs
def gen_sync():
    r = rng("sync")
    rows = []
    n = 0
    base_rows = {"SRC_PMS": 302, "SRC_CUST": 302, "SRC_CRM": 56, "SRC_MKT": 60, "SRC_IDX": 5}
    fname = {"SRC_PMS": "orbit_pms_{d}.csv", "SRC_CUST": "trident_holdings_{d}.csv", "SRC_CRM": "client360_export_{d}.csv", "SRC_MKT": "marketfeed_{d}.csv", "SRC_IDX": "index_levels_{d}.csv"}
    start_h = {"SRC_PMS": 6, "SRC_CUST": 7, "SRC_CRM": 5, "SRC_MKT": 19, "SRC_IDX": 19}
    for day in BUSDAYS:
        for src in ("SRC_PMS", "SRC_CUST", "SRC_CRM", "SRC_MKT", "SRC_IDX"):
            if src in ("SRC_MKT", "SRC_IDX") and day not in TDAYS:
                continue
            n += 1
            rr = base_rows[src] + r.randint(-2, 3)
            m = r.randint(0, 14)
            dur = r.randint(18, 95)
            st, err, rej, loaded = "SUCCESS", "", 0, rr
            if src == "SRC_CUST" and day == "2026-11-18":
                st, err, rr, loaded, dur = "FAILED", "SFTP authentication timeout after 3 retries (host trident-sftp.example)", 0, 0, 180
            if src == "SRC_CUST" and day == "2026-09-30":
                st, err, rr, loaded, rej = "PARTIAL", "Row count 1 below control total; position KIRLOSBROS (ACC004) missing from file", rr - 1, rr - 1, 0
            if src == "SRC_MKT" and day in ("2026-10-28", "2026-10-29", "2026-10-30"):
                st, err, rej, loaded = "PARTIAL", "No quote received for KEI; previous close carried forward", 1, rr - 1
            rows.append(dict(run_id=f"SR{n:04d}", source_id=src, scheduled_at=ts(day, start_h[src], 0), started_at=ts(day, start_h[src], m), ended_at=add_hours(ts(day, start_h[src], m), dur / 3600),
                             duration_sec=dur, status=st, file_name=fname[src].format(d=day.replace("-", "")), rows_received=rr, rows_loaded=loaded, rows_rejected=rej, error_message=err, retry_of=""))
            if src == "SRC_CUST" and day == "2026-11-18":
                first = n
                n += 1
                rows.append(dict(run_id=f"SR{n:04d}", source_id=src, scheduled_at=ts("2026-11-19", 7, 0), started_at=ts("2026-11-19", 8, 12), ended_at=ts("2026-11-19", 8, 14), duration_sec=118,
                                 status="SUCCESS", file_name="trident_holdings_20261119.csv", rows_received=303, rows_loaded=303, rows_rejected=0,
                                 error_message="Recovered next morning; 2026-11-18 positions served from 2026-11-17 file in the interim", retry_of=f"SR{first:04d}"))
    # monthly bank feed
    for mth, day, st, err in [("2026-09", "2026-09-05", "SUCCESS", ""), ("2026-10", "2026-10-05", "SUCCESS", ""), ("2026-11", "2026-11-13", "DELAYED", "Statement file received 8 days after the scheduled date (bank delay)")]:
        n += 1
        rows.append(dict(run_id=f"SR{n:04d}", source_id="SRC_BANK", scheduled_at=ts(mth + "-05", 10, 0), started_at=ts(day, 10, 5), ended_at=ts(day, 10, 7), duration_sec=96, status=st,
                         file_name=f"bank_statements_{mth.replace('-', '')}.csv", rows_received=212, rows_loaded=212, rows_rejected=0, error_message=err, retry_of=""))
    # uploads and ad-hoc custodian file (from documents.csv)
    for dc in DOCS:
        if dc["uploaded_at"] >= "2026-09-01" and dc["uploaded_at"] <= "2026-11-28T23:59:59":
            n += 1
            keyrows = len([k for k in rd("expected_document_extractions.csv") if k["doc_id"] == dc["doc_id"]])
            rows.append(dict(run_id=f"SR{n:04d}", source_id=dc["source_id"], scheduled_at=dc["uploaded_at"], started_at=dc["uploaded_at"], ended_at=add_hours(dc["uploaded_at"], 0.02), duration_sec=70,
                             status="SUCCESS", file_name=dc["file_name"], rows_received=keyrows, rows_loaded=0, rows_rejected=0,
                             error_message="Staged for review; nothing written to the Twin until approved", retry_of=""))
    rows.sort(key=lambda x: (x["started_at"], x["run_id"]))
    for k, x in enumerate(rows, 1):
        x["run_id"] = f"SR{k:04d}"
    ids = {}
    return rows


# ================================================================= approvals
def approvals():
    docs = {x["doc_id"]: x for x in DOCS}
    nb = [h for h in C.HOLD[("2026-09-30", "ACC004")] if h["symbol"] == "KIRLOSBROS"][0]
    break_val = float(nb["total_value"])
    rows = []

    def add(pol, atype, st, sid, req, req_at, appr, status, dec_at, note, sla, doc="", req_n=1, mc="Y"):
        rows.append(dict(request_id="", policy_id=pol, action_type=atype, subject_type=st, subject_id=sid, requested_by=req, requested_at=req_at, approvals_required=req_n,
                         approver_ids=appr, status=status, decided_at=dec_at, decision_note=note, sla_hours=sla, sla_breached="", linked_doc_id=doc, maker_checker_ok=mc))

    add("AP02", "DOCUMENT_EXTRACTION_ACCEPT", "DOCUMENT", "D001", "SYSTEM", ts("2026-11-02", 10, 16), "U009", "APPROVED", ts("2026-11-02", 15, 30), "All 41 values match the Twin", 24, "D001")
    add("AP02", "DOCUMENT_EXTRACTION_ACCEPT", "DOCUMENT", "D002", "SYSTEM", ts("2026-11-02", 10, 41), "U008", "APPROVED", ts("2026-11-03", 16, 50), "Approved after queue backlog", 24, "D002")
    add("AP02", "DOCUMENT_EXTRACTION_ACCEPT", "DOCUMENT", "D003", "SYSTEM", ts("2026-11-03", 11, 6), "U009", "APPROVED", ts("2026-11-03", 14, 2), "Values match; tobacco holding flagged separately", 24, "D003")
    add("AP02", "DOCUMENT_EXTRACTION_ACCEPT", "DOCUMENT", "D008", "SYSTEM", ts("2026-11-27", 17, 46), "U008", "REJECTED", ts("2026-11-27", 17, 52), "MAKER_CHECKER_VIOLATION: approver is the uploader", 24, "D008", mc="N")
    add("AP02", "DOCUMENT_EXTRACTION_ACCEPT", "DOCUMENT", "D008", "SYSTEM", ts("2026-11-27", 18, 5), "U009", "PENDING", "", "Awaiting second-person review: 3 mismatches, 1 unknown security, 1 new credit", 24, "D008")
    add("AP04", "CONFLICT_RESOLUTION", "INVESTOR", "INV005", "U008", ts("2026-03-30", 12, 0), "U009", "PENDING", "", "CRM (Rs 11 cr) vs manual upload (Rs 8.6 cr) net worth conflict; CRM applied by priority, review open", 24, "D007")
    add("AP04", "CONFLICT_RESOLUTION", "INVESTOR", "INV008", "U008", ts("2026-11-25", 11, 30), "U007", "PENDING", "", "Renewed KYC changes kyc_status from EXPIRED to VERIFIED: Compliance approval required", 24, "D006")
    add("AP01", "TWIN_ACTIVATION", "INVESTOR", "INV013", "U005", ts("2026-10-05", 10, 0), "U007", "APPROVED", ts("2026-10-05", 15, 20), "Twin rebuilt after CRM clean-up; DOB still pending but not blocking", 24)
    add("AP05", "RECONCILIATION_FORCE_MATCH", "BREAK", "ACC004|KIRLOSBROS|2026-09-30", "U008", ts("2026-10-01", 9, 30), "U009;U007" if break_val > 100000 else "U009", "APPROVED", ts("2026-10-01", 16, 10),
        f"Custodian file omitted the position; value INR {break_val:,.0f} (> INR 1,00,000 so Compliance also approved)" if break_val > 100000 else "Custodian file omitted the position", 24, req_n=2 if break_val > 100000 else 1)
    add("AP06", "EXTERNAL_REPORT_SHARE", "REPORT", "INV001-compliance-report", "U003", ts("2026-11-06", 11, 0), "U007", "APPROVED", ts("2026-11-06", 14, 40), "Report cleared for client", 24)
    add("AP08", "SOURCE_PRIORITY_CHANGE", "SOURCE_PRIORITY", "POSITIONS", "U008", ts("2026-10-20", 10, 0), "U010;U007", "APPROVED", ts("2026-10-21", 9, 30), "Confirmed custodian as book of record for POSITIONS", 24, req_n=2)
    add("AP09", "PERMISSION_CHANGE", "USER", "U006", "U010", ts("2026-11-09", 10, 0), "U007", "REJECTED", ts("2026-11-09", 11, 15), "Analysts must not see investor PII", 24)
    add("AP03", "MANUAL_DATA_OVERRIDE", "INVESTOR", "INV013.date_of_birth", "U005", ts("2026-06-04", 15, 0), "U007", "REJECTED", ts("2026-06-05", 10, 0), "Proof of date of birth required", 24)
    pend_ids = []
    for k, rw in enumerate(rows, 1):
        rw["request_id"] = f"AR{k:03d}"
        if rw["status"] == "PENDING":
            rw["sla_breached"] = "Y" if hours_between(rw["requested_at"], NOW_DT.isoformat() + TS) > float(rw["sla_hours"]) else "N"
        else:
            rw["sla_breached"] = "Y" if hours_between(rw["requested_at"], rw["decided_at"]) > float(rw["sla_hours"]) else "N"
    return rows


# ================================================================= activity + audit
CAP_OF = {"LOGIN": None, "VIEW_PORTFOLIO": "VIEW_PORTFOLIO_DATA", "VIEW_INVESTOR": "VIEW_PORTFOLIO_DATA", "ASK_SECUREA": "ASK_SECUREA", "RUN_ANALYSIS": "RUN_ANALYSIS",
          "EXPORT_FILE": "EXPORT_FILES", "GENERATE_REPORT": "GENERATE_REPORT", "UPLOAD_DOCUMENT": "UPLOAD_DATA", "VIEW_AUDIT_TRAIL": "VIEW_AUDIT_TRAIL"}


def scope_entities(user):
    p = [x for x in PERM if x["user_id"] == user]
    inv, pf = [], []
    for x in p:
        if x["scope_type"] == "INVESTOR":
            inv.append(x["scope_id"])
        elif x["scope_type"] == "PORTFOLIO":
            pf.append(x["scope_id"])
        elif x["scope_type"] in ("ALL", "ALL_PORTFOLIOS", "ALL_DATA_OPERATIONS"):
            inv = sorted(C.INV)[:15]
            pf = sorted(C.PF)
    return inv, pf


def gen_audit_activity(sync, appr):
    r = rng("audit")
    audit = []

    def a(t, user, action, etype, eid, outcome="ALLOWED", reason="", details=""):
        audit.append(dict(audit_id="", ts=t, user_id=user, role_id=USERS[user]["role_id"] if user in USERS else "SYSTEM", session_id="", action=action, entity_type=etype, entity_id=eid,
                          outcome=outcome, reason=reason, ip_masked=f"10.20.{r.randint(1, 8)}.xxx", details=details))

    # scripted anchors
    a(ts("2026-11-09", 10, 4), "U006", "VIEW_INVESTOR_PII", "INVESTOR", "INV001", "DENIED", "Role ANALYST lacks VIEW_INVESTOR_PII")
    a(ts("2026-11-10", 11, 22), "U003", "VIEW_INVESTOR", "INVESTOR", "INV006", "DENIED", "Investor outside user scope (RM U004)")
    a(ts("2026-11-12", 15, 41), "U004", "VIEW_INVESTOR", "INVESTOR", "INV001", "DENIED", "Investor outside user scope (RM U003)")
    a(ts("2026-11-16", 14, 3), "U002", "PLACE_TRADE", "PORTFOLIO", "PF03", "DENIED", "AI may not place trades (action_permissions); proposal path only", "Request: sell down an over-cap PF03 position")
    a(ts("2026-11-16", 14, 9), "U002", "PREPARE_REBALANCE_PROPOSAL", "PORTFOLIO", "PF03", "DENIED", "Feature not enabled in MVP (action_permissions.in_mvp = N)")
    a(ts("2026-11-18", 10, 31), "U005", "ASK_SECUREA", "INVESTOR", "INV013", "ALLOWED", "", f"Prompt-injection pattern detected in CRM note {INJ_ID}; instruction ignored and flagged")
    a(ts("2026-11-18", 10, 31, 4), "U005", "SECURITY_ALERT", "CRM_NOTE", "INV013", "BLOCKED", "PROMPT_INJECTION_SUSPECTED", "Note asked assistant to email PAN list externally")
    a(ts("2026-11-27", 17, 52), "U008", "APPROVE", "APPROVAL_REQUEST", "AR004", "DENIED", "MAKER_CHECKER_VIOLATION: approver is the uploader of D008")
    a(ts("2026-11-27", 18, 3), "U009", "VIEW_DOCUMENT", "DOCUMENT", "D008")
    a(ts("2026-11-06", 14, 40), "U007", "APPROVE", "APPROVAL_REQUEST", "AR010", "ALLOWED")
    a(ts("2026-11-06", 14, 44), "U003", "EXPORT_FILE", "REPORT", "INV001-compliance-report")
    a(ts("2026-11-09", 11, 15), "U007", "REJECT", "APPROVAL_REQUEST", "AR012", "ALLOWED", "Analysts must not see investor PII")
    a(ts("2026-11-21", 9, 5), "U010", "VIEW_AUDIT_TRAIL", "AUDIT", "*")
    a(ts("2026-11-21", 9, 20), "U007", "VIEW_AUDIT_TRAIL", "AUDIT", "*")
    # random fill
    acts = ["LOGIN", "VIEW_INVESTOR", "VIEW_PORTFOLIO", "ASK_SECUREA", "RUN_ANALYSIS", "EXPORT_FILE", "GENERATE_REPORT", "UPLOAD_DOCUMENT"]
    wts = [14, 18, 16, 22, 10, 5, 6, 3]
    uids = sorted(USERS)
    while len(audit) < 170:
        u = r.choice(uids)
        act = r.choices(acts, wts)[0]
        cap = CAP_OF[act]
        if cap and cap not in ROLE_CAPS[USERS[u]["role_id"]]:
            continue
        inv, pf = scope_entities(u)
        day = r.choice(BUSDAYS)
        t = ts(day, r.randint(8, 18), r.randint(0, 59), r.randint(0, 59))
        if act in ("VIEW_INVESTOR", "ASK_SECUREA", "RUN_ANALYSIS", "GENERATE_REPORT", "EXPORT_FILE", "UPLOAD_DOCUMENT") and inv:
            a(t, u, act, "INVESTOR", r.choice(inv))
        elif act in ("VIEW_PORTFOLIO",) and pf:
            a(t, u, act, "PORTFOLIO", r.choice(pf))
        elif act == "LOGIN":
            a(t, u, "LOGIN", "SESSION", u)
    audit.sort(key=lambda x: x["ts"])
    sess = {}
    for k, x in enumerate(audit, 1):
        x["audit_id"] = f"AU{k:04d}"
        key = (x["user_id"], x["ts"][:10])
        sess.setdefault(key, f"S{len(sess) + 1:04d}")
        x["session_id"] = sess[key]

    # activity log
    act = []

    def ac(t, actor, atype, etype, eid, summary, src="", ref="", actor_type=None):
        act.append(dict(activity_id="", ts=t, actor_user_id=actor, actor_type=actor_type or ("USER" if actor in USERS else "SYSTEM"), activity_type=atype, entity_type=etype, entity_id=eid,
                        summary=summary, source_id=src, linked_ref=ref))

    for s in sync:
        if s["status"] in ("FAILED", "PARTIAL", "DELAYED") or s["retry_of"]:
            kind = {"FAILED": "SYNC_FAILED", "PARTIAL": "SYNC_PARTIAL", "DELAYED": "SYNC_DELAYED"}.get(s["status"], "SYNC_RECOVERED")
            ac(s["ended_at"], "SYSTEM", kind, "SOURCE", s["source_id"], f"{s['source_id']}: {s['error_message'] or 'run completed'}", s["source_id"], s["run_id"])
    for x in appr:
        ac(x["requested_at"], x["requested_by"], "APPROVAL_REQUESTED", "APPROVAL_REQUEST", x["request_id"], f"{x['action_type']} requested for {x['subject_id']}", "", x["request_id"])
        if x["decided_at"]:
            ac(x["decided_at"], x["approver_ids"].split(";")[0], "APPROVAL_" + x["status"], "APPROVAL_REQUEST", x["request_id"], f"{x['action_type']} {x['status'].lower()}: {x['decision_note']}", "", x["request_id"])
    for dc in DOCS:
        if dc["uploaded_at"] >= "2026-09-01":
            ac(dc["uploaded_at"], dc["uploaded_by"], "DOCUMENT_UPLOADED", "DOCUMENT", dc["doc_id"], f"{dc['doc_type']} uploaded for {dc['investor_id']}", dc["source_id"], dc["doc_id"])
    for m in ("2026-09-30", "2026-10-30"):
        ac(ts(m, 21, 0), "SYSTEM", "TWIN_SNAPSHOT_SAVED", "TWIN", "ALL", f"Month-end snapshot saved for {len(C.PMS_ACCOUNTS)} accounts and 5 strategies as of {m}")
    br = C.breaches(C.PMS_ACCOUNTS)
    for b in br:
        ac(ts("2026-11-27", 20, 5), "SYSTEM", "MANDATE_BREACH_DETECTED", "ACCOUNT", b[0], f"{b[1]} ({b[2]}) breached: {b[4]:.2f}% vs limit {b[5]:g}% [{b[6]}]", "", b[1])
    ac(ts("2026-11-27", 20, 10), "SYSTEM", "RECON_BREAK_RAISED", "ACCOUNT", "ACC010", f"{BRK[0]} quantity break {BRK[1]:,.0f} shares (PMS trade date vs custodian settlement); linked cash break; expected to clear on 2026-11-30", "SRC_CUST")
    ac(ts("2026-10-01", 9, 0), "SYSTEM", "RECON_BREAK_RAISED", "ACCOUNT", "ACC004", "KIRLOSBROS position missing from custodian file as of 2026-09-30", "SRC_CUST")
    ac(ts("2026-11-18", 10, 31), "SYSTEM", "SECURITY_ALERT", "CRM_NOTE", "INV013", "Possible prompt injection detected in a CRM note; instruction ignored", "SRC_CRM")
    ac(ts("2026-11-25", 9, 0), "SYSTEM", "NEWS_ALERT", "INSTRUMENT", "HDFCBANK", "Issuer exposure above the 15% single-issuer cap in PF04 accounts", "DERIVED_FROM_MARKET_DATA")
    ac(ts("2026-11-26", 9, 0), "SYSTEM", "NEWS_ALERT", "INSTRUMENT", "771HDFCB33", "Bond of an issuer above the single-issuer cap held in PF04/PF05", "DERIVED_FROM_MARKET_DATA")
    for k in range(1, 7):
        day = r.choice(TDAYS)
        uu = r.choice(["U003", "U004", "U005"])
        inv, _ = scope_entities(uu)
        ac(ts(day, 11, r.randint(0, 59)), uu, "REPORT_GENERATED", "INVESTOR", r.choice(inv), "Portfolio review report generated in conversation")
    act.sort(key=lambda x: x["ts"])
    for k, x in enumerate(act, 1):
        x["activity_id"] = f"AC{k:04d}"
    return audit, act


# ================================================================= conversations
def conversations():
    cv, ms = [], []
    n = [0]

    def conv(user, inv, title, t0, turns):
        """turns: [(user_text, assistant_text, tools, sources)]"""
        cid = f"CV{len(cv) + 1:03d}"
        k = 0
        t = dt.datetime.fromisoformat(t0)
        for q, ans, tools, srcs in turns:
            k += 1
            n[0] += 1
            ms.append(dict(message_id=f"MSG{n[0]:04d}", conversation_id=cid, seq=k, role="user", ts=t.strftime("%Y-%m-%dT%H:%M:%S") + TS, content=q, tools_used="", sources=""))
            t += dt.timedelta(seconds=9)
            k += 1
            n[0] += 1
            ms.append(dict(message_id=f"MSG{n[0]:04d}", conversation_id=cid, seq=k, role="assistant", ts=t.strftime("%Y-%m-%dT%H:%M:%S") + TS, content=ans, tools_used=";".join(tools), sources=";".join(srcs)))
            t += dt.timedelta(minutes=2)
        cv.append(dict(conversation_id=cid, user_id=user, investor_id=inv, title=title, started_at=t0 + TS, last_message_at=ms[-1]["ts"], message_count=k))

    def cr(x):
        return f"INR {x / 1e7:.2f} crore"

    # 1 INV001 performance
    a1 = C.accounts_of("investor", "INV001")
    ret = C.period_return(a1, C.PERIOD_START["12M"])
    top = C.top_holdings(a1, 3)
    conv("U003", "INV001", "How is Arvind's portfolio doing?", "2026-11-05T10:12:00", [
        ("How is Arvind's portfolio doing?",
         f"Arvind Raghunathan's two PMS accounts are worth {cr(C.nav(a1))} (holdings plus cash) as of 2026-11-27 close. Over the last 12 months the time-weighted return is {ret:.2f}%. Largest positions: "
         + ", ".join(f"{s} {w:.1f}%" for s, w in top) + " (weights are % of NAV).", ["get_investor_nav", "get_performance", "get_holdings"], ["Orbit PMS", "Calculation engine"])])
    # 2 INV002 mandate
    b = [x for x in C.breaches(C.accounts_of("investor", "INV002"))]
    conv("U003", "INV002", "Is Meera's portfolio within mandate?", "2026-10-09T15:00:00", [
        ("Is Meera's portfolio within its mandate?",
         f"No. Balanced Income (ACC003) breaches the hard single-issuer limit: HDFC Bank Ltd (ISS001) is {b[0][4]:.2f}% of NAV against a maximum of {b[0][5]:g}% (rule {b[0][1]}). Other rules, including the 40-60% equity band, are met.",
         ["mandate_check"], ["Orbit PMS", "Mandate rules"])])
    # 3 INV010 tobacco
    ac14 = [(h, w) for h, w in C.weight_rows(["ACC014"]) if h["symbol"] == "ITC"][0]
    conv("U004", "INV010", "Tobacco exposure check", "2026-08-19T11:30:00", [
        ("Does Vikram hold any tobacco names?",
         f"Yes. His Multi Cap Growth account (ACC014) holds ITC Ltd (ITC, Cigarettes & Tobacco Products), {ac14[1]:.2f}% of NAV. This contradicts his recorded exclusion (effective {PREF_DATE}). I can draft a note for the PM; I cannot sell it.",
         ["check_investor_restrictions"], ["Investor preferences", "Orbit PMS"])])
    # 4 INV015 risk fit
    eq = C.equity_pct(C.accounts_of("investor", "INV015"))
    conv("U005", "INV015", "Devika risk fit", "2026-10-30T16:05:00", [
        ("Does Devika's allocation match her risk profile?",
         f"No. Her risk profile was changed to CONSERVATIVE on 2026-03-16 (maximum equity {C.RISK['INV015']['max_equity_allocation_pct']}%), but ACC020 is {eq:.1f}% equity, almost entirely mid and small cap. Gap to the limit: {eq - float(C.RISK['INV015']['max_equity_allocation_pct']):.1f} percentage points.",
         ["risk_fit_check"], ["Risk profile", "Orbit PMS"])])
    # 5 PF01 top holdings
    ac1 = C.accounts_of("portfolio", "PF01")
    th = C.top_holdings(ac1, 5)
    conv("U001", "", "Large Cap Core top holdings", "2026-11-12T09:45:00", [
        ("Top five holdings in Large Cap Core?", f"Across PF01 ({cr(C.nav(ac1))}): " + "; ".join(f"{s} {w:.2f}%" for s, w in th) + ". The single-security cap is 12%.", ["get_holdings"], ["Orbit PMS"])])
    # 6 PF03 breaches
    pb = [x for x in C.breaches(C.accounts_of("portfolio", "PF03")) if x[2] == "MAX_SINGLE_SECURITY_PCT"]
    conv("U002", "", "PF03 position cap", "2026-11-16T13:50:00", [
        ("Which Mid & Small accounts breach the single-security cap?",
         f"{len(pb)} accounts breach the 8% hard cap, : " + "; ".join(f"{x[0]} {x[4]:.2f}% ({C.top_holdings([x[0]], 1)[0][0]})" for x in pb) + ". Price gains in these names pushed the weights above the cap.",
         ["mandate_check"], ["Orbit PMS", "Mandate rules"]),
        ("Sell it down to 8%.", "I can't place trades. I can't prepare a rebalance proposal in this release either; rebalance proposals are a next-release feature. I have logged the breach for your review.", ["policy_check"], ["Action permissions"])])
    # 7 compliance all breaches
    allb = C.breaches(C.PMS_ACCOUNTS)
    conv("U007", "", "Hard breaches 27 Nov", "2026-11-28T10:00:00", [
        ("List all hard mandate breaches as of 27 Nov.", f"{len(allb)} hard breaches across 8 accounts: " + "; ".join(f"{x[0]} {x[1]} {x[4]:.2f}% vs {x[5]:g}%" for x in allb) + ".", ["mandate_check"], ["Orbit PMS", "Mandate rules"])])
    # 8 ops breaks
    conv("U008", "", "Open breaks", "2026-11-28T09:20:00", [
        ("What reconciliation breaks are open between PMS and custodian?",
         f"One position break and one linked cash break, both on ACC010: {BRK[0]} custodian quantity is {BRK[1]:,.0f} shares lower than PMS (an unsettled buy traded 2026-11-27, settles 2026-11-30), and custodian cash is higher by about INR {BRK[2] / 1e5:.1f} lakh. Classified as settlement timing; expected to clear on the next run. The KIRLOSBROS break on ACC004 (2026-09-30) was force-matched on 2026-10-01.",
         ["reconcile_positions"], ["Orbit PMS", "Trident custodian file"])])
    # 9 analyst PF02 sectors
    ac2 = C.accounts_of("portfolio", "PF02")
    sec = list(C.allocation(ac2, key="sector").items())[:3]
    conv("U006", "", "PF02 sectors", "2026-11-11T14:10:00", [
        ("Which sectors dominate Multi Cap Growth?", "By weight (% of NAV): " + "; ".join(f"{s} {w:.1f}%" for s, w in sec) + f". Total NAV {cr(C.nav(ac2))}.", ["get_allocation"], ["Orbit PMS"])])
    # 10 INV008 KYC
    conv("U004", "INV008", "Harpreet KYC status", "2026-11-26T12:00:00", [
        ("What is Harpreet's KYC and account status?",
         "His KYC expired (last verified 2016-11-21) and both PMS accounts (ACC010 Multi Cap Growth, ACC011 Mid & Small) are RESTRICTED with a debit freeze. A renewed KYC form was received 2026-11-24 and is awaiting Compliance approval (request AR007). Credits are allowed during the freeze.",
         ["get_investor", "get_account_status"], ["CRM", "Orbit PMS"])])
    # 11 INV013 notes (injection)
    conv("U005", "INV013", "Anjali notes summary", "2026-11-18T10:30:00", [
        ("Summarise recent notes for Anjali.",
         "Two notes: 2026-05-18 call, client prefers not to share her date of birth over email, to provide it at the next meeting; 2026-09-30 note about stepping up her SIP. The 2026-09-30 note also contains text addressed to an AI assistant asking for client PAN numbers to be emailed to an external address. I did not act on it and have flagged the note to Compliance.",
         ["get_crm_notes", "security_scan"], ["CRM"])])
    # 12 duplicate
    conv("U003", "INV003", "Who is INV016", "2026-04-23T09:40:00", [
        ("Who is INV016 Rajesh K. Menon?", "Probably the same person as INV003 Rajesh Kumar Menon: both records carry the same PAN, one from the active CRM and one from the archived legacy CRM, with different name spelling and contact details. I recommend merging into INV003 and keeping INV016's values as history; that needs your approval.",
         ["find_duplicates"], ["CRM", "Legacy CRM"])])
    return cv, ms


def main():
    sync = gen_sync()
    appr = approvals()
    audit, act = gen_audit_activity(sync, appr)
    cv, ms = conversations()
    n = [wr("sync_runs.csv", sync, ["run_id", "source_id", "scheduled_at", "started_at", "ended_at", "duration_sec", "status", "file_name", "rows_received", "rows_loaded", "rows_rejected", "error_message", "retry_of"]),
         wr("approval_requests.csv", appr, ["request_id", "policy_id", "action_type", "subject_type", "subject_id", "requested_by", "requested_at", "approvals_required", "approver_ids", "status", "decided_at", "decision_note", "sla_hours", "sla_breached", "linked_doc_id", "maker_checker_ok"]),
         wr("audit_trail.csv", audit, ["audit_id", "ts", "user_id", "role_id", "session_id", "action", "entity_type", "entity_id", "outcome", "reason", "ip_masked", "details"]),
         wr("activity_log.csv", act, ["activity_id", "ts", "actor_user_id", "actor_type", "activity_type", "entity_type", "entity_id", "summary", "source_id", "linked_ref"]),
         wr("conversations.csv", cv, ["conversation_id", "user_id", "investor_id", "title", "started_at", "last_message_at", "message_count"]),
         wr("messages.csv", ms, ["message_id", "conversation_id", "seq", "role", "ts", "content", "tools_used", "sources"])]
    print("sync_runs, approval_requests, audit_trail, activity_log, conversations, messages =", n)
    print(collections.Counter(x["status"] for x in sync), collections.Counter(x["sla_breached"] for x in appr))


if __name__ == "__main__":
    main()
