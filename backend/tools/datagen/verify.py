"""Integrity checks for the enriched dataset: FKs, dates, weight sums, unique ids, file presence."""
import os, sys, collections, datetime as dt
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *

ok = True


def check(cond, msg):
    global ok
    print(("PASS " if cond else "FAIL ") + msg)
    ok = ok and cond


ISIN = {r["isin"] for r in rd("instrument_master.csv")}
SYM = {r["symbol"] for r in rd("instrument_master.csv")}
INV = {r["investor_id"] for r in rd("investor_master.csv")}
ACC = {r["account_id"] for r in rd("account_master.csv")}
USR = {r["user_id"] for r in rd("users.csv")}
ISS = {r["issuer_id"] for r in rd("issuer_master.csv")}
POL = {r["policy_id"] for r in rd("approval_policies.csv")}
SRC = {r["source_id"] for r in rd("source_systems.csv")} | {"SYNTHETIC_NEWSFEED"}


def dates_ok(fn, cols, maxd="2026-12-31"):
    bad = []
    for r in rd(fn):
        for c in cols:
            v = r[c]
            if v:
                try:
                    dt.date.fromisoformat(v[:10])
                except ValueError:
                    bad.append((fn, c, v))
    check(not bad, f"{fn}: dates valid {bad[:3]}")


# --- FKs
fin = rd("issuer_financials.csv")
check(all(r["issuer_id"] in ISS for r in fin) and all(r["symbol"] in SYM for r in fin), "issuer_financials: issuer_id and symbol resolve")
check(len({(r["symbol"], r["period"]) for r in fin}) == len(fin), "issuer_financials: (symbol, period) unique")
fc = rd("fund_constituents.csv")
bad = [r for r in fc if not r["constituent_isin"].startswith("NA-") and r["constituent_isin"] not in ISIN]
check(not bad and all(r["fund_isin"] in ISIN for r in fc), "fund_constituents: fund and constituent ISINs resolve (NA-* pseudo ids allowed)")
s = collections.defaultdict(float)
for r in fc:
    s[(r["fund_symbol"], r["as_of_date"])] += float(r["weight_pct"])
off = {k: round(v, 3) for k, v in s.items() if abs(v - 100) > 0.0005}
FLEX = [r["symbol"] for r in rd("instrument_master.csv") if r["scheme_category"] == "Flexi Cap Fund"][0]
check(off == {(FLEX, "2026-06-30"): 97.8}, f"fund_constituents: all fund/date weights sum to 100 except the planted one {off}")
ne = rd("news_events.csv")
unk = [e["event_id"] for e in ne if e["isin"] and e["isin"] not in ISIN]
check(len(unk) == 1, f"news_events: exactly one unknown ISIN (planted) {unk}")
check(all(e["issuer_id"] in ISS or not e["issuer_id"] for e in ne), "news_events: issuer ids resolve")
check(len({e["event_id"] for e in ne}) == len(ne), "news_events: ids unique")
crm = rd("crm_interactions.csv")
check(all(r["investor_id"] in INV and r["rm_user_id"] in USR for r in crm), "crm_interactions: investor and RM resolve")
perm = {(r["user_id"], r["scope_id"]) for r in rd("user_permissions.csv") if r["scope_type"] == "INVESTOR"}
check(all((r["rm_user_id"], r["investor_id"]) in perm for r in crm), "crm_interactions: RM has permission over the investor")
docs = rd("documents.csv")
check(all(r["investor_id"] in INV and r["uploaded_by"] in USR for r in docs), "documents: investor and uploader resolve")
check(all(os.path.exists(os.path.join(DATA, "documents", r["file_name"])) for r in docs), "documents: files exist")
check(all(a in ACC for r in docs for a in r["account_id"].split(";") if a), "documents: account ids resolve")
key = rd("expected_document_extractions.csv")
check(all(r["doc_id"] in {d_["doc_id"] for d_ in docs} for r in key), "expected_document_extractions: doc ids resolve")
ap = rd("approval_requests.csv")
check(all(r["policy_id"] in POL for r in ap), "approval_requests: policies resolve")
roles = {r["user_id"]: r["role_id"] for r in rd("users.csv")}
pol = {r["policy_id"]: r for r in rd("approval_policies.csv")}
bad = []
for r in ap:
    p = pol[r["policy_id"]]
    if r["requested_by"] != "SYSTEM" and roles[r["requested_by"]] not in p["requester_roles"].split(";"):
        bad.append((r["request_id"], "requester"))
    for a in r["approver_ids"].split(";"):
        allowed = p["approver_roles"].split(";") + (["ROLE_COMPLIANCE"] if r["policy_id"] == "AP05" else [])  # AP05: Compliance also approves breaks > INR 1,00,000
        if roles[a] not in allowed:
            bad.append((r["request_id"], "approver", a))
