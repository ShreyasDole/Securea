"""Shared helpers for the SECUREA data generators (stdlib only)."""
import csv, os, random, datetime as dt, collections

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
DATA = os.path.join(ROOT, "data")
PRISTINE = os.path.abspath(os.path.join(ROOT, "..", "data_raw", "securea_mvp_ingestion_data", "securea_mvp_data"))
LAST = "2026-11-27"          # last trading day in the dataset
NOW = "2026-11-29T09:00:00+05:30"
TS = "+05:30"


def rd(name, base=None):
    with open(os.path.join(base or DATA, name), encoding="utf8", newline="") as f:
        return list(csv.DictReader(f))


def wr(name, rows, cols=None):
    cols = cols or list(rows[0].keys())
    with open(os.path.join(DATA, name), "w", encoding="utf8", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(cols)
        for r in rows:
            w.writerow(["" if r.get(c) is None else r.get(c) for c in cols])
    return len(rows)


def rng(tag):
    return random.Random("securea-" + tag)


def d(s):
    return dt.date.fromisoformat(s)


def month_ends():
    return sorted({r["as_of_date"] for r in rd("holdings_pms.csv")})


def quarter_ends():
    return [m for m in month_ends() if m[5:7] in ("03", "06", "09", "12")]


def load_prices():
    """{symbol: {date: price}} for CLOSE/NAV/CLEAN_PRICE rows."""
    px = collections.defaultdict(dict)
    for r in rd("market_prices.csv"):
        px[r["symbol"]][r["price_date"]] = float(r["price"])
    return px


def trading_days():
    return [r["date"] for r in rd("ref_trading_calendar.csv") if r["is_trading_day"] == "Y"]
