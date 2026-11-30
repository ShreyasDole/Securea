// Thin adapters (PF-01): the document and Create Twin code keeps importing from here, but there is now ONE write
// layer (src/twin/changes.ts), ONE approvals system (src/approvals/index.ts) and ONE audit trail (src/audit/index.ts).
// The old app.local_* tables are kept for history; migration 009 copied their rows into the shared tables and
// nothing writes to them any more.
import { ensureSchema } from "../db/migrate.js";
import { q } from "../db/client.js";
import type { Principal } from "../auth/principal.js";
import { recordAudit as auditRecord } from "../audit/index.js";
import * as twin from "../twin/changes.js";

export {
  decideApproval,
  getApproval,
  listApprovals,
  MakerCheckerViolation,
  onApprovalResolved,
  registerApprovalHandler,
  requestApproval,
  type ApprovalRow,
} from "../approvals/index.js";

export type SourceType = twin.SourceType;
export type Op = twin.ChangeOp;
export type ChangeInput = twin.ChangeInput;
export type ProposeInput = twin.ProposeInput;

/** Tables a document or Create Twin change set may write, with the columns that identify a row. Everything else is refused. */
const WRITABLE: Record<string, string[]> = {
  investor_master: ["investor_id"],
  investor_financial_profile: ["investor_id", "as_of_date", "source_id"],
  transactions: ["txn_id"],
  account_master: ["account_id"],
  investor_goals: ["goal_id"],
  investor_preferences: ["preference_id"],
  investor_risk_profile: ["assessment_id"],
  user_permissions: ["permission_id"],
  // Held-away wallet (DI-21..DI-24): four CSV-backed public tables, added with Shreyas's approval. They must stay on this list while
  // this adapter enforces an allowlist. See docs/WALLET_DATA_CONTRACT.md and src/wallet/generate.ts.
  client_products: ["product_id"],
  sip_registry: ["sip_id"],
  sip_instalments: ["instalment_id"],
  cashflow_events: ["event_id"],
};

let ready: Promise<void> | null = null;
export function migrateWriteLayer(): Promise<void> {
  ready ??= ensureSchema().catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}

export async function recordAudit(p: Principal | { userId: string; role: string }, e: { action: string; entityType: string; entityId: string; outcome: "ALLOWED" | "DENIED" | "BLOCKED"; reason?: string }): Promise<void> {
  await auditRecord(p, e);
}

function checkWritable(c: ChangeInput) {
  const keyCols = WRITABLE[c.table];
  if (!keyCols) throw new Error(`Writes to ${c.table} are not allowed.`);
  if (c.op !== "INSERT") for (const k of keyCols) if (c.key[k] == null) throw new Error(`${c.table}: the key needs ${k}.`);
  if (c.op === "UPDATE" && c.field && keyCols.includes(c.field)) throw new Error(`${c.table}: ${c.field} identifies the row and cannot be changed.`);
  if (c.op === "INSERT") for (const k of keyCols) if (c.row?.[k] == null) throw new Error(`${c.table}: the row needs ${k}.`);
}

export async function proposeChange(p: Principal, input: ProposeInput): Promise<{ changeSetId: string; approvalRequestId?: string }> {
  await migrateWriteLayer();
  for (const c of input.changes) checkWritable(c);
  return twin.proposeChange(p, input);
}

export async function applyChangeSet(p: Principal, changeSetId: string): Promise<void> {
  await migrateWriteLayer();
  await twin.applyChangeSet(p, changeSetId);
}

/** Re-applies applied change sets (all sources, in applied order). Returns how many changes were re-applied. */
export async function replayAppliedChanges(): Promise<number> {
  await migrateWriteLayer();
  return (await twin.replayAppliedChanges()).applied;
}

export async function attachApproval(changeSetId: string, approvalRequestId: string): Promise<void> {
  await q("UPDATE app.change_sets SET approval_request_id = $2 WHERE id = $1", [changeSetId, approvalRequestId]);
}

export async function supersedeChangeSet(id: string): Promise<void> {
  await q("UPDATE app.change_sets SET status = 'REJECTED' WHERE id = $1 AND status = 'PROPOSED'", [id]);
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

const camel = (r: twin.LineageRow): LineageRow => ({ table: r.table_name, key: r.key, field: r.field, value: r.value, sourceType: r.source_type, sourceRef: r.source_ref, changeSetId: r.change_set_id ?? "", recordedAt: r.recorded_at });

export async function lineageFor(table: string, key?: Record<string, string>, field?: string): Promise<LineageRow[]> {
  await migrateWriteLayer();
  return (await twin.lineageFor(table, key ?? {}, field)).reverse().map(camel); // oldest first, as before
}

export async function lineageForSource(sourceType: string, sourceRef: string): Promise<LineageRow[]> {
  await migrateWriteLayer();
  return (await twin.lineageForSource(sourceType, sourceRef)).map(camel);
}

export async function getChangeSet(id: string) {
  await migrateWriteLayer();
  const [cs] = await q<any>("SELECT *, created_at::text AS created_at_t, applied_at::text AS applied_at_t FROM app.change_sets WHERE id = $1", [id]);
  if (!cs) return null;
  const changes = await q<any>("SELECT op, table_name, key, field, old_value, new_value, row FROM app.changes WHERE change_set_id = $1 ORDER BY id", [id]);
  return {
    id: cs.id, title: cs.title, sourceType: cs.source_type, sourceRef: cs.source_ref, status: cs.status, approvalRequestId: cs.approval_request_id, createdBy: cs.created_by, createdAt: cs.created_at_t, appliedAt: cs.applied_at_t,
    changes: changes.map((c: any) => ({ op: c.op, table: c.table_name, key: c.key, field: c.field, oldValue: c.old_value, newValue: c.new_value, row: c.row })),
  };
}
