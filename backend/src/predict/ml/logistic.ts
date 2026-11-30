// Logistic regression (ME-02): standardised inputs, L2 penalty, per-row or balanced class weights.
// Solver: Newton-Raphson (IRLS) with backtracking line search, which converges in a handful of iterations for the
// small feature sets used here; falls back to gradient descent if the Hessian is numerically singular.
// Coefficients live in standardised space, so coef[j] * z[j] is directly the feature's contribution to the log-odds.

export interface LogisticOptions {
  /** L2 penalty on the standardised coefficients (not the intercept). Default 0.01. */
  l2?: number;
  /** Maximum iterations (Newton default 100, gradient descent default 3000). */
  iters?: number;
  /** Gradient-descent learning rate (only used by the gd solver or the fallback). Default 0.5. */
  lr?: number;
  /** Per-row sample weights. */
  weights?: number[];
  /** "balanced" reweights classes to equal total weight (multiplies any per-row weights). */
  classWeight?: "balanced";
  solver?: "newton" | "gd";
  /** Convergence tolerance on the largest parameter change. Default 1e-8. */
  tol?: number;
}

export interface LogisticJSON { type: "logistic"; coef: number[]; intercept: number; mean: number[]; std: number[] }

export interface LogisticModel {
  coef: number[];
  intercept: number;
  mean: number[];
  std: number[];
  /** Linear predictor (log-odds). */
  logit(x: number[]): number;
  predict(x: number[]): number;
  predictMany(X: number[][]): number[];
  /** Per-feature signed contribution to the log-odds: coef[j] * (x[j] - mean[j]) / std[j]. */
  contributions(x: number[]): number[];
  /** Coefficients on the original (unstandardised) feature scale. */
  originalScale(): { coef: number[]; intercept: number };
  toJSON(): LogisticJSON;
}

export const sigmoid = (z: number) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));
export const logit = (p: number) => {
  const c = Math.min(1 - 1e-12, Math.max(1e-12, p));
  return Math.log(c / (1 - c));
};

function makeModel(coef: number[], intercept: number, mean: number[], std: number[]): LogisticModel {
  const z = (x: number[]) => coef.map((_, j) => ((x[j] ?? 0) - mean[j]) / std[j]);
  const lin = (x: number[]) => {
    let s = intercept;
    for (let j = 0; j < coef.length; j++) s += coef[j] * (((x[j] ?? 0) - mean[j]) / std[j]);
    return s;
  };
  return {
    coef, intercept, mean, std,
    logit: lin,
    predict: (x) => sigmoid(lin(x)),
    predictMany: (X) => X.map((x) => sigmoid(lin(x))),
    contributions: (x) => z(x).map((v, j) => coef[j] * v),
    originalScale: () => ({
      coef: coef.map((c, j) => c / std[j]),
      intercept: intercept - coef.reduce((s, c, j) => s + (c * mean[j]) / std[j], 0),
    }),
    toJSON: () => ({ type: "logistic", coef: [...coef], intercept, mean: [...mean], std: [...std] }),
  };
}

export function logisticFromJSON(json: unknown): LogisticModel {
  const j = json as Partial<LogisticJSON>;
  if (!j || !Array.isArray(j.coef) || !Array.isArray(j.mean) || !Array.isArray(j.std) || typeof j.intercept !== "number") {
    throw new Error("logisticFromJSON: not a serialised logistic model");
  }
  if (j.coef.length !== j.mean.length || j.coef.length !== j.std.length) throw new Error("logisticFromJSON: length mismatch");
  return makeModel(j.coef, j.intercept, j.mean, j.std);
}

/** Solves A x = b by Gaussian elimination with partial pivoting; null when singular. */
export function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      if (f === 0) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x.every(Number.isFinite) ? x : null;
}

