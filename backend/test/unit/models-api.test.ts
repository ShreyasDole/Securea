// Model workspace API (UI-48..UI-51, MS-03, MS-04, GV-26) on its own throwaway database with fixture rows.
process.env.PG_DB_NAME = `securea_test_models_${Math.random().toString(16).slice(2, 8)}`;
process.env.SECUREA_TEST_AUTOLOAD = "0";

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";

const { q, closeDb, getDb, dropTestDatabase } = await import("../../src/db/client.js");
const { migrate } = await import("../../src/db/migrate.js");
const models = await import("../../src/routes/models.js");
const { AccessDenied } = await import("../../src/auth/principal.js");

const app = Fastify();
app.setErrorHandler((err: any, _req, reply) => {
  if (err instanceof AccessDenied) return reply.code(403).send({ error: err.message });
  reply.code(err.statusCode ?? 500).send({ error: err.message });
});

before(async () => {
  const db = await getDb();
  // Minimal identity tables that principal.ts reads (the CSV dataset is not loaded in this database).
  await db.exec(`
    CREATE TABLE IF NOT EXISTS public.users (user_id text, full_name text, role_id text, status text);
    CREATE TABLE IF NOT EXISTS public.roles (role_id text, role_name text);
    CREATE TABLE IF NOT EXISTS public.role_capabilities (role_id text, capability text, allowed text);
    CREATE TABLE IF NOT EXISTS public.user_permissions (user_id text, scope_type text, scope_id text, access_level text, pii_visible text);
    INSERT INTO public.users VALUES ('UA','Ada Admin','ADMIN','ACTIVE'),('UC','Cara CIO','CIO','ACTIVE'),('UR','Ravi RM','RM','ACTIVE');
    INSERT INTO public.roles VALUES ('ADMIN','Admin'),('CIO','CIO'),('RM','Relationship Manager');
    INSERT INTO public.role_capabilities VALUES ('ADMIN','VIEW_AUDIT_TRAIL','Y'),('CIO','RUN_ANALYSIS','Y'),('RM','VIEW_PORTFOLIO_DATA','Y');`);
  await migrate();
  await db.exec(`
    INSERT INTO app.model_registry (model_id, version, target, method, horizon_days, metrics, status, trained_from, trained_to, card) VALUES
      ('ML-06', 1, 'ATTRITION_90D', 'logistic', 90, '{"n":100,"positives":10,"auc":0.71,"lift":[{"bin":1,"n":10,"rate":0.4,"lift":4}],"calibration":[{"bin":1,"meanPred":0.1,"observed":0.08,"n":50}]}', 'RETIRED', '2025-01-01', '2025-12-31', '{}'),
      ('ML-06', 2, 'ATTRITION_90D', 'logistic', 90, '{"n":120,"positives":12,"auc":0.78}', 'ACTIVE', '2025-01-01', '2026-06-30', '{"purpose":"attrition"}'),
      ('ML-01', 1, 'SIP_NEXT_INSTALMENT', 'logistic', 30, '{"n":50,"positives":40}', 'DRAFT', null, null, '{}');
    INSERT INTO app.predictions (investor_id, subject_id, target, model_id, version, as_of, horizon_days, probability, band) VALUES
      ('INV001','INV001','ATTRITION_90D','ML-06',2,'2026-08-31',90,0.8,'HIGH'),
      ('INV002','INV002','ATTRITION_90D','ML-06',2,'2026-08-31',90,0.7,'HIGH'),
      ('INV003','INV003','ATTRITION_90D','ML-06',2,'2026-08-31',90,0.1,'LOW'),
      ('INV004','INV004','ATTRITION_90D','ML-06',2,'2026-08-31',90,0.2,'LOW');
    INSERT INTO app.prediction_outcomes (prediction_id, observed, observed_at)
      SELECT id, investor_id IN ('INV001','INV003'), CASE WHEN investor_id IN ('INV001','INV003') THEN date '2026-10-12' ELSE date '2026-11-29' END
        FROM app.predictions;`);
  await models.register(app);
  await app.ready();
});

after(async () => {
  await app.close();
  await closeDb();
  await dropTestDatabase(process.env.PG_DB_NAME!).catch(() => {});
});

const get = (url: string, user = "UC") => app.inject({ method: "GET", url, headers: { "x-user-id": user } });
const post = (url: string, user = "UA") => app.inject({ method: "POST", url, headers: { "x-user-id": user } });

describe("model workspace API", () => {
  it("lists the registry with groups and headline metrics", async () => {
    const r = await get("/api/models");
    assert.equal(r.statusCode, 200);
    const body = r.json();
    assert.equal(body.models.length, 3);
    const ml06 = body.models.find((m: any) => m.modelId === "ML-06" && m.version === 2);
    assert.equal(ml06.group, "Retention");
    assert.equal(ml06.metrics.auc, 0.78);
    assert.equal(body.models.find((m: any) => m.modelId === "ML-01").group, "SIP");
  });

  it("refuses roles without analysis or audit rights", async () => {
    assert.equal((await get("/api/models", "UR")).statusCode, 403);
  });

  it("returns all versions with lift and calibration", async () => {
    const r = await get("/api/models/ML-06");
    assert.equal(r.statusCode, 200);
    const b = r.json();
    assert.equal(b.versions.length, 2);
    assert.equal(b.current.version, 2);
    assert.equal(b.versions[1].fullMetrics.lift[0].lift, 4);
    assert.deepEqual(b.predictionDates, ["2026-08-31"]);
    assert.equal((await get("/api/models/NOPE")).statusCode, 404);
    assert.equal((await get("/api/models/bad%20id")).statusCode, 400);
  });

  it("backtests: would have flagged X of Y, N weeks early", async () => {
    const b = (await get("/api/models/ML-06/backtest?asOf=2026-08-31")).json();
    assert.equal(b.scored, 4);
    assert.equal(b.positives, 2);
    assert.equal(b.flagged, 2);
    assert.equal(b.caught, 1);
    assert.equal(b.medianLeadWeeks, 6);
    assert.match(b.summary, /1 of 2/);
    assert.equal((await get("/api/models/ML-06/backtest?asOf=yesterday")).statusCode, 400);
  });

  it("returns prediction vs observed outcomes", async () => {
    const b = (await get("/api/models/ML-06/outcomes?limit=10")).json();
    assert.equal(b.outcomes.length, 4);
    assert.equal(b.hitRate, 0.5);
    assert.equal((await get("/api/models/ML-06/outcomes?limit=0")).statusCode, 400);
  });

  it("activates and retires versions (Admin only, audited, one active)", async () => {
    assert.equal((await post("/api/models/ML-06/versions/1/activate", "UC")).statusCode, 403);
    const r = await post("/api/models/ML-06/versions/1/activate");
    assert.equal(r.statusCode, 200);
    const rows = await q<any>("SELECT version, status FROM app.model_registry WHERE model_id = 'ML-06' ORDER BY version");
    assert.deepEqual(rows.map((x) => x.status), ["ACTIVE", "RETIRED"]);
    assert.equal((await post("/api/models/ML-06/versions/1/activate")).statusCode, 409);
    assert.equal((await post("/api/models/ML-06/versions/1/retire")).statusCode, 200);
    assert.equal((await post("/api/models/ML-06/versions/9/retire")).statusCode, 404);
    assert.equal((await post("/api/models/ML-06/versions/x/retire")).statusCode, 400);
    const [a] = await q<any>("SELECT COUNT(*)::int AS n FROM app.audit_events WHERE action LIKE 'MODEL_%'");
    assert.ok(a.n >= 3);
  });
});
