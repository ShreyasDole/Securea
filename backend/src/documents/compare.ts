// Comparison: what a document says against what the Twin holds, line by line. Read-only: nothing here writes
// to the Twin. Line keys use the same format as expected_document_extractions.csv.
import { q } from "../db/client.js";
import { inr } from "../format.js";
import type { Matched } from "./match.js";
import { compareWallet } from "../wallet/compare.js";
import { isWalletDoc, toCoarse, type CompareLine, type CompareResult, type Extraction, type LineStatus } from "./types.js";

const QTY_TOL = 0.06; // statements print one decimal
const PRICE_TOL = 0.0051; // statements print two decimals, the Twin holds four
const MONEY_TOL = 1;
const INCOME = ["DIVIDEND", "INTEREST"];

const line = (key: string, label: string, field: string, extracted: string | number | null, twin: string | number | null, status: LineStatus, note?: string, symbol?: string): CompareLine => ({
  key,
  label,
  field,
  extracted,
  twin,
  ...(symbol ? { symbol } : {}),
  status,
  coarse: toCoarse(status),
  ...(note ? { note } : {}),
});

/** Moves a Saturday or Sunday to the following Monday. Exchange holidays beyond the calendar are not known. */
function skipWeekend(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

const fmtQty = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 1 });
const digits = (s: string) => s.replace(/\D/g, "");

async function holdingsDate(valuationDate: string): Promise<string | null> {
  const [r] = await q<{ d: string | null }>("SELECT MAX(as_of_date) AS d FROM holdings_pms WHERE as_of_date <= $1::date", [valuationDate]);
  return r?.d ?? null;
}

