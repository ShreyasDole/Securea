// End-to-end predictive pipeline: migrate -> SIP -> retention -> growth -> outcomes -> NBA -> alerts. Prints a summary table.
import { q, closeDb } from "../src/db/client.js";
import { migrate } from "../src/db/migrate.js";

interface Step { name: string; count: string | number; ms: number; note?: string }
const steps: Step[] = [];

async function step(name: string, fn: () => Promise<{ count: string | number; note?: string }>) {
  const t0 = Date.now();
  try {
    const r = await fn();
    steps.push({ name, count: r.count, ms: Date.now() - t0, note: r.note });
  } catch (e: any) {
    steps.push({ name, count: "FAILED", ms: Date.now() - t0, note: String(e?.message ?? e).slice(0, 160) });
    console.error(`[pipeline] ${name} failed:`, e?.stack ?? e);
  }
}

await step("migrate", async () => { await migrate(); return { count: "ok" }; });
await step("sip (ML-01..05)", async () => ({ count: await (await import("../src/predict/models/sip.js")).scoreAllSips() }));
await step("retention", async () => {
  const r = await (await import("../src/predict/models/retention.js")).scoreRetention();
  return { count: r.written, note: r.failures.length ? `failures: ${r.failures.map((f) => `${f.modelId}: ${f.error}`).join("; ")}` : `scored ${r.scored}` };
});
await step("growth", async () => ({ count: await (await import("../src/predict/models/growth.js")).scoreGrowthBook() }));
await step("outcomes", async () => {
  const run = await import("../src/predict/run.js");
  const mod: any = await import("../src/predict/ml/index.js");
  const resolvers = mod.OUTCOME_RESOLVERS ?? (await import("../src/predict/models/index.js") as any).OUTCOME_RESOLVERS;
  if (!resolvers) return { count: "skipped", note: "no outcome resolvers registered" };
  const r = await run.recordAllOutcomes(resolvers);
  return { count: Object.values(r).reduce((a, b) => a + b, 0) };
});
await step("nba refreshAll", async () => {
  const r = await (await import("../src/predict/nba.js")).refreshAll();
  return { count: r.actions, note: `${r.investors} investors` };
});
await step("alerts", async () => {
  const r = await (await import("../src/alerts/engine.js")).runAlerts();
  return { count: r.inserted + r.updated, note: `evaluated ${r.evaluated}, new ${r.inserted}, skipped rules ${r.skipped.length}` };
});

console.log("\nPIPELINE SUMMARY");
console.table(steps.map((s) => ({ step: s.name, count: s.count, seconds: +(s.ms / 1000).toFixed(2), note: s.note ?? "" })));
console.log(`total ${(steps.reduce((a, s) => a + s.ms, 0) / 1000).toFixed(1)}s`);

const models = await q<any>(`SELECT model_id, version, method, target, metrics FROM app.model_registry WHERE status = 'ACTIVE' ORDER BY model_id`);
console.table(models.map((m) => ({
  model: m.model_id, v: m.version, method: m.method, target: m.target,
  auc: m.metrics?.auc ?? null, brier: m.metrics?.brier ?? null, n: m.metrics?.n ?? null, positives: m.metrics?.positives ?? null,
})));
const counts = await q<any>(`SELECT (SELECT count(*) FROM app.predictions)::int AS predictions, (SELECT count(*) FROM app.nba_actions WHERE status='ACTIVE')::int AS nba_active, (SELECT count(*) FROM app.alerts)::int AS alerts`);
console.table(counts);
await closeDb();
if (steps.some((s) => s.count === "FAILED")) process.exit(1);
