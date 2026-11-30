// PF-01/02/03: one write layer, race-safe approvals. Runs on its own throwaway database with tiny fixture tables.
process.env.PG_DB_NAME = `securea_test_approvals_${Math.random().toString(16).slice(2, 8)}`;
process.env.SECUREA_TEST_AUTOLOAD = "0";

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Principal } from "../../src/auth/principal.js";

const { q, closeDb, getDb, dropTestDatabase } = await import("../../src/db/client.js");
const { migrate } = await import("../../src/db/migrate.js");
const approvals = await import("../../src/approvals/index.js");
const changes = await import("../../src/twin/changes.js");
const wl = await import("../../src/documents/write-layer.js");

const mk = (userId: string, role: string, caps: string[]): Principal => ({ userId, name: userId, role, roleName: role, caps: new Set(caps), grants: [], pii: true });
const rm = mk("U_RM", "ROLE_RM", ["REQUEST_APPROVAL"]);
const ops1 = mk("U_OPS1", "ROLE_OPS", ["APPROVE_REQUESTS", "REQUEST_APPROVAL"]);
const ops2 = mk("U_OPS2", "ROLE_OPS", ["APPROVE_REQUESTS"]);
const analyst = mk("U_AN", "ROLE_ANALYST", ["APPROVE_REQUESTS"]);

async function proposeQty(item: string, qty: number) {
  return changes.proposeChange(rm, { title: `qty ${item}=${qty}`, sourceType: "MANUAL", changes: [{ op: "UPDATE", table: "zz_items", key: { item_id: item }, field: "qty", newValue: qty }], approvalAction: "TEST_EDIT" });
}

before(async () => {
  await migrate();
  const db = await getDb();
  await db.exec(`CREATE TABLE public.zz_items (item_id text, label text, qty double precision);
    INSERT INTO public.zz_items VALUES ('A','alpha',1),('B','beta',2);
    CREATE TABLE public.approval_policies (policy_id text, action_type text, requester_roles text, approver_roles text, min_approvers text, sla_hours text, description text, condition text);
    INSERT INTO public.approval_policies VALUES ('APT1','TEST_EDIT','ROLE_RM','ROLE_OPS','1','24','test',NULL);`);
});

after(async () => {
  await closeDb();
  await dropTestDatabase(process.env.PG_DB_NAME!).catch(() => {});
});

