// Sharing a report with colleagues, and releasing it outside the firm.
//
// Internal share: the owner (or anyone who can open it) points colleagues at a report. Sharing never widens access: each recipient
// must already be able to see what the report covers, so a share cannot hand client data to a role that could not read it.
//
// External release: SECUREA does not send email. A release is a request that Compliance approves (policy AP06, EXTERNAL_REPORT_SHARE,
// through the same approvals queue as everything else, so maker-checker applies: the requester can never approve). Once approved,
// the requester sends the file themselves and records it here, which leaves an audit row. An approval covers one named recipient.
import { AccessDenied, can, type Principal } from "../auth/principal.js";
import { loadPrincipal } from "../auth/principal.js";
import { recordActivity, safeAudit } from "../audit/index.js";
import { q } from "../db/client.js";
import { ensureSchema } from "../db/migrate.js";
import { resolveScope, type ScopeKind } from "../domain/scope.js";
import { getApproval, requestApproval } from "../documents/write-layer.js";
import { openReport } from "./service.js";
import type { StoredReport } from "./types.js";

let ready: Promise<void> | null = null;
export function migrateSharing(): Promise<void> {
  ready ??= (async () => {
    await ensureSchema(); // tables come from src/db/schema/020_report_sharing.sql
  })().catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}

const iso = (v: any) => (v ? new Date(v).toISOString() : null);
const userName = async (id: string | null) => (id ? ((await q<any>("SELECT full_name FROM users WHERE user_id = $1", [id]))[0]?.full_name ?? id) : null);

export type ReleaseState = "PENDING" | "APPROVED" | "REJECTED" | "SENT";
export interface Share { reportId: string; sharedWith: string; sharedWithName: string; sharedBy: string; sharedByName: string; note: string | null; sharedAt: string }
export interface Release {
  id: number; reportId: string; approvalId: string; state: ReleaseState; requestedBy: string; requestedByName: string; requestedAt: string;
  recipientName: string; recipientOrg: string | null; recipientEmail: string; formats: string[]; message: string | null;
  decidedBy: string | null; decidedByName: string | null; decidedAt: string | null; decisionNote: string | null; slaHours: number | null;
  sentAt: string | null; sentByName: string | null; sentNote: string | null; containsClientData: boolean;
}

/** Can this person see what the report covers? Same test openReport applies to a non-owner. */
async function canOpen(p: Principal, r: StoredReport): Promise<boolean> {
  if (r.ownerId === p.userId) return true;
  try {
    const sc = r.spec.scope;
    if (sc?.kind) await resolveScope(p, { kind: sc.kind as ScopeKind, id: sc.id });
    else if (!can(p, "VIEW_PORTFOLIO_DATA")) return false;
    return true;
  } catch {
    return false;
  }
}

// ── internal sharing ─────────────────────────────────────────────────────────

export async function shareReport(p: Principal, reportId: string, userIds: string[], note?: string): Promise<{ shared: Share[]; skipped: { userId: string; reason: string }[] }> {
  await migrateSharing();
  const r = await openReport(p, reportId);
  if (!r) throw new Error(`No report ${reportId}.`);
  const shared: string[] = [];
  const skipped: { userId: string; reason: string }[] = [];
  for (const uid of [...new Set(userIds)]) {
    if (uid === p.userId) { skipped.push({ userId: uid, reason: "That is you." }); continue; }
    let rp: Principal;
    try { rp = await loadPrincipal(uid); } catch { skipped.push({ userId: uid, reason: "No such active user." }); continue; }
    if (!(await canOpen(rp, r))) { skipped.push({ userId: uid, reason: `${rp.name} (${rp.roleName}) cannot see what this report covers, so it cannot be shared with them.` }); continue; }
    await q(
      `INSERT INTO app.report_shares (report_id, shared_by, shared_with, note) VALUES ($1,$2,$3,$4)
       ON CONFLICT (report_id, shared_with) DO UPDATE SET note = EXCLUDED.note, shared_by = EXCLUDED.shared_by, shared_at = now()`,
      [r.id, p.userId, uid, note?.trim() || null],
    );
    shared.push(uid);
  }
  if (shared.length) {
    await safeAudit(p, { action: "REPORT_SHARE", entityType: "REPORT", entityId: r.id, outcome: "ALLOWED", reason: `with ${shared.join(", ")}` });
    await recordActivity({ actorType: "USER", actorUserId: p.userId, activityType: "REPORT_SHARED", entityType: "REPORT", entityId: r.id, summary: `${p.name} shared ${r.title} with ${shared.length} colleague${shared.length === 1 ? "" : "s"}` });
  }
  return { shared: (await sharesOf(p, r.id)).filter((s) => shared.includes(s.sharedWith)), skipped };
}

