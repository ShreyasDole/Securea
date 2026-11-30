// ME-11 model registry: versioned rows in app.model_registry with a model card. Activating a version retires the
// previous ACTIVE one in the same transaction (a partial unique index allows only one ACTIVE per model_id).
import { getDb, q } from "../../db/client.js";
import { safeAudit } from "../../audit/index.js";
import type { ModelRegistryRow } from "../types.js";

export type RegisterInput = Omit<ModelRegistryRow, "version" | "status" | "createdAt" | "activatedAt" | "activatedBy"> & {
  activate?: boolean;
  activatedBy?: string;
};

const toRow = (r: any): ModelRegistryRow => ({
  modelId: r.model_id, version: r.version, target: r.target, method: r.method, horizonDays: r.horizon_days,
  features: r.features, params: r.params, trainedFrom: r.trained_from, trainedTo: r.trained_to, testFrom: r.test_from,
  metrics: r.metrics, status: r.status, card: r.card,
  createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
  activatedAt: r.activated_at instanceof Date ? r.activated_at.toISOString() : r.activated_at, activatedBy: r.activated_by,
});

export async function registerModel(row: RegisterInput): Promise<{ modelId: string; version: number; activated: boolean }> {
  const db = await getDb();
  let activated = false;
  const version = await db.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`model:${row.modelId}`]);
    const { rows } = await tx.query<{ v: number }>("SELECT COALESCE(MAX(version), 0) + 1 AS v FROM app.model_registry WHERE model_id = $1", [row.modelId]);
    const v = Number(rows[0].v);
    await tx.query(
      `INSERT INTO app.model_registry (model_id, version, target, method, horizon_days, features, params, trained_from, trained_to, test_from, metrics, status, card)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'DRAFT',$12)`,
      [row.modelId, v, row.target, row.method, row.horizonDays, JSON.stringify(row.features), JSON.stringify(row.params),
        row.trainedFrom, row.trainedTo, row.testFrom, JSON.stringify(row.metrics), JSON.stringify(row.card ?? {})],
    );
    // Training never silently replaces a live model: auto-activate only when there is no ACTIVE version, or the new one is not worse (AUC within 0.02).
    let go = false;
    if (row.activate) {
      const { rows: cur } = await tx.query<{ metrics: any }>("SELECT metrics FROM app.model_registry WHERE model_id = $1 AND status = 'ACTIVE' AND version <> $2", [row.modelId, v]);
      const a = Number(cur[0]?.metrics?.auc);
      const b = Number((row.metrics as any)?.auc);
      go = !cur.length || !Number.isFinite(a) || !Number.isFinite(b) || b >= a - 0.02;
    }
    activated = go;
    if (go) {
      await tx.query("UPDATE app.model_registry SET status = 'RETIRED' WHERE model_id = $1 AND status = 'ACTIVE'", [row.modelId]);
      await tx.query("UPDATE app.model_registry SET status = 'ACTIVE', activated_at = now(), activated_by = $3 WHERE model_id = $1 AND version = $2",
        [row.modelId, v, row.activatedBy ?? "SYSTEM"]);
    }
    return v;
  });
  await safeAudit({ userId: row.activatedBy ?? "SYSTEM", role: "SYSTEM" } as any, {
    action: activated ? "MODEL_ACTIVATE" : "MODEL_REGISTER", entityType: "MODEL", entityId: `${row.modelId}@v${version}`, outcome: "ALLOWED",
    reason: `${row.method} model for ${row.target}`,
  });
  return { modelId: row.modelId, version, activated } as { modelId: string; version: number; activated: boolean };
}

/** Promotes an existing version to ACTIVE (retiring the current one). */
export async function activateModel(modelId: string, version: number, by = "SYSTEM"): Promise<void> {
  const db = await getDb();
  await db.transaction(async (tx) => {
    const { rows } = await tx.query("SELECT 1 FROM app.model_registry WHERE model_id = $1 AND version = $2", [modelId, version]);
    if (!rows.length) throw Object.assign(new Error(`Model ${modelId} v${version} not found`), { statusCode: 404 });
    await tx.query("UPDATE app.model_registry SET status = 'RETIRED' WHERE model_id = $1 AND status = 'ACTIVE'", [modelId]);
    await tx.query("UPDATE app.model_registry SET status = 'ACTIVE', activated_at = now(), activated_by = $3 WHERE model_id = $1 AND version = $2", [modelId, version, by]);
  });
  await safeAudit({ userId: by, role: "SYSTEM" } as any, { action: "MODEL_ACTIVATE", entityType: "MODEL", entityId: `${modelId}@v${version}`, outcome: "ALLOWED" });
}

export async function activeModel(modelId: string): Promise<ModelRegistryRow | null> {
  const [r] = await q("SELECT * FROM app.model_registry WHERE model_id = $1 AND status = 'ACTIVE'", [modelId]);
  return r ? toRow(r) : null;
}

export async function listModels(): Promise<ModelRegistryRow[]> {
  return (await q("SELECT * FROM app.model_registry ORDER BY model_id, version DESC")).map(toRow);
}
