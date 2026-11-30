// ME-07 explanations: the top-k signed feature contributions turned into plain-language Driver objects.
import type { Driver } from "../types.js";

const round = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Top k drivers by absolute contribution (ties broken by feature order); zero contributions are skipped.
 * labels(name, value) renders the reason, e.g. "11 of 11 instalments paid on time".
 */
export function topDrivers(
  contribs: number[],
  names: string[],
  labels: (name: string, value: number) => string,
  values: number[],
  k = 3,
): Driver[] {
  if (contribs.length !== names.length) throw new Error("topDrivers: contribs and names differ in length");
  return contribs
    .map((c, j) => ({ c, j }))
    .filter((e) => Number.isFinite(e.c) && e.c !== 0)
    .sort((a, b) => Math.abs(b.c) - Math.abs(a.c) || a.j - b.j)
    .slice(0, k)
    .map(({ c, j }) => ({ feature: names[j], label: labels(names[j], values[j]), value: values[j] ?? null, contribution: round(c) }));
}
