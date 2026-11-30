// Catalog validity, catalog seeder, signals upsert/dedupe and offers + outcomes, on a throwaway database.
process.env.PG_DB_NAME = `securea_test_sigoff_${Math.random().toString(16).slice(2, 8)}`;
process.env.SECUREA_TEST_AUTOLOAD = "0";
process.env.GEMINI_BUDGET_USD = "0";

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";

const { q, closeDb, dropTestDatabase } = await import("../../src/db/client.js");
const { migrate } = await import("../../src/db/migrate.js");
const { CATALOG, seedCatalog, checkSuitability, productById } = await import("../../src/predict/catalog.js");
const { upsertSignal } = await import("../../src/predict/signals.js");
const { createOffer, recordOfferOutcome } = await import("../../src/predict/offers.js");

const actor = { userId: "U_TEST", role: "ADMIN" };

before(async () => {
  await migrate(); // runs the catalog seeder (audit tables come from 001)
});
after(async () => {
  await closeDb();
  await dropTestDatabase(process.env.PG_DB_NAME!).catch(() => {});
});

describe("catalog", () => {
  it("covers every category with valid fields and PMS/AIF minimums", () => {
    const cats = ["MF_SIP", "MF_LUMPSUM", "STP", "SWP", "PMS", "AIF", "BOND", "NCD", "GSEC", "SGB", "FD", "TERM_INSURANCE", "HEALTH_INSURANCE", "NPS", "LAS", "TAX_SERVICE", "ETF", "INTERNATIONAL", "ESTATE"];
    for (const c of cats) assert.ok(CATALOG.some((p) => p.category === c), c);
    assert.equal(new Set(CATALOG.map((p) => p.productId)).size, CATALOG.length);
    for (const p of CATALOG.filter((x) => x.category === "PMS")) assert.ok(p.minTicketInr >= 5e6);
    for (const p of CATALOG.filter((x) => x.category === "AIF")) assert.ok(p.minTicketInr >= 1e7);
  });
  it("seeds idempotently", async () => {
    await seedCatalog();
    const [r] = await q<{ n: number }>("SELECT count(*)::int AS n FROM app.product_catalog WHERE active");
    assert.equal(r.n, CATALOG.length);
  });
  it("checks suitability deterministically", () => {
    const pms = CATALOG.find((x) => x.category === "PMS")!;
    assert.equal(checkSuitability(pms, { riskCategory: "AGGRESSIVE", investableInr: 6e6 }).passed, true);
    assert.equal(checkSuitability(pms, { riskCategory: "CONSERVATIVE", investableInr: 6e6 }).passed, false);
    assert.equal(checkSuitability(pms, { riskCategory: "AGGRESSIVE", investableInr: 1e6 }).passed, false);
  });
});

describe("signals", () => {
  it("upserts by dedupe key", async () => {
    const a = await upsertSignal({ investorId: "INV001", signalType: "MATURITY", amountInr: 500000, dueDate: "2026-12-15", evidence: { v: 1 }, source: "test", dedupeKey: "MAT:INV001:FD1" });
    const b = await upsertSignal({ investorId: "INV001", signalType: "MATURITY", amountInr: 510000, dueDate: "2026-12-15", evidence: { v: 2 }, source: "test", dedupeKey: "MAT:INV001:FD1" });
    assert.equal(a.id, b.id);
    assert.equal(a.inserted, true);
    assert.equal(b.inserted, false);
    const rows = await q<any>("SELECT amount_inr, evidence FROM app.opportunity_signals WHERE dedupe_key = 'MAT:INV001:FD1'");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].amount_inr, 510000);
  });
  it("rejects bad input with 400", async () => {
    await assert.rejects(upsertSignal({ investorId: "INV001", signalType: "NOPE" as any, evidence: {}, source: "t", dedupeKey: "x" }), (e: any) => e.statusCode === 400);
  });
});

describe("offers", () => {
  it("creates an offer, records outcomes and audits", async () => {
    const { offerId } = await createOffer(actor, { investorId: "INV001", actionType: "SIP_STEP_UP", productId: "MF-SIP-FLEXI", holdout: false });
    assert.match(offerId, /^OF\d{7}$/);
    await recordOfferOutcome(offerId, "SENT", undefined, actor);
    await recordOfferOutcome(offerId, "ACCEPTED", "client agreed", "U_TEST");
    const [o] = await q<any>("SELECT status FROM app.offers WHERE offer_id = $1", [offerId]);
    assert.equal(o.status, "ACCEPTED");
    const outs = await q<any>("SELECT status FROM app.offer_outcomes WHERE offer_id = $1 ORDER BY id", [offerId]);
    assert.deepEqual(outs.map((x) => x.status), ["DRAFTED", "SENT", "ACCEPTED"]);
    const aud = await q<any>("SELECT count(*)::int AS n FROM app.audit_events WHERE entity_id = $1", [offerId]);
    assert.equal(aud[0].n, 3);
  });
  it("rejects unknown status and missing offers", async () => {
    await assert.rejects(recordOfferOutcome("OF0000001", "BOGUS" as any), (e: any) => e.statusCode === 400);
    await assert.rejects(recordOfferOutcome("OF9999999", "SENT"), (e: any) => e.statusCode === 404);
  });
});
