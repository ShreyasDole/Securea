// ML engine persistence + trainAndScore on a throwaway database: registry versioning/activation, prediction upsert,
// and the leakage guard (perturbing data after as-of must not change features).
process.env.PG_DB_NAME = `securea_test_ml_${Math.random().toString(16).slice(2, 8)}`;
process.env.SECUREA_TEST_AUTOLOAD = "0";

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";

const { q, closeDb, getDb, dropTestDatabase } = await import("../../src/db/client.js");
const { migrate } = await import("../../src/db/migrate.js");
const ml = await import("../../src/predict/ml/index.js");
const { config } = await import("../../src/config.js");

before(async () => {
  await migrate();
  const db = await getDb();
  // Minimal event fixture: one row per (subject, date) with a 0/1 activity flag.
  await db.exec("CREATE TABLE public.zz_events (subject_id text, d date, active int)");
  const vals: string[] = [];
  let seed = 1;
  const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let s = 0; s < 60; s++) {
    const prop = s % 3 === 0 ? 0.8 : 0.15; // a third of subjects are "active" types
    for (let m = 0; m < 30; m++) {
      const d = new Date(Date.UTC(2024, 5 + m, 15)).toISOString().slice(0, 10);
      vals.push(`('S${s}', '${d}', ${r() < prop ? 1 : 0})`);
    }
  }
  await db.exec(`INSERT INTO public.zz_events VALUES ${vals.join(",")}`);
});

after(async () => {
  await closeDb();
  await dropTestDatabase(process.env.PG_DB_NAME!).catch(() => {});
});

// Features: share of active months in the 6 months up to asOf. Label: any activity in (asOf, asOf + 60d].
async function features(asOf: string) {
  return q<any>(
    `SELECT subject_id, COALESCE(AVG(active) FILTER (WHERE d <= $1::date AND d > $1::date - 183), 0)::float AS rate
       FROM public.zz_events GROUP BY subject_id ORDER BY subject_id`, [asOf]);
}
const spec: import("../../src/predict/ml/index.js").TargetSpec = {
  modelId: "ZZ-TEST", target: "ATTRITION_90D", horizonDays: 60, method: "logistic", subjectType: "INVESTOR",
  featureNames: ["active_rate_6m"], featureLabels: (_n, v) => `${Math.round(v * 100)}% of last 6 months active`,
  dataFrom: "2024-12-01",
  async buildPanel(dates) {
    const out: import("../../src/predict/ml/index.js").PanelRow[] = [];
    for (const asOf of dates) {
      const f = await features(asOf);
      const lab = await q<any>(`SELECT subject_id, MAX(active) AS y FROM public.zz_events WHERE d > $1::date AND d <= $1::date + 60 GROUP BY subject_id`, [asOf]);
      const ym = new Map(lab.map((l) => [l.subject_id, Number(l.y)]));
      for (const row of f) out.push({ investorId: row.subject_id, subjectId: row.subject_id, asOf, x: [row.rate], y: (ym.get(row.subject_id) ?? 0) as 0 | 1, raw: {} });
    }
    return out;
  },
  async scoreRows(asOf) {
    return (await features(asOf)).map((row) => ({ investorId: row.subject_id, subjectId: row.subject_id, asOf, x: [row.rate], raw: {} }));
  },
};

describe("ML engine with database", () => {
  it("leakage guard: changing data after asOf leaves features identical", async () => {
    const asOf = "2025-06-30";
    const before1 = await features(asOf);
    await q("UPDATE public.zz_events SET active = 1 - active WHERE d > $1::date", [asOf]);
    const before2 = await features(asOf);
    await q("UPDATE public.zz_events SET active = 1 - active WHERE d > $1::date", [asOf]); // restore
    assert.deepEqual(before2, before1);
    // and the trainer only requests dates whose label window has closed by today
    const dates = ml.trainingDates("2024-12-01", config.today, 60);
    assert.ok(dates.every((d) => ml.addDays(d, 60) <= config.today));
  });

  it("trainAndScore registers an ACTIVE version, writes predictions, retires the previous version", async () => {
    const r1 = await ml.trainAndScore(spec);
    assert.equal(r1.method, "logistic");
    assert.ok((r1.metrics.auc ?? 0) > 0.6, `auc ${r1.metrics.auc}`);
    assert.equal(r1.scored, 60);
    const preds = await q<any>("SELECT * FROM app.predictions WHERE model_id = 'ZZ-TEST' AND version = $1", [r1.version]);
    assert.equal(preds.length, 60);
    assert.ok(preds.every((p) => p.band && p.probability >= 0 && p.probability <= 1 && Array.isArray(p.drivers)));
    const r2 = await ml.trainAndScore(spec);
    assert.equal(r2.version, r1.version + 1);
    const act = await ml.activeModel("ZZ-TEST");
    assert.equal(act?.version, r2.version);
    assert.equal(act?.status, "ACTIVE");
    assert.equal(act?.card && (act.card as any).target, "ATTRITION_90D");
    const [old] = await q<any>("SELECT status FROM app.model_registry WHERE model_id = 'ZZ-TEST' AND version = $1", [r1.version]);
    assert.equal(old.status, "RETIRED");
  });

  it("writePredictions upserts on the natural key; rules fallback when too few positives", async () => {
    const p = { investorId: "I1", subjectType: "INVESTOR" as const, subjectId: "I1", target: "COMPLAINT_90D" as const, modelId: "ZZ-UP", version: 1,
      asOf: "2026-11-29", horizonDays: 90, probability: 0.2, value: null, label: null, band: "LOW" as const, drivers: [], method: "rules" as const, controlGroup: false };
    await ml.writePredictions([p]);
    await ml.writePredictions([{ ...p, probability: 0.7, band: "HIGH" }]);
    const rows = await q<any>("SELECT probability FROM app.predictions WHERE model_id = 'ZZ-UP'");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].probability, 0.7);
    const r = await ml.trainAndScore({ ...spec, modelId: "ZZ-RULES", minPositives: 1e9, rulesFallback: () => ml.rulesScore([{ name: "x", label: "x", points: 1, value: 1 }]) });
    assert.equal(r.method, "rules");
    const [m] = await q<any>("SELECT method, status FROM app.model_registry WHERE model_id = 'ZZ-RULES'");
    assert.equal(m.method, "rules");
  });

  it("refuses protected features", async () => {
    await assert.rejects(ml.trainAndScore({ ...spec, modelId: "ZZ-BAD", featureNames: ["age"] }));
  });
});
