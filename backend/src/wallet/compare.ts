// Comparing a held-away document with what the Twin already holds (read-only), line by line. Line keys:
//   INV001|PRODUCT|<folio, ISIN, policy or receipt number>|<field>      (field "product" when the product is new or a duplicate)
//   INV001|SIP|<folio>|<field>                                          (field "sip" when the SIP is new)
//   INV001|INSTALMENT|<folio>|<due date>
//   INV005|CASHFLOW|<date>|<kind>|<amount>
// The same keys are used by expected_document_extractions_v2.csv.
//
// Whole-wallet reconciliation (DI-25) happens here: a held-away product whose ISIN is already held in one of the investor's PMS
// accounts is the same holding seen twice. It is reported as DUPLICATE and never added, so the client's total counts it once.
import { q } from "../db/client.js";
import type { Matched } from "../documents/match.js";
import { toCoarse, type CompareLine, type Extraction, type LineStatus, type WalletProduct } from "../documents/types.js";

export interface WalletCompare {
  lines: CompareLine[];
  warnings: string[];
  notes: string[];
  asOf: string | null;
}

const MONEY_TOL = 1;
const UNITS_TOL = 0.0006;
const RATE_TOL = 0.005;

const mk = (key: string, label: string, field: string, extracted: string | number | null, twin: string | number | null, status: LineStatus, note?: string): CompareLine => ({
  key, label, field, extracted, twin, status, coarse: toCoarse(status), ...(note ? { note } : {}),
});

const num = (v: unknown): number | null => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const text = (v: unknown): string => (v == null ? "" : String(v));
const f2 = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

async function rows<T = any>(sql: string, params: unknown[]): Promise<T[] | null> {
  try {
    return await q<T>(sql, params);
  } catch {
    return null; // the wallet tables are not loaded in this database
  }
}

export interface InHouse { isin: string; accountId: string }

/** ISINs the investor holds in their PMS accounts on the latest holdings date. */
export async function inHouseIsins(investorId: string): Promise<Map<string, string>> {
  const r = await rows<InHouse>(
    `SELECT DISTINCT h.isin, h.account_id AS "accountId" FROM holdings_pms h JOIN account_master a ON a.account_id = h.account_id
     WHERE a.investor_id = $1 AND h.as_of_date = (SELECT MAX(as_of_date) FROM holdings_pms)`,
    [investorId],
  );
  return new Map((r ?? []).map((x) => [x.isin, x.accountId]));
}

const PRODUCT_FIELDS: { field: string; col: string; get: (p: WalletProduct) => string | number | null | undefined; kind: "units" | "money" | "rate" | "date" | "text" }[] = [
  { field: "units", col: "units", get: (p) => p.units, kind: "units" },
  { field: "value_inr", col: "value_inr", get: (p) => p.valueInr, kind: "money" },
  { field: "invested_inr", col: "invested_inr", get: (p) => p.investedInr, kind: "money" },
  { field: "interest_rate_pct", col: "interest_rate_pct", get: (p) => p.ratePct, kind: "rate" },
  { field: "maturity_date", col: "maturity_date", get: (p) => p.maturityDate, kind: "date" },
  { field: "start_date", col: "start_date", get: (p) => p.startDate, kind: "date" },
  { field: "sum_assured_inr", col: "sum_assured_inr", get: (p) => p.sumAssuredInr, kind: "money" },
  { field: "premium_inr", col: "premium_inr", get: (p) => p.premiumInr, kind: "money" },
  { field: "nominee", col: "nominee", get: (p) => p.nominee, kind: "text" },
];

function differs(kind: string, a: string | number, b: string | number | null): boolean {
  if (kind === "units") return Math.abs(Number(a) - Number(b ?? 0)) > UNITS_TOL;
  if (kind === "money") return Math.abs(Number(a) - Number(b ?? 0)) > MONEY_TOL;
  if (kind === "rate") return Math.abs(Number(a) - Number(b ?? 0)) > RATE_TOL;
  return text(a).trim().toLowerCase() !== text(b).trim().toLowerCase();
}

