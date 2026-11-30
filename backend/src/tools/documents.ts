// Tools over uploaded documents: find them, read what was extracted, and compare them with the Twin.
// All read-only. Documents carry personal data, so a role without PII access sees none, and everyone else
// sees only documents for investors they cover (or ones they uploaded).
import { AccessDenied, requireCap } from "../auth/principal.js";
import { compareExtraction } from "../documents/compare.js";
import { matchDocument } from "../documents/match.js";
import { canSeeDocument, getDocument, listDocuments, type FullDoc, type StoredDoc } from "../documents/store.js";
import type { CompareResult, DocType } from "../documents/types.js";
import type { Block, Source } from "../blocks.js";
import type { ToolCtx, ToolDef } from "./types.js";

const SRC_DOC = (d: { fileName: string; docType: string }): Source => ({ label: "Uploaded document", detail: `${d.fileName} (${d.docType.replace(/_/g, " ").toLowerCase()})` });
const SRC_TWIN: Source = { label: "Financial Twin", detail: "Resolved from connected sources by source priority" };

const TYPES: DocType[] = ["CAS_STATEMENT", "CUSTODIAN_STATEMENT", "KYC_FORM", "FINANCIAL_PROFILE_XLSX"];

const typeFrom = (t?: string): DocType | undefined => {
  if (!t) return undefined;
  const u = t.toUpperCase().replace(/[\s-]+/g, "_");
  return TYPES.find((x) => x === u || x.startsWith(u) || (u === "CAS" && x === "CAS_STATEMENT") || (u === "KYC" && x === "KYC_FORM") || (u === "CUSTODIAN" && x === "CUSTODIAN_STATEMENT") || (u === "FINANCIAL_PROFILE" && x === "FINANCIAL_PROFILE_XLSX"));
};

async function visible(ctx: ToolCtx, docs: StoredDoc[]): Promise<StoredDoc[]> {
  const out: StoredDoc[] = [];
  for (const d of docs) if (await canSeeDocument(ctx.principal, d)) out.push(d);
  return out;
}

/** One document the caller may see, from an id, a file name, or the newest match for investor, account and type. */
async function resolveDocument(args: any, ctx: ToolCtx): Promise<FullDoc> {
  requireCap(ctx.principal, "VIEW_PORTFOLIO_DATA");
  if (!ctx.principal.pii) throw new AccessDenied(`The ${ctx.principal.roleName} role cannot open documents: they contain investor personal data.`);
  let doc: FullDoc | null = null;
  if (args.document_id) {
    doc = await getDocument(String(args.document_id).toUpperCase());
    if (!doc) throw new Error(`No document ${args.document_id}.`);
  } else {
    const found = await listDocuments({
      text: args.file_name ? String(args.file_name) : undefined,
      investorId: args.investor_id,
      accountId: args.account_id,
      type: typeFrom(args.type),
      limit: 20,
    });
    const ok = await visible(ctx, found);
    if (!ok.length) throw new Error("I could not find a matching document that you can open.");
    doc = await getDocument(ok[0].id);
  }
  if (!doc || !(await canSeeDocument(ctx.principal, doc))) throw new AccessDenied(`${ctx.principal.name} (${ctx.principal.roleName}) is not authorised to open ${doc?.id ?? "that document"}.`);
  return doc;
}

const docArgs = {
  document_id: { type: "string", description: "A document id such as D008." },
  file_name: { type: "string", description: "Part of a file name, e.g. CAS_INV003_Oct2026_v2.pdf." },
  investor_id: { type: "string", description: "INVxxx: the newest matching document for this investor." },
  account_id: { type: "string", description: "ACCxxx: the newest document covering this account." },
  type: { type: "string", enum: ["CAS_STATEMENT", "CUSTODIAN_STATEMENT", "KYC_FORM", "FINANCIAL_PROFILE_XLSX"] },
};

const show = (v: string | number | null) => (v == null ? "none" : typeof v === "number" ? v.toLocaleString("en-IN", { maximumFractionDigits: 2 }) : v);

