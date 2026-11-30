// ML-11..ML-18 growth and contact models: pure scoring functions (no database needed).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { coHoldingScores, goalGapMonthlySip, lumpsumScore, ltv3y, pmsUpgradeScore, productPropensities, type GrowthFacts } from "../../src/predict/models/growth.js";
import { bestChannel, fatigue, segmentOf, upliftFor, type OfferRow } from "../../src/predict/models/contact.js";

const base: GrowthFacts = { heldCategories: new Set(["MF_SIP"]), mfWalletInr: 1_000_000, totalProductsInr: 1_000_000, bonus90Inr: 0, maturityProceeds90Inr: 0, maturingNext90Inr: 0, idleCashInr: 0, activeSips: 1, goalsActive: 1, riskCategory: "MODERATE", netWorthInr: 5_000_000 };

describe("growth models", () => {
  it("bonus stories rank high on lump-sum and give a likely amount", () => {
    const plain = lumpsumScore(base);
    const bonus = lumpsumScore({ ...base, bonus90Inr: 800_000 });
    assert.ok(bonus.probability >= 0.6 && plain.probability < 0.3, `${bonus.probability} vs ${plain.probability}`);
    assert.equal(bonus.value, 400_000);
    assert.equal(bonus.drivers[0].feature, "bonus_90d");
  });
  it("PMS upgrade requires the Rs 50 lakh eligibility", () => {
    assert.ok(pmsUpgradeScore(base).probability < 0.05);
    assert.ok(pmsUpgradeScore({ ...base, mfWalletInr: 9_000_000, riskCategory: "AGGRESSIVE" }).probability > 0.3);
    assert.equal(pmsUpgradeScore({ ...base, heldCategories: new Set(["PMS"]) }).probability, 0);
  });
  it("co-holding CF recommends what similar clients hold, and propensities exclude held categories", () => {
    const book = new Map([["A", new Set(["MF_SIP", "TERM_INSURANCE"])], ["B", new Set(["MF_SIP", "TERM_INSURANCE"])], ["C", new Set(["FD"])]]);
    const cf = coHoldingScores(book, new Set(["MF_SIP"]));
    assert.ok((cf.get("TERM_INSURANCE") ?? 0) > (cf.get("FD") ?? 0));
    const props = productPropensities(base, cf, ["MF_SIP", "TERM_INSURANCE", "FD"]);
    assert.ok(!props.some((p) => p.category === "MF_SIP"));
    assert.equal(props[0].category, "TERM_INSURANCE");
    assert.ok(props[0].drivers.length <= 3);
  });
  it("goal gap SIP matches the annuity formula and is 0 when on track", () => {
    assert.equal(goalGapMonthlySip(1_000_000, 2_000_000, 5), 0);
    const sip = goalGapMonthlySip(10_000_000, 0, 10)!;
    assert.ok(sip > 40_000 && sip < 50_000, String(sip)); // ~Rs 46k a month at 10% for Rs 1 crore in 10 years
    assert.equal(goalGapMonthlySip(1, 0, 0), null);
  });
  it("LTV discounts revenue by retention", () => {
    assert.equal(ltv3y(100_000, 0).value, 300_000);
    assert.ok(ltv3y(100_000, 0.2).value < 150_000);
  });
});

describe("contact models", () => {
  const o = (channel: string, status: string, holdout = false, createdAt = "2026-11-20"): OfferRow => ({ investorId: "I", channel, holdout, status, createdAt });
  it("segments by uplift", () => {
    assert.equal(segmentOf(0.6, 0.2), "PERSUADABLE");
    assert.equal(segmentOf(0.6, 0.58), "SURE_THING");
    assert.equal(segmentOf(0.1, 0.1), "LOST_CAUSE");
    assert.equal(segmentOf(0.1, 0.3), "DO_NOT_DISTURB");
    const u = upliftFor([o("RM", "ACCEPTED"), o("RM", "ACCEPTED"), o("RM", "ACCEPTED"), o("RM", "IGNORED", true), o("RM", "IGNORED", true)], { treatedRate: 0.3, controlRate: 0.1 });
    assert.equal(u.segment, "PERSUADABLE");
  });
  it("picks the consented channel with the best response rate", () => {
    const r = bestChannel([o("EMAIL", "IGNORED"), o("EMAIL", "IGNORED"), o("RM", "ACCEPTED"), o("RM", "ACCEPTED"), o("WHATSAPP", "ACCEPTED")], ["RM", "EMAIL"]);
    assert.equal(r.best.channel, "RM");
    assert.ok(r.ranked.every((c) => c.channel !== "WHATSAPP"));
  });
  it("fatigue respects max_offers_per_month", () => {
    assert.equal(fatigue([o("RM", "SENT"), o("RM", "SENT")], 2, "2026-11-29").value, 1);
    assert.equal(fatigue([o("RM", "SENT")], 2, "2026-11-29").value, 0.5);
    assert.equal(fatigue([], 0, "2026-11-29").value, 1);
    assert.equal(fatigue([o("RM", "SENT", false, "2026-05-01")], 2, "2026-11-29").value, 0);
  });
});
