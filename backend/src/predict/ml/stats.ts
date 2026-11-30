// Small statistics toolkit: normal CDF, two-proportion z-test (ME-08 A/B and holdout reads), PSI (ME-09 drift).

/** erf via Abramowitz and Stegun 7.1.26 (absolute error < 1.5e-7). */
export function erf(x: number): number {
  const s = Math.sign(x);
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}

export const normalCdf = (z: number) => 0.5 * (1 + erf(z / Math.SQRT2));

export interface TwoProportionResult { p1: number; p2: number; diff: number; z: number; p: number; ci95: [number, number] }

/**
 * Two-sided two-proportion z-test of x1/n1 against x2/n2. z and p use the pooled standard error (the test under
 * H0: p1 = p2); the 95% interval for the difference uses the unpooled standard error.
 */
export function twoProportionZ(x1: number, n1: number, x2: number, n2: number): TwoProportionResult {
  if (!(n1 > 0 && n2 > 0)) throw new Error("twoProportionZ needs n1 > 0 and n2 > 0");
  if (x1 < 0 || x2 < 0 || x1 > n1 || x2 > n2) throw new Error("twoProportionZ needs 0 <= x <= n");
  const p1 = x1 / n1;
  const p2 = x2 / n2;
  const diff = p1 - p2;
  const pooled = (x1 + x2) / (n1 + n2);
  const sePooled = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  const z = sePooled > 0 ? diff / sePooled : 0;
  const p = sePooled > 0 ? 2 * (1 - normalCdf(Math.abs(z))) : 1;
  const se = Math.sqrt((p1 * (1 - p1)) / n1 + (p2 * (1 - p2)) / n2);
  return { p1, p2, diff, z, p, ci95: [diff - 1.96 * se, diff + 1.96 * se] };
}

/** Value at quantile q (0..1) of a sorted array, linear interpolation. */
export function quantileSorted(sorted: number[], q: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** A frozen binning of a reference distribution, stored with a model so later data can be compared to it. */
export interface DistributionProfile { edges: number[]; expected: number[]; n: number }

const PSI_FLOOR = 1e-4;

/** Interior cut points at the reference quantiles (duplicates removed), and the reference share in each bin. */
export function buildProfile(values: number[], bins = 10): DistributionProfile {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return { edges: [], expected: [1], n: 0 };
  const edges: number[] = [];
  for (let i = 1; i < bins; i++) {
    const e = quantileSorted(v, i / bins);
    if (!edges.length || e > edges[edges.length - 1]) edges.push(e);
  }
  if (edges.length && edges[edges.length - 1] >= v[v.length - 1]) edges.pop(); // keep the top bin non-empty
  return { edges, expected: shares(v, edges), n: v.length };
}

function shares(values: number[], edges: number[]): number[] {
  const counts = new Array(edges.length + 1).fill(0);
  let n = 0;
  for (const x of values) {
    if (!Number.isFinite(x)) continue;
    let b = 0;
    while (b < edges.length && x > edges[b]) b++;
    counts[b]++;
    n++;
  }
  return counts.map((c) => (n ? c / n : 0));
}

/** PSI of actual against a stored profile: sum (a - e) * ln(a / e), shares floored at 1e-4. */
export function psiAgainstProfile(profile: DistributionProfile, actual: number[]): number {
  const a = shares(actual, profile.edges);
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const e = Math.max(profile.expected[i] ?? 0, PSI_FLOOR);
    const x = Math.max(a[i], PSI_FLOOR);
    s += (x - e) * Math.log(x / e);
  }
  return s;
}

/**
 * Population stability index of actual against expected, binned at expected's quantiles.
 * Rule of thumb: < 0.1 stable, 0.1-0.25 moderate shift, > 0.25 significant shift.
 */
export function psi(expected: number[], actual: number[], bins = 10): number {
  return psiAgainstProfile(buildProfile(expected, bins), actual);
}

export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

export function pearson(a: number[], b: number[]): number {
  const ma = mean(a);
  const mb = mean(b);
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}
