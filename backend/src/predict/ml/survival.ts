// ME-06 survival helpers: Kaplan-Meier product-limit estimator and discrete-time hazard to survival.

/** durations: time to event or censoring; events: 1 = event observed, 0 = censored. One row per distinct event time. */
export function kaplanMeier(durations: number[], events: number[]): { t: number; survival: number; atRisk: number }[] {
  const times = Array.from(new Set(durations.filter((_, i) => events[i] === 1))).sort((a, b) => a - b);
  let s = 1;
  const out: { t: number; survival: number; atRisk: number }[] = [];
  for (const t of times) {
    const atRisk = durations.filter((d) => d >= t).length;
    const d = durations.filter((x, i) => x === t && events[i] === 1).length;
    if (atRisk) s *= 1 - d / atRisk;
    out.push({ t, survival: s, atRisk });
  }
  return out;
}

/** S(t) = prod_{k<=t} (1 - h_k) for per-period hazards h_1..h_T. */
export function hazardToSurvival(hazards: number[]): number[] {
  let s = 1;
  return hazards.map((h) => (s *= 1 - Math.min(1, Math.max(0, h))));
}
