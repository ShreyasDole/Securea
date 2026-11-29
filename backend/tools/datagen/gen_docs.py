"""Synthetic documents (deterministic PDFs + xlsx), documents.csv and the extraction answer key."""
import os, sys, zipfile, io, collections
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *
import calc_ref as C

DOCDIR = os.path.join(DATA, "documents")
os.makedirs(DOCDIR, exist_ok=True)
STMT_DATE = "2026-10-30"      # October month-end used for the statements
PERIOD = ("2026-10-01", "2026-10-31")


# ---------------------------------------------------------------- minimal deterministic PDF writer
def esc(s):
    s = s.encode("latin-1", "replace").decode("latin-1")
    return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def write_pdf(path, pages):
    """pages: list of list of (font, size, text). font in {'B','R','M'} -> Helvetica-Bold, Helvetica, Courier."""
    objs = []

    def add(b):
        objs.append(b)
        return len(objs)

    cat = add(b"")          # 1 catalog (filled later)
    pgs = add(b"")          # 2 pages
    fonts = {"B": add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>"),
             "R": add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
             "M": add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>")}
    kids = []
    for lines in pages:
        y = 800
        parts = []
        for font, size, text in lines:
            parts.append(f"BT /F{font} {size} Tf 40 {y} Td ({esc(text)}) Tj ET")
            y -= size + 4
        stream = "\n".join(parts).encode("latin-1")
        c = add(b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream")
        p = add(f"<< /Type /Page /Parent {pgs} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /FB {fonts['B']} 0 R /FR {fonts['R']} 0 R /FM {fonts['M']} 0 R >> >> /Contents {c} 0 R >>".encode())
        kids.append(p)
    objs[cat - 1] = f"<< /Type /Catalog /Pages {pgs} 0 R >>".encode()
    objs[pgs - 1] = f"<< /Type /Pages /Kids [{' '.join(f'{k} 0 R' for k in kids)}] /Count {len(kids)} >>".encode()
    out = io.BytesIO()
    out.write(b"%PDF-1.4\n")
    offs = []
    for i, o in enumerate(objs, 1):
        offs.append(out.tell())
        out.write(f"{i} 0 obj\n".encode() + o + b"\nendobj\n")
    xref = out.tell()
    out.write(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode())
    for o in offs:
        out.write(f"{o:010d} 00000 n \n".encode())
    out.write(f"trailer\n<< /Size {len(objs) + 1} /Root {cat} 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
    with open(path, "wb") as f:
        f.write(out.getvalue())


class Doc:
    """Accumulates lines and paginates."""
    def __init__(self):
        self.lines = []

    def h(self, t, size=14):
        self.lines.append(("B", size, t))

    def r(self, t, size=9):
        self.lines.append(("R", size, t))

    def m(self, t, size=8):
        self.lines.append(("M", size, t))

    def gap(self):
        self.lines.append(("R", 6, ""))

    def pages(self, per=62):
        pg, cur = [], []
        for ln in self.lines:
            cur.append(ln)
            if len(cur) >= per:
                pg.append(cur)
                cur = []
        if cur:
            pg.append(cur)
        return pg


def inr(x, nd=2):
    return f"{x:,.{nd}f}"


# ---------------------------------------------------------------- xlsx writer (minimal OOXML)
def col(n):
    return chr(ord("A") + n)


def write_xlsx(path, sheets):
    """sheets: {name: [[cell,...],...]} - numbers become numeric cells, strings inline strings. Deterministic."""
    def sheet_xml(rows):
        x = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>']
        for ri, row in enumerate(rows, 1):
            x.append(f'<row r="{ri}">')
            for ci, v in enumerate(row):
                ref = f"{col(ci)}{ri}"
                if isinstance(v, (int, float)):
                    x.append(f'<c r="{ref}"><v>{v}</v></c>')
                else:
                    t = str(v).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                    x.append(f'<c r="{ref}" t="inlineStr"><is><t>{t}</t></is></c>')
            x.append("</row>")
        x.append("</sheetData></worksheet>")
        return "".join(x)
    names = list(sheets)
    ct = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          "".join(f'<Override PartName="/xl/worksheets/sheet{i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' for i in range(len(names))) + "</Types>")
    rels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')
    wb = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
          'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
          "".join(f'<sheet name="{n}" sheetId="{i + 1}" r:id="rId{i + 1}"/>' for i, n in enumerate(names)) + "</sheets></workbook>")
    wbrels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
              "".join(f'<Relationship Id="rId{i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i + 1}.xml"/>' for i in range(len(names))) + "</Relationships>")
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        def put(n, s):
            zi = zipfile.ZipInfo(n, date_time=(2026, 11, 29, 9, 0, 0))
            zi.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(zi, s)
        put("[Content_Types].xml", ct)
        put("_rels/.rels", rels)
        put("xl/workbook.xml", wb)
        put("xl/_rels/workbook.xml.rels", wbrels)
        for i, n in enumerate(names):
            put(f"xl/worksheets/sheet{i + 1}.xml", sheet_xml(sheets[n]))


