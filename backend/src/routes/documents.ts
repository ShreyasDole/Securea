// Document routes: upload (multipart), list, read, compare and download.
//   POST /api/documents                 one or more files; each is stored, extracted, matched and compared
//   GET  /api/documents                 documents the caller may open (?investor_id ?account_id ?type ?status ?text)
//   GET  /api/documents/:id             metadata, extraction summary and the stored comparison
//   GET  /api/documents/:id/compare     the comparison, recomputed against the Twin now
//   GET  /api/documents/:id/file        the original file, for preview
import { intParam } from "./validate.js";
import type { FastifyInstance } from "fastify";
import { principalOf } from "../auth/request.js";
import { AccessDenied, accessibleInvestors, requireCap, type Principal } from "../auth/principal.js";
import { compareExtraction } from "../documents/compare.js";
import { matchDocument } from "../documents/match.js";
import { canSeeDocument, documentBytes, getDocument, ingestDocument, listDocuments, type StoredDoc } from "../documents/store.js";
import type { DocType } from "../documents/types.js";
import { AlreadyProposed, NothingToApply, proposeFromDocument } from "../documents/propose.js";
import { getChangeSet, lineageForSource, listApprovals } from "../documents/write-layer.js";

const MAX_BYTES = 25 * 1024 * 1024;
const ALLOWED = /\.(pdf|xlsx)$/i;

const summary = (d: StoredDoc) => ({ id: d.id, fileName: d.fileName, docType: d.docType, status: d.status, investorId: d.investorId, accounts: d.accountId?.split(";") ?? [], uploadedBy: d.uploadedBy, uploadedAt: d.uploadedAt, size: d.size });

async function open(p: Principal, id: string) {
  if (!p.pii) throw new AccessDenied(`The ${p.roleName} role cannot open documents: they contain investor personal data.`);
  const doc = await getDocument(id.toUpperCase());
  if (!doc) return null;
  if (!(await canSeeDocument(p, doc))) throw new AccessDenied(`${p.name} (${p.roleName}) is not authorised to open ${doc.id}.`);
  return doc;
}

