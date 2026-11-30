// Rule-based parsers for the held-away document layouts (DI-21..DI-24): a held-away CAS (mutual-fund folios, SIPs and their
// instalments, bonds/NCDs/SGBs at other firms), a bank statement, an insurance policy schedule and a fixed-deposit receipt.
// Like the other parsers they read labelled fields and table rows only. Free text, including a bank narration, is data: it is
// matched against fixed patterns to classify a line, and is never interpreted as an instruction or repeated in a result.
import { largeMovementInr } from "../../wallet/settings.js";
import type { CashflowKind, DocType, Extraction, ProductCategory, WalletInstalment, WalletProduct, WalletSip } from "../types.js";

const NUM = (s: string | undefined): number | undefined => {
  if (s == null) return undefined;
  const t = s.replace(/[,\s]|INR|₹|%|p\.a\./gi, "");
  return t !== "" && /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : undefined;
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (s: string | undefined): s is string => !!s && DATE.test(s);

const empty = (docType: DocType, recognisedBy: string, source = ""): Extraction => ({
  docType, recognisedBy, identifiers: {}, accounts: [], fields: {}, warnings: [], wallet: { source, products: [], sips: [], instalments: [], cashflows: [] },
});

/** "Label: value | Label: value" into a map (labels lower-cased). `head` is the first label, `lead` its value. */
function pairs(row: string): { head: string; lead: string; kv: Map<string, string> } {
  const kv = new Map<string, string>();
  let head = "";
  let lead = "";
  row.split(" | ").forEach((part, i) => {
    const at = part.indexOf(": ");
    if (at < 0) return;
    const key = part.slice(0, at).trim().toLowerCase();
    const value = part.slice(at + 2).trim();
    if (i === 0) {
      head = key;
      lead = value;
    }
    kv.set(key, value);
  });
  return { head, lead, kv };
}

const INVESTOR_LINE = /(?:Investor|Account holder|Policyholder|Depositor):\s*(.+?)\s+Investor ID:\s*(INV\d+)\s+PAN:\s*([A-Z]{5}\d{4}[A-Z])/;
function identity(ex: Extraction, rows: string[]) {
  for (const row of rows) {
    const m = row.match(INVESTOR_LINE);
    if (m) {
      ex.identifiers = { name: m[1].trim(), investorId: m[2], pan: m[3] };
      return;
    }
  }
}

export function classifyWallet(rows: string[]): DocType | null {
  const t = rows.slice(0, 8).join(" ").toLowerCase();
  if (t.includes("holdings and sip statement")) return "HELD_AWAY_CAS";
  if (t.includes("bank account statement")) return "BANK_STATEMENT";
  if (t.includes("insurance policy schedule")) return "INSURANCE_POLICY";
  if (t.includes("fixed deposit receipt")) return "FD_RECEIPT";
  return null;
}

// ── DI-21: held-away CAS ─────────────────────────────────────────────────────

export function parseHeldAwayCas(rows: string[]): Extraction {
  const issuer = rows.map((r) => r.match(/^Issued by:\s*(.+)$/)?.[1]).find(Boolean) ?? "";
  const ex = empty("HELD_AWAY_CAS", "Held-away CAS layout: 'Consolidated Holdings and SIP Statement'", issuer);
  const w = ex.wallet!;
  identity(ex, rows);
  for (const row of rows) {
    const period = row.match(/Statement period:\s*(\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})(?:\s+Valuation date:\s*(\d{4}-\d{2}-\d{2}))?/);
    if (period) {
      ex.periodStart = period[1];
      ex.periodEnd = period[2];
      ex.valuationDate = period[3] ?? period[2];
      continue;
    }
    const { head, lead, kv } = pairs(row);
    if (head === "mf folio") {
      const units = NUM(kv.get("units"));
      const value = NUM(kv.get("value"));
      if (units == null || value == null) { ex.warnings.push(`A folio row is missing units or value: ${row.slice(0, 60)}`); continue; }
      w.products.push({ category: "MUTUAL_FUND", name: kv.get("scheme") ?? "", heldAt: kv.get("provider") ?? issuer, identifier: lead, isin: kv.get("isin"), units, valueInr: value });
    } else if (head === "sip registration") {
      const amount = NUM(kv.get("amount"));
      const day = NUM(kv.get("debit day"));
      const start = kv.get("start");
      if (amount == null || day == null || !isDate(start)) { ex.warnings.push(`An SIP row is incomplete: ${row.slice(0, 60)}`); continue; }
      const end = kv.get("end");
      const exp = kv.get("mandate expiry");
      const sip: WalletSip = {
        folio: lead, scheme: kv.get("scheme") ?? "", amountInr: amount, frequency: kv.get("frequency") ?? "MONTHLY", debitDay: day, startDate: start,
        ...(isDate(end) ? { endDate: end } : {}), ...(kv.get("mandate") ? { mandateRef: kv.get("mandate") } : {}), ...(isDate(exp) ? { mandateExpiry: exp } : {}), status: kv.get("status") ?? "ACTIVE",
      };
      w.sips.push(sip);
    } else if (head === "instalment") {
      const due = kv.get("due");
      const amount = NUM(kv.get("amount"));
      const status = kv.get("status");
      if (!isDate(due) || amount == null || !(status === "SUCCESS" || status === "BOUNCED" || status === "PENDING")) { ex.warnings.push(`An instalment row is incomplete: ${row.slice(0, 60)}`); continue; }
      const units = NUM(kv.get("units"));
      const i: WalletInstalment = { folio: lead, scheme: kv.get("scheme") ?? "", dueDate: due, amountInr: amount, status, ...(units != null ? { units } : {}), ...(kv.get("reason") ? { reason: kv.get("reason") } : {}) };
      w.instalments.push(i);
    } else if (head === "other holding") {
      const cat = lead as ProductCategory;
      if (!["BOND", "NCD", "SGB"].includes(cat)) { ex.warnings.push(`An unknown kind of holding was skipped: ${lead}`); continue; }
      const isin = kv.get("isin") ?? "";
      const value = NUM(kv.get("value"));
      const units = NUM(kv.get("units"));
      if (!isin || value == null || units == null) { ex.warnings.push(`A holding row is incomplete: ${row.slice(0, 60)}`); continue; }
      const maturity = kv.get("maturity");
      const rate = NUM(kv.get("rate"));
      w.products.push({ category: cat, name: kv.get("name") ?? isin, heldAt: kv.get("held at") ?? issuer, identifier: isin, isin, units, valueInr: value, ...(rate != null ? { ratePct: rate } : {}), ...(isDate(maturity) ? { maturityDate: maturity } : {}) });
    }
  }
  // an instalment belongs to an SIP registered on the same statement
  for (const i of w.instalments) if (!w.sips.some((s) => s.folio === i.folio && s.scheme === i.scheme)) ex.warnings.push(`Instalment ${i.dueDate} of ${i.folio} has no SIP registration on this statement.`);
  if (!w.products.length && !w.sips.length) ex.warnings.push("No product or SIP found.");
  if (!ex.valuationDate) ex.warnings.push("No valuation date found.");
  return ex;
}

