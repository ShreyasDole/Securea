// S4d: from a document comparison to a proposed change. Only differences that are safe to take from a document
// become changes (KYC fields, profile figures, income credits missing from the ledger). Everything else is
// returned with the reason it was left out. Nothing reaches the Twin until the approval is granted.
import { q } from "../db/client.js";
import { AccessDenied, can, type Principal } from "../auth/principal.js";
import { compareExtraction } from "./compare.js";
import { matchDocument } from "./match.js";
import { canSeeDocument, getDocument, setDocumentStatus } from "./store.js";
import { walletChanges } from "../wallet/propose.js";
import { isWalletDoc, type CompareLine } from "./types.js";
import { listApprovals, onApprovalResolved, proposeChange, type ChangeInput } from "./write-layer.js";

export interface ProposalResult {
  documentId: string;
  changeSetId: string;
  approvalRequestId: string;
  actionType: string;
  approverRoles: string[];
  applies: { key: string; label: string; from: unknown; to: unknown }[];
  notApplied: { key: string; label: string; reason: string }[];
}

export class NothingToApply extends Error {}
export class AlreadyProposed extends Error {
  constructor(public approvalRequestId: string) {
    super(`This document already has a proposal waiting for approval (${approvalRequestId}).`);
  }
}

const KYC_COLUMNS: Record<string, string> = {
  pan: "pan",
  date_of_birth: "date_of_birth_or_incorporation",
  mobile: "mobile",
  kyc_verified_date: "kyc_verified_date",
  kyc_status: "kyc_status",
};
/** A change to any of these is a change to KYC or identity: policy AP04 needs Compliance. */
const KYC_SENSITIVE = new Set(["pan", "date_of_birth", "kyc_verified_date", "kyc_status"]);

async function nextTxnId(): Promise<string> {
  const [r] = await q<{ n: number }>(
    `SELECT GREATEST(COALESCE((SELECT MAX(NULLIF(regexp_replace(txn_id, '\\D', '', 'g'), '')::int) FROM transactions), 0),
                     COALESCE((SELECT MAX(NULLIF(regexp_replace(row->>'txn_id', '\\D', '', 'g'), '')::int) FROM app.changes WHERE table_name = 'transactions'), 0)) AS n`,
  );
  return `TXN${String(r.n + 1).padStart(6, "0")}`;
}

function whyNot(l: CompareLine, docType: string): string {
  switch (l.status) {
    case "QTY_DIFF":
      return l.note?.includes("settlement timing")
        ? "Settlement timing: the position corrects itself when the trade settles, so nothing to change."
        : "A quantity difference is a correction to the PMS book. Raise it with Operations; a statement does not change positions.";
    case "PRICE_DIFF":
      return "Prices come from the market feed, so a price on a statement is not applied.";
    case "VALUE_DIFF":
      return "A total is derived from the lines it sums; resolve those lines first.";
    case "UNKNOWN_ISIN":
      return "The security is not in the instrument master. Add the instrument first.";
    case "MISSING_IN_TWIN":
      return "A position cannot be created from a statement.";
    case "MISSING_IN_DOC":
      return "The Twin holds it but the document omits it; the statement may be partial.";
    case "NEW":
      return docType === "KYC_FORM" ? "The Twin has no field for it yet." : "Nothing in the Twin to update.";
    default:
      return "Not a change that can be taken from a document.";
  }
}

