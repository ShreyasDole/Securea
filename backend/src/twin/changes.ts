// The Twin write layer (the ONE write layer: documents, Create Twin, manual and agent edits all come through here).
// Every change to Twin data is a change set:
//   proposeChange  -> records the intended edits (with old values) and, if required, an approval request
//   applyChangeSet -> writes them to the public tables in one transaction and records field lineage
//   replayAppliedChanges -> re-applies approved edits after `npm run load` rebuilds public from CSVs
// Change set ids come from the sequence app.change_set_seq (migration 009). Nothing else should write to public tables.
import { getDb, q, type Tx } from "../db/client.js";
import type { Principal } from "../auth/principal.js";
import { AccessDenied } from "../auth/principal.js";
import { recordActivity, recordAudit } from "../audit/index.js";

export type SourceType = "DOCUMENT" | "MANUAL" | "SYNC" | "AGENT" | "TWIN_CREATE";
export type ChangeOp = "UPDATE" | "INSERT" | "DELETE";

export interface ChangeInput {
  op: ChangeOp;
  table: string;
  /** Identifies the row: { investor_id: "INV008" } or a composite key. For INSERT, the key of the new row. */
  key: Record<string, string>;
  /** UPDATE only. */
  field?: string;
  /** UPDATE only. */
  newValue?: unknown;
  /** INSERT only: the full row. */
  row?: Record<string, unknown>;
}

export interface ProposeInput {
  title: string;
  sourceType: SourceType;
  sourceRef?: string;
  changes: ChangeInput[];
  /** approval_policies.action_type. When set, an approval request is created and the set waits for it. */
  approvalAction?: string;
  /** Extra data stored on the approval request. */
  approvalPayload?: Record<string, unknown>;
  /** Approval subject (defaults to the change set itself). */
  subjectType?: string;
  subjectId?: string;
  /** Overrides the policy's approver roles. */
  requiredApproverRoles?: string[];
  /** Document the change came from (defaults to sourceRef for DOCUMENT sources). */
  linkedDocId?: string;
}

export interface LineageRow {
  table_name: string;
  key: Record<string, string>;
  field: string;
  value: unknown;
  source_type: string;
  source_ref: string | null;
  change_set_id: string | null;
  recorded_at: string;
}

const IDENT = /^[a-z_][a-z0-9_]*$/;

function ident(name: string): string {
  if (!IDENT.test(name)) throw Object.assign(new Error(`Invalid identifier: ${name}`), { statusCode: 400 });
  return `"${name}"`;
}

async function columnsOf(table: string): Promise<Set<string>> {
  const rows = await q<{ column_name: string }>(
    "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
    [table],
  );
  if (rows.length === 0) throw Object.assign(new Error(`Unknown Twin table: ${table}`), { statusCode: 400 });
  return new Set(rows.map((r) => r.column_name));
}

function whereKey(key: Record<string, string>, startAt: number): { sql: string; params: string[] } {
  const cols = Object.keys(key);
  if (cols.length === 0) throw new Error("A change needs a key");
  return {
    sql: cols.map((c, i) => `${ident(c)}::text = $${startAt + i}`).join(" AND "),
    params: cols.map((c) => String(key[c])),
  };
}

async function validate(c: ChangeInput) {
  const cols = await columnsOf(c.table);
  for (const k of Object.keys(c.key)) if (!cols.has(k)) throw new Error(`${c.table} has no column ${k}`);
  if (c.op === "UPDATE") {
    if (!c.field || !cols.has(c.field)) throw new Error(`${c.table} has no column ${c.field}`);
  }
  if (c.op === "INSERT") {
    if (!c.row) throw new Error("INSERT needs a row");
    for (const k of Object.keys(c.row)) if (!cols.has(k)) throw new Error(`${c.table} has no column ${k}`);
  }
}

async function currentRow(table: string, key: Record<string, string>): Promise<Record<string, unknown> | null> {
  const w = whereKey(key, 1);
  const rows = await q<Record<string, unknown>>(`SELECT * FROM public.${ident(table)} WHERE ${w.sql} LIMIT 2`, w.params);
  if (rows.length > 1) throw new Error(`Key ${JSON.stringify(key)} matches more than one row in ${table}`);
  return rows[0] ?? null;
}