describe("unified approvals", () => {
  it("ids come from sequences and the SLA deadline is set", async () => {
    const a = await proposeQty("A", 5);
    const b = await proposeQty("B", 6);
    assert.match(a.changeSetId, /^CS-\d{6}$/);
    assert.match(a.approvalRequestId!, /^AR\d+$/);
    assert.notEqual(a.approvalRequestId, b.approvalRequestId);
    const r = (await approvals.getApproval(a.approvalRequestId!))!;
    assert.equal(r.status, "PENDING");
    assert.ok(r.slaDueAt);
    assert.equal(r.slaBreached, false);
    await approvals.decideApproval(ops1, b.approvalRequestId!, "REJECT", "no");
  });

  it("maker-checker: the requester cannot decide (403 MAKER_CHECKER)", async () => {
    const rmApprover = mk("U_RM", "ROLE_OPS", ["APPROVE_REQUESTS"]); // same user, even if they hold an approver role
    const { approvalRequestId } = await proposeQty("A", 7);
    await assert.rejects(approvals.decideApproval(rmApprover, approvalRequestId!, "APPROVE"), (e: any) => e instanceof approvals.MakerCheckerViolation && e.code === "MAKER_CHECKER" && e.statusCode === 403);
    const [d] = await q<any>("SELECT count(*)::int AS n FROM app.audit_events WHERE entity_id = $1 AND outcome = 'DENIED'", [approvalRequestId]);
    assert.equal(d.n, 1);
    await approvals.decideApproval(ops1, approvalRequestId!, "REJECT");
  });

  it("a decider whose role is not in approver_roles is refused", async () => {
    const { approvalRequestId } = await proposeQty("A", 8);
    await assert.rejects(approvals.decideApproval(analyst, approvalRequestId!, "APPROVE"), (e: any) => e.name === "AccessDenied" && !(e instanceof approvals.MakerCheckerViolation));
    assert.equal((await approvals.getApproval(approvalRequestId!))!.status, "PENDING");
    await approvals.decideApproval(ops1, approvalRequestId!, "REJECT");
  });

  it("two concurrent decisions: exactly one wins and the change set applies once", async () => {
    const { changeSetId, approvalRequestId } = await proposeQty("A", 42);
    const results = await Promise.allSettled([approvals.decideApproval(ops1, approvalRequestId!, "APPROVE"), approvals.decideApproval(ops2, approvalRequestId!, "APPROVE")]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    assert.equal(lost.reason.statusCode, 409);
    const [cs] = await q<any>("SELECT status FROM app.change_sets WHERE id = $1", [changeSetId]);
    assert.equal(cs.status, "APPLIED");
    const [lin] = await q<any>("SELECT count(*)::int AS n FROM app.field_lineage WHERE change_set_id = $1", [changeSetId]);
    assert.equal(lin.n, 1);
    const [dec] = await q<any>("SELECT count(*)::int AS n FROM app.approval_decisions WHERE request_id = $1", [approvalRequestId]);
    assert.equal(dec.n, 1);
    assert.equal((await q<any>("SELECT qty FROM public.zz_items WHERE item_id = 'A'"))[0].qty, 42);
  });

  it("replay follows the true applied order across change sets", async () => {
    const first = await proposeQty("B", 100);
    const second = await proposeQty("B", 200);
    await approvals.decideApproval(ops1, first.approvalRequestId!, "APPROVE");
    await approvals.decideApproval(ops1, second.approvalRequestId!, "APPROVE");
    const db = await getDb();
    await db.exec("UPDATE public.zz_items SET qty = 0");
    await changes.replayAppliedChanges();
    assert.equal((await q<any>("SELECT qty FROM public.zz_items WHERE item_id = 'B'"))[0].qty, 200);
    assert.equal((await q<any>("SELECT qty FROM public.zz_items WHERE item_id = 'A'"))[0].qty, 42);
  });

  it("stand-in app.local_* rows are migrated once and visible through the shared modules", async () => {
    const db = await getDb();
    await db.exec(`INSERT INTO app.local_change_sets VALUES ('CS901','Doc edit','DOCUMENT','DOC-9','APPLIED','AR901','U_X','2026-01-01T00:00:00Z','2026-01-01T01:00:00Z');
      INSERT INTO app.local_changes (change_set_id, op, table_name, key, field, old_value, new_value) VALUES ('CS901','UPDATE','zz_items','{"item_id":"A"}','label','"alpha"','"from doc"');
      INSERT INTO app.local_lineage (table_name, key, field, value, source_type, source_ref, change_set_id, recorded_at) VALUES ('zz_items','{"item_id":"A"}','label','"from doc"','DOCUMENT','DOC-9','CS901','2026-01-01T01:00:00Z');
      INSERT INTO app.local_approvals VALUES ('AR901','APT1','TEST_EDIT','DOCUMENT','DOC-9','U_X','ROLE_RM','2026-01-01T00:00:00Z',1,'ROLE_OPS','APPROVED','2026-01-01T01:00:00Z','ok',24,'DOC-9','{}','CS901');
      INSERT INTO app.local_approval_decisions (request_id, decider, decider_role, decision, decided_at) VALUES ('AR901','U_OPS1','ROLE_OPS','APPROVE','2026-01-01T01:00:00Z');`);
    const sql = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../src/db/schema/009_approvals_unify.sql"), "utf8");
    void sql;
    await db.exec("SELECT app.sync_local_write_layer()");
    await db.exec("SELECT app.sync_local_write_layer()"); // idempotent
    const a = (await approvals.getApproval("AR901"))!;
    assert.equal(a.status, "APPROVED");
    assert.equal(a.approvals.length, 1);
    assert.equal((await approvals.listApprovals({ linkedDocId: "DOC-9" })).length, 1);
    const lin = await wl.lineageForSource("DOCUMENT", "DOC-9");
    assert.equal(lin.length, 1);
    assert.equal((await changes.lineageFor("zz_items", { item_id: "A" }, "label"))[0].source_ref, "DOC-9");
    assert.equal((await changes.historyFor("zz_items", { item_id: "A" })).filter((h) => h.changeSetId === "CS901").length, 1);
    const [n] = await q<any>("SELECT count(*)::int AS n FROM app.changes WHERE change_set_id = 'CS901'");
    assert.equal(n.n, 1);
    // the next request id is after the migrated one
    const { approvalRequestId } = await proposeQty("A", 9);
    assert.ok(Number(approvalRequestId!.slice(2)) > 901);
  });
});