export async function compareWallet(ex: Extraction, matched: Matched): Promise<WalletCompare> {
  const out: WalletCompare = { lines: [], warnings: [], notes: [], asOf: ex.valuationDate ?? ex.periodEnd ?? null };
  const w = ex.wallet;
  if (!w) {
    out.warnings.push("The document has no held-away content to compare.");
    return out;
  }
  const inv = matched.investor?.id;
  if (!inv) {
    out.warnings.push("No investor could be matched, so nothing was compared with the Twin.");
    return out;
  }
  const twinProducts = await rows("SELECT * FROM client_products WHERE investor_id = $1", [inv]);
  const twinSips = await rows("SELECT * FROM sip_registry WHERE investor_id = $1", [inv]);
  const twinInst = await rows("SELECT i.* FROM sip_instalments i JOIN sip_registry s ON s.sip_id = i.sip_id WHERE s.investor_id = $1", [inv]);
  const twinCash = await rows("SELECT * FROM cashflow_events WHERE investor_id = $1", [inv]);
  if (!twinProducts || !twinSips || !twinInst || !twinCash) {
    out.warnings.push("The whole-wallet tables are not loaded in this database (client_products, sip_registry, sip_instalments, cashflow_events), so every line is new. Run npm run data:wallet and npm run load.");
  }
  const inHouse = await inHouseIsins(inv);

  // products
  for (const p of w.products) {
    const key = (f: string) => `${inv}|PRODUCT|${p.identifier}|${f}`;
    const tp = (twinProducts ?? []).find((t) => t.identifier === p.identifier || (p.isin && t.isin === p.isin));
    if (!tp) {
      const acc = p.isin ? inHouse.get(p.isin) : undefined;
      if (acc) out.lines.push(mk(key("product"), p.name, "product", p.name, `PMS ${acc}`, "DUPLICATE", `The same security (${p.isin}) is already held in PMS account ${acc}. It is one holding seen twice, so it is counted once and not added as a held-away product.`));
      else out.lines.push(mk(key("product"), p.name, "product", p.name, null, "NEW", `Not in the Twin yet (${p.category.toLowerCase().replace("_", " ")} at ${p.heldAt}).`));
      continue;
    }
    for (const f of PRODUCT_FIELDS) {
      const got = f.get(p);
      if (got === undefined) continue; // the document does not say
      const had = tp[f.col];
      const gotNorm: string | number = got === null ? "" : got;
      const hadNorm = had == null ? null : (had as string | number);
      if (!differs(f.kind, gotNorm, hadNorm)) {
        out.lines.push(mk(key(f.field), `${p.name}: ${f.field}`, f.field, gotNorm, hadNorm, "MATCH"));
      } else {
        const note =
          f.field === "value_inr" && (p.category === "MUTUAL_FUND" || p.category === "BOND" || p.category === "NCD" || p.category === "SGB")
            ? "A market value moves with the price; accepting it refreshes the figure and its date."
            : f.field === "units"
              ? "Units changed: a purchase, redemption or SIP instalment since the Twin was last updated."
              : f.field === "nominee"
                ? "The nominee on the document differs from the Twin."
                : undefined;
        out.lines.push(mk(key(f.field), `${p.name}: ${f.field}`, f.field, gotNorm, hadNorm, "FIELD_DIFF", note));
      }
    }
  }

  // SIPs and their instalments
  const sipOf = (folio: string, scheme: string) => (twinSips ?? []).find((s) => s.folio === folio && text(s.scheme_name).toLowerCase() === scheme.toLowerCase());
  for (const s of w.sips) {
    const key = (f: string) => `${inv}|SIP|${s.folio}|${f}`;
    const ts = sipOf(s.folio, s.scheme);
    if (!ts) {
      out.lines.push(mk(key("sip"), `${s.scheme} SIP`, "sip", s.amountInr, null, "NEW", "An SIP registration the Twin does not have."));
      continue;
    }
    const checks: [string, string | number | undefined, string | number | null, "money" | "date" | "text" | "units"][] = [
      ["amount_inr", s.amountInr, num(ts.amount_inr), "money"],
      ["debit_day", s.debitDay, num(ts.debit_day), "units"],
      ["end_date", s.endDate, ts.end_date ?? null, "date"],
      ["mandate_expiry", s.mandateExpiry, ts.mandate_expiry ?? null, "date"],
      ["status", s.status, ts.status ?? null, "text"],
    ];
    for (const [field, got, had, kind] of checks) {
      if (got === undefined) continue;
      const note = field === "amount_inr" ? "The SIP amount changed (a step-up or a reduction)." : undefined;
      out.lines.push(mk(key(field), `${s.scheme} SIP: ${field}`, field, got, had, differs(kind, got, had) ? "FIELD_DIFF" : "MATCH", differs(kind, got, had) ? note : undefined));
    }
  }
  for (const i of w.instalments) {
    const key = `${inv}|INSTALMENT|${i.folio}|${i.dueDate}`;
    const ts = sipOf(i.folio, i.scheme);
    const ti = ts ? (twinInst ?? []).find((x) => x.sip_id === ts.sip_id && x.due_date === i.dueDate) : undefined;
    if (!ti) {
      out.lines.push(mk(key, `${i.scheme} instalment ${i.dueDate}`, "instalment", i.status, null, "NEW", i.status === "BOUNCED" ? `Bounced${i.reason ? `: ${i.reason}` : ""}.` : undefined));
    } else if (ti.status !== i.status) {
      out.lines.push(mk(key, `${i.scheme} instalment ${i.dueDate}`, "status", i.status, ti.status, "FIELD_DIFF"));
    } else if (Math.abs(Number(ti.amount_inr) - i.amountInr) > MONEY_TOL) {
      out.lines.push(mk(key, `${i.scheme} instalment ${i.dueDate}`, "amount_inr", i.amountInr, num(ti.amount_inr), "FIELD_DIFF"));
    } else out.lines.push(mk(key, `${i.scheme} instalment ${i.dueDate}`, "status", i.status, ti.status, "MATCH"));
  }

  // cash flows
  for (const c of w.cashflows) {
    const key = `${inv}|CASHFLOW|${c.date}|${c.kind}|${f2(c.amountInr)}`;
    const tc = (twinCash ?? []).find((x) => x.event_date === c.date && x.direction === c.direction && Math.abs(Number(x.amount_inr) - c.amountInr) <= MONEY_TOL);
    if (!tc) out.lines.push(mk(key, `${c.kind.toLowerCase().replace("_", " ")} ${c.date}`, "cashflow", f2(c.amountInr), null, "NEW"));
    else if (tc.kind !== c.kind) out.lines.push(mk(key, `${c.kind.toLowerCase().replace("_", " ")} ${c.date}`, "kind", c.kind, tc.kind, "FIELD_DIFF"));
    else out.lines.push(mk(key, `${c.kind.toLowerCase().replace("_", " ")} ${c.date}`, "cashflow", f2(c.amountInr), f2(Number(tc.amount_inr)), "MATCH"));
  }

  out.notes.push("A held-away statement may be partial, so products the Twin holds that this document omits are not treated as missing.");
  if (w.ignoredLines) out.notes.push(`${w.ignoredLines} small or routine bank line(s) were read and not kept.`);
  return out;
}