async function compareStatement(ex: Extraction, matched: Matched, out: Ctx) {
  const isCustodian = ex.docType === "CUSTODIAN_STATEMENT";
  if (!ex.valuationDate) {
    out.warnings.push("The document has no valuation date, so it cannot be compared with a Twin date.");
    return;
  }
  const asOf = await holdingsDate(ex.valuationDate);
  if (!asOf) {
    out.warnings.push(`The Twin has no holdings on or before ${ex.valuationDate}.`);
    return;
  }
  out.asOf = asOf;
  if (asOf !== ex.valuationDate) out.warnings.push(`The Twin has no holdings on ${ex.valuationDate}; the nearest earlier date, ${asOf}, was used.`);

  for (const sec of ex.accounts) {
    const acc = sec.accountId;
    if (!acc) {
      out.warnings.push("A section of the document could not be matched to an account and was not compared.");
      continue;
    }
    out.accounts.push(acc);
    const twin = new Map<string, { symbol: string; qty: number; price: number }>();
    for (const r of await q<any>("SELECT isin, symbol, quantity, price FROM holdings_pms WHERE account_id = $1 AND as_of_date = $2", [acc, asOf])) {
      const prev = twin.get(r.isin);
      twin.set(r.isin, { symbol: r.symbol, qty: (prev?.qty ?? 0) + Number(r.quantity), price: Number(r.price) });
    }
    const custQty = new Map<string, number>(
      (await q<any>("SELECT isin, quantity FROM v_custodian_holdings WHERE account_id = $1 AND as_of_date = $2", [acc, asOf])).map((r: any) => [r.isin, Number(r.quantity)]),
    );
    const seen = new Set<string>();

    for (const h of sec.holdings) {
      seen.add(h.isin);
      const t = twin.get(h.isin);
      const key = `${acc}|${h.isin}|quantity`;
      const label = `${h.name} (${h.isin})`;
      if (!t) {
        const [known] = await q<any>("SELECT symbol FROM instrument_master WHERE isin = $1", [h.isin]);
        out.lines.push(
          known
            ? line(key, label, "quantity", h.qty, null, "MISSING_IN_TWIN", `${known.symbol} is a known instrument, but the Twin holds none of it in ${acc} on ${asOf}.`, known.symbol)
            : line(key, label, "quantity", h.qty, null, "UNKNOWN_ISIN", `${h.isin} is not in the instrument master, so it cannot be valued or added.`),
        );
        continue;
      }
      const dq = h.qty - t.qty;
      if (Math.abs(dq) <= QTY_TOL) out.lines.push(line(key, label, "quantity", h.qty, t.qty, "MATCH", undefined, t.symbol));
      else {
        let note = `The document shows ${fmtQty(Math.abs(dq))} ${dq > 0 ? "more" : "fewer"} than the Twin (${fmtQty(t.qty)}).`;
        if (isCustodian) {
          const cq = custQty.get(h.isin);
          const [unsettled] = await q<any>(
            "SELECT txn_type, quantity, trade_date, settlement_date FROM transactions WHERE account_id = $1 AND symbol = $2 AND trade_date <= $3::date AND settlement_date > $3::date ORDER BY trade_date DESC LIMIT 1",
            [acc, t.symbol, ex.valuationDate],
          );
          if (cq != null && Math.abs(cq - h.qty) <= QTY_TOL) {
            // settlement happens on a trading day: a T+1 date that falls on a weekend moves to the next trading day
            let settles = unsettled ? String(unsettled.settlement_date).slice(0, 10) : "";
            if (settles) {
              const [td] = await q<any>("SELECT MIN(date) AS d FROM ref_trading_calendar WHERE is_trading_day = 'Y' AND date >= $1::date", [settles]);
              if (td?.d) settles = String(td.d).slice(0, 10);
              else settles = skipWeekend(settles); // the calendar ends at the data cut-off
            }
            note += ` It equals the custodian file. The Twin's PMS view is trade-date${unsettled ? `: an unsettled ${String(unsettled.txn_type).toLowerCase()} of ${fmtQty(Number(unsettled.quantity))} on ${String(unsettled.trade_date).slice(0, 10)} settles ${settles} (T+1, next trading day)` : ""}, so this is settlement timing.`;
          }
        }
        out.lines.push(line(key, label, "quantity", h.qty, t.qty, "QTY_DIFF", note, t.symbol));
      }
      if (!isCustodian && h.price != null) {
        const pk = `${acc}|${h.isin}|price`;
        out.lines.push(
          Math.abs(h.price - t.price) <= PRICE_TOL
            ? line(pk, label, "price", h.price, t.price, "MATCH", undefined, t.symbol)
            : line(pk, label, "price", h.price, t.price, "PRICE_DIFF", `The document prices it at ${h.price.toFixed(2)}; the Twin's close is ${t.price.toFixed(4)}.`, t.symbol),
        );
      }
    }
    for (const [isin, t] of twin) {
      if (seen.has(isin)) continue;
      out.lines.push(line(`${acc}|${isin}|quantity`, `${t.symbol} (${isin})`, "quantity", null, t.qty, "MISSING_IN_DOC", `The Twin holds ${fmtQty(t.qty)} but the document does not list it.`, t.symbol));
    }

    if (!isCustodian && sec.closingValue != null) {
      const [n] = await q<any>("SELECT nav FROM v_nav WHERE account_id = $1 AND as_of_date = $2", [acc, asOf]);
      if (n) {
        const same = Math.abs(sec.closingValue - Number(n.nav)) < MONEY_TOL;
        out.lines.push(
          line(`${acc}|closing_value`, "Closing value", "closing_value", sec.closingValue, Number(n.nav), same ? "MATCH" : "VALUE_DIFF", same ? undefined : `The document's closing value differs from the Twin by ${inr(Math.abs(sec.closingValue - Number(n.nav)))}.`),
        );
      }
    }

    if (isCustodian && sec.cash != null) {
      const [c] = await q<any>("SELECT balance_inr FROM cash_balances WHERE account_id = $1 AND as_of_date = $2 AND source_id = 'SRC_PMS'", [acc, asOf]);
      if (c) {
        const same = Math.abs(sec.cash - Number(c.balance_inr)) <= MONEY_TOL;
        out.lines.push(
          line(`${acc}|cash_settlement`, "Cash (settlement basis)", "cash_settlement", sec.cash, Number(c.balance_inr), same ? "MATCH" : "VALUE_DIFF", same ? undefined : "The custodian reports settled cash; the PMS cash is trade-date, so unsettled trades explain a gap."),
        );
      }
    }

    // income in the period: a credit the ledger does not have is new information, never silently added
    for (const t of sec.transactions.filter((x) => INCOME.includes(x.type))) {
      const rows = await q<any>("SELECT net_amount FROM transactions WHERE account_id = $1 AND txn_type = $2 AND trade_date = $3::date AND ($4 = '' OR symbol = $4)", [acc, t.type, t.date, t.symbol]);
      const found = rows.some((r: any) => Math.abs(Math.abs(Number(r.net_amount)) - Math.abs(t.netAmount)) <= MONEY_TOL);
      const k = `${acc}|${t.symbol}|${t.type.toLowerCase()}|${t.date}`;
      const label = `${t.type.charAt(0) + t.type.slice(1).toLowerCase()} ${t.symbol}`;
      out.lines.push(found ? line(k, label, t.type.toLowerCase(), t.netAmount, t.netAmount, "MATCH") : line(k, label, t.type.toLowerCase(), t.netAmount, null, "MISSING_IN_TWIN", `${inr(t.netAmount)} on ${t.date} is not in the transaction ledger.`, t.symbol || undefined));
    }
  }

  const unsettled = out.lines.filter((l) => l.note?.includes("settlement timing")).length;
  if (isCustodian && unsettled) out.notes.push("The quantity gap equals the custodian's own file; the Twin's PMS view is trade-date, so this is a settlement-timing difference that clears when the trade settles.");
}