# ---------------------------------------------------------------- statement builders
KEY = []          # answer key rows
DOCS = []         # documents.csv rows


def holdings_of(acc, date=STMT_DATE):
    return sorted(C.HOLD[(date, acc)], key=lambda h: -float(h["total_value"]))


def build_cas(doc_id, fname, inv, accts, flaw=None, uploaded_by="U008", uploaded_at="2026-11-02T10:15:00+05:30", note=""):
    iv = C.INV[inv]
    d_ = Doc()
    d_.h("SECUREA Demo Registrar  |  Consolidated Account Statement", 13)
    d_.r("CAS-style layout. SYNTHETIC document generated for demonstration; not a real statement.", 8)
    d_.gap()
    d_.r(f"Investor: {iv['investor_name']}   Investor ID: {inv}   PAN: {iv['pan']}")
    d_.r(f"Email: {iv['email']}   Mobile: {iv['mobile']}")
    d_.r(f"Statement period: {PERIOD[0]} to {PERIOD[1]}   Valuation date: {STMT_DATE}")
    d_.gap()
    unknown_rows = []
    for acc in accts:
        a = C.ACC[acc]
        d_.h(f"Account {acc}  -  {a['account_name']}  ({a['portfolio_id']})", 10)
        d_.r(f"Custodian client code: {a['custodian_client_code']}   Demat: {a['demat_client_id']}   Status: {a['status']}")
        d_.m(f"{'ISIN':<13}{'Security':<30}{'Qty':>11}{'Avg cost':>11}{'Price':>10}{'Value (INR)':>16}")
        tot = 0.0
        for h in holdings_of(acc):
            qty, price, mv, ai = float(h["quantity"]), float(h["price"]), float(h["market_value"]), float(h["accrued_interest"] or 0)
            twin_qty, twin_price, twin_val = qty, price, float(h["total_value"])
            status_q = status_p = "MATCH"
            if flaw and (acc, h["symbol"]) in flaw.get("qty", {}):
                qty = qty + flaw["qty"][(acc, h["symbol"])]
                status_q = "MISMATCH"
            if flaw and (acc, h["symbol"]) in flaw.get("price", {}):
                price = round(price * flaw["price"][(acc, h["symbol"])], 4)
                status_p = "MISMATCH"
            val = round(qty * price / (100.0 if C.INS[h["isin"]]["instrument_type"] in ("GSEC", "CORPORATE_BOND") else 1.0), 2) if (status_q == "MISMATCH" or status_p == "MISMATCH") and C.INS[h["isin"]]["instrument_type"] not in ("GSEC", "CORPORATE_BOND") else mv
            if status_q == "MISMATCH" or status_p == "MISMATCH":
                val = round(qty * price, 2) if C.INS[h["isin"]]["instrument_type"] not in ("GSEC", "CORPORATE_BOND") else mv
            tot += val + ai
            d_.m(f"{h['isin']:<13}{C.INS[h['isin']]['instrument_name'][:29]:<30}{qty:>11,.1f}{float(h['avg_cost']):>11,.2f}{price:>10,.2f}{val + ai:>16,.2f}")
            KEY.append((doc_id, f"{acc}|{h['isin']}|quantity", f"{qty:.1f}", f"{twin_qty:.1f}", status_q))
            KEY.append((doc_id, f"{acc}|{h['isin']}|price", f"{price:.4f}", f"{twin_price:.4f}", status_p))
        if flaw and flaw.get("unknown") and acc == flaw["unknown"]["account"]:
            u = flaw["unknown"]
            d_.m(f"{u['isin']:<13}{u['name'][:29]:<30}{u['qty']:>11,.1f}{u['cost']:>11,.2f}{u['price']:>10,.2f}{u['qty'] * u['price']:>16,.2f}")
            tot += u["qty"] * u["price"]
            KEY.append((doc_id, f"{acc}|{u['isin']}|quantity", f"{u['qty']:.1f}", "", "UNKNOWN_ENTITY"))
        cash = C.CASH.get((STMT_DATE, acc), 0.0)
        d_.m(f"{'':<13}{'Cash balance (trade date)':<30}{'':>11}{'':>11}{'':>10}{cash:>16,.2f}")
        tot += cash
        d_.r(f"Closing value {acc}: INR {inr(tot)}")
        twin_tot = C.nav([acc], STMT_DATE)
        KEY.append((doc_id, f"{acc}|closing_value", f"{tot:.2f}", f"{twin_tot:.2f}", "MATCH" if abs(tot - twin_tot) < 1.0 else "MISMATCH"))
        # October transactions
        tx = [t for t in C.TX if t["account_id"] == acc and PERIOD[0] <= t["trade_date"] <= PERIOD[1]]
        d_.gap()
        d_.r("Transactions in period:", 9)
        if tx:
            for t in tx:
                d_.m(f"{t['trade_date']}  {t['txn_type']:<17}{(t['symbol'] or '-'):<11}{float(t['quantity'] or 0):>10,.1f}  net INR {float(t['net_amount']):>14,.2f}")
        else:
            d_.m("No transactions in this period.")
        if flaw and flaw.get("new_credit") and acc == flaw["new_credit"]["account"]:
            n_ = flaw["new_credit"]
            d_.m(f"{n_['date']}  DIVIDEND          {n_['symbol']:<11}{n_['qty']:>10,.1f}  net INR {n_['amount']:>14,.2f}")
            KEY.append((doc_id, f"{acc}|{n_['symbol']}|dividend|{n_['date']}", f"{n_['amount']:.2f}", "", "NEW"))
        d_.gap()
    d_.r("This statement is auto-generated. Please verify all entries.", 8)
    write_pdf(os.path.join(DOCDIR, fname), d_.pages())
    DOCS.append(dict(doc_id=doc_id, file_name=fname, doc_type="CAS_STATEMENT", investor_id=inv, account_id=";".join(accts), period_start=PERIOD[0], period_end=PERIOD[1],
                     uploaded_by=uploaded_by, uploaded_at=uploaded_at, source_id="SRC_UPLOAD", status="PENDING_REVIEW", notes=note))


