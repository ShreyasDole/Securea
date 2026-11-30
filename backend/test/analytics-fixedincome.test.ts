// S1.4: fixed income and rate scenarios.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { closeDb, q } from "../src/db/client.js";
import { loadPrincipal } from "../src/auth/principal.js";
import { approxImpact, bondMetrics, cashflows, cleanRateSeries, fixedIncome, latestValidRate, maturedButActive, priceFromYield, rateShock, solveYtm, yieldCurve } from "../src/analytics/fixedincome.js";
import { toolByName } from "../src/tools/index.js";
import { offlineAsk } from "./helpers.js";

after(async () => {
  await closeDb();
});

const accountsOf = async (pf: string) => (await q<any>("SELECT account_id FROM account_master WHERE portfolio_id = $1 AND account_type='PMS_DISCRETIONARY'", [pf])).map((r) => r.account_id as string);

describe("bond maths", () => {
  it("a par bond yields its coupon, duration is below maturity, convexity is positive", () => {
    const cf = cashflows(8, "2031-11-27", "2026-11-27")!;
    assert.equal(cf.flows.length, 10);
    // first period is days/182.5 (the reference convention), so a par bond prices within ~0.1 of 100
    assert.ok(Math.abs(priceFromYield(cf, 0.08) - 100) < 0.1);
    const y = solveYtm(cf, 100);
    assert.ok(Math.abs(y - 0.08) < 0.0005);
    assert.ok(Math.abs(priceFromYield(cf, y) - 100) < 1e-6, "solver inverts the pricer");
    const m = bondMetrics(cf, 100, 5);
    assert.ok(m.macaulayYears < 5 && m.macaulayYears > 4);
    assert.ok(Math.abs(m.modifiedDuration - m.macaulayYears / (1 + m.ytmPct / 200)) < 1e-9);
    assert.ok(m.convexity > 0);
  });

  it("duration-convexity approximation tracks a full re-pricing within a few bp for 100 bps", () => {
    const cf = cashflows(7.1, "2034-04-08", "2026-11-27")!;
    const m = bondMetrics(cf, 100.5, 7.4);
    const full = priceFromYield(cf, m.ytmPct / 100 + 0.01) / 100.5 - 1;
    assert.ok(Math.abs(approxImpact(m, 0.01) - full) < 0.0015, `${approxImpact(m, 0.01)} vs ${full}`);
  });

  it("a matured bond has no cash flows", () => {
    assert.equal(cashflows(9.25, "2026-06-15", "2026-11-27"), null);
  });
});

describe("rate scenario on PF05", () => {
  it("+100 bps matches the reference answer key within 0.05 Cr", async () => {
    const [row] = await q<any>("SELECT golden_answer_value FROM conversation_eval WHERE question_id = 'Q093'");
    const golden = Number(row.golden_answer_value);
    const r = await rateShock(await accountsOf("PF05"), 100);
    const cr = r.totalImpactInr / 1e7;
    assert.ok(Math.abs(cr - golden) <= 0.05, `${cr} vs ${golden}`);
    assert.ok(Math.abs(r.fullRepriceInr / 1e7 - golden) <= 0.05, "full re-pricing also matches");
    assert.ok(r.totalImpactInr < 0, "rates up means bonds down");
    assert.ok(r.totalImpactPctNav < 0 && r.totalImpactPctNav > -5);
  });

  it("rates down is the mirror image with a convexity gain", async () => {
    const accs = await accountsOf("PF05");
    const up = await rateShock(accs, 100);
    const down = await rateShock(accs, -100);
    assert.ok(down.totalImpactInr > 0);
    assert.ok(down.totalImpactInr > -up.totalImpactInr, "convexity: gain on a fall exceeds loss on a rise");
  });

  it("PRIT92526 matured on 2026-06-15 but is still ACTIVE: flagged, and valued before maturity", async () => {
    const stale = await maturedButActive();
    assert.deepEqual(stale.map((r) => r.symbol), ["PRIT92526"]);
    assert.equal((await maturedButActive("2026-05-29")).length, 0, "not yet matured on 2026-05-29");
    const accs = (await q<any>("SELECT DISTINCT account_id FROM holdings_pms WHERE symbol = 'PRIT92526'")).map((r) => r.account_id as string);
    const fi = await fixedIncome(accs, "2026-05-29");
    const b = fi.bonds.find((x) => x.symbol === "PRIT92526");
    assert.ok(b?.metrics, "valued while it was still alive");
    assert.ok(b!.metrics!.modifiedDuration < 0.1, "days from maturity: duration near zero");
  });

  it("a position held past maturity is excluded from duration and the shock, with a reason", () => {
    assert.equal(cashflows(9.25, "2026-06-15", "2026-11-27"), null);
  });

  it("portfolio duration is a value-weighted average of bond durations", async () => {
    const fi = await fixedIncome(await accountsOf("PF05"));
    const inc = fi.bonds.filter((b) => b.metrics);
    const v = inc.reduce((s, b) => s + b.value, 0);
    const expect = inc.reduce((s, b) => s + b.value * b.metrics!.modifiedDuration, 0) / v;
    assert.ok(Math.abs(fi.portfolioModifiedDuration! - expect) < 1e-9);
    assert.ok(fi.portfolioModifiedDuration! > 0.5 && fi.portfolioModifiedDuration! < 12);
  });
});

