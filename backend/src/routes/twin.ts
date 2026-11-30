// Twin provenance: where a value came from (lineage) and how a record changed (version history).
import type { FastifyInstance } from "fastify";
import { principalOf } from "../auth/request.js";
import { assertTwinRecordAccess, parseKey } from "../twin/access.js";
import { historyFor, lineageFor } from "../twin/changes.js";

export async function register(app: FastifyInstance) {
  // GET /api/twin/lineage?table=investor_master&key={"investor_id":"INV008"}&field=kyc_status
  app.get("/api/twin/lineage", async (req) => {
    const p = await principalOf(req);
    const { table, key, field } = req.query as { table?: string; key?: string; field?: string };
    if (!table || !key) throw new Error("table and key are required");
    const k = parseKey(key);
    await assertTwinRecordAccess(p, k);
    return lineageFor(table, k, field || undefined);
  });

  // GET /api/twin/history?table=investor_master&key={"investor_id":"INV008"}
  app.get("/api/twin/history", async (req) => {
    const p = await principalOf(req);
    const { table, key } = req.query as { table?: string; key?: string };
    if (!table || !key) throw new Error("table and key are required");
    const k = parseKey(key);
    await assertTwinRecordAccess(p, k);
    return historyFor(table, k);
  });
}
