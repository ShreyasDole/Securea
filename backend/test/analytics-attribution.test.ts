// S1.8: active weights and Brinson-Fachler attribution.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { closeDb, q } from "../src/db/client.js";
import { loadPrincipal } from "../src/auth/principal.js";
import { attribution } from "../src/analytics/attribution.js";
import { toolByName } from "../src/tools/index.js";
import { offlineAsk } from "./helpers.js";

after(async () => {
  await closeDb();
});

const accountsOf = async (pf: string) => (await q<any>("SELECT account_id FROM account_master WHERE portfolio_id = $1 AND account_type='PMS_DISCRETIONARY'", [pf])).map((r) => r.account_id as string);

describe("Brinson-Fachler identity", () => {
  for (const [pf, bm] of [["PF01", "BM_LC"], ["PF02", "BM_BROAD"], ["PF03", "BM_MIDSMALL"]] as const) {
    it(`${pf}: allocation + selection equals the bottom-up active return exactly`, async () => {
      const a = await attribution(await accountsOf(pf), "1Y", bm);
      assert.equal(a.supported, true);
      const sumSectors = a.effects.reduce((s, e) => s + e.allocation + e.selection, 0);
      assert.ok(Math.abs(sumSectors - a.totals!.activeBottomUp) < 0.02, `${sumSectors} vs ${a.totals!.activeBottomUp}`);
      assert.ok(Math.abs(a.totals!.allocation + a.totals!.selection - a.totals!.activeBottomUp) < 0.02);
      assert.ok(a.effects.every((e) => Math.abs(e.total - (e.allocation + e.selection)) < 0.002));
    });
  }

  it("the reconciliation adds up: reported active = explained + benchmark data difference + trading/linking", async () => {
    const a = await attribution(await accountsOf("PF02"), "1Y", "BM_BROAD");
    const r = a.reconciliation!;
    assert.ok(Math.abs(r.reportedActivePts! - (r.explainedPts! + r.benchmarkDataDifferencePts! + r.tradingAndLinkingPts!)) < 0.03);
    assert.ok(Math.abs(r.reportedActivePts! - (a.portfolioReturnPct - a.indexReturnPct!)) < 0.01);
  });

  it("portfolio return reported here is the same TWR as get_performance (Q031/Q032 golden values)", async () => {
    const a1 = await attribution(await accountsOf("PF01"), "1Y", "BM_LC");
    const a2 = await attribution(await accountsOf("PF02"), "1Y", "BM_BROAD");
    assert.ok(Math.abs(a1.portfolioReturnPct - 38.15) <= 0.1);
    assert.ok(Math.abs(a1.indexReturnPct! - 38.63) <= 0.1);
    assert.ok(Math.abs(a2.portfolioReturnPct - 45.47) <= 0.1);
  });
});

describe("active weights", () => {
  it("sector active weights are portfolio minus benchmark and net to ~0 (both sum to 100% incl. cash)", async () => {
    const a = await attribution(await accountsOf("PF01"), "1Y", "BM_LC");
    assert.ok(a.activeSectors.length > 5);
    for (const s of a.activeSectors) assert.ok(Math.abs(s.active - (s.portfolio - s.benchmark)) < 0.011, s.name);
    assert.ok(Math.abs(a.activeSectors.reduce((x, s) => x + s.active, 0)) < 0.5);
    assert.ok(a.activeSectors.some((s) => s.name === "Cash" && s.benchmark === 0), "cash is an active underweight of the benchmark");
  });

  it("uses a constituent snapshot on or before the end date", async () => {
    const a = await attribution(await accountsOf("PF01"), "1Y", "BM_LC");
    assert.ok(a.benchmarkSnapshot! <= a.asOfWeights);
    assert.equal(a.benchmarkSnapshot, "2026-09-30");
  });

  it("security-level active weights name the over- and underweights", async () => {
    const a = await attribution(await accountsOf("PF01"), "1Y", "BM_LC");
    assert.ok(a.activeSecurities.length > 0);
    assert.ok(a.activeSecurities.every((s, i, arr) => i === 0 || Math.abs(arr[i - 1].active) >= Math.abs(s.active)));
  });
});

describe("unsupported cases say why instead of inventing a split", () => {
  it("PF05 fixed income: no Brinson split", async () => {
    const a = await attribution(await accountsOf("PF05"), "1Y", "BM_BOND");
    assert.equal(a.supported, false);
    assert.match(a.reason!, /fixed-income benchmark/);
    assert.equal(a.totals, null);
  });

  it("PF04 hybrid composite benchmark: no Brinson split", async () => {
    const a = await attribution(await accountsOf("PF04"), "1Y", "BM_HYB5050");
    assert.equal(a.supported, false);
    assert.match(a.reason!, /composite/);
  });

  it("several strategies together have no single benchmark", async () => {
    const a = await attribution([...(await accountsOf("PF01")), ...(await accountsOf("PF02"))], "1Y", null);
    assert.equal(a.supported, false);
    assert.match(a.reason!, /several strategies/);
  });
});

describe("tool and routing", () => {
  it("get_attribution returns facts and tables, with caveats", async () => {
    const pm = await loadPrincipal("U001");
    const r = await toolByName.get("get_attribution")!.run({ scope_kind: "portfolio", scope_id: "PF01", period: "1Y" }, { principal: pm });
    const d = r.data as any;
    assert.equal(d.supported, true);
    assert.ok(d.caveats.length >= 2);
    assert.ok(r.blocks!.some((b) => b.type === "facts") && r.blocks!.some((b) => b.type === "table"));
  });

  it("an RM cannot attribute another RM's account", async () => {
    const rm = await loadPrincipal("U004");
    await assert.rejects(toolByName.get("get_attribution")!.run({ scope_kind: "account", scope_id: "ACC003" }, { principal: rm }), /not authorised/);
  });

  it("routing: allocation vs selection question", async () => {
    const r = await offlineAsk("U001", "Was Large Cap Core's performance driven by allocation or selection versus its benchmark?");
    assert.deepEqual(r.tools, ["get_attribution"]);
    assert.match(r.text, /allocation/);
    assert.match(r.text, /selection/);
  });

  it("existing performance routing is unchanged", async () => {
    const r = await offlineAsk("U001", "How did Large Cap Core do over the last 12 months versus its benchmark?");
    assert.deepEqual(r.tools, ["get_performance"]);
  });
});