export function documentBlock(doc: FullDoc, r: CompareResult): Block {
  const diffs = r.lines.filter((l) => l.status !== "MATCH");
  const fields = diffs.slice(0, 12).map((l) => ({
    label: l.symbol ? `${l.symbol} ${l.field.replace(/_/g, " ")}` : l.label,
    value: l.status === "MISSING_IN_TWIN" || l.status === "NEW" || l.status === "UNKNOWN_ISIN" ? show(l.extracted) : `${show(l.extracted)} vs ${show(l.twin)}`,
    status: (l.coarse === "NEW" || l.coarse === "UNKNOWN_ENTITY" ? "new" : "mismatch") as "new" | "mismatch",
  }));
  const rest = r.lines.length - diffs.length;
  return {
    type: "document",
    file: doc.fileName,
    docType: doc.docType.replace(/_/g, " ").toLowerCase(),
    period: doc.periodStart && doc.periodEnd ? (doc.periodStart === doc.periodEnd ? doc.periodStart : `${doc.periodStart} to ${doc.periodEnd}`) : (r.asOf ?? ""),
    matched: r.investor ? `${r.investor.name} (${r.investor.id})` : "no investor",
    fields: [...fields, ...(rest > 0 ? [{ label: `${rest} other line${rest === 1 ? "" : "s"}`, value: "match the Twin", status: "match" as const }] : [])],
    documentId: doc.id,
    status: doc.status,
    asOf: r.asOf,
    differences: diffs.map((l) => ({ label: l.label, field: l.field, extracted: l.extracted, twin: l.twin, status: l.status, note: l.note })),
    matchedLines: rest,
    summary: {
      lines: r.summary.lines,
      quantityDiffs: r.summary.quantityDiffs,
      priceDiffs: r.summary.priceDiffs,
      unknownEntities: r.summary.unknownEntities,
      missingInTwin: r.summary.missingInTwin,
      missingInDoc: r.summary.missingInDoc,
      mismatch: r.summary.mismatch,
      newItems: r.summary.newItems,
    },
    notes: r.notes,
    warnings: r.warnings,
  };
}

const compareDocument: ToolDef = {
  name: "compare_document",
  label: (a) => `Comparing ${a.document_id ?? a.file_name ?? "the document"} with the Twin`,
  description:
    "Compares an uploaded statement, KYC form or financial-profile file with the Twin, line by line: quantity and price differences, unknown ISINs, income missing from the ledger, changed KYC or profile fields. Read-only: nothing is written to the Twin. Identify the document by id, file name, or investor/account and type.",
  parameters: { type: "object", properties: docArgs },
  async run(args, ctx) {
    const doc = await resolveDocument(args, ctx);
    if (!doc.extraction) throw new Error(`${doc.id} has not been extracted yet.`);
    // recomputed against today's Twin, never stored: a comparison is a view, not a change
    const matched = await matchDocument(doc.extraction);
    const r = await compareExtraction(doc.id, doc.fileName, doc.extraction, matched);
    return {
      data: {
        document: { id: doc.id, fileName: doc.fileName, type: doc.docType, status: doc.status, uploadedBy: doc.uploadedBy, uploadedAt: doc.uploadedAt },
        investor: r.investor,
        accounts: r.accounts,
        asOf: r.asOf,
        summary: r.summary,
        differences: r.lines.filter((l) => l.status !== "MATCH"),
        notes: r.notes,
        warnings: r.warnings,
        injectionFlagged: !!doc.extraction.injection?.flagged,
        writesNothing: true,
      },
      blocks: [documentBlock(doc, r)],
      sources: [SRC_DOC(doc), SRC_TWIN],
    };
  },
};

