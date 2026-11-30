// S1.3: fund look-through.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { closeDb, q } from "../src/db/client.js";
import { loadPrincipal } from "../src/auth/principal.js";
import { exposure, factsheetGap, fundSnapshotCoverage } from "../src/analytics/exposure.js";
import { toolByName } from "../src/tools/index.js";

after(async () => {
  await closeDb();
});

const allAccounts = async () => (await q<any>("SELECT account_id FROM account_master WHERE account_type='PMS_DISCRETIONARY'")).map((r) => r.account_id as string);

describe("look-through exposure", () => {
  it("flags SPFLX at 97.8% on 2026-06-30 and nothing else", async () => {
    const bad = (await fundSnapshotCoverage()).filter((c) => !c.complete);
    assert.equal(bad.length, 1);
    assert.equal(bad[0].fundSymbol, "SPFLX");
    assert.equal(bad[0].snapshotDate, "2026-06-30");
    assert.equal(bad[0].coveragePct, 97.8);
  });

  it("sector weights still add up to 100% of NAV after look-through", async () => {
    const e = await exposure(await allAccounts(), true);
    const total = e.bySector.reduce((s, x) => s + x.weight, 0);
    assert.ok(Math.abs(total - 100) < 0.2, `sum ${total}`);
    assert.ok(e.funds.length > 0);
    assert.equal(new Set(e.funds.map((f) => f.fundSymbol)).size, e.funds.length, "one line per fund");
  });

  it("look-through moves weight out of the fund lines and into sectors", async () => {
    const accs = await allAccounts();
    const direct = await exposure(accs, false);
    const lt = await exposure(accs, true);
    assert.ok(lt.fundValuePctNav > 0);
    assert.ok(lt.bySector.some((s) => (s.viaFundsWeight ?? 0) > 0));
    assert.ok(direct.bySector.every((s) => (s.viaFundsWeight ?? 0) === 0));
    const dc = (e: typeof lt, n: string) => e.bySector.find((s) => s.name === n)?.weight ?? 0;
    assert.ok(dc(lt, "Financial Services") > dc(direct, "Financial Services"), "funds hold banks, so Financial Services rises");
  });

  it("an incomplete factsheet leaves a visible gap and is never normalised", () => {
    const rows = [{ weight_pct: 60 }, { weight_pct: 37.8 }];
    const g = factsheetGap(rows);
    assert.equal(g.complete, false);
    assert.ok(Math.abs(g.coverage - 97.8) < 1e-9);
    assert.ok(Math.abs(g.gap - 2.2) < 1e-9);
    assert.equal(factsheetGap([{ weight_pct: 100 }]).complete, true);
    assert.equal(factsheetGap([{ weight_pct: "99.97" }, { weight_pct: "0.03" }]).complete, true);
  });

  it("issuer exposure combines direct and fund holdings", async () => {
    const e = await exposure(await allAccounts(), true);
    const top = e.byIssuer[0];
    assert.ok(top.weight >= top.direct);
    assert.ok(Math.abs(top.weight - (top.direct + top.viaFunds)) < 0.02);
  });

  it("get_exposure tool: PM scope, blocks and sources", async () => {
    const pm = await loadPrincipal("U001");
    const r = await toolByName.get("get_exposure")!.run({ scope_kind: "portfolio", scope_id: "PF05" }, { principal: pm });
    assert.equal(r.blocks![0].type, "allocation");
    assert.ok(r.sources!.length >= 2);
    assert.equal((r.data as any).lookThrough, true);
  });

  it("get_exposure refuses a portfolio the PM cannot see", async () => {
    const pm = await loadPrincipal("U001");
    await assert.rejects(toolByName.get("get_exposure")!.run({ scope_kind: "portfolio", scope_id: "PF02" }, { principal: pm }), /no access|not authorised/i);
  });
});
