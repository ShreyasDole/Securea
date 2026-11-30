// NBA engine: gates, scoring, control group, persistence on a throwaway database with fixture rows.
process.env.PG_DB_NAME = `securea_test_nba_${Math.random().toString(16).slice(2, 8)}`;
process.env.SECUREA_TEST_AUTOLOAD = "0";
process.env.GEMINI_BUDGET_USD = "0";

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { evaluateGates, type Candidate, type NbaContext } from "../../src/predict/nba/gates.js";
import { inControlGroup, nbaScore } from "../../src/predict/nba/score.js";

const ctx = (o: Partial<NbaContext> = {}): NbaContext => ({
  investorId: "INV1", asOf: "2026-11-29", investorName: "X", kycStatus: "VERIFIED", riskCategory: "MODERATE", riskValidUntil: "2027-06-01",
  exclusions: [], policy: { consentMarketing: true, consentProfiling: true, quietHours: "21:00-09:00", maxOffersPerMonth: 2, doNotContactUntil: null },
  offersLast30d: 0, monthlySurplusInr: 50_000, investableInr: 10_00_000, netWorthInr: 1_00_00_000, openComplaint: false, saveDesk: false, firmLicences: ["SEBI_PMS", "AMFI_ARN"], ...o,
});
const prod = { productId: "P_EQ", name: "Equity Fund", category: "MF_SIP", riskClass: 4, minTicketInr: 1000, licence: "AMFI_ARN", partner: null, suitability: { allowedRiskCategories: ["MODERATE", "AGGRESSIVE"] }, active: true };
const cand = (o: Partial<Candidate> = {}): Candidate => ({ actionType: "SIP_STEP_UP", productId: "P_EQ", subjectId: "SIP1", product: prod, propensity: 0.7, valueInr: 36000, confidence: 0.9, commitmentInr: 2000, commitmentMonthly: true, ticketInr: 12000, reasons: ["r"], decisionType: "SIP_STEP_UP", payload: {}, modelVersions: ["ML-04@v1"], source: "t", ...o });
const failed = (c: NbaContext, k: Candidate) => evaluateGates(c, k).gates.filter((g) => !g.passed).map((g) => g.name);

describe("NBA gates", () => {
  it("passes a clean candidate", () => assert.equal(evaluateGates(ctx(), cand()).passed, true));
  it("SUITABILITY blocks a conservative client and converts on expired profile", () => {
    assert.deepEqual(failed(ctx({ riskCategory: "CONSERVATIVE" }), cand()), ["SUITABILITY"]);
    assert.equal(evaluateGates(ctx({ riskValidUntil: "2026-01-01" }), cand()).convertTo, "KYC_OR_RISK_REFRESH");
  });
  it("KYC blocks", () => assert.deepEqual(failed(ctx({ kycStatus: "EXPIRED" }), cand()), ["KYC"]));
  it("MANDATE blocks exclusions", () => assert.deepEqual(failed(ctx({ exclusions: ["MF_SIP"] }), cand()), ["MANDATE"]));
  it("AFFORDABILITY blocks", () => assert.deepEqual(failed(ctx({ monthlySurplusInr: 3000 }), cand()), ["AFFORDABILITY"]));
  it("ELIGIBILITY blocks PMS under Rs 50 lakh", () => assert.ok(failed(ctx({ investableInr: 10_00_000 }), cand({ actionType: "PRODUCT_PROPOSAL", product: { ...prod, category: "PMS", licence: "SEBI_PMS" }, commitmentInr: 0, ticketInr: 20_00_000 })).includes("ELIGIBILITY")));
  it("LICENCE blocks without licence or partner", () => assert.deepEqual(failed(ctx(), cand({ product: { ...prod, licence: "IRDAI" } })), ["LICENCE"]));
  it("CONSENT blocks no marketing consent and do-not-contact", () => {
    assert.deepEqual(failed(ctx({ policy: { ...ctx().policy!, consentMarketing: false } }), cand()), ["CONSENT"]);
    assert.deepEqual(failed(ctx({ policy: { ...ctx().policy!, doNotContactUntil: "2027-01-01" } }), cand()), ["CONSENT"]);
  });
  it("CONFLICT allows only retention", () => {
    assert.deepEqual(failed(ctx({ openComplaint: true }), cand()), ["CONFLICT"]);
    assert.equal(evaluateGates(ctx({ openComplaint: true }), cand({ actionType: "RETENTION_CALL", product: undefined, commitmentInr: 0 })).passed, true);
  });
});

describe("NBA score and control group", () => {
  it("is propensity x value x uplift x confidence minus fatigue", () => {
    assert.equal(nbaScore(0.5, 1000, 1, 1, 0), 500);
    assert.equal(nbaScore(0.5, 1000, 1, 1, 0.5), 250);
    assert.equal(nbaScore(0.5, 1000, 1.2, 0.5, 0), 300);
  });
  it("control group is deterministic and about 5%", () => {
    let n = 0;
    for (let i = 0; i < 4000; i++) if (inControlGroup(`INV${i}`)) n++;
    assert.ok(n > 120 && n < 280, `got ${n}`);
    assert.equal(inControlGroup("INV42"), inControlGroup("INV42"));
  });
});

