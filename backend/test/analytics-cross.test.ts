// S1.6: who_holds, compare, compare_snapshots.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { closeDb, q } from "../src/db/client.js";
import { loadPrincipal, accessibleAccounts } from "../src/auth/principal.js";
import { compareSnapshots, snapDate, whoHolds } from "../src/analytics/crossentity.js";
import { toolByName } from "../src/tools/index.js";
import { parseAllDates, findScopes } from "../src/agent/offline-analytics.js";
import { offlineAsk } from "./helpers.js";

after(async () => {
  await closeDb();
});

const allAccounts = async () => (await q<any>("SELECT account_id FROM account_master WHERE account_type='PMS_DISCRETIONARY'")).map((r) => r.account_id as string);

describe("who_holds", () => {
  it("totals match a direct SQL sum", async () => {
    const accs = await allAccounts();
    const r = (await whoHolds("ARUNBANK", accs))!;
    const [sql] = await q<any>("SELECT SUM(total_value) AS v, COUNT(*) AS n FROM v_holdings WHERE as_of_date = $1 AND symbol = 'ARUNBANK' AND account_id = ANY($2::text[]) AND quantity > 0", [r.asOf, accs]);
    assert.equal(r.direct.length, sql.n);
    assert.ok(Math.abs(r.totalValue - sql.v) < 1);
    assert.ok(r.byInvestor.reduce((s, i) => s + i.value, 0) - r.totalValue < 1);
  });

  it("an issuer resolves to all of its securities (ISS001: shares and bond)", async () => {
    const r = (await whoHolds("ISS001", await allAccounts()))!;
    assert.equal(r.target.kind, "ISSUER");
    assert.ok(r.target.symbols.includes("ARUNBANK") && r.target.symbols.includes("ARUN76030"));
    assert.ok(r.direct.some((d) => d.symbol === "ARUN76030"));
  });

  it("scoped to the user: a PM sees fewer holders than the whole firm, an RM fewer still", async () => {
    const all = (await whoHolds("ARUNBANK", await allAccounts()))!;
    const pm = await loadPrincipal("U001");
    const rm = await loadPrincipal("U004");
    const forPm = (await whoHolds("ARUNBANK", await accessibleAccounts(pm)))!;
    const forRm = (await whoHolds("ARUNBANK", await accessibleAccounts(rm)))!;
    assert.ok(forPm.direct.length <= all.direct.length);
    assert.ok(forRm.direct.length <= forPm.direct.length || forRm.direct.length < all.direct.length);
    assert.ok(forRm.direct.every((d) => ["INV006", "INV007", "INV008", "INV009", "INV010"].includes(d.investorId)));
  });

  it("tool: unknown target is an error, known target has a table block", async () => {
    const pm = await loadPrincipal("U001");
    await assert.rejects(toolByName.get("who_holds")!.run({ target: "NOSUCHCO" }, { principal: pm }), /No security or issuer/);
    const r = await toolByName.get("who_holds")!.run({ target: "ARUNBANK" }, { principal: pm });
    assert.equal(r.blocks![0].type, "table");
    assert.match((r.data as any).scopeNote, /allowed to see/);
  });

  it("routing: 'Who holds Arunodaya Bank shares?'", async () => {
    const r = await offlineAsk("U007", "Who holds ARUNBANK?");
    assert.deepEqual(r.tools, ["who_holds"]);
    assert.match(r.text, /account\(s\) you can access hold/);
  });
});

