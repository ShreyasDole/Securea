// ME-01 persistence: predictions (upsert on the natural key), matured outcomes, point-in-time feature snapshots.
import { getDb, q } from "../../db/client.js";
import { config } from "../../config.js";
import type { Prediction, PredictionTarget } from "../types.js";

const CHUNK = 500;

export async function writePredictions(rows: Prediction[]): Promise<number> {
  if (!rows.length) return 0;
  const db = await getDb();
  let n = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    const vals: unknown[] = [];
    const ph = part.map((p, k) => {
      const b = k * 15;
      vals.push(p.investorId, p.subjectType, p.subjectId, p.target, p.modelId, p.version, p.asOf, p.horizonDays,
        p.probability == null ? null : Math.min(1, Math.max(0, p.probability)), p.value, p.label, p.band,
        JSON.stringify(p.drivers ?? []), p.method, p.controlGroup);
      return `(${Array.from({ length: 15 }, (_, j) => `$${b + j + 1}`).join(",")})`;
    });
    const r = await db.query(
      `INSERT INTO app.predictions (investor_id, subject_type, subject_id, target, model_id, version, as_of, horizon_days, probability, value, label, band, drivers, method, control_group)
       VALUES ${ph.join(",")}
       ON CONFLICT (investor_id, target, subject_type, subject_id, as_of, model_id, version) DO UPDATE SET
         horizon_days = EXCLUDED.horizon_days, probability = EXCLUDED.probability, value = EXCLUDED.value,
         label = EXCLUDED.label, band = EXCLUDED.band, drivers = EXCLUDED.drivers, method = EXCLUDED.method, control_group = EXCLUDED.control_group,
         created_at = now()
       WHERE EXCLUDED.as_of >= $${part.length * 15 + 1}::date`, // history is append-only: a past as_of is never rewritten
      [...vals, config.today],
    );
    n += r.affectedRows;
  }
  return n;
}

/** Outcome resolver: given a matured prediction, return what happened (observed flag and/or value), or null if unknown. */
export type OutcomeResolver = (p: { id: number; investorId: string; subjectId: string; asOf: string; horizonDays: number }) =>
  Promise<{ observed: boolean | null; observedValue?: number | null } | null>;

/** Fills app.prediction_outcomes for predictions of `target` whose horizon has ended by config.today. */
export async function recordOutcomes(target: PredictionTarget, resolver: OutcomeResolver): Promise<number> {
  const due = await q<any>(
    `SELECT p.id, p.investor_id, p.subject_id, p.as_of, p.horizon_days FROM app.predictions p
      LEFT JOIN app.prediction_outcomes o ON o.prediction_id = p.id
      WHERE p.target = $1 AND o.prediction_id IS NULL AND p.horizon_days IS NOT NULL
        AND p.as_of + p.horizon_days <= $2::date`,
    [target, config.today],
  );
  let n = 0;
  for (const d of due) {
    const r = await resolver({ id: d.id, investorId: d.investor_id, subjectId: d.subject_id, asOf: d.as_of, horizonDays: d.horizon_days });
    if (!r) continue;
    await q(
      `INSERT INTO app.prediction_outcomes (prediction_id, observed, observed_value, observed_at) VALUES ($1,$2,$3,$4::date + $5::int)
       ON CONFLICT (prediction_id) DO UPDATE SET observed = EXCLUDED.observed, observed_value = EXCLUDED.observed_value, recorded_at = now()`,
      [d.id, r.observed, r.observedValue ?? null, d.as_of, d.horizon_days],
    );
    n++;
  }
  return n;
}

export async function saveFeatures(featureSet: string, rows: { investorId: string; subjectId: string; asOf: string; features: Record<string, unknown> }[]): Promise<void> {
  const db = await getDb();
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    const vals: unknown[] = [];
    const ph = part.map((r, k) => { vals.push(r.investorId, r.subjectId, featureSet, r.asOf, JSON.stringify(r.features)); const b = k * 5; return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5})`; });
    await db.query(
      `INSERT INTO app.feature_snapshots (investor_id, subject_id, feature_set, as_of, features) VALUES ${ph.join(",")}
       ON CONFLICT (feature_set, subject_id, as_of) DO UPDATE SET features = EXCLUDED.features, investor_id = EXCLUDED.investor_id, created_at = now()`,
      vals,
    );
  }
}
