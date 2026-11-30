// Pre-sales desk aggregation routes (UI-01..UI-08) on a throwaway database with minimal fixtures.
process.env.PG_DB_NAME = `securea_test_presales_${Math.random().toString(16).slice(2, 8)}`;
process.env.SECUREA_TEST_AUTOLOAD = "0";
process.env.GEMINI_BUDGET_USD = "0";

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";

const { closeDb, getDb, dropTestDatabase } = await import("../../src/db/client.js");
const { migrate } = await import("../../src/db/migrate.js");
const { AccessDenied } = await import("../../src/auth/principal.js");
const presales = await import("../../src/routes/presales.js");

const app = Fastify();
app.setErrorHandler((err: any, _req, reply) => {
  if (err instanceof AccessDenied) return reply.code(403).send({ error: err.message });
  if (typeof err.statusCode === "number" && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
  reply.code(500).send({ error: err.message });
});

before(async () => {
  const db = await getDb();
  await db.exec(`
    CREATE TABLE public.users (user_id text, full_name text, role_id text, status text);
    CREATE TABLE public.roles (role_id text, role_name text);
    CREATE TABLE public.role_capabilities (role_id text, capability text, allowed text);
    CREATE TABLE public.user_permissions (user_id text, scope_type text, scope_id text, access_level text, pii_visible text);
    CREATE TABLE public.investor_master (investor_id text, investor_name text, rm_user_id text);
    CREATE TABLE public.account_master (account_id text, investor_id text, portfolio_id text, account_type text);
    CREATE TABLE public.account_holders (account_id text, investor_id text);
    INSERT INTO public.users VALUES ('RM1','Rita RM','RM','ACTIVE'), ('NOCAP','No Cap','OPS','ACTIVE');
    INSERT INTO public.roles VALUES ('RM','Relationship Manager'), ('OPS','Ops');
    INSERT INTO public.role_capabilities VALUES ('RM','VIEW_PORTFOLIO_DATA','Y');
    INSERT INTO public.user_permissions VALUES ('RM1','INVESTOR','INV1','READ','Y');
    INSERT INTO public.investor_master VALUES ('INV1','Ravi Kumar','RM1'), ('INV2','Meera Shah','RM2');
  `);
  await migrate();
  await db.exec(`
    INSERT INTO app.product_catalog (product_id, name, category, risk_class, licence) VALUES ('FD1','Bank FD','FD',1,'NONE'), ('PMS1','Growth PMS','PMS',4,'SEBI_PMS'), ('SIP1','Flexi SIP','MF_SIP',3,'AMFI_ARN');
    INSERT INTO app.nba_actions (investor_id, action_type, product_id, score, value_inr, confidence, reasons, gates, dedupe_key, as_of)
      VALUES ('INV1','PRODUCT_PROPOSAL','PMS1',900,5000000,0.7,'["Large idle cash"]','[{"name":"SUITABILITY","passed":true,"detail":"ok"}]','a','2026-11-29'),
             ('INV1','REINVESTMENT','FD1',100,200000,0.4,'["FD maturing"]','[]','b','2026-11-29'),
             ('INV2','RETENTION_CALL',NULL,999,9000000,0.9,'[]','[]','c','2026-11-29');
    INSERT INTO app.nba_actions (investor_id, action_type, score, dedupe_key, as_of, status) VALUES ('INV1','TAX_ACTION',50,'d','2026-11-29','DISMISSED');
    INSERT INTO app.predictions (investor_id, subject_type, subject_id, target, model_id, version, as_of, probability, value, band, drivers)
      VALUES ('INV1','INVESTOR','INV1','ATTRITION_90D','ML-06',1,'2026-11-29',0.65,NULL,'HIGH','[{"feature":"logins","label":"Logins down 80%","value":2,"contribution":1.2},{"feature":"x","label":"minor","value":1,"contribution":0.1}]'),
             ('INV1','INVESTOR','INV1','MONEY_AT_RISK','ML-07',1,'2026-11-29',NULL,3250000,NULL,'[]'),
             ('INV1','INVESTOR','INV1','RELATIONSHIP_HEALTH','ML-10',1,'2026-10-29',NULL,70,NULL,'[]'),
             ('INV1','INVESTOR','INV1','RELATIONSHIP_HEALTH','ML-10',1,'2026-11-29',NULL,58,NULL,'[{"feature":"complaints","label":"One open complaint","value":1,"contribution":-8}]'),
             ('INV1','SIP','SIPA','SIP_BOUNCE_NEXT','ML-03',1,'2026-11-29',0.35,NULL,'MEDIUM','[]'),
             ('INV1','SIP','SIPA','SIP_STEP_UP','ML-04',1,'2026-11-29',0.5,2000,'MEDIUM','[]'),
             ('INV2','INVESTOR','INV2','MONEY_AT_RISK','ML-07',1,'2026-11-29',NULL,99000000,NULL,'[]');
    UPDATE app.predictions SET label = '12' WHERE target = 'SIP_BOUNCE_NEXT';
    INSERT INTO app.sip_registry (sip_id, investor_id, product_id, scheme_name, amount_inr, debit_day, start_date) VALUES ('SIPA','INV1','SIP1','Flexi Cap SIP',10000,5,'2024-01-05');
    INSERT INTO app.client_products (investor_id, product_id, value_inr, maturity_date, as_of) VALUES ('INV1','FD1',500000,'2026-12-20','2026-11-29'), ('INV1','FD1',700000,'2027-06-01','2026-11-28');
    INSERT INTO app.opportunity_signals (investor_id, signal_type, amount_inr, source, dedupe_key) VALUES ('INV1','IDLE_CASH',1500000,'test','s1');
  `);
  await presales.register(app);
});

after(async () => {
  await app.close();
  await closeDb();
  await dropTestDatabase(process.env.PG_DB_NAME!).catch(() => {});
});

const get = (url: string, user = "RM1") => app.inject({ method: "GET", url, headers: { "x-user-id": user } });

describe("pre-sales desk routes", () => {
  it("lists only in-scope, active opportunities ranked by score", async () => {
    const r = await get("/api/desk/opportunities");
    assert.equal(r.statusCode, 200);
    const items = r.json().items;
    assert.deepEqual(items.map((i: any) => i.actionType), ["PRODUCT_PROPOSAL", "REINVESTMENT"]);
    assert.equal(items[0].investorName, "Ravi Kumar");
    assert.equal(items[0].gatesPassed, 1);
  });

  it("filters by action type, product category, band and minimum value", async () => {
    assert.equal((await get("/api/desk/opportunities?productCategory=FD")).json().items.length, 1);
    assert.equal((await get("/api/desk/opportunities?band=HIGH")).json().items[0].actionType, "PRODUCT_PROPOSAL");
    assert.equal((await get("/api/desk/opportunities?minValue=1000000")).json().items.length, 1);
    assert.equal((await get("/api/desk/opportunities?actionType=TAX_ACTION")).json().items.length, 0);
  });

  it("rejects bad filters with 400", async () => {
    assert.equal((await get("/api/desk/opportunities?band=PURPLE")).statusCode, 400);
    assert.equal((await get("/api/desk/opportunities?minValue=-5")).statusCode, 400);
    assert.equal((await get("/api/desk/money-moving?days=abc")).statusCode, 400);
  });

  it("ranks clients at risk with the main reason, scoped to the caller", async () => {
    const items = (await get("/api/desk/at-risk")).json().items;
    assert.equal(items.length, 1);
    assert.equal(items[0].moneyAtRiskInr, 3250000);
    assert.equal(items[0].mainReason, "Logins down 80%");
    assert.equal(items[0].band, "HIGH");
  });

  it("collects money moving in the next 45 days", async () => {
    const body = (await get("/api/desk/money-moving")).json();
    assert.deepEqual(body.items.map((i: any) => i.kind).sort(), ["IDLE_CASH", "MATURITY"]);
  });

  it("summarises the three sections", async () => {
    const s = (await get("/api/desk/summary")).json();
    assert.equal(s.opportunities.count, 2);
    assert.equal(s.opportunities.valueInr, 5200000);
    assert.equal(s.atRisk.moneyAtRiskInr, 3250000);
    assert.equal(s.moneyMoving.amountInr, 2000000);
  });

  it("returns health with trend and SIP outlook with recommendation", async () => {
    const h = (await get("/api/clients/INV1/health")).json();
    assert.equal(h.score, 58);
    assert.equal(h.trend, "DOWN");
    assert.equal(h.history.length, 2);
    const o = (await get("/api/clients/INV1/sip-outlook")).json();
    assert.equal(o.sips[0].recommendedDebitDay, 12);
    assert.equal(o.sips[0].stepUp.affordableAmountInr, 2000);
    const ln = (await get("/api/clients/INV1/likely-next")).json();
    assert.equal(ln.items[0].target, "ATTRITION_90D");
  });

  it("denies out-of-scope clients and callers without the capability", async () => {
    assert.equal((await get("/api/clients/INV2/health")).statusCode, 403);
    assert.equal((await get("/api/desk/summary", "NOCAP")).statusCode, 403);
    assert.equal((await get("/api/clients/bad%20id/health")).statusCode, 400);
  });
});
