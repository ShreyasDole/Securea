// Document storage: files by content hash under backend/.uploads, metadata and results in app.documents.
// The app schema survives `npm run load` (which rebuilds only the public schema), so uploads are not lost
// when the dataset is reloaded.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { q } from "../db/client.js";
import { config, ROOT } from "../config.js";
import { accessibleInvestors, type Principal } from "../auth/principal.js";
import { compareExtraction } from "./compare.js";
import { extractDocument } from "./extract/index.js";
import { matchDocument } from "./match.js";
import type { CompareResult, DocType, Extraction } from "./types.js";

export const UPLOAD_DIR = process.env.SECUREA_UPLOAD_DIR ?? path.join(ROOT, ".uploads");

export type DocStatus = "UPLOADED" | "EXTRACTED" | "MATCHED" | "PROPOSED" | "APPLIED" | "REJECTED";

export interface StoredDoc {
  id: string;
  fileName: string;
  sha256: string;
  mime: string;
  size: number;
  uploadedBy: string;
  investorId: string | null;
  accountId: string | null;
  docType: DocType;
  periodStart: string | null;
  periodEnd: string | null;
  status: DocStatus;
  sourceId: string;
  notes: string | null;
  uploadedAt: string;
  createdAt: string;
}

export interface FullDoc extends StoredDoc {
  extraction: Extraction | null;
  compare: CompareResult | null;
}

const COLS = "id, file_name, sha256, mime, size, uploaded_by, investor_id, account_id, doc_type, period_start, period_end, status, source_id, notes, uploaded_at, created_at";

const toDoc = (r: any): StoredDoc => ({
  id: r.id,
  fileName: r.file_name,
  sha256: r.sha256,
  mime: r.mime,
  size: Number(r.size),
  uploadedBy: r.uploaded_by,
  investorId: r.investor_id,
  accountId: r.account_id,
  docType: r.doc_type,
  periodStart: r.period_start,
  periodEnd: r.period_end,
  status: r.status,
  sourceId: r.source_id,
  notes: r.notes,
  uploadedAt: r.uploaded_at,
  createdAt: r.created_at,
});

let ready: Promise<void> | null = null;

/** Creates the app schema if needed and loads the seeded documents once. Safe to call any number of times. */
export function migrateDocuments(): Promise<void> {
  ready ??= (async () => {
    await q("CREATE SCHEMA IF NOT EXISTS app");
    await q(`CREATE TABLE IF NOT EXISTS app.documents (
      id text PRIMARY KEY, file_name text NOT NULL, sha256 text NOT NULL UNIQUE, mime text, size integer,
      uploaded_by text, investor_id text, account_id text, doc_type text NOT NULL, period_start text, period_end text,
      status text NOT NULL, source_id text, notes text, uploaded_at text, created_at text NOT NULL,
      extraction jsonb, compare jsonb)`);
    await q("CREATE INDEX IF NOT EXISTS documents_investor ON app.documents (investor_id)");
    await seedDocuments();
  })().catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}

const sha = (b: Uint8Array) => crypto.createHash("sha256").update(b).digest("hex");
const mimeOf = (name: string) => (/\.pdf$/i.test(name) ? "application/pdf" : /\.xlsx$/i.test(name) ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/octet-stream");

function keep(hash: string, bytes: Uint8Array) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const f = path.join(UPLOAD_DIR, hash);
  if (!fs.existsSync(f)) fs.writeFileSync(f, bytes);
}

async function nextId(): Promise<string> {
  const [r] = await q<{ n: number }>("SELECT COALESCE(MAX(NULLIF(regexp_replace(id, '\\D', '', 'g'), '')::int), 0) AS n FROM app.documents");
  return `D${String(r.n + 1).padStart(3, "0")}`;
}

export interface IngestInput {
  fileName: string;
  bytes: Uint8Array;
  mime?: string;
  uploadedBy: string;
  /** Set by the seed loader to keep the dataset's ids and history. */
  seed?: { id: string; status: DocStatus; uploadedAt: string; sourceId: string; notes: string | null };
  /** Called once the investor is known and before anything is stored. Throw to refuse the file. */
  authorize?: (investorId: string | null) => Promise<void>;
}

export interface IngestResult {
  doc: FullDoc;
  /** The same bytes were uploaded before: the existing document is returned and nothing is stored twice. */
  duplicate: boolean;
}

/** Store, extract, match and compare one file. */
export async function ingestDocument(input: IngestInput): Promise<IngestResult> {
  await migrateDocuments();
  return ingest(input);
}

async function ingest(input: IngestInput): Promise<IngestResult> {
  const hash = sha(input.bytes);
  const [dup] = await q<any>(`SELECT ${COLS}, extraction, compare FROM app.documents WHERE sha256 = $1`, [hash]);
  if (dup) {
    // the same rule as a new file: an existing document is not revealed to someone who may not upload for its investor
    await input.authorize?.(dup.investor_id ?? null);
    return { doc: { ...toDoc(dup), extraction: dup.extraction, compare: dup.compare }, duplicate: true };
  }

  const ex = await extractDocument(input.bytes);
  const matched = await matchDocument(ex);
  await input.authorize?.(matched.investor?.id ?? null);
  keep(hash, input.bytes);
  const cmp = await compareExtraction(input.seed?.id ?? "pending", input.fileName, ex, matched);
  const id = input.seed?.id ?? (await nextId());
  cmp.documentId = id;
  const status: DocStatus = input.seed?.status ?? (ex.docType === "UNKNOWN" ? "UPLOADED" : cmp.lines.length ? "MATCHED" : "EXTRACTED");
  const now = new Date().toISOString();
  await q(
    `INSERT INTO app.documents (id, file_name, sha256, mime, size, uploaded_by, investor_id, account_id, doc_type, period_start, period_end, status, source_id, notes, uploaded_at, created_at, extraction, compare)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18::jsonb)`,
    [
      id, input.fileName, hash, input.mime ?? mimeOf(input.fileName), input.bytes.length, input.uploadedBy,
      matched.investor?.id ?? null, cmp.accounts.length ? cmp.accounts.join(";") : null, ex.docType,
      ex.periodStart ?? null, ex.periodEnd ?? null, status, input.seed?.sourceId ?? "SRC_UPLOAD", input.seed?.notes ?? null,
      input.seed?.uploadedAt ?? now, now, JSON.stringify(ex), JSON.stringify(cmp),
    ],
  );
  const doc = await readDoc(id);
  return { doc: doc!, duplicate: false };
}

