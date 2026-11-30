// ML-06..ML-10 retention scoring: planted stories rank first, health is bounded with a trend, no protected features.
// Pure functions only (no database): the DB path (buildFeatures/scoreRetention) runs against the dev DB once loaded.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { FEATURE_LABELS, healthScore, predictRetention, scoreAttrition, scoreTransferOut, trendOf, type RetentionFeatures } from "../../src/predict/models/retention.js";
import { PROTECTED_FEATURES } from "../../src/predict/types.js";

const base = (id: string, o: Partial<RetentionFeatures> = {}): RetentionFeatures => ({
  investorId: id, asOf: "2026-11-29", aumInr: 5_000_000, drawdownPct: 1, negativeMonths6: 1, belowBenchmarkMonths6: 1, return6mPct: 4,
  complaints90: 0, unresolved90: 0, avgSentiment90: 0.3, contacts90: 4, contactsPrev90: 4, statementRequests90: 0,
  transferRequests90: 0, competitorMentions90: 0, daysSinceLogin: 10, redemptions365: 0, ...o,
});

const healthy = Array.from({ length: 40 }, (_, i) => base(`H${i}`, { aumInr: 2_000_000 + i * 300_000, negativeMonths6: i % 3, drawdownPct: i % 5 }));
const redeemers = ["R1", "R2", "R3"].map((id) =>
  base(id, { negativeMonths6: 4, drawdownPct: 9, return6mPct: -6, complaints90: 1, avgSentiment90: -0.6, contacts90: 1, contactsPrev90: 4, aumInr: 3_000_000 }));
const transfer = base("T1", { transferRequests90: 1, statementRequests90: 2, competitorMentions90: 1, daysSinceLogin: 150 });

describe("retention models", () => {
  it("ranks the 3 planted redeemers at the top of attrition and money at risk", () => {
    const all = [...healthy, ...redeemers, transfer];
    const byP = [...all].sort((a, b) => scoreAttrition(b).probability - scoreAttrition(a).probability).map((f) => f.investorId);
    assert.deepEqual(new Set(byP.slice(0, 3)), new Set(["R1", "R2", "R3"]));
    const mar = all.map((f) => predictRetention(f).find((p) => p.target === "MONEY_AT_RISK")!).sort((a, b) => b.value! - a.value!);
    for (const id of ["R1", "R2", "R3"]) assert.ok(mar.slice(0, 5).some((p) => p.investorId === id), `${id} in top 5 money at risk`);
    assert.equal(scoreAttrition(redeemers[0]).drivers.length, 3);
  });

  it("ranks the transfer-out case first for TRANSFER_OUT_90D with a HIGH band", () => {
    const all = [...healthy, ...redeemers, transfer];
    const top = [...all].sort((a, b) => scoreTransferOut(b).probability - scoreTransferOut(a).probability)[0];
    assert.equal(top.investorId, "T1");
    const p = predictRetention(transfer).find((x) => x.target === "TRANSFER_OUT_90D")!;
    assert.equal(p.band, "HIGH");
    assert.equal(p.drivers[0].feature, "transferRequests90");
  });

  it("health is 0..100, lower for at-risk clients, with documented trend", () => {
    for (const f of [...healthy, ...redeemers, transfer]) { const h = healthScore(f); assert.ok(h >= 0 && h <= 100); }
    assert.ok(healthScore(redeemers[0]) < healthScore(healthy[0]) - 20);
    assert.equal(trendOf(60, 70), "DOWN"); assert.equal(trendOf(70, 60), "UP"); assert.equal(trendOf(62, 60), "FLAT"); assert.equal(trendOf(62, null), "FLAT");
    const hp = predictRetention(redeemers[0], 90).find((p) => p.target === "RELATIONSHIP_HEALTH")!;
    assert.equal(hp.label, "DOWN");
  });

  it("produces all five targets with versions and probabilities in range, and uses no protected features", () => {
    const ps = predictRetention(redeemers[0]);
    assert.deepEqual(ps.map((p) => p.target).sort(), ["ATTRITION_90D", "COMPLAINT_90D", "MONEY_AT_RISK", "RELATIONSHIP_HEALTH", "TRANSFER_OUT_90D"]);
    for (const p of ps) { assert.equal(p.version, 1); if (p.probability != null) assert.ok(p.probability > 0 && p.probability < 1); }
    for (const n of Object.keys(FEATURE_LABELS)) assert.ok(!PROTECTED_FEATURES.includes(n.toLowerCase()));
  });
});