describe("compare", () => {
  it("PF01 vs PF02: values agree with the single-scope numbers", async () => {
    const u = await loadPrincipal("U007");
    const r = await toolByName.get("compare")!.run({ scope_a_kind: "portfolio", scope_a_id: "PF01", scope_b_kind: "portfolio", scope_b_id: "PF02", period: "1Y" }, { principal: u });
    const d = r.data as any;
    // golden returns for the 1Y window from the answer key (Q031, Q032)
    assert.ok(Math.abs(d.a.returnPct - 38.15) <= 0.1, `PF01 ${d.a.returnPct}`);
    assert.ok(Math.abs(d.b.returnPct - 45.47) <= 0.1, `PF02 ${d.b.returnPct}`);
    assert.ok(Math.abs(d.diff.returnDiffPts - (d.a.returnPct - d.b.returnPct)) < 0.01);
    assert.ok(d.a.nav > 0 && d.b.nav > 0);
    assert.equal(r.blocks![0].type, "table");
  });

  it("an RM comparing their investor with one they cannot see is refused", async () => {
    const rm = await loadPrincipal("U004");
    await assert.rejects(toolByName.get("compare")!.run({ scope_a_kind: "investor", scope_a_id: "INV006", scope_b_kind: "investor", scope_b_id: "INV001", period: "1Y" }, { principal: rm }), /not authorised/);
  });

  it("routing: 'Compare PF01 and PF02'", async () => {
    const r = await offlineAsk("U007", "Compare Large Cap Core and Multi Cap Growth");
    assert.deepEqual(r.tools, ["compare"]);
    assert.match(r.text, /difference of/);
  });

  it("findScopes keeps order and ignores duplicates", async () => {
    assert.deepEqual(await findScopes("PF02 versus PF01, then PF02 again"), [{ kind: "portfolio", id: "PF02" }, { kind: "portfolio", id: "PF01" }]);
  });
});

describe("compare_snapshots", () => {
  it("snaps dates back to the previous month-end", async () => {
    assert.equal(await snapDate("2026-06-15"), "2026-05-29");
    assert.equal(await snapDate("2026-11-29"), "2026-11-27");
    assert.equal(await snapDate("1990-01-01"), null);
  });

  it("the same date twice changes nothing", async () => {
    const r = (await compareSnapshots(["ACC003"], "2026-09-30", "2026-09-30"))!;
    assert.equal(r.added.length + r.removed.length + r.resized.length, 0);
    assert.ok(r.unchanged > 0);
    assert.ok(r.assetClassShift.every((s) => s.shiftPts === 0));
  });

  it("every position is classified exactly once and allocation shifts net to ~0", async () => {
    const accs = await allAccounts();
    const r = (await compareSnapshots(accs, "2026-03-31", "2026-09-30"))!;
    const [n] = await q<any>("SELECT COUNT(DISTINCT isin) AS n FROM v_holdings WHERE as_of_date IN ($1,$2) AND account_id = ANY($3::text[])", [r.from, r.to, accs]);
    assert.equal(r.added.length + r.removed.length + r.resized.length + r.unchanged, n.n);
    assert.ok(Math.abs(r.assetClassShift.reduce((s, x) => s + x.shiftPts, 0)) < 0.5);
    assert.ok(r.added.every((c) => c.qtyBefore === 0 && c.qtyAfter > 0));
    assert.ok(r.removed.every((c) => c.qtyAfter === 0 && c.qtyBefore > 0));
  });

  it("a 1:1 bonus shows as a doubled quantity (RESIZED) for PUSHPAKAV", async () => {
    const accs = (await q<any>("SELECT DISTINCT account_id FROM holdings_pms WHERE symbol='PUSHPAKAV'")).map((r) => r.account_id as string);
    const r = (await compareSnapshots(accs, "2025-11-28", "2025-12-31"))!;
    const c = r.resized.find((x) => x.symbol === "PUSHPAKAV");
    assert.ok(c, "PUSHPAKAV was resized");
    assert.ok(c!.qtyAfter / c!.qtyBefore >= 1.9, `ratio ${c!.qtyAfter / c!.qtyBefore}`);
    assert.ok(Math.abs(c!.valueAfter / c!.valueBefore - 1) < 0.35, "value did not double: a bonus, not a purchase");
  });

  it("routing: dates parsed from text", async () => {
    assert.deepEqual(parseAllDates("What changed in ACC003 between June 2026 and November 2026?"), ["2026-06-30", "2026-11-30"]);
    assert.deepEqual(parseAllDates("since 2026-03-31"), ["2026-03-31"]);
    const r = await offlineAsk("U007", "What changed in ACC003 between March 2026 and September 2026?");
    assert.deepEqual(r.tools, ["compare_snapshots"]);
    assert.match(r.text, /Between 2026-03-31 and 2026-09-30/);
  });

  it("tool is scoped: an RM cannot diff another RM's account", async () => {
    const rm = await loadPrincipal("U004");
    await assert.rejects(toolByName.get("compare_snapshots")!.run({ scope_kind: "account", scope_id: "ACC003", date_a: "2026-03-31" }, { principal: rm }), /not authorised/);
  });
});
