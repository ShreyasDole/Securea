// ME-05 evaluation metrics on held-out data. All functions take aligned arrays (score/probability, 0/1 label).
import type { ModelMetrics } from "../types.js";

/** ROC AUC via the Mann-Whitney U statistic with average ranks for ties. 0.5 when one class is missing. */
export function auc(scores: number[], y: number[]): number {
  const idx = scores.map((_, i) => i).sort((a, b) => scores[a] - scores[b]);
  const ranks = new Array(scores.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && scores[idx[j + 1]] === scores[idx[i]]) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[idx[k]] = r;
    i = j + 1;
  }
  const nPos = y.filter((v) => v === 1).length, nNeg = y.length - nPos;
  if (!nPos || !nNeg) return 0.5;
  const sumPos = y.reduce((a, v, i) => a + (v === 1 ? ranks[i] : 0), 0);
  return (sumPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

export const brier = (p: number[], y: number[]) => (p.length ? p.reduce((a, v, i) => a + (v - y[i]) ** 2, 0) / p.length : 0);

export function logLoss(p: number[], y: number[]): number {
  if (!p.length) return 0;
  return -p.reduce((a, v, i) => { const c = Math.min(1 - 1e-12, Math.max(1e-12, v)); return a + (y[i] === 1 ? Math.log(c) : Math.log(1 - c)); }, 0) / p.length;
}

/** Share of positives among the top-k scored rows (k as a count). */
export function precisionAtK(scores: number[], y: number[], k: number): number {
  const kk = Math.min(Math.max(1, Math.floor(k)), scores.length);
  if (!kk) return 0;
  const idx = scores.map((_, i) => i).sort((a, b) => scores[b] - scores[a] || a - b).slice(0, kk);
  return idx.reduce((a, i) => a + (y[i] === 1 ? 1 : 0), 0) / kk;
}

function bins<T>(order: number[], k: number, f: (ix: number[], b: number) => T): T[] {
  const out: T[] = [];
  const n = order.length;
  for (let b = 0; b < k; b++) {
    const ix = order.slice(Math.floor((b * n) / k), Math.floor(((b + 1) * n) / k));
    if (ix.length) out.push(f(ix, b + 1));
  }
  return out;
}

/** Lift by score decile (bin 1 = highest scores). */
export function liftTable(scores: number[], y: number[], k = 10) {
  const base = y.reduce((a, b) => a + b, 0) / (y.length || 1);
  const order = scores.map((_, i) => i).sort((a, b) => scores[b] - scores[a] || a - b);
  return bins(order, k, (ix, bin) => {
    const rate = ix.reduce((a, i) => a + y[i], 0) / ix.length;
    return { bin, n: ix.length, rate, lift: base ? rate / base : 0 };
  });
}

/** Reliability curve: equal-count bins by predicted probability (bin 1 = lowest). */
export function calibrationCurve(p: number[], y: number[], k = 10) {
  const order = p.map((_, i) => i).sort((a, b) => p[a] - p[b] || a - b);
  return bins(order, k, (ix, bin) => ({
    bin,
    meanPred: ix.reduce((a, i) => a + p[i], 0) / ix.length,
    observed: ix.reduce((a, i) => a + y[i], 0) / ix.length,
    n: ix.length,
  }));
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

export function evaluate(p: number[], y: number[]): ModelMetrics {
  const positives = y.filter((v) => v === 1).length;
  return {
    n: y.length,
    positives,
    baseRate: y.length ? r4(positives / y.length) : 0,
    auc: r4(auc(p, y)),
    brier: r4(brier(p, y)),
    logLoss: r4(logLoss(p, y)),
    precisionAt5: r4(precisionAtK(p, y, Math.ceil(y.length * 0.05))),
    precisionAt10: r4(precisionAtK(p, y, Math.ceil(y.length * 0.1))),
    lift: liftTable(p, y).map((l) => ({ ...l, rate: r4(l.rate), lift: r4(l.lift) })),
    calibration: calibrationCurve(p, y).map((c) => ({ ...c, meanPred: r4(c.meanPred), observed: r4(c.observed) })),
  };
}
