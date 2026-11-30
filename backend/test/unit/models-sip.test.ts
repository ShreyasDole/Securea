// ML-01..ML-05 SIP models: pure scoring checks on hand-built features (no database needed).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { affordableStepUp, predictSip, recommendedDebitDay, scoreBounce, scoreNextInstalment, scoreStepUp, scoreStop90d, type SipFeatures } from "../../src/predict/models/sip.js";

const base: SipFeatures = {
  sipId: "SIP1", investorId: "INV1", schemeName: "Flexi Cap", amountInr: 10000, debitDay: 5, status: "ACTIVE", endDate: null,
  streak: 11, instalmentsSeen: 11, bounces12m: 0, skips12m: 0, salaryDay: 1, salaryToDebitGap: 4, monthlySalaryInr: 150000,
  monthlyEmiInr: 30000, existingSipsInr: 10000, bonus90d: 1, negInteractions90d: 0, daysToTenureEnd: null, last12: [],
};
const ravi = base;
const meera: SipFeatures = { ...base, sipId: "SIP2", streak: 0, bounces12m: 2, skips12m: 1, salaryDay: 10, salaryToDebitGap: -5, monthlySalaryInr: 60000, monthlyEmiInr: 35000, existingSipsInr: 10000, bonus90d: 0, negInteractions90d: 2 };

describe("SIP models", () => {
  it("ML-01: a clean payer has high continuation, a bouncer low", () => {
    assert.ok(scoreNextInstalment(ravi).probability >= 0.9);
    assert.ok(scoreNextInstalment(meera).probability < 0.3);
    assert.equal(scoreNextInstalment(meera).drivers.length, 3);
  });
  it("ML-02: stop risk is high with reasons and a drop-off label for a bouncer", () => {
    const s = scoreStop90d(meera);
    assert.ok(s.probability >= 0.6);
    assert.match(String(s.label), /instalment/);
    assert.ok(scoreStop90d(ravi).probability < 0.3);
  });
  it("ML-03: bounce risk and recommended debit day = salary day + 1, capped at 28", () => {
    assert.ok(scoreBounce(meera).probability >= 0.6);
    assert.equal(scoreBounce(meera).label, "11");
    assert.equal(recommendedDebitDay(27, 5), 28);
    assert.equal(recommendedDebitDay(null, 7), 7);
  });
  it("ML-04: step-up amount = 20% of surplus, Rs 500 steps, capped at +50%", () => {
    assert.equal(affordableStepUp(ravi), 5000); // surplus 110000 x 0.2 = 22000, capped at 5000
    assert.equal(affordableStepUp({ ...ravi, monthlySalaryInr: 52600 }), 2500); // surplus 12600 x 0.2 = 2520 -> 2500
    assert.equal(affordableStepUp(meera), 3000); // surplus 15000 x 0.2
    assert.equal(affordableStepUp({ ...meera, monthlySalaryInr: 40000 }), 0);
    assert.ok(scoreStepUp(ravi).probability >= 0.6);
    assert.ok(scoreStepUp(meera).probability < 0.3);
  });
  it("ML-05 only near tenure end; predictions carry band, drivers, version, rules method", () => {
    assert.equal(predictSip(ravi, "2026-11-29").length, 4);
    const ps = predictSip({ ...ravi, daysToTenureEnd: 60 }, "2026-11-29");
    assert.equal(ps.length, 5);
    for (const p of ps) {
      assert.equal(p.subjectType, "SIP");
      assert.ok(p.band && p.drivers.length > 0 && p.version === 1 && p.method === "rules");
    }
  });
});

describe("demo fidelity: general step-up rule and stop-risk lift", () => {
  const f = (o: Partial<SipFeatures> = {}): SipFeatures => ({
    sipId: "S", investorId: "I", schemeName: "X", amountInr: 1000, debitDay: 5, status: "ACTIVE", endDate: null, streak: 11, instalmentsSeen: 11, bounces12m: 0, skips12m: 0,
    late12m: 0, recentBounces3: 0, salaryDay: 3, salaryToDebitGap: 2, monthlySalaryInr: 42000, monthlyEmiInr: 0, existingSipsInr: 1000, bonus90d: 1, negInteractions90d: 0,
    daysToTenureEnd: null, last12: [], ...o,
  });
  it("clean streak + bonus + surplus is HIGH; no bonus drops below HIGH; a bounce or negative note removes the lift", () => {
    assert.ok(scoreStepUp(f()).probability >= 0.6);
    assert.ok(scoreStepUp(f({ bonus90d: 0 })).probability < 0.6);
    assert.ok(scoreStepUp(f({ bounces12m: 1 })).probability < 0.3);
    assert.ok(scoreStepUp(f({ negInteractions90d: 1 })).probability < 0.6);
  });
  it("near-bounce + recent bounce + debit before salary + negative notes lifts stop-risk to at least MEDIUM", () => {
    const risky = f({ streak: 1, bounces12m: 1, late12m: 3, recentBounces3: 1, salaryDay: 7, salaryToDebitGap: -2, negInteractions90d: 4 });
    assert.ok(scoreStop90d(risky).probability >= 0.3);
    assert.ok(scoreStop90d(f()).probability < 0.1);
  });
});