export async function proposeChange(p: Principal, input: ProposeInput): Promise<{ changeSetId: string; approvalRequestId?: string }> {
  if (input.changes.length === 0) throw new Error("A change set needs at least one change");
  const resolved: { c: ChangeInput; old: unknown }[] = [];
  for (const c of input.changes) {
    await validate(c);
    const row = await currentRow(c.table, c.key);
    if ((c.op === "UPDATE" || c.op === "DELETE") && !row) throw new Error(`No ${c.table} row for ${JSON.stringify(c.key)}`);
    if (c.op === "INSERT" && row) throw new Error(`${c.table} already has a row for ${JSON.stringify(c.key)}`);
    resolved.push({ c, old: c.op === "UPDATE" ? row![c.field!] : c.op === "DELETE" ? row : null });
  }

  const db = await getDb();
  const id = await db.transaction(async (tx) => {
    const { rows } = await tx.query<{ id: string }>("SELECT 'CS-' || lpad(nextval('app.change_set_seq')::text, 6, '0') AS id");
    const id = rows[0].id;
    await tx.query(
      "INSERT INTO app.change_sets (id, title, source_type, source_ref, status, created_by) VALUES ($1, $2, $3, $4, 'PROPOSED', $5)",
      [id, input.title, input.sourceType, input.sourceRef ?? null, p.userId],
    );
    for (const { c, old } of resolved) {
      await tx.query(
        "INSERT INTO app.changes (change_set_id, op, table_name, key, field, old_value, new_value, row) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        [id, c.op, c.table, JSON.stringify(c.key), c.field ?? null, JSON.stringify(old ?? null), JSON.stringify(c.newValue ?? null), c.row ? JSON.stringify(c.row) : null],
      );
    }
    return id;
  });

  let approvalRequestId: string | undefined;
  if (input.approvalAction) {
    const { requestApproval } = await import("../approvals/index.js");
    approvalRequestId = await requestApproval(p, {
      actionType: input.approvalAction,
      subjectType: input.subjectType ?? "CHANGE_SET",
      subjectId: input.subjectId ?? id,
      payload: { title: input.title, sourceType: input.sourceType, sourceRef: input.sourceRef, changes: input.changes.length, ...(input.approvalPayload ?? {}) },
      changeSetId: id,
      linkedDocId: input.linkedDocId ?? (input.sourceType === "DOCUMENT" ? input.sourceRef : undefined),
      requiredApproverRoles: input.requiredApproverRoles,
    });
    await q("UPDATE app.change_sets SET approval_request_id = $1 WHERE id = $2", [approvalRequestId, id]);
  }

  await recordAudit(p, { action: "PROPOSE_TWIN_CHANGE", entityType: "CHANGE_SET", entityId: id, outcome: "ALLOWED", reason: input.title });
  await recordActivity({
    actorType: input.sourceType === "AGENT" ? "AGENT" : "USER",
    actorUserId: p.userId,
    activityType: "TWIN_CHANGE_PROPOSED",
    entityType: "CHANGE_SET",
    entityId: id,
    summary: `${input.title} (${input.changes.length} change${input.changes.length === 1 ? "" : "s"}${approvalRequestId ? `, awaiting approval ${approvalRequestId}` : ""})`,
  });
  return { changeSetId: id, approvalRequestId };
}

async function writeChange(tx: Tx, c: { op: ChangeOp; table_name: string; key: Record<string, string>; field: string | null; new_value: unknown; row: Record<string, unknown> | null }) {
  const t = `public.${ident(c.table_name)}`;
  if (c.op === "UPDATE") {
    const w = whereKey(c.key, 2);
    const r = await tx.query(`UPDATE ${t} SET ${ident(c.field!)} = $1 WHERE ${w.sql}`, [c.new_value, ...w.params]);
    return r.affectedRows ?? 0;
  }
  if (c.op === "DELETE") {
    const w = whereKey(c.key, 1);
    const r = await tx.query(`DELETE FROM ${t} WHERE ${w.sql}`, w.params);
    return r.affectedRows ?? 0;
  }
  const cols = Object.keys(c.row ?? {});
  const r = await tx.query(
    `INSERT INTO ${t} (${cols.map(ident).join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})`,
    cols.map((k) => c.row![k]),
  );
  return r.affectedRows ?? 1;
}