def build_custodian(doc_id, fname, acc, date=LAST):
    a = C.ACC[acc]
    code = a["custodian_client_code"]
    d_ = Doc()
    d_.h("Trident Custodial Services Ltd  |  Holding Statement (custodian layout)", 12)
    d_.r("SYNTHETIC document generated for demonstration.", 8)
    d_.r(f"Client code: {code}   Account: {a['account_name']}   DP: {a['dp_id']}  Demat: {a['demat_client_id']}")
    dd = f"{date[8:]}-{date[5:7]}-{date[:4]}"
    d_.r(f"Valuation Date: {dd}")
    d_.gap()
    d_.m(f"{'ISIN Code':<14}{'Security Name':<34}{'Holding Qty':>12}{'Free Qty':>10}{'Pledged':>8}{'Closing Px':>12}{'Valuation (INR)':>17}")
    rows = [r for r in rd("custodian_holdings_raw.csv") if r["Client Code"] == code and r["Valuation Date"] == dd]
    pms = {h["isin"]: h for h in C.HOLD[(date, acc)]}
    for r in sorted(rows, key=lambda r: -float(r["Valuation Amount (INR)"])):
        d_.m(f"{r['ISIN Code']:<14}{r['Security Name'][:33]:<34}{float(r['Holding Qty']):>12,.1f}{float(r['Free Qty']):>10,.1f}{float(r['Pledged Qty']):>8,.0f}{float(r['Closing Price']):>12,.2f}{float(r['Valuation Amount (INR)']):>17,.2f}")
        h = pms.get(r["ISIN Code"])
        pq = float(h["quantity"]) if h else None
        cq = float(r["Holding Qty"])
        st = "MATCH" if h and abs(pq - cq) < 0.5 else ("MISMATCH" if h else "UNKNOWN_ENTITY")
        KEY.append((doc_id, f"{acc}|{r['ISIN Code']}|quantity", f"{cq:.1f}", f"{pq:.1f}" if h else "", st))
    cash = C.CASH_CUST.get((date, acc), 0.0)
    d_.m(f"{'':<14}{'Cash (settlement basis)':<34}{'':>12}{'':>10}{'':>8}{'':>12}{cash:>17,.2f}")
    KEY.append((doc_id, f"{acc}|cash_settlement", f"{cash:.2f}", f"{C.CASH.get((date, acc), 0.0):.2f}", "MISMATCH" if abs(cash - C.CASH.get((date, acc), 0.0)) > 1 else "MATCH"))
    write_pdf(os.path.join(DOCDIR, fname), d_.pages())
    DOCS.append(dict(doc_id=doc_id, file_name=fname, doc_type="CUSTODIAN_STATEMENT", investor_id=a["investor_id"], account_id=acc, period_start=date, period_end=date,
                     uploaded_by="U009", uploaded_at="2026-11-29T08:30:00+05:30", source_id="SRC_CUST", status="PENDING_REVIEW",
                     notes="Settlement-timing break expected for ARUNBANK (unsettled buy of 2026-11-27, T+1) and matching cash difference."))


