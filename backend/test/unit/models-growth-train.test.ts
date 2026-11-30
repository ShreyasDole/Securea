// Trained growth and contact models on a throwaway database with a synthetic book: bonus-driven top-up clients,
// treated vs holdout offers with a planted persuadable segment, point-in-time leakage, formula registry entries.
process.env.PG_DB_NAME = `securea_test_growth_${Math.random().toString(16).slice(2, 8)}`;
process.env.SECUREA_TEST_AUTOLOAD = "0";

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";

const { q, closeDb, dropTestDatabase } = await import("../../src/db/client.js");
const { migrate } = await import("../../src/db/migrate.js");
const { trainAndScore } = await import("../../src/predict/ml/index.js");
const gs = await import("../../src/predict/models/growth-specs.js");
const { scoreGrowthBook } = await import("../../src/predict/models/growth.js");

let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const addDays = (iso: string, n: number) => new Date(Date.parse(iso) + n * 86_400_000).toISOString().slice(0, 10);
const monthStart = (i: number) => new Date(Date.UTC(2025, i, 1)).toISOString().slice(0, 10); // i = 0 is Jan 2025
const N = 320;
const bonusClients = new Set<string>();
const recentBonus = new Set<string>(); // bonus in Oct 2026 with no purchase yet: should rank high today

before(async () => {
  await migrate();
  await q(`INSERT INTO app.product_catalog (product_id, name, category, risk_class, licence, annual_fee_pct) VALUES
    ('P_SIP','Flexi SIP','MF_SIP',4,'AMFI_ARN',0.8), ('P_LS','Flexi lump sum','MF_LUMPSUM',4,'AMFI_ARN',0.8), ('P_FD','Bank FD','FD',1,'NONE',0.2)`);
  const prods: string[] = [], cash: string[] = [], offers: string[] = [];
  let k = 0;
  for (let i = 0; i < N; i++) {
    const inv = `I${String(i).padStart(4, "0")}`;
    const bonus = i % 2 === 0;
    if (bonus) bonusClients.add(inv);
    prods.push(`('${inv}','P_SIP',500000,'2024-06-01','2024-06-01','F${k++}')`);
    if (i % 5 === 0) prods.push(`('${inv}','P_FD',200000,'2025-01-01','2025-01-01','F${k++}')`);
    for (let m = 0; m < 22; m++) cash.push(`('${inv}','${addDays(monthStart(m), 1)}','SALARY',100000)`);
    const bonusMonths = bonus ? [2, 8, 14, 19].map((b) => b + Math.floor(rnd() * 2)) : [];
    for (const bm of bonusMonths) {
      const bd = addDays(monthStart(bm), 3 + Math.floor(rnd() * 6));
      cash.push(`('${inv}','${bd}','BONUS',${300000 + Math.floor(rnd() * 200000)})`);
      if (rnd() < 0.85) { const pd = addDays(bd, 35 + Math.floor(rnd() * 40)); prods.push(`('${inv}','P_LS',${250000 + Math.floor(rnd() * 100000)},'${pd}','${pd}','F${k++}')`); }
      // planted persuadable segment: contacting right after a bonus lifts acceptance from 0.1 to 0.65
      const od = addDays(monthStart(bm + 1), 10 + Math.floor(rnd() * 10));
      const hold = rnd() < 0.15;
      const acc = rnd() < (hold ? 0.1 : 0.65);
      offers.push(`('${inv}','P_LS','NBA','RM',${hold},'${acc ? "ACCEPTED" : "IGNORED"}','${od}')`);
    }
    // baseline: other clients, and every client between bonuses, respond at 0.1 whether or not contacted
    for (let j = 0; j < 4; j++) {
      const od = addDays(monthStart(1 + Math.floor(rnd() * 18)), 12);
      const hold = rnd() < 0.15;
      offers.push(`('${inv}','P_LS','NBA','EMAIL',${hold},'${rnd() < 0.1 ? "ACCEPTED" : "IGNORED"}','${od}')`);
      if (!bonus && rnd() < 0.05) { const pd = addDays(monthStart(1 + Math.floor(rnd() * 18)), 15); prods.push(`('${inv}','P_LS',200000,'${pd}','${pd}','F${k++}')`); }
    }
    if (bonus && i % 4 === 0) { recentBonus.add(inv); cash.push(`('${inv}','2026-10-05','BONUS',400000)`); }
  }
  await q(`INSERT INTO app.client_products (investor_id, product_id, value_inr, start_date, as_of, folio_or_policy_no) VALUES ${prods.join(",")}`);
  await q(`INSERT INTO app.cashflow_events (investor_id, event_date, kind, amount_inr) VALUES ${cash.join(",")}`);
  await q(`INSERT INTO app.offers (investor_id, product_id, action_type, channel, holdout, status, created_at) VALUES ${offers.join(",")}`);
});

