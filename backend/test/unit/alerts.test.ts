// UI-24..UI-27: alert rules fire on fixtures, dedupe on re-run, and listing/ack is scoped to the caller's investors.
// Runs on its own throwaway database; base CSV tables are absent, so rules that need them must skip, not fail.
process.env.PG_DB_NAME = `securea_test_alerts_${Math.random().toString(16).slice(2, 8)}`;
process.env.SECUREA_TEST_AUTOLOAD = "0";
process.env.GEMINI_BUDGET_USD = "0";

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Principal } from "../../src/auth/principal.js";

const { q, closeDb, dropTestDatabase } = await import("../../src/db/client.js");
const { migrate } = await import("../../src/db/migrate.js");
const engine = await import("../../src/alerts/engine.js");
const { nextDebitDate } = await import("../../src/alerts/rules.js");
const { OFFLINE_ROUTES } = await import("../../src/tools/alerts.js");

const TODAY = "2026-11-29";
const rm: Principal = { userId: "U_RM", name: "RM", role: "ROLE_RM", roleName: "Relationship Manager", caps: new Set(["VIEW_PORTFOLIO_DATA"]), grants: [], pii: false };
const ops: Principal = { ...rm, userId: "U_OPS", role: "ROLE_OPS", roleName: "Ops" };

before(async () => {
  await migrate();
  await q(`INSERT INTO app.product_catalog (product_id, name, category, risk_class, licence) VALUES ('FD1','Bank FD','FD',1,'NONE'),('SIP1','Flexi SIP','MF_SIP',4,'AMFI_ARN') ON CONFLICT DO NOTHING`);
  // INV1: attrition MEDIUM -> HIGH (should fire). INV2: HIGH -> HIGH (no jump, must not fire).
  await q(`INSERT INTO app.predictions (investor_id, subject_type, subject_id, target, model_id, version, as_of, probability, band) VALUES
    ('INV1','INVESTOR','INV1','ATTRITION_90D','ML-06',1,'2026-10-31',0.30,'MEDIUM'),
    ('INV1','INVESTOR','INV1','ATTRITION_90D','ML-06',1,'2026-11-28',0.72,'HIGH'),
    ('INV2','INVESTOR','INV2','ATTRITION_90D','ML-06',1,'2026-10-31',0.70,'HIGH'),
    ('INV2','INVESTOR','INV2','ATTRITION_90D','ML-06',1,'2026-11-28',0.75,'HIGH'),
    ('INV2','INVESTOR','INV2','MONEY_AT_RISK','ML-10',1,'2026-11-28',NULL,NULL)`);
  await q(`UPDATE app.predictions SET value = 4000000 WHERE target = 'MONEY_AT_RISK'`);
  // SIP debiting on the 1st (within 3 days of 29 Nov) with a 65% bounce prediction.
  await q(`INSERT INTO app.sip_registry (sip_id, investor_id, product_id, scheme_name, amount_inr, debit_day, start_date) VALUES ('SIPA','INV1','SIP1','Flexi Cap',25000,1,'2024-01-01')`);
  await q(`INSERT INTO app.predictions (investor_id, subject_type, subject_id, target, model_id, version, as_of, probability, band) VALUES ('INV1','SIP','SIPA','SIP_BOUNCE_NEXT','ML-03',1,'2026-11-28',0.65,'HIGH')`);
  await q(`INSERT INTO app.client_products (investor_id, product_id, folio_or_policy_no, value_inr, maturity_date, as_of) VALUES ('INV2','FD1','FD-9',1500000,'2026-12-04','2026-11-28'), ('INV2','FD1','FD-10',900000,'2027-03-01','2026-11-28')`);
  await q(`INSERT INTO app.interactions (investor_id, ts, channel, direction, kind, summary, resolved) VALUES ('INV1','2026-11-10','EMAIL','INBOUND','COMPLAINT','Statement wrong',false)`);
});

after(async () => {
  await closeDb();
  await dropTestDatabase(process.env.PG_DB_NAME!).catch(() => {});
});

