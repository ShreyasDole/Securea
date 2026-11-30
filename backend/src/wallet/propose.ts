// From a held-away document's comparison to proposed changes on the four wallet tables (DI-21..DI-24). Nothing here writes to the
// Twin: the caller (documents/propose.ts) hands the result to proposeChange, which records a change set and an approval request.
// Only new records and differences that a document is entitled to establish are proposed. A duplicate of a PMS holding is not.
import { q } from "../db/client.js";
import type { CompareLine, Extraction, WalletProduct } from "../documents/types.js";
import type { ChangeInput } from "../documents/write-layer.js";

export interface WalletChanges {
  changes: ChangeInput[];
  applies: { key: string; label: string; from: unknown; to: unknown }[];
  notApplied: { key: string; label: string; reason: string }[];
  sensitive: boolean;
}

const nul = <T>(v: T | undefined | null | ""): T | null => (v === undefined || v === "" ? null : v);

/** The next free numbers for a table's id column, counting rows already in the table and rows waiting in unapplied change sets. */
async function idBase(table: string, col: string): Promise<number> {
  const [r] = await q<{ n: number }>(
    `SELECT GREATEST(COALESCE((SELECT MAX(NULLIF(regexp_replace(${col}, '\\D', '', 'g'), '')::int) FROM ${table}), 0),
                     COALESCE((SELECT MAX(NULLIF(regexp_replace(row->>'${col}', '\\D', '', 'g'), '')::int) FROM app.local_changes WHERE table_name = '${table}'), 0)) AS n`,
  );
  return r.n;
}

