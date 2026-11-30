// Y1 foundation: Twin write layer, lineage, replay after reload, audit and the Gemini budget cap.
// Runs on its own throwaway Postgres database with its own tiny table, so it does not need the dataset.
process.env.PG_DB_NAME = `securea_test_unit_${Math.random().toString(16).slice(2, 8)}`; // its own throwaway Postgres database
process.env.SECUREA_TEST_AUTOLOAD = "0";
process.env.GEMINI_BUDGET_USD = "0.01";
process.env.GEMINI_BUDGET_RESERVE_USD = "0";

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Principal } from "../../src/auth/principal.js";

const { q, closeDb, getDb } = await import("../../src/db/client.js");
const { migrate } = await import("../../src/db/migrate.js");
const changes = await import("../../src/twin/changes.js");
const { recordAudit } = await import("../../src/audit/index.js");
const budget = await import("../../src/llm/budget.js");

const admin: Principal = { userId: "U_TEST", name: "Test Admin", role: "ADMIN", roleName: "Admin", caps: new Set(), grants: [], pii: true };

before(async () => {
  await migrate();
  const db = await getDb();
  await db.exec("CREATE TABLE public.zz_items (item_id text, label text, qty double precision); INSERT INTO public.zz_items VALUES ('A', 'alpha', 1), ('B', 'beta', 2);");
});

after(async () => {
  await closeDb();
  const { dropTestDatabase } = await import("../../src/db/client.js");
  await dropTestDatabase(process.env.PG_DB_NAME!).catch(() => {});
});

describe("Twin write layer", () => {
  it("proposes with old values, applies, and records lineage", async () => {
    const { changeSetId } = await changes.proposeChange(admin, {
      title: "Fix qty",
      sourceType: "DOCUMENT",
      sourceRef: "DOC-1",
      changes: [{ op: "UPDATE", table: "zz_items", key: { item_id: "A" }, field: "qty", newValue: 5 }],
    });
    const [c] = await q<any>("SELECT old_value FROM app.changes WHERE change_set_id = $1", [changeSetId]);
    assert.equal(c.old_value, 1);
    await changes.applyChangeSet(admin, changeSetId);
    const [row] = await q<any>("SELECT qty FROM public.zz_items WHERE item_id = 'A'");
    assert.equal(row.qty, 5);
    const lin = await changes.lineageFor("zz_items", { item_id: "A" }, "qty");
    assert.equal(lin[0].source_ref, "DOC-1");
    const hist = await changes.historyFor("zz_items", { item_id: "A" });
    assert.equal(hist[0].status, "APPLIED");
  });

  it("supports insert and delete", async () => {
    const { changeSetId } = await changes.proposeChange(admin, {
      title: "Add C, drop B",
      sourceType: "MANUAL",
      changes: [
        { op: "INSERT", table: "zz_items", key: { item_id: "C" }, row: { item_id: "C", label: "gamma", qty: 3 } },
        { op: "DELETE", table: "zz_items", key: { item_id: "B" } },
      ],
    });
    await changes.applyChangeSet(admin, changeSetId);
    const ids = (await q<any>("SELECT item_id FROM public.zz_items ORDER BY 1")).map((r) => r.item_id);
    assert.deepEqual(ids, ["A", "C"]);
  });

  it("re-applies approved changes after the public tables are rebuilt", async () => {
    const db = await getDb();
    await db.exec("DROP TABLE public.zz_items; CREATE TABLE public.zz_items (item_id text, label text, qty double precision); INSERT INTO public.zz_items VALUES ('A', 'alpha', 1), ('B', 'beta', 2);");
    const r = await changes.replayAppliedChanges();
    assert.equal(r.skipped, 0);
    const rows = await q<any>("SELECT item_id, qty FROM public.zz_items ORDER BY 1");
    assert.deepEqual(rows.map((x) => [x.item_id, x.qty]), [["A", 5], ["C", 3]]);
  });

  it("rejects unknown tables, unknown columns, missing rows and bad identifiers", async () => {
    await assert.rejects(changes.proposeChange(admin, { title: "x", sourceType: "MANUAL", changes: [{ op: "UPDATE", table: "nope", key: { id: "1" }, field: "a", newValue: 1 }] }));
    await assert.rejects(changes.proposeChange(admin, { title: "x", sourceType: "MANUAL", changes: [{ op: "UPDATE", table: "zz_items", key: { item_id: "A" }, field: "nope", newValue: 1 }] }));
    await assert.rejects(changes.proposeChange(admin, { title: "x", sourceType: "MANUAL", changes: [{ op: "UPDATE", table: "zz_items", key: { item_id: "ZZ" }, field: "qty", newValue: 1 }] }));
    await assert.rejects(changes.proposeChange(admin, { title: "x", sourceType: "MANUAL", changes: [{ op: "UPDATE", table: "zz_items; drop", key: { item_id: "A" }, field: "qty", newValue: 1 }] }));
  });

  it("writes audit and activity rows", async () => {
    await recordAudit(admin, { action: "TOOL:get_holdings", outcome: "DENIED", reason: "test" });
    const [a] = await q<any>("SELECT COUNT(*) AS n FROM app.audit_events WHERE outcome = 'DENIED'");
    assert.ok(a.n >= 1);
    const [act] = await q<any>("SELECT COUNT(*) AS n FROM app.activity_events WHERE activity_type = 'TWIN_CHANGE_APPLIED'");
    assert.ok(act.n >= 2);
  });
});

describe("Gemini budget", () => {
  it("allows calls under the cap and blocks them once it is reached", async () => {
    budget.resetSpendCache();
    assert.equal(await budget.llmAllowed(), true);
    await budget.recordLlmUsage({ model: "test", purpose: "test", inputTokens: 1000, outputTokens: 2000 }); // ~$0.017 at default prices
    assert.equal(await budget.llmAllowed(), false);
    const s = await budget.usageSummary();
    assert.equal(s.exhausted, true);
    assert.equal(s.calls, 1);
  });

  it("counts thinking tokens as output", () => {
    assert.deepEqual(budget.tokensFrom({ promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 7 }), { inputTokens: 10, outputTokens: 12 });
  });
});
