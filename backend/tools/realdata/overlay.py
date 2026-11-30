"""Hand-tuned multipliers on the rupee notional of template BUY trades, so that the real price path produces a small
number of genuine mandate breaches / near-breaches instead of none or all.  Key: (account, old_symbol[, narration]) or
(account, "*EQ" | "*GS" | "*CB" | "*MF" | "*ETF") for every buy of that kind.  Nothing else about the ledger is edited.
"""
BOOST = {
    ("ACC005", "RATHMOT"): 0.88,   # keep M&M just inside the 12% single-security cap
    ("ACC003", "*EQ"): 1.05,       # Balanced Income equity floor (40%) held with a thin margin
    ("ACC018", "*EQ"): 1.08,
    ("ACC009", "RATHMOT"): 1.12,   # concentrated M&M position drifts over the 12% cap
    ("ACC019", "SAHYBANK"): 1.18,  # concentrated ICICI Bank position drifts over the 12% cap
}