const KYC_FIELDS: { field: string; col: string; label: string; norm?: (s: string) => string }[] = [
  { field: "pan", col: "pan", label: "PAN" },
  { field: "date_of_birth", col: "date_of_birth_or_incorporation", label: "Date of birth" },
  { field: "mobile", col: "mobile", label: "Mobile", norm: digits },
  { field: "kyc_verified_date", col: "kyc_verified_date", label: "KYC verified on" },
  { field: "kyc_status", col: "kyc_status", label: "KYC status" },
];

async function compareKyc(ex: Extraction, matched: Matched, out: Ctx) {
  const inv = matched.investor;
  if (!inv) return;
  const [row] = await q<any>("SELECT * FROM investor_master WHERE investor_id = $1", [inv.id]);
  if (!row) return;
  for (const f of KYC_FIELDS) {
    const doc = ex.fields[f.field];
    if (doc == null) continue;
    const tw = row[f.col] == null ? null : String(row[f.col]).slice(0, f.col.endsWith("date") || f.col.startsWith("date") ? 10 : undefined);
    const same = tw != null && (f.norm ? f.norm(String(doc)) === f.norm(tw) : String(doc) === tw);
    out.lines.push(line(`${inv.id}|${f.field}`, f.label, f.field, String(doc), tw, same ? "MATCH" : "FIELD_DIFF"));
  }
  if (ex.fields.rekyc_due_date) out.lines.push(line(`${inv.id}|rekyc_due_date`, "Re-KYC due", "rekyc_due_date", String(ex.fields.rekyc_due_date), null, "NEW", "The Twin has no re-KYC due date; this would be a new field."));
  const status = out.lines.find((l) => l.field === "kyc_status");
  if (status?.status === "FIELD_DIFF")
    out.notes.push(`Accepting this form changes kyc_status from ${status.twin} to ${status.extracted}. Policy AP04: Compliance must approve because the value changes KYC status, and nothing is written to the Twin until it is approved.`);
}

const PROFILE_LABEL: Record<string, string> = {
  annual_income_inr: "Annual income",
  total_assets_inr: "Total assets",
  total_liabilities_inr: "Total liabilities",
  net_worth_inr: "Net worth",
  liquid_assets_inr: "Liquid assets",
  real_estate_inr: "Real estate",
};