export function registerDocumentRoutes(app: FastifyInstance, principalOf: (req: any) => Promise<Principal>) {
  app.post("/api/documents", async (req, reply) => {
    const p = await principalOf(req);
    requireCap(p, "UPLOAD_DATA");
    if (!req.isMultipart()) return reply.code(400).send({ error: "Send the files as multipart/form-data." });

    const covered = new Set(await accessibleInvestors(p));
    const results: any[] = [];
    for await (const part of req.parts()) {
      if (part.type !== "file") continue;
      const name = part.filename || "upload";
      let bytes: Buffer;
      try {
        bytes = await part.toBuffer();
      } catch (e: any) {
        results.push({ fileName: name, error: e.code === "FST_REQ_FILE_TOO_LARGE" ? `Larger than ${MAX_BYTES / 1024 / 1024} MB.` : e.message });
        continue;
      }
      if (!ALLOWED.test(name)) {
        results.push({ fileName: name, error: "Only PDF and xlsx files are accepted." });
        continue;
      }
      if (!bytes.length) {
        results.push({ fileName: name, error: "The file is empty." });
        continue;
      }
      const isPdf = /\.pdf$/i.test(name);
      const magicOk = isPdf ? bytes.subarray(0, 4).toString("latin1") === "%PDF" : bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
      if (!magicOk) {
        results.push({ fileName: name, error: "The file content does not match its extension." });
        continue;
      }
      try {
        const { doc, duplicate } = await ingestDocument({
          fileName: name,
          bytes: new Uint8Array(bytes),
          uploadedBy: p.userId,
          // a file about an investor the uploader does not cover is refused before anything is stored
          authorize: async (investorId) => {
            if (investorId && !covered.has(investorId)) throw new AccessDenied(`${p.name} (${p.roleName}) is not authorised to upload documents for investor ${investorId}.`);
          },
        });
        results.push({ ...summary(doc), duplicate, comparison: doc.compare?.summary ?? null, warnings: doc.compare?.warnings ?? [] });
      } catch (e: any) {
        if (e instanceof AccessDenied) results.push({ fileName: name, error: e.message, denied: true });
        else throw e;
      }
    }
    if (!results.length) return reply.code(400).send({ error: "No file was sent." });
    return reply.code(results.every((r) => r.error) ? 422 : 201).send({ documents: results });
  });

  app.get("/api/documents", async (req) => {
    const p = await principalOf(req);
    if (!p.pii) throw new AccessDenied(`The ${p.roleName} role cannot open documents: they contain investor personal data.`);
    const qs = req.query as Record<string, string | undefined>;
    const found = await listDocuments({ investorId: qs.investor_id, accountId: qs.account_id, type: qs.type as DocType | undefined, status: qs.status as any, text: qs.text, limit: intParam(qs.limit, "limit", { def: 50, min: 1, max: 500 }) });
    const out: StoredDoc[] = [];
    for (const d of found) if (await canSeeDocument(p, d)) out.push(d);
    return out.map(summary);
  });

  app.get("/api/documents/:id", async (req, reply) => {
    const p = await principalOf(req);
    const doc = await open(p, (req.params as any).id);
    if (!doc) return reply.code(404).send({ error: "No such document." });
    const ex = doc.extraction;
    return {
      ...summary(doc),
      period: { start: doc.periodStart, end: doc.periodEnd },
      notes: doc.notes,
      recognisedBy: ex?.recognisedBy ?? null,
      identifiers: ex?.identifiers ?? {},
      fields: ex?.fields ?? {},
      warnings: ex?.warnings ?? [],
      injectionFlagged: !!ex?.injection?.flagged,
      comparison: doc.compare ? { asOf: doc.compare.asOf, summary: doc.compare.summary } : null,
    };
  });

  app.get("/api/documents/:id/compare", async (req, reply) => {
    const p = await principalOf(req);
    const doc = await open(p, (req.params as any).id);
    if (!doc) return reply.code(404).send({ error: "No such document." });
    if (!doc.extraction) return reply.code(409).send({ error: "The document has not been extracted." });
    return compareExtraction(doc.id, doc.fileName, doc.extraction, await matchDocument(doc.extraction));
  });

  // Turn the differences that are safe to take from a document into a proposal that needs approval.
  app.post("/api/documents/:id/propose", async (req, reply) => {
    const p = await principalOf(req);
    const doc = await open(p, (req.params as any).id);
    if (!doc) return reply.code(404).send({ error: "No such document." });
    const body = (req.body ?? {}) as { lineKeys?: string[] };
    try {
      return reply.code(201).send(await proposeFromDocument(p, doc.id, body.lineKeys));
    } catch (e: any) {
      if (e instanceof AlreadyProposed) return reply.code(409).send({ error: e.message, approvalRequestId: e.approvalRequestId });
      if (e instanceof NothingToApply) return reply.code(422).send({ error: e.message });
      if (e instanceof AccessDenied) throw e;
      return reply.code(400).send({ error: e.message });
    }
  });

  // The proposals raised from this document, newest first, with what each would change.
  app.get("/api/documents/:id/proposals", async (req, reply) => {
    const p = await principalOf(req);
    const doc = await open(p, (req.params as any).id);
    if (!doc) return reply.code(404).send({ error: "No such document." });
    const out = [];
    for (const a of await listApprovals({ linkedDocId: doc.id })) out.push({ ...a, canDecide: a.status === "PENDING" && a.approverRoles.includes(p.role) && a.requestedBy !== p.userId && a.payload?.uploader !== p.userId, changeSet: a.changeSetId ? await getChangeSet(a.changeSetId) : null });
    return out;
  });

  // Where did values that came from this document end up?
  app.get("/api/documents/:id/lineage", async (req, reply) => {
    const p = await principalOf(req);
    const doc = await open(p, (req.params as any).id);
    if (!doc) return reply.code(404).send({ error: "No such document." });
    return lineageForSource("DOCUMENT", doc.id);
  });

  app.get("/api/documents/:id/file", async (req, reply) => {
    const p = await principalOf(req);
    const doc = await open(p, (req.params as any).id);
    if (!doc) return reply.code(404).send({ error: "No such document." });
    const bytes = documentBytes(doc);
    if (!bytes) return reply.code(404).send({ error: "The stored file is missing." });
    return reply
      .header("Content-Type", /\.pdf$/i.test(doc.fileName) ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .header("Content-Disposition", `attachment; filename="${doc.fileName.replace(/[^A-Za-z0-9._ -]/g, "_")}"`)
      .header("Content-Security-Policy", "sandbox")
      .header("X-Content-Type-Options", "nosniff")
      .send(Buffer.from(bytes));
  });
}

export { MAX_BYTES };

export async function register(app: FastifyInstance) {
  registerDocumentRoutes(app, principalOf);
}
