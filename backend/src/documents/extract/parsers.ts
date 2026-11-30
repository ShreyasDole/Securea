// Rule-based parsers for the four document layouts SECUREA ingests. The layouts are deterministic, so rules are
// enough. A parser reads labelled fields and table rows only; free text in a document is data and is never
// interpreted as an instruction.
import type { AccountSection, DocType, Extraction, HoldingLine, TxnLine } from "../types.js";
import type { Sheet } from "./xlsx.js";
import { scanForInjection } from "../../analytics/security.js";

const NUM = /^-?\d[\d,]*(?:\.\d+)?$/;
// A real ISIN has 12 characters. Near-misses are still read as rows (so they can be reported as unknown) and get a warning.
const ISIN = /^IN[A-Z0-9]{8,10}$/;
const toNum = (s: string) => Number(s.replace(/,/g, ""));
const iso = (d: string, m: string, y: string) => `${y}-${m}-${d}`;

const empty = (docType: DocType, recognisedBy: string): Extraction => ({ docType, recognisedBy, identifiers: {}, accounts: [], fields: {}, warnings: [] });

export function classifyText(rows: string[]): DocType {
  const t = rows.slice(0, 12).join(" ").toLowerCase();
  if (t.includes("consolidated account statement")) return "CAS_STATEMENT";
  if (t.includes("holding statement")) return "CUSTODIAN_STATEMENT";
  if (t.includes("know your customer")) return "KYC_FORM";
  return "UNKNOWN";
}

/** Splits a table row into ISIN, name and the trailing run of numbers (name words may themselves contain digits). */
function splitRow(row: string): { isin: string; name: string; nums: number[] } | null {
  const tokens = row.trim().split(/\s+/);
  if (!ISIN.test(tokens[0] ?? "")) return null;
  let i = tokens.length;
  while (i > 1 && NUM.test(tokens[i - 1])) i--;
  const nums = tokens.slice(i).map(toNum);
  if (nums.length < 3) return null;
  return { isin: tokens[0], name: tokens.slice(1, i).join(" "), nums };
}

export function parseCas(rows: string[]): Extraction {
  const ex = empty("CAS_STATEMENT", "CAS layout: 'Consolidated Account Statement'");
  let cur: AccountSection | null = null;
  for (const row of rows) {
    let m: RegExpMatchArray | null;
    if ((m = row.match(/Investor:\s*(.+?)\s+Investor ID:\s*(INV\d+)\s+PAN:\s*([A-Z]{5}\d{4}[A-Z])/))) {
      ex.identifiers = { name: m[1], investorId: m[2], pan: m[3] };
    } else if ((m = row.match(/Statement period:\s*(\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})(?:\s+Valuation date:\s*(\d{4}-\d{2}-\d{2}))?/))) {
      ex.periodStart = m[1];
      ex.periodEnd = m[2];
      ex.valuationDate = m[3] ?? m[2];
    } else if ((m = row.match(/^Account\s+(ACC\d+)\s+-\s+(.+?)\s+\((PF\d+)\)/))) {
      cur = { accountId: m[1], accountName: m[2], portfolioId: m[3], holdings: [], transactions: [] };
      ex.accounts.push(cur);
    } else if (cur && (m = row.match(/Custodian client code:\s*(\S+)\s+Demat:\s*(\S+)/))) {
      cur.clientCode = m[1];
      cur.demat = m[2];
    } else if (cur && (m = row.match(/Cash balance \(trade date\)\s+(-?[\d,]+\.\d+)/))) {
      cur.cash = toNum(m[1]);
    } else if ((m = row.match(/Closing value (ACC\d+):\s*INR\s*(-?[\d,]+\.\d+)/))) {
      const sec = ex.accounts.find((a) => a.accountId === m![1]);
      if (sec) sec.closingValue = toNum(m[2]);
    } else if (cur && (m = row.match(/^(\d{4}-\d{2}-\d{2})\s+([A-Z_]+)\s+(\S+)\s+(-?[\d,]+\.\d+)\s+net INR\s+(-?[\d,]+\.\d+)/))) {
      const t: TxnLine = { date: m[1], type: m[2], symbol: m[3] === "-" ? "" : m[3], qty: toNum(m[4]), netAmount: toNum(m[5]) };
      cur.transactions.push(t);
    } else if (cur) {
      const r = splitRow(row);
      if (r && r.nums.length >= 4) {
        const [qty, avgCost, price, value] = r.nums.slice(-4);
        const h: HoldingLine = { isin: r.isin, name: r.name, qty, avgCost, price, value };
        if (r.isin.length !== 12) ex.warnings.push(`${r.isin} is not a valid ISIN (${r.isin.length} characters, expected 12).`);
        cur.holdings.push(h);
      }
    }
  }
  if (!ex.accounts.length) ex.warnings.push("No account section found.");
  if (!ex.valuationDate) ex.warnings.push("No valuation date found.");
  return ex;
}