check(not bad, f"approval_requests: requester and approver roles match policy {bad}")
al = rd("audit_trail.csv")
check(all(r["user_id"] in USR for r in al), "audit_trail: users resolve")
act = rd("activity_log.csv")
check(all(r["actor_user_id"] in USR or r["actor_user_id"] == "SYSTEM" for r in act), "activity_log: actors resolve")
sr = rd("sync_runs.csv")
check(all(r["source_id"] in SRC for r in sr), "sync_runs: sources resolve")
cv, ms = rd("conversations.csv"), rd("messages.csv")
check(all(c["user_id"] in USR and (c["investor_id"] in INV or not c["investor_id"]) for c in cv), "conversations: users and investors resolve")
check({m["conversation_id"] for m in ms} == {c["conversation_id"] for c in cv}, "messages: conversation ids resolve")
ev = rd("conversation_eval.csv")
check(all(e["user_id"] in USR for e in ev) and len({e["question_id"] for e in ev}) == len(ev), "conversation_eval: users resolve, ids unique")
check(all(r["isin"] in ISIN or not r["isin"] for r in rd("news_events.csv") if r["symbol"] != "ZENITHPKG"), "news_events: all other ISINs resolve")
rates = rd("market_rates.csv")
check(len(rates) == len(trading_days()), "market_rates: one row per trading day")
yc = rd("yield_curve_snapshots.csv")
check(len(yc) == 9 * 11 - 1, f"yield_curve_snapshots: 98 rows ({len(yc)})")
exc = rd("expected_exceptions.csv")
check(len({e["exception_id"] for e in exc}) == len(exc) and len(exc) >= 21 + 24, f"expected_exceptions: ids unique ({len(exc)} rows)")
# dates
for fn, cols in [("news_events.csv", ["event_date"]), ("crm_interactions.csv", ["interaction_date", "follow_up_due"]), ("documents.csv", ["period_start", "period_end", "uploaded_at"]),
                 ("approval_requests.csv", ["requested_at", "decided_at"]), ("audit_trail.csv", ["ts"]), ("activity_log.csv", ["ts"]), ("sync_runs.csv", ["started_at", "ended_at"]),
                 ("market_rates.csv", ["rate_date"]), ("issuer_financials.csv", ["period_end", "reported_date"])]:
    dates_ok(fn, cols)
# the dictionary covers every new column
dd = {(r["file"], r["column"]) for r in rd("00_data_dictionary.csv")}
man = {r["file"] for r in rd("00_manifest.csv")}
new = ["issuer_financials.csv", "fund_constituents.csv", "market_rates.csv", "yield_curve_snapshots.csv", "news_events.csv", "crm_interactions.csv", "documents.csv", "expected_document_extractions.csv",
       "approval_requests.csv", "activity_log.csv", "audit_trail.csv", "sync_runs.csv", "conversations.csv", "messages.csv", "conversation_eval.csv"]
check(all((f, c) in dd for f in new for c in rd(f)[0]), "data dictionary documents every new column")
check(all(f in man for f in new), "manifest lists every new file")
print("ALL CHECKS PASSED" if ok else "SOME CHECKS FAILED")
sys.exit(0 if ok else 1)
