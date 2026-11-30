// ME-09 drift: PSI per feature and on the score distribution between a reference and a current sample.
// Returns alert-shaped objects; the alerts module decides whether to persist them.
import { psi } from "./stats.js";

export interface DriftAlert { rule: "MODEL_DRIFT"; severity: "HIGH" | "MEDIUM"; modelId: string; feature: string; psi: number; title: string }

export function driftReport(modelId: string, names: string[], ref: number[][], cur: number[][], refScores: number[], curScores: number[]) {
  const per = names.map((n, j) => ({ feature: n, psi: psi(ref.map((r) => r[j]), cur.map((r) => r[j])) }));
  per.push({ feature: "score", psi: psi(refScores, curScores) });
  const alerts: DriftAlert[] = per
    .filter((p) => p.psi >= 0.1)
    .map((p) => ({ rule: "MODEL_DRIFT", severity: p.psi >= 0.25 ? "HIGH" : "MEDIUM", modelId, feature: p.feature, psi: Math.round(p.psi * 1e4) / 1e4,
      title: `${modelId}: ${p.feature} distribution shifted (PSI ${p.psi.toFixed(2)})` }));
  return { perFeature: per, alerts };
}
