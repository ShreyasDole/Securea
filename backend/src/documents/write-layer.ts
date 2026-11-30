// LOCAL STAND-IN for the shared write layer (Yash's Y1 write layer and Y2 approvals).
//
// The S4 work (document proposals, Create Twin) is written against the interfaces in context.txt:
//   proposeChange / applyChangeSet / replayAppliedChanges / lineageFor, requestApproval / decideApproval /
//   registerApprovalHandler, recordAudit.
// Until those modules are merged into `base` this file implements them over a few app.local_* tables, with the
// same rules (policy roles, maker-checker, SLA, one transaction per apply, lineage). When Yash's modules land,
// replace the bodies below with re-exports from src/twin/changes.ts, src/approvals/index.ts and src/audit/index.ts;
// nothing else in S4 needs to change. The tables are prefixed local_ so they never collide with his schema.
import { getDb, q } from "../db/client.js";
import { AccessDenied, can, type Principal } from "../auth/principal.js";

export type SourceType = "DOCUMENT" | "MANUAL" | "SYNC" | "AGENT" | "TWIN_CREATE";
export type Op = "UPDATE" | "INSERT" | "DELETE";

export interface ChangeInput {
  op: Op;
  table: string;
  key: Record<string, string>;
  field?: string;
  newValue?: unknown;
  row?: Record<string, unknown>;
}

export interface ProposeInput {
  title: string;
  sourceType: SourceType;
  sourceRef?: string;
  changes: ChangeInput[];
  approvalAction?: string;
  /** Extra data stored with the approval request (who uploaded, which lines, ...). */
  approvalPayload?: Record<string, unknown>;
  subjectType?: string;
  subjectId?: string;
  /** Overrides the policy's approver roles, e.g. Compliance only when a KYC status changes. */
  requiredApproverRoles?: string[];
}

/** Tables a change set may write, with the columns that identify a row. Everything else is refused. */
const WRITABLE: Record<string, string[]> = {
  investor_master: ["investor_id"],
  investor_financial_profile: ["investor_id", "as_of_date", "source_id"],
  transactions: ["txn_id"],
  account_master: ["account_id"],
  investor_goals: ["goal_id"],
  investor_preferences: ["preference_id"],
  investor_risk_profile: ["assessment_id"],
  user_permissions: ["permission_id"],
};

export class MakerCheckerViolation extends AccessDenied {
  reason = "MAKER_CHECKER";
}

let ready: Promise<void> | null = null;

export function migrateWriteLayer(): Promise<void> {
  ready ??= (async () => {
    await q("CREATE SCHEMA IF NOT EXISTS app");
    await q(`CREATE TABLE IF NOT EXISTS app.local_change_sets (
      id text PRIMARY KEY, title text, source_type text, source_ref text, status text NOT NULL, approval_request_id text,
      created_by text, created_at text, applied_at text)`);
    await q(`CREATE TABLE IF NOT EXISTS app.local_changes (
      id serial PRIMARY KEY, change_set_id text NOT NULL, op text NOT NULL, table_name text NOT NULL, key jsonb NOT NULL,
      field text, old_value jsonb, new_value jsonb, row jsonb)`);
    await q(`CREATE TABLE IF NOT EXISTS app.local_lineage (
      id serial PRIMARY KEY, table_name text, key jsonb, field text, value jsonb, source_type text, source_ref text, change_set_id text, recorded_at text)`);
    await q(`CREATE TABLE IF NOT EXISTS app.local_approvals (
      id text PRIMARY KEY, policy_id text, action_type text, subject_type text, subject_id text, requested_by text, requester_role text,
      requested_at text, approvals_required int, approver_roles text, status text NOT NULL, decided_at text, decision_note text,
      sla_hours int, linked_doc_id text, payload jsonb, change_set_id text)`);
    await q(`CREATE TABLE IF NOT EXISTS app.local_approval_decisions (
      id serial PRIMARY KEY, request_id text NOT NULL, decider text NOT NULL, decider_role text, decision text NOT NULL, note text, decided_at text)`);
    await q(`CREATE TABLE IF NOT EXISTS app.local_audit (
      id serial PRIMARY KEY, ts text, user_id text, role_id text, action text, entity_type text, entity_id text, outcome text, reason text)`);
  })().catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}

const now = () => new Date().toISOString();
const pad = (n: number, w = 3) => String(n).padStart(w, "0");

// ── audit ────────────────────────────────────────────────────────────────────