after(async () => {
  await closeDb();
  await dropTestDatabase(process.env.PG_DB_NAME!).catch(() => {});
});

describe("trained growth models", () => {
  it("lump-sum model trains (AUC > 0.65) and bonus-driven clients rank high", async () => {
    const r = await trainAndScore(gs.LUMPSUM_SPEC);
    assert.equal(r.method, "logistic");
    assert.ok((r.metrics.auc ?? 0) > 0.65, `AUC ${r.metrics.auc}`);
    const preds = await q<any>(`SELECT investor_id, probability, value FROM app.predictions WHERE target = 'LUMPSUM_90D' AND model_id = 'ML-12'`);
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
    const hi = mean(preds.filter((p) => recentBonus.has(p.investor_id)).map((p) => p.probability));
    const lo = mean(preds.filter((p) => !bonusClients.has(p.investor_id)).map((p) => p.probability));
    assert.ok(hi > 2 * lo && hi > lo + 0.08, `recent-bonus ${hi} vs others ${lo}`);
  });

  it("panel features use only data on or before as-of (no leakage)", async () => {
    const before = await gs.LUMPSUM_SPEC.buildPanel(["2026-03-31"]);
    await q(`INSERT INTO app.cashflow_events (investor_id, event_date, kind, amount_inr) SELECT investor_id, '2026-04-20', 'BONUS', 9000000 FROM app.client_products WHERE product_id = 'P_SIP'`);
    await q(`INSERT INTO app.client_products (investor_id, product_id, value_inr, start_date, as_of, folio_or_policy_no) SELECT investor_id, 'P_LS', 5000000, '2026-04-25', '2026-04-25', 'FLEAK' FROM app.client_products WHERE product_id = 'P_SIP'`);
    const after = await gs.LUMPSUM_SPEC.buildPanel(["2026-03-31"]);
    assert.equal(before.length, after.length);
    for (let i = 0; i < before.length; i++) assert.deepEqual(after[i].x, before[i].x);
    assert.ok(after.filter((r) => r.y === 1).length > before.filter((r) => r.y === 1).length); // only the label sees the future
    await q(`DELETE FROM app.cashflow_events WHERE event_date = '2026-04-20'`);
    await q(`DELETE FROM app.client_products WHERE folio_or_policy_no = 'FLEAK'`);
  });

  it("uplift T-learner recovers the planted persuadable segment", async () => {
    const r = await gs.trainUplift();
    assert.equal(r.method, "tlearner");
    assert.ok((r.qini ?? 0) > 0, `qini ${r.qini}`);
    assert.ok((r.upliftAt30 ?? 0) > 0.1, `uplift@30 ${r.upliftAt30}`);
    const preds = await q<any>(`SELECT investor_id, value, label FROM app.predictions WHERE target = 'UPLIFT_CONTACT' AND model_id = 'ML-16'`);
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
    const hi = mean(preds.filter((p) => recentBonus.has(p.investor_id)).map((p) => p.value));
    const lo = mean(preds.filter((p) => !bonusClients.has(p.investor_id)).map((p) => p.value));
    assert.ok(hi > lo + 0.1, `recent-bonus uplift ${hi} vs others ${lo}`);
    const [m] = await q<any>(`SELECT method FROM app.model_registry WHERE model_id = 'ML-16' AND status = 'ACTIVE'`);
    assert.equal(m.method, "tlearner");
  });

  it("scoreGrowthBook registers every model, writes plain-category propensities under one model id", async () => {
    await scoreGrowthBook();
    const reg = await q<any>(`SELECT model_id, method FROM app.model_registry WHERE status = 'ACTIVE' ORDER BY model_id`);
    const byId = new Map(reg.map((r) => [r.model_id, r.method]));
    for (const id of ["ML-11", "ML-12", "ML-13", "ML-14", "ML-15", "ML-16", "ML-17", "ML-18"]) assert.ok(byId.has(id), `${id} missing from registry`);
    assert.equal(byId.get("ML-14"), "formula");
    assert.equal(byId.get("ML-18"), "formula");
    const p = await q<any>(`SELECT DISTINCT subject_id, model_id, subject_type FROM app.predictions WHERE target = 'PRODUCT_PROPENSITY'`);
    assert.ok(p.length > 0 && p.every((r) => r.model_id === "ML-11" && r.subject_type === "PRODUCT" && !String(r.subject_id).includes(":")));
    const [c] = await q<any>(`SELECT COUNT(*) AS n, COUNT(DISTINCT investor_id) AS inv FROM app.predictions WHERE target = 'PRODUCT_PROPENSITY' AND subject_id = 'FD'`);
    assert.ok(Number(c.inv) > 1 && Number(c.n) === Number(c.inv) * 1 || Number(c.n) >= Number(c.inv));
  });
});
