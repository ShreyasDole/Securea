"""One-off provenance script: extracts the investor-layer *trading pattern* from the original fictional ledger
(path given as argv[1], default backend/data/transactions.csv, read BEFORE the real-data rebuild)
into template/txn_template.csv. build.py then re-prices that pattern at real closes.

Template columns: seq, account_id, portfolio_id, investor_id, trade_date, txn_type, old_symbol, old_qty, old_gross, held_before, narration
  - CAPITAL_INFLOW / CAPITAL_OUTFLOW rows carry old_gross = amount (kept as is)
  - BUY / SELL rows carry old_qty, old_gross (rupee notional, preserved by build.py) and held_before
    (the account's quantity of that symbol before the trade in the old ledger, so a SELL becomes a fraction of the holding)
"""
import csv, io, os, subprocess, sys, collections

HERE = os.path.dirname(os.path.abspath(__file__))
src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "..", "..", "data", "transactions.csv")
rows = list(csv.DictReader(open(src, encoding="utf8", newline="")))
held = collections.defaultdict(float)
out = []
for r in rows:
    t = r["txn_type"]
    key = (r["account_id"], r["symbol"])
    if t in ("CAPITAL_INFLOW", "CAPITAL_OUTFLOW", "BUY", "SELL"):
        q = float(r["quantity"]) if r["quantity"] else 0.0
        out.append(dict(seq=len(out) + 1, account_id=r["account_id"], portfolio_id=r["portfolio_id"], investor_id=r["investor_id"], trade_date=r["trade_date"],
                        txn_type=t, old_symbol=r["symbol"], old_qty=r["quantity"], old_gross=r["gross_amount"], held_before=round(held[key], 4), narration=r["narration"]))
    if t == "BUY":
        held[key] += float(r["quantity"])
    elif t == "SELL":
        held[key] -= float(r["quantity"])
    elif t in ("CA_SPLIT", "CA_BONUS"):
        held[key] += float(r["quantity"])
    elif t == "REDEMPTION":
        held[key] -= float(r["quantity"])
os.makedirs(os.path.join(HERE, "template"), exist_ok=True)
with open(os.path.join(HERE, "template", "txn_template.csv"), "w", encoding="utf8", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(out[0].keys()), lineterminator="\n")
    w.writeheader()
    w.writerows(out)
print(len(out), "template rows")