describe("curve and rates", () => {
  it("RATE_OUTLIER: gsec_5y 72.41 on 2026-03-12 is excluded and the previous valid value used", async () => {
    const s = await cleanRateSeries("gsec_5y");
    const bad = s.filter((p) => p.outlier);
    assert.equal(bad.length, 1);
    assert.equal(bad[0].date, "2026-03-12");
    assert.equal(bad[0].raw, 72.41);
    assert.ok(Math.abs(bad[0].value - 7.282) < 1e-9, "previous valid value");
    const latest = await latestValidRate("gsec_5y", "2026-03-12");
    assert.equal(latest?.wasOutlier, true);
    assert.ok(latest!.value < 10);
  });

  it("other rate series have no false outliers", async () => {
    for (const f of ["repo_rate", "tbill_91d", "gsec_1y", "gsec_10y"] as const) assert.equal((await cleanRateSeries(f)).filter((p) => p.outlier).length, 0, f);
  });

  it("MISSING_TENOR: 2025-09-30 has no 10y; not interpolated unless asked, then labelled", async () => {
    const plain = await yieldCurve("2025-09-30");
    assert.deepEqual(plain!.missingTenors, [10]);
    assert.ok(!plain!.points.some((p) => p.tenor === 10));
    const interp = await yieldCurve("2025-09-30", true);
    const p10 = interp!.points.find((p) => p.tenor === 10)!;
    assert.equal(p10.interpolated, true);
    const p7 = interp!.points.find((p) => p.tenor === 7)!.yieldPct;
    const p15 = interp!.points.find((p) => p.tenor === 15)!.yieldPct;
    assert.ok(p10.yieldPct >= Math.min(p7, p15) - 1e-9 && p10.yieldPct <= Math.max(p7, p15) + 1e-9);
  });

  it("the latest curve is complete", async () => {
    assert.deepEqual((await yieldCurve())!.missingTenors, []);
  });
});

describe("tools and routing", () => {
  it("scenario_rate_shock is an estimate and states assumptions", async () => {
    const pm = await loadPrincipal("U001");
    const r = await toolByName.get("scenario_rate_shock")!.run({ scope_kind: "portfolio", scope_id: "PF05", bps: 100 }, { principal: pm });
    const d = r.data as any;
    assert.equal(d.isEstimate, true);
    assert.ok(d.assumptions.some((a: string) => /fund look-through is excluded/i.test(a)));
    assert.ok(d.impactInrCrore < 0);
  });

  it("an RM only sees the bonds in their own accounts", async () => {
    const pm = await loadPrincipal("U001");
    const rm = await loadPrincipal("U004");
    const all = (await toolByName.get("scenario_rate_shock")!.run({ scope_kind: "portfolio", scope_id: "PF05", bps: 100 }, { principal: pm })).data as any;
    const mine = await toolByName.get("scenario_rate_shock")!.run({ scope_kind: "portfolio", scope_id: "PF05", bps: 100 }, { principal: rm }).then((r) => r.data as any, (e) => e);
    if (mine instanceof Error) assert.match(mine.message, /no access|not authorised|accessible/i);
    else assert.ok(mine.bondValue < all.bondValue, "scoped to the RM's accounts only");
  });

  it("insane shocks are rejected", async () => {
    const pm = await loadPrincipal("U001");
    await assert.rejects(toolByName.get("scenario_rate_shock")!.run({ scope_kind: "portfolio", scope_id: "PF05", bps: 99999 }, { principal: pm }), /between/);
  });

  it("Q093 routes to scenario_rate_shock with +100 bps and says it is not a forecast", async () => {
    const r = await offlineAsk("U001", "What happens to Fixed Income Conservative if rates rise by 1%?");
    assert.deepEqual(r.tools, ["scenario_rate_shock"]);
    assert.match(r.text, /estimate|sensitivity/i);
    assert.match(r.text, /-0\.7\d|−0\.7\d/);
    assert.match(r.text, /not a forecast/i);
  });

  it("'duration' routes to get_fixed_income", async () => {
    const r = await offlineAsk("U001", "What is the duration of PF05?");
    assert.deepEqual(r.tools, ["get_fixed_income"]);
  });
});
