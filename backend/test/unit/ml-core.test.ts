// ML engine core (ME-02..ME-10) on synthetic data: no database needed.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as ml from "../../src/predict/ml/index.js";

// Deterministic PRNG (mulberry32) so tests are reproducible.
function rng(seed: number) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());

describe("metrics", () => {
  it("AUC matches known values", () => {
    assert.equal(ml.auc([0.1, 0.2, 0.8, 0.9], [0, 0, 1, 1]), 1);
    assert.equal(ml.auc([0.9, 0.8, 0.2, 0.1], [0, 0, 1, 1]), 0);
    assert.equal(ml.auc([0.5, 0.5, 0.5, 0.5], [0, 1, 0, 1]), 0.5);
    // 3 pos, 2 neg: pairs (pos>neg) = 5 of 6 counted + one tie 0.5 => (5)/6
    assert.ok(Math.abs(ml.auc([0.9, 0.7, 0.4, 0.4, 0.2], [1, 1, 1, 0, 0]) - 5.5 / 6) < 1e-12);
  });
  it("Brier, log loss, precision@k, evaluate", () => {
    assert.equal(ml.brier([1, 0], [1, 0]), 0);
    assert.ok(Math.abs(ml.logLoss([0.5, 0.5], [1, 0]) - Math.log(2)) < 1e-12);
    assert.equal(ml.precisionAtK([0.9, 0.8, 0.1, 0.2], [1, 0, 0, 1], 2), 0.5);
    const m = ml.evaluate([0.9, 0.8, 0.1, 0.2], [1, 1, 0, 0]);
    assert.equal(m.n, 4); assert.equal(m.positives, 2); assert.equal(m.auc, 1);
  });
});

describe("logistic + calibration", () => {
  it("recovers planted coefficients", () => {
    const r = rng(7);
    const X: number[][] = [], y: number[] = [];
    for (let i = 0; i < 4000; i++) {
      const x = [gauss(r), gauss(r)];
      const p = 1 / (1 + Math.exp(-(-0.5 + 1.5 * x[0] - 1.0 * x[1])));
      X.push(x); y.push(r() < p ? 1 : 0);
    }
    const m = ml.fitLogistic(X, y, { l2: 0 });
    const os = m.originalScale();
    assert.ok(Math.abs(os.coef[0] - 1.5) < 0.2, `b1 ${os.coef[0]}`);
    assert.ok(Math.abs(os.coef[1] + 1.0) < 0.2, `b2 ${os.coef[1]}`);
    assert.ok(Math.abs(os.intercept + 0.5) < 0.2, `b0 ${os.intercept}`);
    const back = ml.logisticFromJSON(JSON.parse(JSON.stringify(m.toJSON())));
    assert.equal(back.predict([0.3, -0.2]), m.predict([0.3, -0.2]));
  });
  it("isotonic (PAV) output is monotone", () => {
    const r = rng(3);
    const s = Array.from({ length: 300 }, () => r());
    const y = s.map((v) => (r() < v ? 1 : 0));
    const iso = ml.isotonicFit(s, y);
    let prev = -1;
    for (let v = 0; v <= 1; v += 0.01) { const a = iso.apply(v); assert.ok(a >= prev - 1e-12); prev = a; }
  });
  it("Platt improves Brier on miscalibrated scores", () => {
    const r = rng(11);
    const truth = Array.from({ length: 2000 }, () => r());
    const y = truth.map((p) => (r() < p ? 1 : 0));
    const raw = truth.map((p) => Math.min(0.999, Math.max(0.001, p ** 3))); // badly under-confident on positives
    const cal = ml.plattFit(raw, y);
    assert.ok(ml.brier(raw.map(cal.apply), y) < ml.brier(raw, y));
  });
});

describe("survival, time, stats, uplift, explain, fairness, rules", () => {
  it("Kaplan-Meier textbook example", () => {
    // durations 1,2,2(cens),3,4(cens): S(1)=0.8, S(2)=0.8*3/4=0.6, S(3)=0.6*1/2=0.3
    const km = ml.kaplanMeier([1, 2, 2, 3, 4], [1, 1, 0, 1, 0]);
    assert.deepEqual(km.map((k) => k.t), [1, 2, 3]);
    assert.ok(Math.abs(km[0].survival - 0.8) < 1e-12);
    assert.ok(Math.abs(km[1].survival - 0.6) < 1e-12);
    assert.ok(Math.abs(km[2].survival - 0.3) < 1e-12);
    assert.deepEqual(ml.hazardToSurvival([0.5, 0.5]), [0.5, 0.25]);
  });
  it("monthEnds and timeSplit", () => {
    assert.deepEqual(ml.monthEnds("2024-01-15", "2024-04-30"), ["2024-01-31", "2024-02-29", "2024-03-31", "2024-04-30"]);
    const rows = ml.monthEnds("2024-01-01", "2024-10-31").map((asOf) => ({ asOf }));
    const s = ml.timeSplit(rows, 0.7);
    assert.equal(s.train.length + s.test.length, 10);
    assert.ok(s.train.every((r) => r.asOf <= s.cutoff) && s.test.every((r) => r.asOf > s.cutoff));
  });
  it("PSI ~0 for same distribution, large for shifted; z-test", () => {
    const r = rng(5);
    const a = Array.from({ length: 2000 }, () => gauss(r)), b = Array.from({ length: 2000 }, () => gauss(r)), c = b.map((v) => v + 1);
    assert.ok(ml.psi(a, b) < 0.05);
    assert.ok(ml.psi(a, c) > 0.25);
    const z = ml.twoProportionZ(60, 100, 40, 100);
    assert.ok(Math.abs(z.diff - 0.2) < 1e-12 && z.p < 0.01 && z.ci95[0] > 0);
  });
  it("T-learner recovers planted uplift", () => {
    const r = rng(9);
    const mk = (treated: boolean) => {
      const X: number[][] = [], y: number[] = [];
      for (let i = 0; i < 3000; i++) { const x = [r() < 0.5 ? 1 : 0]; const p = 0.2 + (treated && x[0] === 1 ? 0.3 : 0); X.push(x); y.push(r() < p ? 1 : 0); }
      return { X, y };
    };
    const t = mk(true), c = mk(false);
    const tl = ml.tLearner(t.X, t.y, c.X, c.y);
    assert.ok(Math.abs(tl.uplift([1]) - 0.3) < 0.06, `uplift seg1 ${tl.uplift([1])}`);
    assert.ok(Math.abs(tl.uplift([0])) < 0.06, `uplift seg0 ${tl.uplift([0])}`);
  });
  it("topDrivers, assertNoProtected, rulesScore", () => {
    const d = ml.topDrivers([0.1, -2, 0.5, 0], ["a", "b", "c", "d"], (n, v) => `${n}=${v}`, [1, 2, 3, 4], 3);
    assert.deepEqual(d.map((x) => x.feature), ["b", "c", "a"]);
    assert.throws(() => ml.assertNoProtected(["paid_ratio", "gender"]));
    assert.throws(() => ml.assertNoProtected(["investor_age"]));
    ml.assertNoProtected(["paid_ratio", "aum_inr"]);
    const rs = ml.rulesScore([{ name: "x", label: "X", points: 2, value: 1 }]); // default intercept -2
    assert.equal(rs.probability, 0.5);
  });
});