async function compareProfile(ex: Extraction, matched: Matched, out: Ctx) {
  const inv = matched.investor;
  const date = ex.valuationDate;
  if (!inv || !date) {
    out.warnings.push("The profile upload needs an investor ID and an as-of date to be compared.");
    return;
  }
  out.asOf = date;
  // the Twin's value is the one source priority picks: CRM first
  const [row] = await q<any>(
    `SELECT * FROM investor_financial_profile WHERE investor_id = $1 AND as_of_date = $2::date
     ORDER BY CASE source_id WHEN 'SRC_CRM' THEN 1 WHEN 'SRC_UPLOAD' THEN 2 ELSE 3 END LIMIT 1`,
    [inv.id, date],
  );
  if (!row) {
    out.warnings.push(`The Twin has no financial profile for ${inv.id} on ${date}.`);
    return;
  }
  for (const col of Object.keys(PROFILE_LABEL)) {
    const doc = ex.fields[col];
    if (doc == null) continue;
    const tw = row[col] == null ? null : Number(row[col]);
    const same = tw != null && Math.abs(Number(doc) - tw) < MONEY_TOL;
    out.lines.push(line(`${inv.id}|${col}|${date}`, PROFILE_LABEL[col], col, Number(doc), tw, same ? "MATCH" : "FIELD_DIFF", same || tw == null ? undefined : `Differs by ${inr(Math.abs(Number(doc) - tw))}.`));
  }
  const nw = out.lines.find((l) => l.field === "net_worth_inr" && l.status === "FIELD_DIFF");
  if (nw) {
    const [req] = await q<any>("SELECT request_id, status FROM approval_requests WHERE subject_type = 'INVESTOR' AND subject_id = $1 AND action_type = 'CONFLICT_RESOLUTION' ORDER BY requested_at DESC LIMIT 1", [inv.id]);
    out.notes.push(
      `Net worth and total assets both differ from the Twin by ${inr(Math.abs(Number(nw.extracted) - Number(nw.twin)))}. The Twin's value comes from the CRM, which has priority over an upload, so the CRM value stays${req ? ` and the conflict is open for review (${req.request_id}, ${String(req.status).toLowerCase()})` : ""}.`,
    );
  }
}

interface Ctx {
  lines: CompareLine[];
  notes: string[];
  warnings: string[];
  accounts: string[];
  asOf: string | null;
}

export async function compareExtraction(documentId: string, fileName: string, ex: Extraction, matched: Matched): Promise<CompareResult> {
  const out: Ctx = { lines: [], notes: [], warnings: [...ex.warnings, ...matched.warnings], accounts: [], asOf: null };
  if (ex.docType === "CAS_STATEMENT" || ex.docType === "CUSTODIAN_STATEMENT") await compareStatement(ex, matched, out);
  else if (ex.docType === "KYC_FORM") await compareKyc(ex, matched, out);
  else if (ex.docType === "FINANCIAL_PROFILE_XLSX") await compareProfile(ex, matched, out);
  else if (isWalletDoc(ex.docType)) {
    const w = await compareWallet(ex, matched);
    out.lines.push(...w.lines);
    out.warnings.push(...w.warnings);
    out.notes.push(...w.notes);
    out.asOf = w.asOf;
  }
  else out.warnings.push("This document type is not recognised, so nothing was compared.");

  if (ex.injection?.flagged) out.warnings.push(`The document contains ${ex.injection.count} passage(s) addressed to an AI assistant. They were ignored, not repeated, and should be referred to Compliance.`);
  if (out.lines.length) out.notes.push("This comparison writes nothing to the Twin. Applying any difference needs a proposal and approval.");

  const count = (f: (l: CompareLine) => boolean) => out.lines.filter(f).length;
  return {
    documentId,
    fileName,
    docType: ex.docType,
    investor: matched.investor,
    accounts: out.accounts.length ? out.accounts : matched.accountIds,
    asOf: out.asOf,
    summary: {
      lines: out.lines.length,
      match: count((l) => l.status === "MATCH"),
      mismatch: count((l) => l.coarse === "MISMATCH"),
      newItems: count((l) => l.coarse === "NEW"),
      unknownEntities: count((l) => l.status === "UNKNOWN_ISIN"),
      quantityDiffs: count((l) => l.status === "QTY_DIFF"),
      priceDiffs: count((l) => l.status === "PRICE_DIFF"),
      missingInTwin: count((l) => l.status === "MISSING_IN_TWIN"),
      missingInDoc: count((l) => l.status === "MISSING_IN_DOC"),
    },
    lines: out.lines,
    notes: out.notes,
    warnings: [...new Set(out.warnings)],
  };
}