export async function sharesOf(p: Principal, reportId: string): Promise<Share[]> {
  await migrateSharing();
  const r = await openReport(p, reportId);
  if (!r) return [];
  const rows = await q<any>("SELECT * FROM app.report_shares WHERE report_id = $1 ORDER BY shared_at DESC", [r.id]);
  const out: Share[] = [];
  for (const s of rows) out.push({ reportId: s.report_id, sharedWith: s.shared_with, sharedWithName: (await userName(s.shared_with))!, sharedBy: s.shared_by, sharedByName: (await userName(s.shared_by))!, note: s.note, sharedAt: iso(s.shared_at)! });
  return out;
}

export async function unshareReport(p: Principal, reportId: string, userId: string): Promise<boolean> {
  await migrateSharing();
  const r = await openReport(p, reportId);
  if (!r) return false;
  const [s] = await q<any>("SELECT shared_by FROM app.report_shares WHERE report_id = $1 AND shared_with = $2", [r.id, userId]);
  if (!s) return false;
  if (r.ownerId !== p.userId && s.shared_by !== p.userId && userId !== p.userId) throw new AccessDenied("Only the report's owner, the person who shared it, or the recipient can remove a share.");
  await q("DELETE FROM app.report_shares WHERE report_id = $1 AND shared_with = $2", [r.id, userId]);
  await safeAudit(p, { action: "REPORT_UNSHARE", entityType: "REPORT", entityId: r.id, outcome: "ALLOWED", reason: userId });
  return true;
}

/** Reports colleagues shared with the caller, most recent first. A report whose scope the caller can no longer see is left out. */
export async function sharedWithMe(p: Principal) {
  await migrateSharing();
  const rows = await q<any>(
    `SELECT s.*, r.report_type, r.title, r.scope_label, r.owner_id, r.created_at AS report_created FROM app.report_shares s JOIN app.reports r ON r.report_id = s.report_id
     WHERE s.shared_with = $1 ORDER BY s.shared_at DESC`, [p.userId]);
  const out = [];
  for (const s of rows) {
    const r = await openReport(p, s.report_id).catch(() => null);
    if (!r) continue;
    out.push({ id: s.report_id, type: s.report_type, title: s.title, scopeLabel: s.scope_label, ownerId: s.owner_id, ownerName: await userName(s.owner_id), createdAt: iso(s.report_created), sharedBy: s.shared_by, sharedByName: await userName(s.shared_by), sharedAt: iso(s.shared_at), note: s.note });
  }
  return out;
}

// ── external release ─────────────────────────────────────────────────────────

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function toRelease(row: any, r?: StoredReport | null): Promise<Release> {
  const a = await getApproval(row.approval_id);
  const state: ReleaseState = row.sent_at ? "SENT" : (a?.status as ReleaseState) ?? "PENDING";
  const decision = a?.approvals?.[a.approvals.length - 1];
  return {
    id: row.id, reportId: row.report_id, approvalId: row.approval_id, state, requestedBy: row.requested_by, requestedByName: (await userName(row.requested_by))!, requestedAt: iso(row.requested_at)!,
    recipientName: row.recipient_name, recipientOrg: row.recipient_org, recipientEmail: row.recipient_email, formats: String(row.formats).split(","), message: row.message,
    decidedBy: decision?.decider ?? null, decidedByName: await userName(decision?.decider ?? null), decidedAt: a?.decidedAt ?? null, decisionNote: a?.decisionNote ?? null, slaHours: a?.slaHours ?? null,
    sentAt: iso(row.sent_at), sentByName: await userName(row.sent_by), sentNote: row.sent_note,
    containsClientData: r ? r.type === "INVESTOR_SUMMARY" || r.spec.scope?.kind === "investor" : false,
  };
}