interface StoredChange {
  op: ChangeOp;
  table_name: string;
  key: Record<string, string>;
  field: string | null;
  new_value: unknown;
  row: Record<string, unknown> | null;
}

/**
 * Applies a change set inside the caller's transaction. The change set row is locked (FOR UPDATE) and its status
 * checked under the lock, so a set is applied exactly once even when two callers race. Returns false when it was
 * already applied. `approved: true` is passed by the approvals module, which holds the approval request's lock.
 */
export async function applyChangeSetTx(tx: Tx, p: Principal, changeSetId: string, opts: { approved?: boolean } = {}): Promise<boolean> {
  const { rows } = await tx.query<any>("SELECT * FROM app.change_sets WHERE id = $1 FOR UPDATE", [changeSetId]);
  const cs = rows[0];
  if (!cs) throw new Error(`No change set ${changeSetId}`);
  if (cs.status === "APPLIED") return false;
  if (cs.status === "REJECTED") throw new Error(`Change set ${changeSetId} was rejected`);
  if (cs.approval_request_id && cs.status !== "APPROVED" && !opts.approved) {
    throw new AccessDenied(`Change set ${changeSetId} is waiting for approval ${cs.approval_request_id}`);
  }
  const changes = (await tx.query<StoredChange>("SELECT op, table_name, key, field, new_value, row FROM app.changes WHERE change_set_id = $1 ORDER BY id", [changeSetId])).rows;
  for (const c of changes) {
    const n = await writeChange(tx, c);
    if (n === 0) throw new Error(`Change to ${c.table_name} ${JSON.stringify(c.key)} matched no row; the Twin changed since it was proposed`);
    const fields: [string, unknown][] = c.op === "UPDATE" ? [[c.field!, c.new_value]] : c.op === "INSERT" ? Object.entries(c.row ?? {}) : [];
    for (const [field, value] of fields) {
      await tx.query(
        "INSERT INTO app.field_lineage (table_name, key, field, value, source_type, source_ref, change_set_id) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        [c.table_name, JSON.stringify(c.key), field, JSON.stringify(value ?? null), cs.source_type, cs.source_ref, changeSetId],
      );
    }
  }
  // clock_timestamp(), not now(): replay order must follow the real order of applies, even within one transaction
  await tx.query("UPDATE app.change_sets SET status = 'APPLIED', applied_at = clock_timestamp(), applied_seq = nextval('app.change_set_apply_seq') WHERE id = $1", [changeSetId]);
  await tx.query(
    "INSERT INTO app.audit_events (user_id, role_id, action, entity_type, entity_id, outcome, reason) VALUES ($1, $2, 'APPLY_TWIN_CHANGE', 'CHANGE_SET', $3, 'ALLOWED', $4)",
    [p.userId, p.role, changeSetId, cs.title],
  );
  await tx.query(
    "INSERT INTO app.activity_events (actor_type, actor_user_id, activity_type, entity_type, entity_id, summary) VALUES ('USER', $1, 'TWIN_CHANGE_APPLIED', 'CHANGE_SET', $2, $3)",
    [p.userId, changeSetId, `${cs.title} applied to the Twin`],
  );
  return true;
}

/** Applies an approved (or approval-free) change set in its own transaction. */
export async function applyChangeSet(p: Principal, changeSetId: string): Promise<void> {
  const db = await getDb();
  await db.transaction((tx) => applyChangeSetTx(tx, p, changeSetId));
}

/** Marks a change set rejected inside the caller's transaction. */
export async function rejectChangeSetTx(tx: Tx, changeSetId: string): Promise<void> {
  await tx.query("UPDATE app.change_sets SET status = 'REJECTED' WHERE id = $1 AND status <> 'APPLIED'", [changeSetId]);
}

/** Marks a change set rejected (called by the approvals module). */
export async function rejectChangeSet(changeSetId: string): Promise<void> {
  await q("UPDATE app.change_sets SET status = 'REJECTED' WHERE id = $1 AND status <> 'APPLIED'", [changeSetId]);
}

