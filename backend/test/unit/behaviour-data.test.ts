// Behaviour data: generator output verified, loader idempotent on a throwaway database, planted stories present.
process.env.PG_DB_NAME = `securea_test_behaviour_${Math.random().toString(16).slice(2, 8)}`;
process.env.SECUREA_TEST_AUTOLOAD = "0";
process.env.GEMINI_BUDGET_USD = "0";

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { q, closeDb, dropTestDatabase } = await import("../../src/db/client.js");
const { migrate } = await import("../../src/db/migrate.js");
const { loadBehaviour } = await import("../../src/predict/behaviour-load.js");

const backend = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const dbName = process.env.PG_DB_NAME!;

before(async () => { await migrate(); });
after(async () => { await closeDb(); await dropTestDatabase(dbName); });

describe("behaviour data", () => {
  it("generator output exists and verifies", () => {
    assert.ok(existsSync(join(backend, "data", "behaviour", "sip_registry.csv")), "run gen_behaviour.py first");
    const r = spawnSync("python", ["-I", join(backend, "tools", "datagen", "gen_behaviour.py"), "--verify"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  });

  it("loader is idempotent", async () => {
    const first = await loadBehaviour({ reload: true });
    assert.equal(first.skipped, false);
    const n1 = (await q<{ n: number }>("SELECT count(*)::int AS n FROM app.sip_instalments"))[0].n;
    const again = await loadBehaviour();
    assert.equal(again.skipped, true);
    const forced = await loadBehaviour({ reload: true });
    assert.equal(forced.skipped, false);
    assert.equal((await q<{ n: number }>("SELECT count(*)::int AS n FROM app.sip_instalments"))[0].n, n1);
    assert.ok((await q<{ n: number }>("SELECT count(*)::int AS n FROM app.product_catalog"))[0].n > 0, "catalog untouched");
    assert.ok((await q<{ n: number }>("SELECT count(*)::int AS n FROM app.sip_registry"))[0].n >= 300);
  });

  it("Ravi has 11 clean instalments", async () => {
    const r = await q<{ n: number }>("SELECT count(*)::int AS n FROM app.sip_instalments WHERE sip_id = 'SIP-RET0001-1' AND status = 'PAID' AND paid_date = due_date");
    assert.equal(r[0].n, 11);
    const s = await q<{ amount_inr: number }>("SELECT amount_inr FROM app.sip_registry WHERE sip_id = 'SIP-RET0001-1'");
    assert.equal(s[0].amount_inr, 1000);
  });

  it("Meera has salary day 7 and a bounce", async () => {
    const sal = await q("SELECT 1 FROM app.cashflow_events WHERE investor_id = 'RET0002' AND kind = 'SALARY' AND event_date = '2026-11-07'");
    assert.equal(sal.length, 1);
    const b = await q("SELECT 1 FROM app.sip_instalments WHERE sip_id = 'SIP-RET0002-1' AND status = 'BOUNCED'");
    assert.ok(b.length >= 1);
  });

  it("stoppers bounce twice then stop", async () => {
    for (let i = 48; i <= 53; i++) {
      const sid = `SIP-RET${String(i).padStart(4, "0")}-1`;
      const b = await q<{ n: number }>("SELECT count(*)::int AS n FROM app.sip_instalments WHERE sip_id = $1 AND status = 'BOUNCED'", [sid]);
      assert.ok(b[0].n >= 2, sid);
      const s = await q<{ status: string }>("SELECT status FROM app.sip_registry WHERE sip_id = $1", [sid]);
      assert.equal(s[0].status, "STOPPED");
    }
  });
});
