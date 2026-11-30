// Batch entry points for the ML engine: train and score every generic TargetSpec, and record matured outcomes.
// Each spec runs independently so one failing model does not stop the rest; failures are reported, not swallowed.
import { trainAndScore, recordOutcomes, type OutcomeResolver, type TargetSpec, type TrainReport } from "./ml/index.js";
import type { PredictionTarget } from "./types.js";

export interface TrainAllResult { reports: TrainReport[]; failures: { modelId: string; error: string }[] }

export async function trainAll(specs?: TargetSpec[], log: (s: string) => void = () => {}): Promise<TrainAllResult> {
  const list = specs ?? (await import("./models/index.js")).SPECS;
  const out: TrainAllResult = { reports: [], failures: [] };
  for (const spec of list) {
    try {
      const r = await trainAndScore(spec);
      out.reports.push(r);
      log(`${r.modelId} v${r.version} (${r.method}): AUC ${r.metrics.auc ?? "-"}, scored ${r.scored}`);
    } catch (e: any) {
      out.failures.push({ modelId: spec.modelId, error: e.message });
      log(`${spec.modelId} failed: ${e.message}`);
    }
  }
  return out;
}

/** Records outcomes for every target that has a resolver; returns rows written per target. */
export async function recordAllOutcomes(resolvers: Partial<Record<PredictionTarget, OutcomeResolver>>): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const [target, resolver] of Object.entries(resolvers)) {
    if (resolver) out[target] = await recordOutcomes(target as PredictionTarget, resolver);
  }
  return out;
}