def build_kyc(doc_id, fname, inv, verified, expired, new_mobile=None, uploaded_at="", uploaded_by="U004"):
    iv = C.INV[inv]
    d_ = Doc()
    d_.h("Know Your Customer (KYC) Form  |  SYNTHETIC", 13)
    d_.gap()
    d_.r(f"Name of applicant: {iv['investor_name']}")
    d_.r(f"PAN: {iv['pan']}")
    d_.r(f"Date of birth: {iv['date_of_birth_or_incorporation']}")
    d_.r(f"Address: {iv['address_city']}, {iv['address_state']} - {iv['address_pincode']}")
    d_.r(f"Email: {iv['email']}")
    d_.r(f"Mobile: {new_mobile or iv['mobile']}")
    d_.r(f"Residential status: {iv['residential_status']}   Tax status: {iv['tax_status']}")
    d_.gap()
    d_.r(f"KYC verification date: {verified}")
    exp = f"{int(verified[:4]) + 10}{verified[4:]}"
    d_.r(f"Re-KYC due date: {exp}")
    d_.r("Status on form: " + ("EXPIRED - re-verification required" if expired else "VERIFIED (re-KYC completed)"))
    d_.r("Signature: ______________________   Verified by: Intermediary KYC desk")
    write_pdf(os.path.join(DOCDIR, fname), d_.pages())
    twin_v, twin_mobile = iv["kyc_verified_date"], iv["mobile"]
    KEY.append((doc_id, f"{inv}|pan", iv["pan"], iv["pan"], "MATCH"))
    KEY.append((doc_id, f"{inv}|date_of_birth", iv["date_of_birth_or_incorporation"], iv["date_of_birth_or_incorporation"], "MATCH"))
    KEY.append((doc_id, f"{inv}|mobile", new_mobile or iv["mobile"], twin_mobile, "MISMATCH" if new_mobile else "MATCH"))
    KEY.append((doc_id, f"{inv}|kyc_verified_date", verified, twin_v, "MATCH" if verified == twin_v else "MISMATCH"))
    KEY.append((doc_id, f"{inv}|kyc_status", "VERIFIED" if not expired else "EXPIRED", iv["kyc_status"], "MISMATCH" if not expired else "MATCH"))
    KEY.append((doc_id, f"{inv}|rekyc_due_date", exp, "", "NEW"))
    DOCS.append(dict(doc_id=doc_id, file_name=fname, doc_type="KYC_FORM", investor_id=inv, account_id="", period_start=verified, period_end=exp, uploaded_by=uploaded_by,
                     uploaded_at=uploaded_at, source_id="SRC_UPLOAD", status="PENDING_REVIEW" if not expired else "ACCEPTED",
                     notes="Renewed KYC changes kyc_status: Compliance approval required (AP04)." if not expired else "Original KYC; expired."))