/** Marks a change set approved without applying it. */
export async function markApproved(changeSetId: string): Promise<void> {
  await q("UPDATE app.change_sets SET status = 'APPROVED' WHERE id = $1 AND status = 'PROPOSED'", [changeSetId]);
}

/** Re-applies every APPLIED change set in true applied_at order (across all sources). Run after `npm run load` rebuilds public. */
export async function replayAppliedChanges(log: (s: string) => void = () => {}): Promise<{ applied: number; skipped: number }> {
  const sets = await q<{ id: string }>("SELECT id FROM app.change_sets WHERE status = 'APPLIED' ORDER BY applied_seq NULLS LAST, applied_at, id");
  let applied = 0;
  let skipped = 0;
  const db = await getDb();
  for (const s of sets) {
    const changes = await q<StoredChange>("SELECT op, table_name, key, field, new_value, row FROM app.changes WHERE change_set_id = $1 ORDER BY id", [s.id]);
    for (const c of changes) {
      try {
        await db.transaction(async (tx) => {
          const n = await writeChange(tx, c);
          if (n === 0) throw new Error("no matching row");
        });
        applied++;
      } catch (e: any) {
        skipped++;
        log(`  replay ${s.id} ${c.op} ${c.table_name} ${JSON.stringify(c.key)} skipped: ${e.message}`);
      }
    }
  }
  return { applied, skipped };
}

function keyMatches(stored: Record<string, string>, wanted: Record<string, string>) {
  return Object.entries(wanted).every(([k, v]) => String(stored[k]) === String(v));
}

/** Where did a value come from? Newest first. Values never changed through the Twin have no rows (they came from the CSV load). */
export async function lineageFor(table: string, key: Record<string, string>, field?: string): Promise<LineageRow[]> {
  const rows = await q<LineageRow>(
    `SELECT table_name, key, field, value, source_type, source_ref, change_set_id, recorded_at::text AS recorded_at
     FROM app.field_lineage WHERE table_name = $1 AND ($2::text IS NULL OR field = $2) ORDER BY recorded_at DESC, id DESC`,
    [table, field ?? null],
  );
  return rows.filter((r) => keyMatches(r.key, key));
}

/** Every value a source (a document, a Create Twin draft) wrote to the Twin, oldest first. */
export async function lineageForSource(sourceType: string, sourceRef: string): Promise<LineageRow[]> {
  return q<LineageRow>(
    `SELECT table_name, key, field, value, source_type, source_ref, change_set_id, recorded_at::text AS recorded_at
     FROM app.field_lineage WHERE source_type = $1 AND source_ref = $2 ORDER BY recorded_at, id`,
    [sourceType, sourceRef],
  );
}

export interface HistoryEntry {
  changeSetId: string;
  title: string;
  sourceType: string;
  sourceRef: string | null;
  status: string;
  createdBy: string;
  createdAt: string;
  appliedAt: string | null;
  changes: { op: string; table: string; field: string | null; oldValue: unknown; newValue: unknown }[];
}

/** Version history of one Twin record: every change set that touched it. */
export async function historyFor(table: string, key: Record<string, string>): Promise<HistoryEntry[]> {
  const rows = await q<any>(
    `SELECT s.id, s.title, s.source_type, s.source_ref, s.status, s.created_by, s.created_at::text AS created_at, s.applied_at::text AS applied_at,
            c.op, c.table_name, c.key, c.field, c.old_value, c.new_value
     FROM app.changes c JOIN app.change_sets s ON s.id = c.change_set_id
     WHERE c.table_name = $1 ORDER BY s.created_at DESC, c.id`,
    [table],
  );
  const out = new Map<string, HistoryEntry>();
  for (const r of rows) {
    if (!keyMatches(r.key, key)) continue;
    const e = out.get(r.id) ?? {
      changeSetId: r.id,
      title: r.title,
      sourceType: r.source_type,
      sourceRef: r.source_ref,
      status: r.status,
      createdBy: r.created_by,
      createdAt: r.created_at,
      appliedAt: r.applied_at,
      changes: [] as any[],
    };
    e.changes.push({ op: r.op, table: r.table_name, field: r.field, oldValue: r.old_value, newValue: r.new_value });
    out.set(r.id, e);
  }
  return [...out.values()];
}