export async function walletChanges(docId: string, ex: Extraction, lines: CompareLine[], investorId: string | null, asOf: string | null, wanted: Set<string> | null): Promise<WalletChanges> {
  const out: WalletChanges = { changes: [], applies: [], notApplied: [], sensitive: false };
  const w = ex.wallet;
  if (!w || !investorId) return out;
  const date = asOf ?? ex.valuationDate ?? ex.periodEnd ?? null;
  const base = { prod: await idBase("client_products", "product_id"), sip: await idBase("sip_registry", "sip_id"), inst: await idBase("sip_instalments", "instalment_id"), cash: await idBase("cashflow_events", "event_id") };
  const next = { prod: 0, sip: 0, inst: 0, cash: 0 };
  const newId = (k: keyof typeof base) => {
    const n = base[k] + ++next[k];
    return k === "prod" ? `CP${String(n).padStart(4, "0")}` : k === "sip" ? `SP${String(n).padStart(4, "0")}` : k === "inst" ? `SI${String(n).padStart(5, "0")}` : `CF${String(n).padStart(5, "0")}`;
  };

  const productIdOf = new Map<string, string>(); // identifier -> product id (existing, or new in this change set)
  for (const r of await q<any>("SELECT product_id, identifier FROM client_products WHERE investor_id = $1", [investorId]).catch(() => [])) productIdOf.set(r.identifier, r.product_id);
  const sipIdOf = new Map<string, string>(); // folio|scheme -> sip id
  for (const r of await q<any>("SELECT sip_id, folio, scheme_name FROM sip_registry WHERE investor_id = $1", [investorId]).catch(() => [])) sipIdOf.set(`${r.folio}|${String(r.scheme_name).toLowerCase()}`, r.sip_id);
  const touchedProducts = new Set<string>();
  const touchedSips = new Set<string>();

  const take = (l: CompareLine) => !wanted || wanted.has(l.key);
  const apply = (l: CompareLine, c: ChangeInput) => {
    out.changes.push(c);
    out.applies.push({ key: l.key, label: l.label, from: l.twin, to: l.extracted });
  };
  const skip = (l: CompareLine, reason: string) => out.notApplied.push({ key: l.key, label: l.label, reason });
  const productRow = (id: string, p: WalletProduct) => ({
    product_id: id, investor_id: investorId, category: p.category, product_name: p.name, held_at: p.heldAt, identifier: p.identifier, isin: nul(p.isin), units: nul(p.units), value_inr: nul(p.valueInr),
    invested_inr: nul(p.investedInr), interest_rate_pct: nul(p.ratePct), start_date: nul(p.startDate), maturity_date: nul(p.maturityDate), sum_assured_inr: nul(p.sumAssuredInr), premium_inr: nul(p.premiumInr),
    nominee: p.nominee ?? null, status: "ACTIVE", source_doc_id: docId, source_id: "SRC_UPLOAD", as_of_date: date,
  });

  // new records first, so SIPs and instalments can point at a product or SIP created in the same change set
  for (const l of lines) {
    const [, type, id] = l.key.split("|");
    if (l.status === "MATCH" || !take(l)) continue;
    if (type === "PRODUCT" && l.field === "product") {
      if (l.status === "DUPLICATE") { skip(l, l.note ?? "Already held in the PMS: counted once."); continue; }
      const p = w.products.find((x) => x.identifier === id);
      if (!p) continue;
      const pid = newId("prod");
      productIdOf.set(p.identifier, pid);
      apply(l, { op: "INSERT", table: "client_products", key: { product_id: pid }, row: productRow(pid, p) });
    }
  }
  for (const l of lines) {
    const [, type, folio] = l.key.split("|");
    if (l.status === "MATCH" || !take(l) || type !== "SIP" || l.field !== "sip") continue;
    const s = w.sips.find((x) => x.folio === folio);
    if (!s) continue;
    const pid = productIdOf.get(s.folio);
    if (!pid) { skip(l, "The SIP's folio is not a product in the Twin. Accept the folio line first."); continue; }
    const sid = newId("sip");
    sipIdOf.set(`${s.folio}|${s.scheme.toLowerCase()}`, sid);
    apply(l, {
      op: "INSERT", table: "sip_registry", key: { sip_id: sid },
      row: { sip_id: sid, investor_id: investorId, product_id: pid, scheme_name: s.scheme, folio: s.folio, amount_inr: s.amountInr, frequency: s.frequency, debit_day: s.debitDay, start_date: s.startDate, end_date: nul(s.endDate), mandate_ref: nul(s.mandateRef), mandate_expiry: nul(s.mandateExpiry), status: s.status, source_doc_id: docId, source_id: "SRC_UPLOAD", as_of_date: date },
    });
  }

  // everything else: differences on existing records, new instalments and cash flows
  for (const l of lines) {
    if (l.status === "MATCH" || !take(l)) continue;
    const parts = l.key.split("|");
    const type = parts[1];
    if (type === "PRODUCT") {
      if (l.field === "product") continue; // handled above
      const pid = productIdOf.get(parts[2]);
      if (!pid || l.status !== "FIELD_DIFF") { skip(l, "No Twin record to update."); continue; }
      apply(l, { op: "UPDATE", table: "client_products", key: { product_id: pid }, field: l.field, newValue: l.extracted === "" ? null : l.extracted });
      touchedProducts.add(pid);
    } else if (type === "SIP") {
      if (l.field === "sip") continue;
      const sip = w.sips.find((x) => x.folio === parts[2]);
      const sid = sip ? sipIdOf.get(`${sip.folio}|${sip.scheme.toLowerCase()}`) : undefined;
      if (!sid || l.status !== "FIELD_DIFF") { skip(l, "No Twin record to update."); continue; }
      apply(l, { op: "UPDATE", table: "sip_registry", key: { sip_id: sid }, field: l.field, newValue: l.extracted });
      touchedSips.add(sid);
    } else if (type === "INSTALMENT") {
      const i = w.instalments.find((x) => x.folio === parts[2] && x.dueDate === parts[3]);
      if (!i) continue;
      const sid = sipIdOf.get(`${i.folio}|${i.scheme.toLowerCase()}`);
      if (!sid) { skip(l, "The instalment's SIP is not in the Twin. Accept the SIP line first."); continue; }
      if (l.status === "NEW") {
        const iid = newId("inst");
        apply(l, { op: "INSERT", table: "sip_instalments", key: { instalment_id: iid }, row: { instalment_id: iid, sip_id: sid, due_date: i.dueDate, amount_inr: i.amountInr, status: i.status, reason: nul(i.reason), units_allotted: nul(i.units), source_doc_id: docId, source_id: "SRC_UPLOAD", as_of_date: date } });
      } else if (l.status === "FIELD_DIFF") {
        const [row] = await q<any>("SELECT instalment_id FROM sip_instalments WHERE sip_id = $1 AND due_date = $2::date", [sid, i.dueDate]);
        if (!row) { skip(l, "No Twin record to update."); continue; }
        apply(l, { op: "UPDATE", table: "sip_instalments", key: { instalment_id: row.instalment_id }, field: l.field, newValue: l.extracted });
      }
    } else if (type === "CASHFLOW") {
      const c = w.cashflows.find((x) => x.date === parts[2] && x.kind === parts[3] && Math.abs(x.amountInr - Number(parts[4])) < 0.01);
      if (!c) continue;
      if (l.status === "NEW") {
        const eid = newId("cash");
        apply(l, { op: "INSERT", table: "cashflow_events", key: { event_id: eid }, row: { event_id: eid, investor_id: investorId, event_date: c.date, kind: c.kind, direction: c.direction, amount_inr: c.amountInr, counterparty: c.counterparty, narration: c.narration, account_ref: nul(String(ex.fields.account_ref ?? "")), source_doc_id: docId, source_id: "SRC_UPLOAD", as_of_date: date } });
      } else if (l.status === "FIELD_DIFF") {
        const [row] = await q<any>("SELECT event_id FROM cashflow_events WHERE investor_id = $1 AND event_date = $2::date AND direction = $3 AND abs(amount_inr - $4) <= 1", [investorId, c.date, c.direction, c.amountInr]);
        if (!row) { skip(l, "No Twin record to update."); continue; }
        apply(l, { op: "UPDATE", table: "cashflow_events", key: { event_id: row.event_id }, field: "kind", newValue: c.kind });
      }
    }
  }

  // an accepted update also refreshes where the figure came from and how recent it is (DI-26)
  for (const pid of touchedProducts) {
    out.changes.push({ op: "UPDATE", table: "client_products", key: { product_id: pid }, field: "source_doc_id", newValue: docId });
    out.changes.push({ op: "UPDATE", table: "client_products", key: { product_id: pid }, field: "as_of_date", newValue: date });
  }
  for (const sid of touchedSips) {
    out.changes.push({ op: "UPDATE", table: "sip_registry", key: { sip_id: sid }, field: "source_doc_id", newValue: docId });
    out.changes.push({ op: "UPDATE", table: "sip_registry", key: { sip_id: sid }, field: "as_of_date", newValue: date });
  }
  return out;
}