export function parseCustodian(rows: string[]): Extraction {
  const ex = empty("CUSTODIAN_STATEMENT", "Custodian layout: 'Holding Statement'");
  const sec: AccountSection = { holdings: [], transactions: [] };
  ex.accounts.push(sec);
  for (const row of rows) {
    let m: RegExpMatchArray | null;
    if ((m = row.match(/Client code:\s*(\S+)\s+Account:\s*(.+?)\s+DP:\s*(\S+)\s+Demat:\s*(\S+)/))) {
      sec.clientCode = m[1];
      sec.accountName = m[2];
      sec.demat = m[4];
      ex.identifiers.clientCode = m[1];
    } else if ((m = row.match(/Valuation Date:\s*(\d{2})-(\d{2})-(\d{4})/))) {
      ex.valuationDate = ex.periodStart = ex.periodEnd = iso(m[1], m[2], m[3]);
    } else if ((m = row.match(/Cash \(settlement basis\)\s+(-?[\d,]+\.\d+)/))) {
      sec.cash = toNum(m[1]);
    } else {
      const r = splitRow(row);
      if (!r) continue;
      // qty, [free, pledged,] closing price, valuation
      const n = r.nums;
      const h: HoldingLine = { isin: r.isin, name: r.name, qty: n[0], price: n[n.length - 2], value: n[n.length - 1] };
      if (r.isin.length !== 12) ex.warnings.push(`${r.isin} is not a valid ISIN (${r.isin.length} characters, expected 12).`);
      if (n.length >= 5) {
        h.freeQty = n[1];
        h.pledgedQty = n[2];
      }
      sec.holdings.push(h);
    }
  }
  if (!ex.valuationDate) ex.warnings.push("No valuation date found.");
  return ex;
}

export function parseKyc(rows: string[]): Extraction {
  const ex = empty("KYC_FORM", "KYC layout: 'Know Your Customer (KYC) Form'");
  const take = (re: RegExp) => rows.map((r) => r.match(re)?.[1]).find(Boolean)?.trim();
  const name = take(/Name of applicant:\s*(.+)$/);
  const pan = take(/\bPAN:\s*([A-Z]{5}\d{4}[A-Z])/);
  if (name) ex.identifiers.name = name;
  if (pan) ex.identifiers.pan = pan;
  const f = ex.fields;
  const dob = take(/Date of birth:\s*(\d{4}-\d{2}-\d{2})/);
  const mobile = take(/Mobile:\s*(\+?[\d ]+\d)/);
  const verified = take(/KYC verification date:\s*(\d{4}-\d{2}-\d{2})/);
  const due = take(/Re-KYC due date:\s*(\d{4}-\d{2}-\d{2})/);
  const status = take(/Status on form:\s*([A-Z]+)/);
  if (pan) f.pan = pan;
  if (dob) f.date_of_birth = dob;
  if (mobile) f.mobile = mobile;
  if (verified) f.kyc_verified_date = verified;
  if (status) f.kyc_status = status;
  if (due) f.rekyc_due_date = due;
  if (verified) ex.periodStart = verified;
  if (due) ex.periodEnd = due;
  for (const need of ["pan", "kyc_verified_date", "kyc_status"]) if (!(need in f)) ex.warnings.push(`KYC form is missing ${need}.`);
  return ex;
}

const PROFILE_COLS = ["annual_income_inr", "total_assets_inr", "total_liabilities_inr", "net_worth_inr", "liquid_assets_inr", "real_estate_inr"];

/** A financial-profile workbook: a header row naming investor_id and the money columns, then one data row. */
export function parseProfile(sheets: Sheet[]): Extraction | null {
  for (const sh of sheets) {
    const hi = sh.rows.findIndex((r) => r.map((c) => String(c ?? "").toLowerCase()).includes("investor_id") && r.map((c) => String(c ?? "").toLowerCase()).includes("net_worth_inr"));
    if (hi < 0 || !sh.rows[hi + 1]) continue;
    const ex = empty("FINANCIAL_PROFILE_XLSX", `Workbook sheet '${sh.name}' with investor_id and net_worth_inr columns`);
    const head = sh.rows[hi].map((c) => String(c ?? "").toLowerCase());
    const data = sh.rows[hi + 1];
    const get = (name: string) => data[head.indexOf(name)];
    const inv = String(get("investor_id") ?? "");
    if (inv) ex.identifiers.investorId = inv;
    const asOf = String(get("as_of_date") ?? "").slice(0, 10);
    if (asOf) ex.periodStart = ex.periodEnd = ex.valuationDate = asOf;
    for (const c of PROFILE_COLS) {
      const v = get(c);
      if (v != null && v !== "" && !Number.isNaN(Number(v))) ex.fields[c] = Number(v);
    }
    for (const other of sheets) {
      if (other === sh) continue;
      // free text is data: sentences addressed to an AI are cut out before the note is kept
      for (const r of other.rows) if (r[0] && r[1]) ex.fields[`note.${scanForInjection(String(r[0])).cleaned}`] = scanForInjection(String(r[1])).cleaned;
    }
    return ex;
  }
  return null;
}