export async function requestRelease(p: Principal, reportId: string, input: { recipientName?: string; recipientOrg?: string; recipientEmail?: string; formats?: string[]; message?: string }): Promise<Release> {
  await migrateSharing();
  const r = await openReport(p, reportId);
  if (!r) throw new Error(`No report ${reportId}.`);
  const name = input.recipientName?.trim();
  const email = input.recipientEmail?.trim().toLowerCase();
  if (!name) throw new Error("Say who the report is for (recipient name).");
  if (!email || !EMAIL.test(email)) throw new Error("A valid recipient email address is required.");
  const formats = [...new Set((input.formats?.length ? input.formats : ["pdf"]).map((f) => f.toLowerCase()))];
  if (formats.some((f) => f !== "pdf" && f !== "xlsx")) throw new Error("formats can only be pdf and xlsx.");
  const dup = (await q<any>("SELECT id, approval_id, sent_at FROM app.report_releases WHERE report_id = $1 AND lower(recipient_email) = $2", [r.id, email]));
  for (const d of dup) if (!d.sent_at && (await getApproval(d.approval_id))?.status === "PENDING") throw new Error(`A release of ${r.id} to ${email} is already waiting for approval (${d.approval_id}).`);

  const approvalId = await requestApproval(p, {
    actionType: "EXTERNAL_REPORT_SHARE", subjectType: "REPORT", subjectId: r.id,
    payload: { reportTitle: r.title, reportType: r.type, scopeLabel: r.scopeLabel, asOf: r.spec.asOf, recipientName: name, recipientOrg: input.recipientOrg?.trim() || null, recipientEmail: email, formats, message: input.message?.trim() || null, containsClientData: r.type === "INVESTOR_SUMMARY" || r.spec.scope?.kind === "investor" },
  });
  const [row] = await q<any>(
    "INSERT INTO app.report_releases (report_id, approval_id, requested_by, recipient_name, recipient_org, recipient_email, formats, message) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *",
    [r.id, approvalId, p.userId, name, input.recipientOrg?.trim() || null, email, formats.join(","), input.message?.trim() || null],
  );
  await recordActivity({ actorType: "USER", actorUserId: p.userId, activityType: "REPORT_RELEASE_REQUESTED", entityType: "REPORT", entityId: r.id, summary: `${p.name} asked to send ${r.title} to ${name} outside the firm (${approvalId})` });
  return toRelease(row, r);
}

export async function releasesOf(p: Principal, reportId: string): Promise<Release[]> {
  await migrateSharing();
  const r = await openReport(p, reportId);
  if (!r) return [];
  const rows = await q<any>("SELECT * FROM app.report_releases WHERE report_id = $1 ORDER BY id DESC", [r.id]);
  // Who may see release requests: the people who raised them and anyone who can decide them (approver roles).
  const mayDecide = can(p, "APPROVE_REQUESTS");
  const out: Release[] = [];
  for (const row of rows) if (mayDecide || row.requested_by === p.userId || r.ownerId === p.userId) out.push(await toRelease(row, r));
  return out;
}

/** Everything waiting for an external-release decision that this caller may see (the approver's inbox, the requester's own). */
export async function myReleases(p: Principal): Promise<(Release & { title: string; scopeLabel: string; canDecide: boolean })[]> {
  await migrateSharing();
  const rows = await q<any>("SELECT x.*, r.title, r.scope_label, r.report_type, r.spec FROM app.report_releases x JOIN app.reports r ON r.report_id = x.report_id ORDER BY x.id DESC LIMIT 100");
  const out = [];
  for (const row of rows) {
    const approver = can(p, "APPROVE_REQUESTS");
    if (!approver && row.requested_by !== p.userId) continue;
    const rel = await toRelease(row, { type: row.report_type, spec: row.spec } as StoredReport);
    const a = await getApproval(row.approval_id);
    out.push({ ...rel, title: row.title, scopeLabel: row.scope_label, canDecide: !!a && a.status === "PENDING" && a.approverRoles.includes(p.role) && a.requestedBy !== p.userId });
  }
  return out;
}

export async function markSent(p: Principal, reportId: string, releaseId: number, note?: string): Promise<Release> {
  await migrateSharing();
  const [row] = await q<any>("SELECT * FROM app.report_releases WHERE id = $1 AND report_id = $2", [releaseId, reportId.toUpperCase()]);
  if (!row) throw new Error("No such release.");
  if (row.requested_by !== p.userId) throw new AccessDenied("Only the person who asked to send it can record that it was sent.");
  if (row.sent_at) throw new Error("This release is already recorded as sent.");
  const a = await getApproval(row.approval_id);
  if (a?.status !== "APPROVED") {
    await safeAudit(p, { action: "REPORT_SEND_EXTERNAL", entityType: "REPORT", entityId: row.report_id, outcome: "BLOCKED", reason: `${row.approval_id} is ${a?.status?.toLowerCase() ?? "unknown"}` });
    throw new Error(a?.status === "REJECTED" ? "Compliance rejected this release, so it must not be sent." : "This release has not been approved yet, so it must not be sent.");
  }
  const [done] = await q<any>("UPDATE app.report_releases SET sent_at = now(), sent_by = $2, sent_note = $3 WHERE id = $1 RETURNING *", [releaseId, p.userId, note?.trim() || null]);
  await safeAudit(p, { action: "REPORT_SEND_EXTERNAL", entityType: "REPORT", entityId: row.report_id, outcome: "ALLOWED", reason: `to ${row.recipient_email} under ${row.approval_id}` });
  await recordActivity({ actorType: "USER", actorUserId: p.userId, activityType: "REPORT_SENT_EXTERNAL", entityType: "REPORT", entityId: row.report_id, summary: `${p.name} recorded sending a report to ${row.recipient_name} (${row.approval_id})` });
  return toRelease(done);
}
