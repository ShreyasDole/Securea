// S1.5: issuer financials (with unit-error validation) and group relationships.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { closeDb, q } from "../src/db/client.js";
import { loadPrincipal } from "../src/auth/principal.js";
import { allFinancialIssues, financials, groupOf, issuerRelationships, issuerTree, validateRows, type FinancialRow } from "../src/analytics/issuers.js";
import { toolByName } from "../src/tools/index.js";
import { offlineAsk } from "./helpers.js";

after(async () => {
  await closeDb();
});

const row = (period: string, end: string, rev: number, ebitda = rev / 7, pat = rev / 16): FinancialRow => ({ period, periodType: "QUARTER", periodEnd: end, revenueCr: rev, ebitdaCr: ebitda, patCr: pat, totalDebtCr: null, netWorthCr: null, cashCr: null, roePct: null, debtEquity: null, interestCover: null, nimPct: null, gnpaPct: null, pe: null, pb: null, dividendYieldPct: null, reportedDate: end });
const ttm = (rev: number, ebitda = rev / 7, pat = rev / 16): FinancialRow => ({ ...row("TTM", "2026-11-27", rev, ebitda, pat), periodType: "TTM" });

describe("financial validation", () => {
  it("accepts quarters that sum to TTM", () => {
    const rows = [row("Q3", "2025-12-31", 100), row("Q4", "2026-03-31", 110), row("Q1", "2026-06-30", 105), row("Q2", "2026-09-30", 95), ttm(410)];
    assert.deepEqual(validateRows("X", "ISS", rows), []);
  });

  it("detects a quarter that is 100x too large and names it", () => {
    const rows = [row("Q3", "2025-12-31", 100), row("Q4", "2026-03-31", 110), row("Q1", "2026-06-30", 10500), row("Q2", "2026-09-30", 95), ttm(410)];
    const issues = validateRows("X", "ISS", rows);
    assert.equal(issues.length, 1);
    assert.equal(issues[0].period, "Q1");
    assert.equal(issues[0].reason, "UNIT_ERROR");
    assert.equal(issues[0].factor, 100);
    assert.ok(issues[0].fields.includes("revenue_cr"));
  });

  it("a mismatch that is not a 100x slip is reported as QUARTERS_DONT_SUM_TO_TTM", () => {
    const rows = [row("Q3", "2025-12-31", 100), row("Q4", "2026-03-31", 110), row("Q1", "2026-06-30", 105), row("Q2", "2026-09-30", 95), ttm(900)];
    assert.equal(validateRows("X", "ISS", rows)[0].reason, "QUARTERS_DONT_SUM_TO_TTM");
  });

  it("across the whole dataset only GANGTEX Q1FY27 is a UNIT_ERROR (revenue and EBITDA)", async () => {
    const issues = await allFinancialIssues();
    assert.equal(issues.length, 1);
    assert.equal(issues[0].symbol, "GANGTEX");
    assert.equal(issues[0].period, "Q1FY27");
    assert.equal(issues[0].reason, "UNIT_ERROR");
    assert.deepEqual([...issues[0].fields].sort(), ["ebitda_cr", "revenue_cr"]);
  });
});

describe("get_financials", () => {
  it("rejects the bad GANGTEX row so it never reaches ratios, keeps the rest", async () => {
    const f = (await financials("GANGTEX"))!;
    const q1 = f.quarters.find((r) => r.period === "Q1FY27")!;
    assert.equal(q1.revenueCr, null);
    assert.equal(q1.ebitdaCr, null);
    assert.ok(q1.patCr != null, "PAT was fine and is kept");
    assert.ok(q1.rejected);
    assert.ok(f.quarters.find((r) => r.period === "Q2FY27")!.revenueCr! > 0);
    assert.ok(f.derived.ebitdaMarginTtmPct! > 5 && f.derived.ebitdaMarginTtmPct! < 25, "ratios use TTM, not the bad quarter");
  });

  it("a normal issuer has no issues and sensible margins", async () => {
    const f = (await financials("ARUNBANK"))!;
    assert.deepEqual(f.issues, []);
    assert.ok(f.ttm);
    assert.ok(f.derived.revenueGrowthYoYPct != null);
  });

  it("resolves by name, symbol or issuer id", async () => {
    assert.equal((await financials("ISS001"))!.symbol, "ARUNBANK");
    assert.equal((await financials("arunbank"))!.issuerId, "ISS001");
  });

  it("the tool flags rejection in its table note and says there are no forecasts", async () => {
    const pm = await loadPrincipal("U002");
    const r = await toolByName.get("get_financials")!.run({ issuer: "GANGTEX" }, { principal: pm });
    const table: any = r.blocks!.find((b) => b.type === "table");
    assert.match(table.note, /Rejected and excluded/);
    assert.equal((r.data as any).forecastsAvailable, false);
    assert.ok(table.rows.some((x: any[]) => x[0] === "Q1FY27" && x[2] === "rejected"));
  });

  it("'revenue next quarter' is refused as a forecast", async () => {
    const r = await offlineAsk("U002", "What will Arunodaya Bank's revenue be next quarter?");
    assert.deepEqual(r.tools, ["get_financials"]);
    assert.match(r.text, /can't give a forecast/i);
  });
});

describe("issuer relationships", () => {
  it("ISS020 is a subsidiary of ISS001 and they share a group", async () => {
    const tree = await issuerTree();
    assert.equal(tree.get("ISS020")!.parentId, "ISS001");
    const g = groupOf(tree, "ISS020");
    assert.equal(g.rootId, "ISS001");
    assert.deepEqual(g.members.map((m) => m.issuerId).sort(), ["ISS001", "ISS020"]);
  });

  it("ACC003: ISS001 alone is 16.79% but the Arunodaya group is 22.33%", async () => {
    const r = (await issuerRelationships("ISS001", ["ACC003"]))!;
    const e = r.exposures.find((x) => x.accountId === "ACC003")!;
    assert.ok(Math.abs(e.issuerPct - 16.79) <= 0.06, `issuer ${e.issuerPct}`);
    assert.ok(Math.abs(e.groupPct - 22.33) <= 0.06, `group ${e.groupPct}`);
    assert.equal(e.issuerLimitPct, 15);
  });

  it("asking from the subsidiary gives the same group exposure", async () => {
    const r = (await issuerRelationships("ISS020", ["ACC003"]))!;
    assert.ok(Math.abs(r.exposures[0].groupPct - 22.33) <= 0.06);
    assert.equal(r.parent?.issuerId, "ISS001");
  });

  it("an issuer with no group is its own group", async () => {
    const r = (await issuerRelationships("ISS002", (await q<any>("SELECT account_id FROM account_master WHERE account_type='PMS_DISCRETIONARY'")).map((x) => x.account_id)))!;
    assert.equal(r.group.length, 1);
    assert.ok(r.exposures.every((e) => e.groupPct === e.issuerPct));
  });

  it("scoped: an RM without access to ACC003 sees no exposure rows for it", async () => {
    const rm = await loadPrincipal("U004");
    const r = await toolByName.get("get_issuer_relationships")!.run({ issuer: "ISS001" }, { principal: rm });
    assert.ok(!(r.data as any).exposures.some((e: any) => e.accountId === "ACC003"));
  });

  it("Q024 routes to get_issuer_relationships and reports 22.33%", async () => {
    const r = await offlineAsk("U007", "What is Meera's total exposure to the Arunodaya Group (parent and subsidiary)?");
    assert.deepEqual(r.tools, ["get_issuer_relationships"]);
    assert.match(r.text, /22\.3\d/);
    assert.match(r.text, /16\.7\d|16\.8\d/);
  });
});