export function fitLogistic(X: number[][], y: number[], opts: LogisticOptions = {}): LogisticModel {
  const n = X.length;
  if (n !== y.length) throw new Error(`fitLogistic: X has ${n} rows but y has ${y.length}`);
  const p = n ? X[0].length : 0;
  for (const row of X) if (row.length !== p) throw new Error("fitLogistic: rows of X have different lengths");
  for (const v of y) if (v !== 0 && v !== 1) throw new Error("fitLogistic: y must be 0/1");
  const l2 = opts.l2 ?? 0.01;

  // Standardisation (constant columns keep std 1 so they contribute nothing).
  const mean = new Array(p).fill(0);
  const std = new Array(p).fill(1);
  for (let j = 0; j < p; j++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += X[i][j];
    mean[j] = n ? s / n : 0;
    let v = 0;
    for (let i = 0; i < n; i++) v += (X[i][j] - mean[j]) ** 2;
    const sd = n > 1 ? Math.sqrt(v / n) : 0;
    std[j] = sd > 1e-12 ? sd : 1;
  }

  // Weights.
  let w = opts.weights ? [...opts.weights] : new Array(n).fill(1);
  if (w.length !== n) throw new Error("fitLogistic: weights length must equal rows");
  if (w.some((v) => !(v >= 0))) throw new Error("fitLogistic: weights must be non-negative");
  if (opts.classWeight === "balanced") {
    const wPos = w.reduce((s, v, i) => s + (y[i] === 1 ? v : 0), 0);
    const wNeg = w.reduce((s, v, i) => s + (y[i] === 0 ? v : 0), 0);
    if (wPos > 0 && wNeg > 0) {
      const tot = wPos + wNeg;
      w = w.map((v, i) => v * (y[i] === 1 ? tot / (2 * wPos) : tot / (2 * wNeg)));
    }
  }
  const W = w.reduce((a, b) => a + b, 0);
  const wy = w.reduce((s, v, i) => s + v * y[i], 0);
  if (!n || W <= 0 || wy <= 0 || wy >= W) {
    // Degenerate: one class only. The best model is the (clipped) base rate.
    const rate = W > 0 ? wy / W : 0.5;
    return makeModel(new Array(p).fill(0), logit(Math.min(1 - 1e-6, Math.max(1e-6, rate))), mean, std);
  }

  const Z = X.map((row) => row.map((v, j) => (v - mean[j]) / std[j]));
  // theta = [intercept, beta_1..beta_p]
  let theta = new Array(p + 1).fill(0);
  theta[0] = logit(wy / W);

  const linAt = (th: number[], i: number) => {
    let s = th[0];
    for (let j = 0; j < p; j++) s += th[j + 1] * Z[i][j];
    return s;
  };
  const loss = (th: number[]) => {
    let L = 0;
    for (let i = 0; i < n; i++) {
      const eta = linAt(th, i);
      // log(1 + e^eta) - y * eta, computed stably
      const sp = eta > 0 ? eta + Math.log1p(Math.exp(-eta)) : Math.log1p(Math.exp(eta));
      L += w[i] * (sp - y[i] * eta);
    }
    let pen = 0;
    for (let j = 1; j <= p; j++) pen += theta === th ? th[j] * th[j] : th[j] * th[j];
    return L / W + (l2 / 2) * pen;
  };
  const gradHess = (th: number[]) => {
    const g = new Array(p + 1).fill(0);
    const H = Array.from({ length: p + 1 }, () => new Array(p + 1).fill(0));
    for (let i = 0; i < n; i++) {
      const pi = sigmoid(linAt(th, i));
      const r = w[i] * (pi - y[i]);
      const h = w[i] * pi * (1 - pi);
      const zi = [1, ...Z[i]];
      for (let a = 0; a <= p; a++) {
        g[a] += r * zi[a];
        for (let b = a; b <= p; b++) H[a][b] += h * zi[a] * zi[b];
      }
    }
    for (let a = 0; a <= p; a++) {
      g[a] /= W;
      for (let b = a; b <= p; b++) {
        H[a][b] /= W;
        H[b][a] = H[a][b];
      }
      if (a > 0) {
        g[a] += l2 * th[a];
        H[a][a] += l2;
      }
      H[a][a] += 1e-10; // keeps a separable or constant column from making H exactly singular
    }
    return { g, H };
  };

  const tol = opts.tol ?? 1e-8;
  let useGd = opts.solver === "gd";
  if (!useGd) {
    const iters = opts.iters ?? 100;
    let cur = loss(theta);
    for (let it = 0; it < iters; it++) {
      const { g, H } = gradHess(theta);
      const step = solveLinear(H, g);
      if (!step) { useGd = true; break; }
      let t = 1;
      let next = theta.map((v, k) => v - t * step[k]);
      let nl = loss(next);
      while (nl > cur + 1e-12 && t > 1e-6) {
        t /= 2;
        next = theta.map((v, k) => v - t * step[k]);
        nl = loss(next);
      }
      const delta = Math.max(...step.map((s) => Math.abs(s * t)));
      theta = next;
      cur = nl;
      if (delta < tol) break;
    }
  }
  if (useGd) {
    const iters = opts.iters ?? 3000;
    const lr = opts.lr ?? 0.5;
    for (let it = 0; it < iters; it++) {
      const { g } = gradHess(theta);
      theta = theta.map((v, k) => v - lr * g[k]);
      if (Math.max(...g.map(Math.abs)) < tol) break;
    }
  }
  return makeModel(theta.slice(1), theta[0], mean, std);
}
