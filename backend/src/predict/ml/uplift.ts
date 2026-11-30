// ME-08 uplift modelling: T-learner (separate treated / control logistic models) plus Qini and uplift@k.
import { fitLogistic, type LogisticModel } from "./logistic.js";

export function tLearner(Xt: number[][], yt: number[], Xc: number[][], yc: number[], opts: { l2?: number; iters?: number } = {}) {
  if (!Xt.length || !Xc.length) throw Object.assign(new Error("tLearner needs both treated and control rows"), { statusCode: 400 });
  const treated: LogisticModel = fitLogistic(Xt, yt, opts);
  const control: LogisticModel = fitLogistic(Xc, yc, opts);
  return { treated, control, uplift: (x: number[]) => treated.predict(x) - control.predict(x) };
}

/** Observed uplift among the top fraction k (0..1) by predicted uplift: treated rate minus control rate. */
export function upliftAtK(scores: number[], y: number[], treated: boolean[], k: number): number {
  const idx = scores.map((_, i) => i).sort((a, b) => scores[b] - scores[a] || a - b).slice(0, Math.max(1, Math.ceil(scores.length * k)));
  const t = idx.filter((i) => treated[i]), c = idx.filter((i) => !treated[i]);
  const rate = (ix: number[]) => (ix.length ? ix.reduce((a, i) => a + y[i], 0) / ix.length : 0);
  return rate(t) - rate(c);
}

/** Qini curve points (fraction targeted, incremental responders) and the Qini coefficient (area above random line). */
export function qini(scores: number[], y: number[], treated: boolean[], steps = 10) {
  const idx = scores.map((_, i) => i).sort((a, b) => scores[b] - scores[a] || a - b);
  const NT = treated.filter(Boolean).length, NC = treated.length - NT;
  const points: { frac: number; gain: number }[] = [{ frac: 0, gain: 0 }];
  for (let s = 1; s <= steps; s++) {
    const top = idx.slice(0, Math.round((s * idx.length) / steps));
    const nt = top.filter((i) => treated[i]).length, nc = top.length - nt;
    const yt = top.reduce((a, i) => a + (treated[i] ? y[i] : 0), 0), yc = top.reduce((a, i) => a + (!treated[i] ? y[i] : 0), 0);
    points.push({ frac: s / steps, gain: nc ? yt - (yc * nt) / nc : yt });
  }
  void NC; void NT;
  const final = points[points.length - 1].gain;
  let area = 0;
  for (let i = 1; i < points.length; i++) area += ((points[i].gain + points[i - 1].gain) / 2 - ((points[i].frac + points[i - 1].frac) / 2) * final) / steps;
  return { points, coefficient: area };
}