describe("NBA engine on fixtures", async () => {
  const { q, closeDb, dropTestDatabase } = await import("../../src/db/client.js");
  const { migrate } = await import("../../src/db/migrate.js");
  const nba = await import("../../src/predict/nba.js");
  before(async () => {
    await migrate();
    // Minimal CSV-backed tables: verified KYC and a current moderate risk profile for every fixture client.
    await q("CREATE TABLE public.investor_master (investor_id text, investor_name text, kyc_status text)");
    await q("CREATE TABLE public.investor_risk_profile (investor_id text, risk_category text, valid_until date, is_current text, assessment_date date)");
    for (const id of ["RAVI", "MEERA", "OPTOUT"]) {
      await q("INSERT INTO public.investor_master VALUES ($1, $1, 'VERIFIED')", [id]);
      await q("INSERT INTO public.investor_risk_profile VALUES ($1, 'MODERATE', '2027-06-30', 'Y', '2025-06-30')", [id]);
    }
    await q(`INSERT INTO app.product_catalog (product_id, name, category, risk_class, min_ticket_inr, licence, suitability) VALUES
      ('P_EQ','Equity Fund','MF_SIP',4,1000,'AMFI_ARN','{"allowedRiskCategories":[]}')`);
    for (const id of ["RAVI", "MEERA", "OPTOUT"]) {
      await q(`INSERT INTO app.sip_registry (sip_id, investor_id, product_id, scheme_name, amount_inr, debit_day, start_date) VALUES ($1,$2,'P_EQ','Equity Fund',10000,5,'2024-01-05')`, [`SIP_${id}`, id]);
      await q(`INSERT INTO app.cashflow_events (investor_id, event_date, kind, amount_inr) VALUES ($1,'2026-11-01','SALARY',600000)`, [id]);
    }
    const pred = (inv: string, target: string, sub: string, st: string, p: number, v: number | null, label: string | null) =>
      q(`INSERT INTO app.predictions (investor_id, subject_type, subject_id, target, model_id, version, as_of, probability, value, label, drivers) VALUES ($1,$2,$3,$4,'T',1,'2026-11-29',$5,$6,$7,'[{"feature":"f","label":"On-time payments","value":1,"contribution":1}]')`, [inv, st, sub, target, p, v, label]);
    await pred("RAVI", "SIP_STEP_UP", "SIP_RAVI", "SIP", 0.8, 2000, null);
    await pred("RAVI", "SIP_BOUNCE_NEXT", "SIP_RAVI", "SIP", 0.05, null, "5");
    await pred("MEERA", "SIP_BOUNCE_NEXT", "SIP_MEERA", "SIP", 0.7, null, "12");
    await pred("MEERA", "ATTRITION_90D", "MEERA", "INVESTOR", 0.6, null, null);
    await pred("OPTOUT", "SIP_STEP_UP", "SIP_OPTOUT", "SIP", 0.9, 2000, null);
    await q(`INSERT INTO app.contact_policy (investor_id, consent_profiling) VALUES ('OPTOUT', false)`);
  });
  after(async () => { await closeDb(); await dropTestDatabase(process.env.PG_DB_NAME!).catch(() => {}); });

  it("ranks step-up first for Ravi, date change / retention for Meera, none for opt-out", async () => {
    const r = await nba.computeInvestor("RAVI", "2026-11-29");
    assert.equal(r.winners[0].c.actionType, "SIP_STEP_UP");
    const m = await nba.computeInvestor("MEERA", "2026-11-29");
    const types = m.winners.map((w) => w.c.actionType);
    assert.ok(types.includes("SIP_DATE_CHANGE") && types.includes("RETENTION_CALL"), types.join(","));
    assert.equal((await nba.computeInvestor("OPTOUT", "2026-11-29")).optedOut, true);
  });
  it("persists with dedupe, respects dismiss, and is deterministic", async () => {
    const res = await nba.refreshAll("2026-11-29");
    assert.ok(res.actions >= 3);
    const a = await q<any>("SELECT dedupe_key, score FROM app.nba_actions ORDER BY dedupe_key");
    await nba.refreshAll("2026-11-29");
    const b = await q<any>("SELECT dedupe_key, score FROM app.nba_actions ORDER BY dedupe_key");
    assert.deepEqual(a, b);
    assert.equal((await q<any>("SELECT COUNT(*)::int n FROM app.nba_actions WHERE investor_id='OPTOUT'"))[0].n, 0);
    await q("UPDATE app.nba_actions SET status='DISMISSED' WHERE investor_id='RAVI'");
    await nba.refreshInvestor("RAVI", "2026-11-29");
    assert.equal((await q<any>("SELECT COUNT(*)::int n FROM app.nba_actions WHERE investor_id='RAVI' AND status='ACTIVE'"))[0].n, 0);
    const row = (await q<any>("SELECT * FROM app.nba_actions WHERE investor_id='MEERA' LIMIT 1"))[0];
    assert.equal(row.control_group, inControlGroup("MEERA"));
    assert.ok(row.proposal.decisionType && row.gates.length === 8);
  });
});