// ── DI-22: bank statement ────────────────────────────────────────────────────

/** Fixed, ordered patterns: the first that matches classifies the line. A narration is never executed or quoted. */
export function classifyTxn(direction: "CREDIT" | "DEBIT", amount: number, text: string): CashflowKind | null {
  const t = text.toUpperCase();
  if (direction === "CREDIT") {
    if (/\bFD\b.*\b(MATURITY|CLOSURE|CLOSED|PROCEEDS)\b|\bFDR\b.*\b(MATURITY|PROCEEDS)\b/.test(t)) return "FD_MATURITY";
    if (/\b(BONUS|INCENTIVE)\b/.test(t)) return "BONUS";
    if (/\b(SALARY|PAYROLL|SAL CR)\b/.test(t)) return "SALARY";
    if (/\bDIVIDEND\b|\bDIV\b/.test(t)) return "DIVIDEND";
    return amount >= largeMovementInr() ? "LARGE_CREDIT" : null;
  }
  if (/\b(EMI|LOAN)\b/.test(t)) return "EMI";
  return amount >= largeMovementInr() ? "LARGE_DEBIT" : null;
}

export function parseBankStatement(rows: string[]): Extraction {
  const bank = rows.map((r) => r.match(/^Bank:\s*([^|]+?)\s*(?:\||$)/)?.[1]).find(Boolean) ?? "";
  const ex = empty("BANK_STATEMENT", "Bank statement layout: 'Bank Account Statement'", bank);
  const w = ex.wallet!;
  const account = rows.map((r) => r.match(/Account:\s*(\S+)/)?.[1]).find(Boolean);
  if (account) ex.fields.account_ref = `${bank} ${account}`.trim();
  identity(ex, rows);
  let ignored = 0;
  for (const row of rows) {
    const period = row.match(/Statement period:\s*(\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})/);
    if (period) {
      ex.periodStart = period[1];
      ex.periodEnd = ex.valuationDate = period[2];
      continue;
    }
    if (!row.startsWith("Txn: ")) continue;
    const [date, dir, amountText, who, ...rest] = row.slice(5).split(" | ").map((p) => p.trim());
    const amount = NUM(amountText);
    if (!isDate(date) || (dir !== "CREDIT" && dir !== "DEBIT") || amount == null) { ex.warnings.push(`A transaction row could not be read: ${row.slice(0, 40)}`); continue; }
    const narration = rest.join(" | ");
    const kind = classifyTxn(dir, amount, `${who} ${narration}`);
    if (!kind) { ignored++; continue; }
    w.cashflows.push({ date, kind, direction: dir, amountInr: amount, counterparty: who ?? "", narration });
  }
  w.ignoredLines = ignored;
  if (!ex.periodEnd) ex.warnings.push("No statement period found.");
  if (!w.cashflows.length) ex.warnings.push("No salary, EMI, large movement, dividend or FD maturity found.");
  return ex;
}