const searchDocuments: ToolDef = {
  name: "search_documents",
  label: () => "Searching uploaded documents",
  description: "Lists uploaded documents (statements, KYC forms, profile uploads) with their type, investor, status and upload details. Filter by investor, account, type, status or words in the file name or notes. Only documents the user may open are returned.",
  parameters: {
    type: "object",
    properties: { investor_id: docArgs.investor_id, account_id: docArgs.account_id, type: docArgs.type, status: { type: "string" }, text: { type: "string", description: "Words to look for in the file name, notes, type or investor name." } },
  },
  async run(args, ctx) {
    requireCap(ctx.principal, "VIEW_PORTFOLIO_DATA");
    if (!ctx.principal.pii) throw new AccessDenied(`The ${ctx.principal.roleName} role cannot open documents: they contain investor personal data.`);
    const found = await listDocuments({ investorId: args.investor_id, accountId: args.account_id, type: typeFrom(args.type), status: args.status, text: args.text, limit: 30 });
    const docs = await visible(ctx, found);
    return {
      data: { count: docs.length, documents: docs.map((d) => ({ id: d.id, fileName: d.fileName, type: d.docType, investorId: d.investorId, accounts: d.accountId, status: d.status, period: d.periodStart && d.periodEnd ? `${d.periodStart} to ${d.periodEnd}` : null, uploadedBy: d.uploadedBy, uploadedAt: d.uploadedAt, notes: d.notes })) },
      blocks: docs.length
        ? [{ type: "table", title: "Documents", columns: ["Id", "File", "Type", "Investor", "Status", "Uploaded"], rows: docs.map((d) => [d.id, d.fileName, d.docType.replace(/_/g, " ").toLowerCase(), d.investorId, d.status.toLowerCase(), String(d.uploadedAt).slice(0, 10)]) }]
        : [],
      sources: [{ label: "Uploaded documents", detail: "app.documents" }],
    };
  },
};

const getDocumentTool: ToolDef = {
  name: "get_document",
  label: (a) => `Opening ${a.document_id ?? a.file_name ?? "the document"}`,
  description: "What was extracted from one uploaded document: its type, investor, accounts, period, holdings count, KYC or profile fields. Use compare_document to see how it differs from the Twin.",
  parameters: { type: "object", properties: docArgs },
  async run(args, ctx) {
    const doc = await resolveDocument(args, ctx);
    const ex = doc.extraction;
    const data = {
      id: doc.id,
      fileName: doc.fileName,
      type: doc.docType,
      status: doc.status,
      sha256: doc.sha256,
      uploadedBy: doc.uploadedBy,
      uploadedAt: doc.uploadedAt,
      investorId: doc.investorId,
      accounts: doc.accountId?.split(";") ?? [],
      period: { start: doc.periodStart, end: doc.periodEnd, valuationDate: ex?.valuationDate ?? null },
      recognisedBy: ex?.recognisedBy ?? null,
      sections: (ex?.accounts ?? []).map((a) => ({ account: a.accountId ?? a.clientCode, holdings: a.holdings.length, transactions: a.transactions.length, closingValue: a.closingValue ?? null, cash: a.cash ?? null })),
      fields: ex?.fields ?? {},
      warnings: ex?.warnings ?? [],
      injectionFlagged: !!ex?.injection?.flagged,
      notes: doc.notes,
    };
    return {
      data,
      blocks: [
        {
          type: "facts",
          title: doc.fileName,
          items: [
            { label: "Type", value: doc.docType.replace(/_/g, " ").toLowerCase() },
            { label: "Status", value: doc.status.toLowerCase() },
            { label: "Investor", value: doc.investorId ?? "not matched" },
            { label: "Period", value: doc.periodStart && doc.periodEnd ? `${doc.periodStart} to ${doc.periodEnd}` : "n/a" },
            { label: "Uploaded", value: `${String(doc.uploadedAt).slice(0, 10)} by ${doc.uploadedBy}` },
          ],
        },
      ],
      sources: [SRC_DOC(doc)],
    };
  },
};

export const documentTools: ToolDef[] = [compareDocument, searchDocuments, getDocumentTool];

// Module contract for tools/index.ts
export const TOOLS: ToolDef[] = documentTools;
export const OFFLINE_ROUTES: import("./types.js").OfflineRoute[] = [];