export async function proposeFromDocument(p: Principal, documentId: string, lineKeys?: string[]): Promise<ProposalResult> {
  const doc = await getDocument(documentId.toUpperCase());
  if (!doc) throw new Error(`No document ${documentId}.`);
  if (!(await canSeeDocument(p, doc))) throw new AccessDenied(`${p.name} (${p.roleName}) is not authorised to open ${doc.id}.`);
  if (!doc.extraction) throw new Error(`${doc.id} has not been extracted.`);
  const open = (await listApprovals({ status: "PENDING", linkedDocId: doc.id }))[0];
  if (open) throw new AlreadyProposed(open.id);

  const matched = await matchDocument(doc.extraction);
  const cmp = await compareExtraction(doc.id, doc.fileName, doc.extraction, matched);
  const inv = matched.investor;
  const changes: ChangeInput[] = [];
  const applies: ProposalResult["applies"] = [];
  const notApplied: ProposalResult["notApplied"] = [];
  const wanted = lineKeys ? new Set(lineKeys) : null;
  if (wanted) for (const k of wanted) if (!cmp.lines.some((l) => l.key === k)) throw new Error(`The document has no line ${k}.`);
  let sensitive = false;

  if (isWalletDoc(doc.docType)) {
    // held-away documents (whole wallet): new products, SIPs, instalments and cash flows, and differences on records the Twin has
    const w = await walletChanges(doc.id, doc.extraction, cmp.lines, inv?.id ?? null, cmp.asOf, wanted);
    changes.push(...w.changes);
    applies.push(...w.applies);
    notApplied.push(...w.notApplied);
    sensitive = w.sensitive;
  }

  for (const l of isWalletDoc(doc.docType) ? [] : cmp.lines) {
    if (l.status === "MATCH") continue;
    if (wanted && !wanted.has(l.key)) continue;
    let ch: ChangeInput | null = null;

    if (doc.docType === "KYC_FORM" && inv && l.status === "FIELD_DIFF" && KYC_COLUMNS[l.field]) {
      ch = { op: "UPDATE", table: "investor_master", key: { investor_id: inv.id }, field: KYC_COLUMNS[l.field], newValue: l.extracted };
      if (KYC_SENSITIVE.has(l.field)) sensitive = true;
    } else if (doc.docType === "FINANCIAL_PROFILE_XLSX" && inv && l.status === "FIELD_DIFF" && cmp.asOf) {
      const [row] = await q<any>(
        "SELECT source_id FROM investor_financial_profile WHERE investor_id = $1 AND as_of_date = $2::date ORDER BY CASE source_id WHEN 'SRC_CRM' THEN 1 WHEN 'SRC_UPLOAD' THEN 2 ELSE 3 END LIMIT 1",
        [inv.id, cmp.asOf],
      );
      if (row) ch = { op: "UPDATE", table: "investor_financial_profile", key: { investor_id: inv.id, as_of_date: cmp.asOf, source_id: row.source_id }, field: l.field, newValue: l.extracted };
    } else if ((doc.docType === "CAS_STATEMENT" || doc.docType === "CUSTODIAN_STATEMENT") && l.status === "MISSING_IN_TWIN" && (l.field === "dividend" || l.field === "interest")) {
      const [acc, symbol, , date] = l.key.split("|");
      const [a] = await q<any>("SELECT portfolio_id, investor_id FROM account_master WHERE account_id = $1", [acc]);
      const [ins] = await q<any>("SELECT isin FROM instrument_master WHERE symbol = $1", [symbol]);
      if (a) {
        const used = changes.filter((c) => c.table === "transactions").length;
        const txnId = `TXN${String(Number((await nextTxnId()).slice(3)) + used).padStart(6, "0")}`;
        const amount = Number(l.extracted);
        const section = doc.extraction.accounts.find((s) => s.accountId === acc);
        const t = section?.transactions.find((x) => x.symbol === symbol && x.date === date && x.type.toLowerCase() === l.field);
        ch = {
          op: "INSERT",
          table: "transactions",
          key: { txn_id: txnId },
          row: {
            txn_id: txnId, account_id: acc, portfolio_id: a.portfolio_id, investor_id: a.investor_id, trade_date: date, settlement_date: date, txn_type: l.field.toUpperCase(),
            isin: ins?.isin ?? null, symbol, quantity: t?.qty ?? null, gross_amount: amount, brokerage: 0, stt: 0, stamp_duty: 0, exchange_charges: 0, gst: 0, tds: 0, net_amount: amount,
            narration: `Accepted from ${doc.fileName} (${doc.id})`, source_id: "SRC_UPLOAD", source_txn_ref: doc.id,
          },
        };
      }
    }

    if (ch) {
      changes.push(ch);
      applies.push({ key: l.key, label: l.label, from: l.twin, to: l.extracted });
    } else notApplied.push({ key: l.key, label: l.label, reason: whyNot(l, doc.docType) });
  }

  if (!changes.length) throw new NothingToApply(applies.length || notApplied.length ? `Nothing in ${doc.fileName} can be applied from a document. ${notApplied.map((n) => `${n.label}: ${n.reason}`).slice(0, 3).join(" ")}` : `${doc.fileName} matches the Twin: there is nothing to apply.`);

  const isStatement = doc.docType === "CAS_STATEMENT" || doc.docType === "CUSTODIAN_STATEMENT" || isWalletDoc(doc.docType);
  const actionType = isStatement ? "DOCUMENT_EXTRACTION_ACCEPT" : "CONFLICT_RESOLUTION";
  const r = await proposeChange(p, {
    title: `Apply ${applies.length} value${applies.length === 1 ? "" : "s"} from ${doc.fileName}`,
    sourceType: "DOCUMENT",
    sourceRef: doc.id,
    changes,
    approvalAction: actionType,
    subjectType: "DOCUMENT",
    subjectId: doc.id,
    approvalPayload: { documentId: doc.id, uploader: doc.uploadedBy, lineKeys: applies.map((a) => a.key), investorId: inv?.id ?? null },
    requiredApproverRoles: sensitive ? ["ROLE_COMPLIANCE"] : undefined,
  });
  await setDocumentStatus(doc.id, "PROPOSED");
  const [ap] = await listApprovals({ linkedDocId: doc.id });
  return { documentId: doc.id, changeSetId: r.changeSetId, approvalRequestId: r.approvalRequestId!, actionType, approverRoles: ap?.approverRoles ?? [], applies, notApplied };
}

// A decision moves the document on: approved and applied, or rejected.
onApprovalResolved(async (req, outcome) => {
  if (req.subjectType !== "DOCUMENT" || !req.linkedDocId) return;
  await setDocumentStatus(req.linkedDocId, outcome === "APPROVED" ? "APPLIED" : "REJECTED");
});

export { can };
