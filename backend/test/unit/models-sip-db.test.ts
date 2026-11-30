// ML-01..ML-05 against a throwaway database: point-in-time features from app.sip_* / cashflow tables and batch scoring.
process.env.PG_DB_NAME = `securea_test_sip_${Math.random().toString(16).slice(2, 8)}`;
process.env.SECUREA_TEST_AUTOLOAD = "0";

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";

const { q, closeDb, dropTestDatabase } = await import("../../src/db/client.js");
const { migrate } = await import("../../src/db/migrate.js");
const sip = await import("../../src/predict/models/sip.js");

before(async () => {
  await migrate();
  await q(`INSERT INTO app.product_catalog (product_id, name, category, risk_class, licence) VALUES ('P_SIP', 'Flexi SIP', 'MF_SIP', 4, 'AMFI_ARN')`);
  await q(`INSERT INTO app.sip_registry (sip_id, investor_id, product_id, scheme_name, amount_inr, debit_day, start_date) VALUES
    ('S_RAVI', 'I_RAVI', 'P_SIP', 'Flexi', 10000, 5, '2025-12-01'), ('S_MEERA', 'I_MEERA', 'P_SIP', 'Flexi', 5000, 3, '2025-12-01')`);
  for (let m = 1; m <= 11; m++) {
    const d = `2026-${String(m).padStart(2, "0")}`;
    await q(`INSERT INTO app.sip_instalments (sip_id, due_date, paid_date, amount_inr, status) VALUES ('S_RAVI', $1, $1, 10000, 'PAID')`, [`${d}-05`]);
    await q(`INSERT INTO app.sip_instalments (sip_id, due_date, amount_inr, status) VALUES ('S_MEERA', $1, 5000, $2)`, [`${d}-03`, m >= 10 ? "BOUNCED" : "PAID"]);
    if (m >= 8) {
      await q(`INSERT INTO app.cashflow_events (investor_id, event_date, kind, amount_inr) VALUES ('I_RAVI', $1, 'SALARY', 150000), ('I_MEERA', $2, 'SALARY', 60000)`, [`${d}-01`, `${d}-10`]);
    }
  }
  await q(`INSERT INTO app.cashflow_events (investor_id, event_date, kind, amount_inr) VALUES ('I_RAVI', '2026-10-15', 'BONUS', 200000)`);
});

after(async () => {
  await closeDb();
  await dropTestDatabase(process.env.PG_DB_NAME!).catch(() => {});
});

describe("SIP models on the database", () => {
  it("builds point-in-time features", async () => {
    const f = await sip.loadSipFeatures("2026-11-29");
    const r = f.find((x) => x.sipId === "S_RAVI")!;
    const m = f.find((x) => x.sipId === "S_MEERA")!;
    assert.equal(r.streak, 11);
    assert.equal(r.salaryDay, 1);
    assert.equal(r.bonus90d, 1);
    assert.equal(m.bounces12m, 2);
    assert.equal(m.salaryToDebitGap, -7);
    // Nothing after asOf leaks in
    const early = await sip.loadSipFeatures("2026-06-30");
    assert.equal(early.find((x) => x.sipId === "S_MEERA")!.bounces12m, 0);
  });

  it("scores all SIPs, writes predictions and registers ACTIVE rules models", async () => {
    const n = await sip.scoreAllSips("2026-11-29");
    assert.equal(n, 8);
    const rows = await q<any>("SELECT subject_id, target, probability, band, label FROM app.predictions ORDER BY subject_id, target");
    const get = (s: string, t: string) => rows.find((x) => x.subject_id === s && x.target === t);
    assert.equal(get("S_RAVI", "SIP_NEXT_INSTALMENT").band, "HIGH");
    assert.equal(get("S_MEERA", "SIP_STOP_90D").band, "HIGH");
    // Recommended debit day is now salary day + 1 (Meera is paid on the 10th), not +2.
    assert.equal(get("S_MEERA", "SIP_BOUNCE_NEXT").label, "11");
    const reg = await q<any>("SELECT count(*)::int AS n FROM app.model_registry WHERE status = 'ACTIVE' AND model_id LIKE 'ML-0%'");
    assert.equal(reg[0].n, 5);
    assert.equal(await sip.scoreAllSips("2026-11-29"), 8); // idempotent upsert
    assert.equal((await q<any>("SELECT count(*)::int AS n FROM app.predictions p WHERE version = (SELECT max(version) FROM app.predictions WHERE model_id = p.model_id)"))[0].n, 8);
  });
});
