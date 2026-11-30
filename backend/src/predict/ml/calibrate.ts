// ME-04 probability calibration: Platt scaling (2-parameter logistic on the logit of the raw score, fitted by
// Newton's method with Platt's smoothed targets) and isotonic regression (pool-adjacent-violators).
// Both return a pure apply() plus a JSON form stored in model_registry.params.
import { logit, sigmoid, solveLinear } from "./logistic.js";

export interface Calibrator { apply(s: number): number; toJSON(): object }

export function identityCalibrator(): Calibrator {
  return { apply: (s) => s, toJSON: () => ({ kind: "identity" }) };
}

export function plattFromJSON(j: any): Calibrator {
  const a = Number(j?.a), b = Number(j?.b);
  if (!Number.isFinite(a) || !Number.isFinite(b)) throw new Error("plattFromJSON: missing a/b");
  return { apply: (s) => sigmoid(a * logit(Math.min(1 - 1e-6, Math.max(1e-6, s))) + b), toJSON: () => ({ kind: "platt", a, b }) };
}

/** scores are probabilities in [0,1]. Returns the identity map when y has only one class. */
export function plattFit(scores: number[], y: number[]): Calibrator {
  if (scores.length !== y.length) throw new Error("plattFit: length mismatch");
  const pos = y.filter((v) => v === 1).length;
  const neg = y.length - pos;
  if (!pos || !neg) return plattFromJSON({ a: 1, b: 0 });
  const tPos = (pos + 1) / (pos + 2), tNeg = 1 / (neg + 2);
  const t = y.map((v) => (v === 1 ? tPos : tNeg));
  const f = scores.map((s) => logit(Math.min(1 - 1e-6, Math.max(1e-6, s))));
  const loss = (a: number, b: number) =>
    f.reduce((L, x, i) => {
      const e = a * x + b;
      const sp = e > 0 ? e + Math.log1p(Math.exp(-e)) : Math.log1p(Math.exp(e));
      return L + sp - t[i] * e;
    }, 0);
  let a = 1, b = 0, cur = loss(a, b);
  for (let it = 0; it < 100; it++) {
    let ga = 0, gb = 0, haa = 1e-10, hab = 0, hbb = 1e-10;
    for (let i = 0; i < f.length; i++) {
      const p = sigmoid(a * f[i] + b);
      const r = p - t[i], h = p * (1 - p);
      ga += r * f[i]; gb += r; haa += h * f[i] * f[i]; hab += h * f[i]; hbb += h;
    }
    const step = solveLinear([[haa, hab], [hab, hbb]], [ga, gb]);
    if (!step) break;
    let s = 1, na = a - step[0], nb = b - step[1], nl = loss(na, nb);
    while (nl > cur + 1e-12 && s > 1e-6) { s /= 2; na = a - s * step[0]; nb = b - s * step[1]; nl = loss(na, nb); }
    const delta = Math.max(Math.abs(na - a), Math.abs(nb - b));
    a = na; b = nb; cur = nl;
    if (delta < 1e-9) break;
  }
  return plattFromJSON({ a, b });
}

export function isotonicFromJSON(j: any): Calibrator {
  const xs: number[] = Array.isArray(j?.x) ? j.x : [], ys: number[] = Array.isArray(j?.y) ? j.y : [];
  return {
    apply(s) {
      if (!xs.length) return s;
      if (s <= xs[0]) return ys[0];
      if (s >= xs[xs.length - 1]) return ys[ys.length - 1];
      let lo = 0, hi = xs.length - 1;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] <= s) lo = m; else hi = m; }
      const span = xs[hi] - xs[lo];
      return span > 0 ? ys[lo] + ((ys[hi] - ys[lo]) * (s - xs[lo])) / span : ys[hi];
    },
    toJSON: () => ({ kind: "isotonic", x: xs, y: ys }),
  };
}

/** Pool-adjacent-violators: the non-decreasing step fit minimising squared error; applied with linear interpolation. */
export function isotonicFit(scores: number[], y: number[], weights?: number[]): Calibrator {
  if (scores.length !== y.length) throw new Error("isotonicFit: length mismatch");
  const idx = scores.map((_, i) => i).sort((a, b) => scores[a] - scores[b]);
  type Block = { w: number; sy: number; lo: number; hi: number };
  const blocks: Block[] = [];
  for (const i of idx) {
    const w = weights?.[i] ?? 1;
    blocks.push({ w, sy: w * y[i], lo: scores[i], hi: scores[i] });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1], a = blocks[blocks.length - 2];
      // Merge on violation, and also merge equal scores so ties share one value.
      if (a.sy / a.w >= b.sy / b.w || a.hi === b.lo) {
        blocks.splice(-2, 2, { w: a.w + b.w, sy: a.sy + b.sy, lo: a.lo, hi: b.hi });
      } else break;
    }
  }
  const x: number[] = [], yy: number[] = [];
  for (const b of blocks) {
    const m = b.sy / b.w;
    x.push(b.lo); yy.push(m);
    if (b.hi > b.lo) { x.push(b.hi); yy.push(m); }
  }
  return isotonicFromJSON({ x, y: yy });
}

export function calibratorFromJSON(j: any): Calibrator {
  if (!j || j.kind === "identity") return identityCalibrator();
  if (j.kind === "platt") return plattFromJSON(j);
  if (j.kind === "isotonic") return isotonicFromJSON(j);
  throw new Error(`calibratorFromJSON: unknown kind ${j.kind}`);
}