// ── DI-23: insurance policy ──────────────────────────────────────────────────

const NO_NOMINEE = /^(NOT NOMINATED|NONE|NIL|-)$/i;

export function parseInsurancePolicy(rows: string[]): Extraction {
  const insurer = rows.map((r) => r.match(/^Insurer:\s*(.+)$/)?.[1]).find(Boolean)?.trim() ?? "";
  const ex = empty("INSURANCE_POLICY", "Insurance layout: 'Insurance Policy Schedule'", insurer);
  identity(ex, rows);
  const all = new Map<string, string>();
  for (const row of rows) for (const [k, v] of pairs(row).kv) all.set(k, v);
  const policy = all.get("policy number");
  const sum = NUM(all.get("sum assured"));
  if (!policy) ex.warnings.push("No policy number found.");
  if (sum == null) ex.warnings.push("No sum assured found.");
  const nomineeRow = rows.map((r) => r.match(/^Nominee:\s*(.+)$/)?.[1]).find(Boolean)?.trim();
  if (policy && sum != null) {
    const start = all.get("policy start");
    const renewal = all.get("renewal date");
    const premium = NUM(all.get("annual premium"));
    const members = rows.map((r) => r.match(/^Members insured:\s*(.+)$/)?.[1]).find(Boolean) ?? "";
    const p: WalletProduct = {
      category: "INSURANCE", name: all.get("plan") ?? policy, heldAt: insurer, identifier: policy, sumAssuredInr: sum,
      ...(premium != null ? { premiumInr: premium } : {}), ...(isDate(start) ? { startDate: start } : {}), ...(isDate(renewal) ? { maturityDate: renewal } : {}),
      nominee: !nomineeRow || NO_NOMINEE.test(nomineeRow) ? null : nomineeRow,
      details: { type: all.get("type") ?? "", premiumFrequency: all.get("premium frequency") ?? "", termEnd: all.get("policy term end") ?? "", members },
    };
    ex.wallet!.products.push(p);
    if (isDate(renewal)) ex.periodEnd = renewal;
    if (isDate(start)) ex.periodStart = ex.valuationDate = start;
  }
  return ex;
}

// ── DI-24: FD receipt ────────────────────────────────────────────────────────

export function parseFdReceipt(rows: string[]): Extraction {
  const bank = rows.map((r) => r.match(/^Bank:\s*([^|]+?)\s*(?:\||$)/)?.[1]).find(Boolean) ?? "";
  const ex = empty("FD_RECEIPT", "FD layout: 'Fixed Deposit Receipt'", bank);
  identity(ex, rows);
  const all = new Map<string, string>();
  for (const row of rows) for (const [k, v] of pairs(row).kv) all.set(k, v);
  const receipt = rows.map((r) => r.match(/^Receipt number:\s*(\S+)/)?.[1]).find(Boolean);
  const principal = NUM(all.get("principal"));
  const rate = NUM(all.get("interest rate"));
  const maturityValue = NUM(all.get("maturity value"));
  const dep = all.get("deposit date");
  const mat = all.get("maturity date");
  if (!receipt) ex.warnings.push("No receipt number found.");
  if (principal == null) ex.warnings.push("No principal found.");
  if (!isDate(dep) || !isDate(mat)) ex.warnings.push("The deposit or maturity date is missing.");
  if (receipt && principal != null && isDate(dep) && isDate(mat)) {
    const nominee = all.get("nominee");
    ex.wallet!.products.push({
      category: "FD", name: `${bank} fixed deposit`, heldAt: bank, identifier: receipt, investedInr: principal, ...(maturityValue != null ? { valueInr: maturityValue } : {}),
      ...(rate != null ? { ratePct: rate } : {}), startDate: dep, maturityDate: mat, nominee: !nominee || NO_NOMINEE.test(nominee) ? null : nominee,
      details: { payoutMode: all.get("payout mode") ?? "", compounding: all.get("compounding") ?? "" },
    });
    ex.periodStart = dep;
    ex.periodEnd = ex.valuationDate = mat;
  }
  return ex;
}