describe("alert rules", () => {
  it("computes the next debit date", () => {
    assert.equal(nextDebitDate("2026-11-29", 1), "2026-12-01");
    assert.equal(nextDebitDate("2026-11-29", 28), "2026-12-28");
    assert.equal(nextDebitDate("2026-11-05", 10), "2026-11-10");
  });

  it("fires the expected rules and skips rules whose tables are missing", async () => {
    const r = await engine.runAlerts(TODAY);
    const rules = (await q<any>("SELECT rule, investor_id FROM app.alerts ORDER BY rule, investor_id")).map((x) => `${x.rule}:${x.investor_id}`);
    assert.ok(rules.includes("PREDICTION_BAND_HIGH:INV1"));
    assert.ok(!rules.includes("PREDICTION_BAND_HIGH:INV2"), "no alert when band was already HIGH");
    assert.ok(rules.includes("PREDICTED_BOUNCE:INV1"));
    assert.ok(rules.includes("MATURITY_7D:INV2"));
    assert.equal(rules.filter((x) => x === "MATURITY_7D:INV2").length, 1, "maturity beyond 7 days ignored");
    assert.ok(rules.includes("MONEY_AT_RISK:INV2"));
    assert.ok(rules.includes("OPEN_COMPLAINT:INV1"));
    assert.ok(r.skipped.some((s) => s.rule === "RISK_PROFILE_EXPIRY"), "missing investor_risk_profile is skipped");
    const [ev] = await q<any>("SELECT count(*)::int AS n FROM app.client_events WHERE kind = 'PREDICTIVE_ALERT'");
    assert.equal(ev.n, r.inserted, "new alerts mirrored to client events");
  });

  it("dedupes on re-run and keeps acknowledged status", async () => {
    const before = (await q<any>("SELECT count(*)::int AS n FROM app.alerts"))[0].n;
    const [one] = await q<any>("SELECT alert_id FROM app.alerts WHERE rule = 'OPEN_COMPLAINT'");
    assert.ok(await engine.setAlertStatus(rm, one.alert_id, "ACK", ["INV1"]));
    const r = await engine.runAlerts(TODAY);
    assert.equal(r.inserted, 0);
    assert.equal((await q<any>("SELECT count(*)::int AS n FROM app.alerts"))[0].n, before);
    const [after] = await q<any>("SELECT status, updated_by FROM app.alerts WHERE alert_id = $1", [one.alert_id]);
    assert.equal(after.status, "ACK");
    assert.equal(after.updated_by, "U_RM");
  });

  it("scopes listing and status changes to the caller's investors", async () => {
    const mine = await engine.listAlertsFor(rm, { investors: ["INV1"] });
    assert.ok(mine.length > 0 && mine.every((a) => a.investorId === "INV1"));
    const high = await engine.listAlertsFor(rm, { investors: ["INV1", "INV2"], severity: "HIGH" });
    assert.ok(high.every((a) => a.severity === "HIGH"));
    const [other] = await q<any>("SELECT alert_id FROM app.alerts WHERE investor_id = 'INV2' LIMIT 1");
    assert.equal(await engine.setAlertStatus(rm, other.alert_id, "DISMISSED", ["INV1"]), null, "cannot dismiss another RM's alert");
    await q(`INSERT INTO app.alerts (rule, severity, title, dedupe_key) VALUES ('MODEL_DRIFT','MEDIUM','Model ML-06 shows drift','MODEL_DRIFT:test')`);
    assert.ok(!(await engine.listAlertsFor(rm, { investors: ["INV1"] })).some((a) => a.rule === "MODEL_DRIFT"));
    assert.ok((await engine.listAlertsFor(ops, { investors: [] })).some((a) => a.rule === "MODEL_DRIFT"));
  });

  it("routes offline chat phrases to the tools", () => {
    const route = (m: string) => OFFLINE_ROUTES.find((r) => r.match(m))?.plan(m, {})[0]?.name;
    assert.equal(route("brief me"), "get_daily_briefing");
    assert.equal(route("what's new today"), "get_daily_briefing");
    assert.equal(route("any alerts"), "list_alerts");
    assert.equal(route("what is the nav of inv001"), undefined);
  });
});