export async function recordAudit(p: Principal | { userId: string; role: string }, e: { action: string; entityType: string; entityId: string; outcome: "ALLOWED" | "DENIED" | "BLOCKED"; reason?: string }) {
  await migrateWriteLayer();
  await q("INSERT INTO app.local_audit (ts, user_id, role_id, action, entity_type, entity_id, outcome, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [now(), p.userId, p.role, e.action, e.entityType, e.entityId, e.outcome, e.reason ?? null]);
}

// ── change sets ──────────────────────────────────────────────────────────────

async function columnsOf(table: string, tx?: { query: (s: string, p?: any[]) => Promise<{ rows: any[] }> }): Promise<Set<string>> {
  const run = tx ? (s: string, p: any[]) => tx.query(s, p) : async (s: string, p: any[]) => ({ rows: await q(s, p) });
  const { rows } = await run("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1", [table]);
  return new Set(rows.map((r: any) => r.column_name));
}

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

async function validate(c: ChangeInput) {
  const keyCols = WRITABLE[c.table];
  if (!keyCols) throw new Error(`Writes to ${c.table} are not allowed.`);
  const cols = await columnsOf(c.table);
  if (c.op !== "INSERT") {
    for (const k of keyCols) if (c.key[k] == null) throw new Error(`${c.table}: the key needs ${k}.`);
    for (const k of Object.keys(c.key)) if (!keyCols.includes(k)) throw new Error(`${c.table}: ${k} is not part of the key.`);
  }
  if (c.op === "UPDATE") {
    if (!c.field || !cols.has(c.field)) throw new Error(`${c.table}: unknown column ${c.field}.`);
    if (keyCols.includes(c.field)) throw new Error(`${c.table}: ${c.field} identifies the row and cannot be changed.`);
  }
  if (c.op === "INSERT") {
    if (!c.row) throw new Error(`${c.table}: an insert needs a row.`);
    for (const k of Object.keys(c.row)) if (!cols.has(k)) throw new Error(`${c.table}: unknown column ${k}.`);
    for (const k of keyCols) if (c.row[k] == null) throw new Error(`${c.table}: the row needs ${k}.`);
  }
}

export async function proposeChange(p: Principal, input: ProposeInput): Promise<{ changeSetId: string; approvalRequestId?: string }> {
  await migrateWriteLayer();
  if (!input.changes.length) throw new Error("A change set needs at least one change.");
  for (const c of input.changes) await validate(c);

  const [{ n }] = await q<{ n: number }>("SELECT COALESCE(MAX(NULLIF(regexp_replace(id, '\\D', '', 'g'), '')::int), 0) AS n FROM app.local_change_sets");
  const id = `CS${pad(n + 1)}`;
  await q("INSERT INTO app.local_change_sets (id, title, source_type, source_ref, status, created_by, created_at) VALUES ($1,$2,$3,$4,'PROPOSED',$5,$6)", [id, input.title, input.sourceType, input.sourceRef ?? null, p.userId, now()]);
  for (const c of input.changes) {
    let old: unknown = null;
    if (c.op === "UPDATE") {
      const where = Object.keys(c.key).map((k, i) => `${ident(k)} = $${i + 1}`).join(" AND ");
      const [r] = await q<any>(`SELECT ${ident(c.field!)} AS v FROM ${ident(c.table)} WHERE ${where}`, Object.values(c.key));
      if (!r) throw new Error(`${c.table}: no row with ${JSON.stringify(c.key)}.`);
      old = r.v;
    }
    await q("INSERT INTO app.local_changes (change_set_id, op, table_name, key, field, old_value, new_value, row) VALUES ($1,$2,$3,$4::jsonb,$5,$6::jsonb,$7::jsonb,$8::jsonb)", [
      id, c.op, c.table, JSON.stringify(c.key), c.field ?? null, JSON.stringify(old ?? null), JSON.stringify(c.newValue ?? null), c.row ? JSON.stringify(c.row) : null,
    ]);
  }
  await recordAudit(p, { action: "PROPOSE_CHANGE", entityType: "CHANGE_SET", entityId: id, outcome: "ALLOWED", reason: input.title });

  let approvalRequestId: string | undefined;
  if (input.approvalAction) {
    approvalRequestId = await requestApproval(p, {
      actionType: input.approvalAction,
      subjectType: input.subjectType ?? "CHANGE_SET",
      subjectId: input.subjectId ?? id,
      payload: { ...(input.approvalPayload ?? {}), title: input.title },
      changeSetId: id,
      linkedDocId: input.sourceType === "DOCUMENT" ? input.sourceRef : undefined,
      requiredApproverRoles: input.requiredApproverRoles,
    });
    await q("UPDATE app.local_change_sets SET approval_request_id = $2 WHERE id = $1", [id, approvalRequestId]);
  }
  return { changeSetId: id, approvalRequestId };
}

type Tx = { query: (s: string, p?: any[]) => Promise<{ rows: any[] }> };

async function runChange(tx: Tx, c: { op: string; table_name: string; key: any; field: string | null; new_value: any; row: any }) {
  const t = ident(c.table_name);
  const cols = await columnsOf(c.table_name, tx);
  if (c.op === "UPDATE") {
    const keys = Object.keys(c.key);
    const where = keys.map((k, i) => `${ident(k)} = $${i + 2}`).join(" AND ");
    const touch = cols.has("last_updated") && c.field !== "last_updated" ? `, "last_updated" = '${now()}'` : "";
    const res = await tx.query(`UPDATE ${t} SET ${ident(c.field!)} = $1${touch} WHERE ${where} RETURNING 1`, [c.new_value, ...keys.map((k) => c.key[k])]);
    if (!res.rows.length) throw new Error(`${c.table_name}: the row to update no longer exists.`);
  } else if (c.op === "INSERT") {
    const row = { ...c.row };
    if (cols.has("last_updated") && row.last_updated == null) row.last_updated = now();
    const names = Object.keys(row);
    await tx.query(`INSERT INTO ${t} (${names.map(ident).join(",")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(",")})`, names.map((n) => row[n]));
  } else {
    const keys = Object.keys(c.key);
    await tx.query(`DELETE FROM ${t} WHERE ${keys.map((k, i) => `${ident(k)} = $${i + 1}`).join(" AND ")}`, keys.map((k) => c.key[k]));
  }
}

/** Applies an approved (or approval-free) change set in one transaction, records lineage and marks it APPLIED. */
export async function applyChangeSet(p: Principal | { userId: string; role: string }, changeSetId: string): Promise<void> {
  await migrateWriteLayer();
  const [cs] = await q<any>("SELECT * FROM app.local_change_sets WHERE id = $1", [changeSetId]);
  if (!cs) throw new Error(`No change set ${changeSetId}.`);
  if (cs.status === "APPLIED") return;
  if (cs.status === "REJECTED") throw new Error(`${changeSetId} was rejected and cannot be applied.`);
  const changes = await q<any>("SELECT * FROM app.local_changes WHERE change_set_id = $1 ORDER BY id", [changeSetId]);
  const db = await getDb();
  await db.transaction(async (tx) => {
    for (const c of changes) {
      await runChange(tx as Tx, c);
      const fields = c.op === "UPDATE" ? [[c.field, c.new_value]] : c.op === "INSERT" ? Object.entries(c.row) : [];
      for (const [f, v] of fields)
        await tx.query("INSERT INTO app.local_lineage (table_name, key, field, value, source_type, source_ref, change_set_id, recorded_at) VALUES ($1,$2::jsonb,$3,$4::jsonb,$5,$6,$7,$8)", [
          c.table_name, JSON.stringify(c.op === "INSERT" ? pick(c.row, WRITABLE[c.table_name]) : c.key), f, JSON.stringify(v ?? null), cs.source_type, cs.source_ref, changeSetId, now(),
        ]);
    }
    await tx.query("UPDATE app.local_change_sets SET status = 'APPLIED', applied_at = $2 WHERE id = $1", [changeSetId, now()]);
  });
  await recordAudit(p, { action: "APPLY_CHANGE_SET", entityType: "CHANGE_SET", entityId: changeSetId, outcome: "ALLOWED", reason: cs.title });
}

const pick = (o: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.map((k) => [k, o[k]]));

/** Re-applies every applied change set after the public schema was rebuilt from the CSVs, so approved edits survive a reload. */
export async function replayAppliedChanges(): Promise<number> {
  await migrateWriteLayer();
  const sets = await q<any>("SELECT id FROM app.local_change_sets WHERE status = 'APPLIED' ORDER BY applied_at, id");
  let n = 0;
  for (const cs of sets) {
    const changes = await q<any>("SELECT * FROM app.local_changes WHERE change_set_id = $1 ORDER BY id", [cs.id]);
    const db = await getDb();
    await db.transaction(async (tx) => {
      for (const c of changes) await runChange(tx as Tx, c);
    });
    n++;
  }
  return n;
}

/** Links an approval request to the change set it will apply (used when a draft asks for approval later). */
export async function attachApproval(changeSetId: string, approvalRequestId: string): Promise<void> {
  await q("UPDATE app.local_change_sets SET approval_request_id = $2 WHERE id = $1", [changeSetId, approvalRequestId]);
}

/** Marks a PROPOSED change set as replaced by a newer one (an edited draft). */
export async function supersedeChangeSet(id: string): Promise<void> {
  await q("UPDATE app.local_change_sets SET status = 'REJECTED' WHERE id = $1 AND status = 'PROPOSED'", [id]);
}

export interface LineageRow {
  table: string;
  key: Record<string, string>;
  field: string;
  value: unknown;
  sourceType: string;
  sourceRef: string | null;
  changeSetId: string;
  recordedAt: string;
}

export async function lineageFor(table: string, key?: Record<string, string>, field?: string): Promise<LineageRow[]> {
  await migrateWriteLayer();
  const rows = await q<any>(
    `SELECT * FROM app.local_lineage WHERE table_name = $1 AND ($2::jsonb IS NULL OR key @> $2::jsonb) AND ($3::text IS NULL OR field = $3) ORDER BY id`,
    [table, key ? JSON.stringify(key) : null, field ?? null],
  );
  return rows.map((r) => ({ table: r.table_name, key: r.key, field: r.field, value: r.value, sourceType: r.source_type, sourceRef: r.source_ref, changeSetId: r.change_set_id, recordedAt: r.recorded_at }));
}

export async function lineageForSource(sourceType: string, sourceRef: string): Promise<LineageRow[]> {
  await migrateWriteLayer();
  const rows = await q<any>("SELECT * FROM app.local_lineage WHERE source_type = $1 AND source_ref = $2 ORDER BY id", [sourceType, sourceRef]);
  return rows.map((r) => ({ table: r.table_name, key: r.key, field: r.field, value: r.value, sourceType: r.source_type, sourceRef: r.source_ref, changeSetId: r.change_set_id, recordedAt: r.recorded_at }));
}

export async function getChangeSet(id: string) {
  await migrateWriteLayer();
  const [cs] = await q<any>("SELECT * FROM app.local_change_sets WHERE id = $1", [id]);
  if (!cs) return null;
  const changes = await q<any>("SELECT op, table_name, key, field, old_value, new_value, row FROM app.local_changes WHERE change_set_id = $1 ORDER BY id", [id]);
  return {
    id: cs.id, title: cs.title, sourceType: cs.source_type, sourceRef: cs.source_ref, status: cs.status, approvalRequestId: cs.approval_request_id, createdBy: cs.created_by, createdAt: cs.created_at, appliedAt: cs.applied_at,
    changes: changes.map((c: any) => ({ op: c.op, table: c.table_name, key: c.key, field: c.field, oldValue: c.old_value, newValue: c.new_value, row: c.row })),
  };
}

// ── approvals ────────────────────────────────────────────────────────────────

export interface ApprovalRow {
  id: string;
  policyId: string;
  actionType: string;
  subjectType: string;
  subjectId: string;
  requestedBy: string;
  requestedAt: string;
  approvalsRequired: number;
  approverRoles: string[];
  status: "PENDING" | "APPROVED" | "REJECTED";
  decidedAt: string | null;
  decisionNote: string | null;
  slaHours: number;
  slaBreached: boolean;
  linkedDocId: string | null;
  changeSetId: string | null;
  approvals: { decider: string; decision: string; note: string | null }[];
  payload: Record<string, any>;
  /** Seed rows from the dataset are shown but not decided here. */
  seed?: boolean;
}

const CAPS: Record<string, string[]> = {
  DOCUMENT_EXTRACTION_ACCEPT: ["APPROVE_DOCUMENT_EXTRACTION"],
  CONFLICT_RESOLUTION: ["APPROVE_REQUESTS", "APPROVE_DOCUMENT_EXTRACTION"],
  TWIN_ACTIVATION: ["ACTIVATE_TWIN"],
};
const capsFor = (action: string) => CAPS[action] ?? ["APPROVE_REQUESTS"];

type Handler = (req: ApprovalRow, decider: Principal) => Promise<void>;
const approveHandlers = new Map<string, Handler>();
const resolvedHooks: ((req: ApprovalRow, outcome: "APPROVED" | "REJECTED", decider: Principal) => Promise<void>)[] = [];

/** Runs on APPROVE, before the request is marked approved. The default handler applies the linked change set. */
export function registerApprovalHandler(actionType: string, h: Handler) {
  approveHandlers.set(actionType, h);
}
/** Runs after any final decision (approved or rejected): used to move a document or a draft Twin to its next state. */
export function onApprovalResolved(h: (req: ApprovalRow, outcome: "APPROVED" | "REJECTED", decider: Principal) => Promise<void>) {
  resolvedHooks.push(h);
}

const toRow = (r: any, decisions: any[]): ApprovalRow => {
  const slaMs = Number(r.sla_hours) * 3_600_000;
  const end = r.decided_at ? Date.parse(r.decided_at) : Date.now();
  return {
    id: r.id, policyId: r.policy_id, actionType: r.action_type, subjectType: r.subject_type, subjectId: r.subject_id, requestedBy: r.requested_by, requestedAt: r.requested_at,
    approvalsRequired: r.approvals_required, approverRoles: String(r.approver_roles).split(";").filter(Boolean), status: r.status, decidedAt: r.decided_at, decisionNote: r.decision_note,
    slaHours: r.sla_hours, slaBreached: Date.parse(r.requested_at) + slaMs < end, linkedDocId: r.linked_doc_id, changeSetId: r.change_set_id,
    approvals: decisions.filter((d) => d.decision === "APPROVE").map((d) => ({ decider: d.decider, decision: d.decision, note: d.note })), payload: r.payload ?? {},
  };
};

export async function requestApproval(
  p: Principal,
  a: { actionType: string; subjectType: string; subjectId: string; payload?: Record<string, unknown>; changeSetId?: string; linkedDocId?: string; requiredApproverRoles?: string[] },
): Promise<string> {
  await migrateWriteLayer();
  if (!can(p, "REQUEST_APPROVAL")) {
    await recordAudit(p, { action: "REQUEST_APPROVAL", entityType: a.subjectType, entityId: a.subjectId, outcome: "DENIED", reason: "Role lacks REQUEST_APPROVAL" });
    throw new AccessDenied(`${p.roleName} cannot request approvals.`);
  }
  const [pol] = await q<any>("SELECT * FROM approval_policies WHERE action_type = $1", [a.actionType]);
  if (!pol) throw new Error(`No approval policy for ${a.actionType}.`);
  const requesters = String(pol.requester_roles).split(";");
  if (!requesters.includes("SYSTEM") && !requesters.includes(p.role)) {
    await recordAudit(p, { action: "REQUEST_APPROVAL", entityType: a.subjectType, entityId: a.subjectId, outcome: "DENIED", reason: `${a.actionType} may be requested by ${requesters.join(", ")}` });
    throw new AccessDenied(`${p.roleName} cannot request ${a.actionType}: policy ${pol.policy_id} allows ${requesters.join(", ")}.`);
  }
  const [{ n }] = await q<{ n: number }>(
    `SELECT GREATEST(COALESCE((SELECT MAX(NULLIF(regexp_replace(request_id, '\\D', '', 'g'), '')::int) FROM approval_requests), 0),
                     COALESCE((SELECT MAX(NULLIF(regexp_replace(id, '\\D', '', 'g'), '')::int) FROM app.local_approvals), 0)) AS n`,
  );
  const id = `AR${pad(n + 1)}`;
  const roles = (a.requiredApproverRoles?.length ? a.requiredApproverRoles : String(pol.approver_roles).split(";")).join(";");
  await q(
    `INSERT INTO app.local_approvals (id, policy_id, action_type, subject_type, subject_id, requested_by, requester_role, requested_at, approvals_required, approver_roles, status, sla_hours, linked_doc_id, payload, change_set_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'PENDING',$11,$12,$13::jsonb,$14)`,
    [id, pol.policy_id, a.actionType, a.subjectType, a.subjectId, p.userId, p.role, now(), Number(pol.min_approvers ?? 1), roles, Number(pol.sla_hours ?? 24), a.linkedDocId ?? null, JSON.stringify(a.payload ?? {}), a.changeSetId ?? null],
  );
  await recordAudit(p, { action: "REQUEST_APPROVAL", entityType: a.subjectType, entityId: a.subjectId, outcome: "ALLOWED", reason: `${id} ${a.actionType}` });
  return id;
}

export async function getApproval(id: string): Promise<ApprovalRow | null> {
  await migrateWriteLayer();
  const [r] = await q<any>("SELECT * FROM app.local_approvals WHERE id = $1", [id]);
  if (!r) return null;
  return toRow(r, await q("SELECT * FROM app.local_approval_decisions WHERE request_id = $1 ORDER BY id", [id]));
}

export async function listApprovals(opts: { status?: string; subjectType?: string; subjectId?: string; linkedDocId?: string } = {}): Promise<ApprovalRow[]> {
  await migrateWriteLayer();
  const rows = await q<any>(
    `SELECT * FROM app.local_approvals WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR subject_type = $2) AND ($3::text IS NULL OR subject_id = $3) AND ($4::text IS NULL OR linked_doc_id = $4) ORDER BY id DESC`,
    [opts.status ?? null, opts.subjectType ?? null, opts.subjectId ?? null, opts.linkedDocId ?? null],
  );
  const decisions = await q<any>("SELECT * FROM app.local_approval_decisions ORDER BY id");
  return rows.map((r) => toRow(r, decisions.filter((d) => d.request_id === r.id)));
}

/** Records one decision. The rules, in order: pending, role in the policy, capability, maker-checker, then the count. */
export async function decideApproval(p: Principal, id: string, decision: "APPROVE" | "REJECT", note?: string): Promise<ApprovalRow> {
  const req = await getApproval(id);
  if (!req) throw new Error(`No approval request ${id}.`);
  const deny = async (reason: string, err: AccessDenied) => {
    await recordAudit(p, { action: decision, entityType: "APPROVAL_REQUEST", entityId: id, outcome: "DENIED", reason });
    throw err;
  };
  if (req.status !== "PENDING") throw new Error(`${id} was already ${req.status.toLowerCase()}.`);
  if (!req.approverRoles.includes(p.role)) return deny(`Role ${p.role} is not an approver for ${req.actionType}`, new AccessDenied(`${p.roleName} cannot decide ${req.actionType}: policy ${req.policyId} needs ${req.approverRoles.join(" or ")}.`));
  if (!capsFor(req.actionType).some((c) => can(p, c))) return deny(`Role lacks ${capsFor(req.actionType).join(" or ")}`, new AccessDenied(`${p.roleName} does not have the capability to decide ${req.actionType}.`));
  // maker-checker: never the requester, and for documents never the person who uploaded it
  const uploader = req.payload?.uploader as string | undefined;
  if (p.userId === req.requestedBy || (uploader && p.userId === uploader))
    return deny(`MAKER_CHECKER: approver is the ${p.userId === req.requestedBy ? "requester" : "uploader"}`, new MakerCheckerViolation(`Maker-checker: ${p.name} ${p.userId === req.requestedBy ? "requested this" : "uploaded the document"}, so someone else must decide it.`));
  if (req.approvals.some((a) => a.decider === p.userId)) throw new Error(`${p.name} has already decided ${id}.`);

  await q("INSERT INTO app.local_approval_decisions (request_id, decider, decider_role, decision, note, decided_at) VALUES ($1,$2,$3,$4,$5,$6)", [id, p.userId, p.role, decision, note ?? null, now()]);
  await recordAudit(p, { action: decision, entityType: "APPROVAL_REQUEST", entityId: id, outcome: "ALLOWED", reason: note });

  if (decision === "REJECT") {
    await q("UPDATE app.local_approvals SET status = 'REJECTED', decided_at = $2, decision_note = $3 WHERE id = $1", [id, now(), note ?? null]);
    if (req.changeSetId) await q("UPDATE app.local_change_sets SET status = 'REJECTED' WHERE id = $1 AND status <> 'APPLIED'", [req.changeSetId]);
    const done = (await getApproval(id))!;
    for (const h of resolvedHooks) await h(done, "REJECTED", p);
    return done;
  }
  const after = (await getApproval(id))!;
  if (after.approvals.length < req.approvalsRequired) return after; // still waiting for the second approver
  const handler = approveHandlers.get(req.actionType) ?? (async (r: ApprovalRow, d: Principal) => void (r.changeSetId && (await applyChangeSet(d, r.changeSetId))));
  await handler(after, p);
  await q("UPDATE app.local_approvals SET status = 'APPROVED', decided_at = $2, decision_note = $3 WHERE id = $1", [id, now(), note ?? null]);
  const done = (await getApproval(id))!;
  for (const h of resolvedHooks) await h(done, "APPROVED", p);
  return done;
}