/** The dataset's eight documents: loaded once, in the state the CSV describes. */
async function seedDocuments() {
  let rows: any[] = [];
  try {
    rows = await q("SELECT * FROM documents ORDER BY doc_id");
  } catch {
    return; // the dataset is not loaded yet; the next call seeds
  }
  for (const r of rows) {
    const [have] = await q("SELECT 1 FROM app.documents WHERE id = $1", [r.doc_id]);
    if (have) continue;
    const file = path.join(config.dataDir, "documents", r.file_name);
    if (!fs.existsSync(file)) continue;
    const status: DocStatus = r.status === "ACCEPTED" ? "APPLIED" : "MATCHED";
    await ingest({
      fileName: r.file_name,
      bytes: new Uint8Array(fs.readFileSync(file)),
      uploadedBy: r.uploaded_by,
      seed: { id: r.doc_id, status, uploadedAt: String(r.uploaded_at), sourceId: r.source_id, notes: r.notes || null },
    });
  }
}

// ── reads ────────────────────────────────────────────────────────────────────

/** Reads one row without waiting for the migration: the migration itself (seeding) uses this. */
async function readDoc(id: string): Promise<FullDoc | null> {
  const [r] = await q<any>(`SELECT ${COLS}, extraction, compare FROM app.documents WHERE id = $1`, [id]);
  return r ? { ...toDoc(r), extraction: r.extraction, compare: r.compare } : null;
}

export async function getDocument(id: string): Promise<FullDoc | null> {
  await migrateDocuments();
  return readDoc(id);
}

export interface DocFilter {
  investorId?: string;
  type?: DocType;
  status?: DocStatus;
  /** Matches the file name, notes, document type and investor name. */
  text?: string;
  accountId?: string;
  limit?: number;
}

export async function listDocuments(f: DocFilter = {}): Promise<StoredDoc[]> {
  await migrateDocuments();
  const where: string[] = [];
  const p: unknown[] = [];
  const add = (sql: string, v: unknown) => {
    p.push(v);
    where.push(sql.replace("?", `$${p.length}`));
  };
  if (f.investorId) add("d.investor_id = ?", f.investorId);
  if (f.type) add("d.doc_type = ?", f.type);
  if (f.status) add("d.status = ?", f.status);
  if (f.accountId) add("(';' || COALESCE(d.account_id, '') || ';') LIKE ?", `%;${f.accountId};%`);
  if (f.text) {
    p.push(`%${f.text.toLowerCase()}%`);
    const n = p.length;
    where.push(`(lower(d.file_name) LIKE $${n} OR lower(COALESCE(d.notes, '')) LIKE $${n} OR lower(d.doc_type) LIKE $${n} OR lower(COALESCE(i.investor_name, '')) LIKE $${n})`);
  }
  const sql = where.join(" AND ");
  const rows = await q<any>(
    `SELECT ${COLS.split(", ").map((c) => `d.${c}`).join(", ")} FROM app.documents d LEFT JOIN investor_master i ON i.investor_id = d.investor_id
     ${sql ? `WHERE ${sql}` : ""} ORDER BY d.uploaded_at DESC, d.id DESC LIMIT ${Math.min(f.limit ?? 50, 200)}`,
    p,
  );
  return rows.map(toDoc);
}

export function documentBytes(doc: StoredDoc): Uint8Array | null {
  const f = path.join(UPLOAD_DIR, doc.sha256);
  return fs.existsSync(f) ? new Uint8Array(fs.readFileSync(f)) : null;
}

export async function setDocumentStatus(id: string, status: DocStatus): Promise<void> {
  await migrateDocuments();
  await q("UPDATE app.documents SET status = $2 WHERE id = $1", [id, status]);
}

/** Re-runs the comparison against today's Twin and stores it. The status only moves from EXTRACTED to MATCHED. */
export async function refreshCompare(id: string): Promise<CompareResult | null> {
  const doc = await getDocument(id);
  if (!doc?.extraction) return null;
  const ex = doc.extraction;
  const matched = await matchDocument(ex);
  const cmp = await compareExtraction(id, doc.fileName, ex, matched);
  await q("UPDATE app.documents SET compare = $2::jsonb, status = CASE WHEN status = 'EXTRACTED' AND $3 > 0 THEN 'MATCHED' ELSE status END WHERE id = $1", [id, JSON.stringify(cmp), cmp.lines.length]);
  return cmp;
}

// ── access ───────────────────────────────────────────────────────────────────

/** Documents carry personal data. A role without PII access sees none; others see documents for investors they cover. */
export async function canSeeDocument(p: Principal, doc: StoredDoc): Promise<boolean> {
  if (!p.pii) return false;
  if (doc.uploadedBy === p.userId) return true;
  if (!doc.investorId) return false;
  return (await accessibleInvestors(p)).includes(doc.investorId);
}
