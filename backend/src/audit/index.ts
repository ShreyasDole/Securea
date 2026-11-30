// Audit trail (who tried to do what, and whether it was allowed) and activity feed (what changed).
// Writes go to schema `app`; reads union them with the seeded CSV rows (see routes/workbench.ts).
import { q } from "../db/client.js";
import type { Principal } from "../auth/principal.js";

export type AuditOutcome = "ALLOWED" | "DENIED" | "BLOCKED";

export interface AuditInput {
  action: string;
  entityType?: string;
  entityId?: string;
  outcome: AuditOutcome;
  reason?: string;
}

export async function recordAudit(p: Pick<Principal, "userId" | "role"> | null, a: AuditInput): Promise<string> {
  const [r] = await q<{ audit_id: string }>(
    `INSERT INTO app.audit_events (user_id, role_id, action, entity_type, entity_id, outcome, reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING audit_id`,
    [p?.userId ?? null, p?.role ?? null, a.action, a.entityType ?? null, a.entityId ?? null, a.outcome, a.reason ?? null],
  );
  return r.audit_id;
}

export interface ActivityInput {
  actorType: "USER" | "SYSTEM" | "AGENT";
  actorUserId?: string;
  activityType: string;
  entityType?: string;
  entityId?: string;
  summary: string;
}

export async function recordActivity(a: ActivityInput): Promise<string> {
  const [r] = await q<{ activity_id: string }>(
    `INSERT INTO app.activity_events (actor_type, actor_user_id, activity_type, entity_type, entity_id, summary)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING activity_id`,
    [a.actorType, a.actorUserId ?? null, a.activityType, a.entityType ?? null, a.entityId ?? null, a.summary],
  );
  return r.activity_id;
}

/** Never let an audit failure break the user's request; log it instead. */
export async function safeAudit(p: Pick<Principal, "userId" | "role"> | null, a: AuditInput) {
  try {
    await recordAudit(p, a);
  } catch (e: any) {
    console.error("audit write failed:", e.message);
  }
}