def build_profile_xlsx(doc_id, fname):
    up = [r for r in rd("investor_financial_profile.csv") if r["investor_id"] == "INV005" and r["source_id"] == "SRC_UPLOAD"][0]
    crm = [r for r in rd("investor_financial_profile.csv") if r["investor_id"] == "INV005" and r["source_id"] == "SRC_CRM" and r["as_of_date"] == "2026-03-31"][0]
    cols = ["investor_id", "as_of_date", "annual_income_inr", "total_assets_inr", "total_liabilities_inr", "net_worth_inr", "liquid_assets_inr", "real_estate_inr"]
    rows = [cols, [up["investor_id"], up["as_of_date"]] + [float(up[c]) for c in cols[2:]]]
    notes = [["Prepared by client", "Priya Deshpande"], ["Basis", "Client self-declared balance sheet as at 2026-03-31"], ["Remark", "Excludes jointly owned Pune property"]]
    write_xlsx(os.path.join(DOCDIR, fname), {"FinancialProfile": rows, "Notes": notes})
    for c in cols[2:]:
        a, b = up[c], crm[c]
        KEY.append((doc_id, f"INV005|{c}|2026-03-31", f"{float(a):.0f}", f"{float(b):.0f}", "MATCH" if abs(float(a) - float(b)) < 1 else "MISMATCH"))
    DOCS.append(dict(doc_id=doc_id, file_name=fname, doc_type="FINANCIAL_PROFILE_XLSX", investor_id="INV005", account_id="", period_start="2026-03-31", period_end="2026-03-31",
                     uploaded_by="U005", uploaded_at="2026-03-28T16:40:00+05:30", source_id="SRC_UPLOAD", status="CONFLICT",
                     notes="Differs from CRM by INR 2.4 crore on net worth; source priority: CRM wins (EX002)."))


def main():
    build_cas("D001", "CAS_INV001_Oct2026.pdf", "INV001", ["ACC001", "ACC002"], uploaded_by="U003", uploaded_at="2026-11-02T10:15:00+05:30")
    build_cas("D002", "CAS_INV005_Oct2026.pdf", "INV005", ["ACC006", "ACC007"], uploaded_by="U003", uploaded_at="2026-11-02T10:40:00+05:30")
    build_cas("D003", "CAS_INV010_Oct2026.pdf", "INV010", ["ACC013", "ACC014"], uploaded_by="U004", uploaded_at="2026-11-03T11:05:00+05:30",
              note="ACC014 holds a tobacco name that the investor excludes (EX012).")
    build_custodian("D004", "Custodian_Statement_ACC010_20261127.pdf", "ACC010")
    build_kyc("D005", "KYC_Form_INV008_2016.pdf", "INV008", C.INV["INV008"]["kyc_verified_date"], True, uploaded_at="2016-11-21T12:00:00+05:30", uploaded_by="U004")
    build_kyc("D006", "KYC_Form_INV008_Renewal_20261124.pdf", "INV008", "2026-11-24", False, new_mobile="+91 984410 22918", uploaded_at="2026-11-24T15:20:00+05:30", uploaded_by="U004")
    build_profile_xlsx("D007", "INV005_Financial_Profile_Upload_20260331.xlsx")
    # flawed statement: INV003 / ACC004 (PF02)
    hs = [h for h in holdings_of("ACC004")]
    s1, s2, s3 = hs[1]["symbol"], hs[3]["symbol"], hs[5]["symbol"]
    div_sym = hs[2]
    build_cas("D008", "CAS_INV003_Oct2026_v2.pdf", "INV003", ["ACC004"], uploaded_by="U008", uploaded_at="2026-11-27T17:45:00+05:30",
              flaw=dict(qty={("ACC004", s1): 120.0, ("ACC004", s2): -45.0}, price={("ACC004", s3): 1.021},
                        unknown=dict(account="ACC004", isin="INE9ZZ01011", name="Zenith Packaging Ltd Equity Shares", qty=350.0, cost=412.5, price=455.2),
                        new_credit=dict(account="ACC004", symbol=div_sym["symbol"], date="2026-10-21", qty=float(div_sym["quantity"]), amount=18450.0)),
              note=f"Deliberately flawed: 2 quantity differences ({s1}, {s2}), 1 price difference ({s3}), 1 unknown ISIN, 1 dividend credit not in the ledger.")
    DOCS.sort(key=lambda r: r["doc_id"])
    wr("documents.csv", DOCS, ["doc_id", "file_name", "doc_type", "investor_id", "account_id", "period_start", "period_end", "uploaded_by", "uploaded_at", "source_id", "status", "notes"])
    wr("expected_document_extractions.csv", [dict(doc_id=k[0], record_key=k[1], extracted_value=k[2], twin_value=k[3], expected_status=k[4]) for k in KEY],
       ["doc_id", "record_key", "extracted_value", "twin_value", "expected_status"])
    print("documents", len(DOCS), "answer-key rows", len(KEY), collections.Counter(k[4] for k in KEY))
    return s1, s2, s3


if __name__ == "__main__":
    main()
